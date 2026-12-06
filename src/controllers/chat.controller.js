import { z } from 'zod';
import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { createNotification, getSocketIO } from '../utils/notify.js';

export const startConversationSchema = z.object({
  recipient_id: z.coerce.number().int().positive(),
  property_id: z.coerce.number().int().positive().optional().nullable(),
});

export const sendMessageSchema = z.object({
  content: z.string().trim().min(1, 'Message cannot be empty').max(3000),
});

export const listConversations = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const rows = await query(
    `SELECT c.id, c.property_id, c.participant_one_id, c.participant_two_id, c.last_message_at, c.created_at,
            p.title AS property_title, p.city AS property_city, p.slug AS property_slug,
            u1.full_name AS p1_name, u1.avatar_url AS p1_avatar, u1.role AS p1_role,
            u2.full_name AS p2_name, u2.avatar_url AS p2_avatar, u2.role AS p2_role,
            (SELECT content FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.sender_id <> ? AND m.is_read = 0) AS unread_count
     FROM conversations c
     LEFT JOIN properties p ON p.id = c.property_id
     JOIN users u1 ON u1.id = c.participant_one_id
     JOIN users u2 ON u2.id = c.participant_two_id
     WHERE c.participant_one_id = ? OR c.participant_two_id = ?
     ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`,
    [userId, userId, userId]
  );

  const conversations = rows.map((c) => {
    const isP1 = c.participant_one_id === userId;
    return {
      id: c.id,
      property_id: c.property_id,
      property_title: c.property_title,
      property_city: c.property_city,
      property_slug: c.property_slug,
      last_message: c.last_message,
      last_message_at: c.last_message_at || c.created_at,
      unread_count: Number(c.unread_count || 0),
      other_user: {
        id: isP1 ? c.participant_two_id : c.participant_one_id,
        full_name: isP1 ? c.p2_name : c.p1_name,
        avatar_url: isP1 ? c.p2_avatar : c.p1_avatar,
        role: isP1 ? c.p2_role : c.p1_role,
      },
    };
  });

  res.json({ success: true, conversations });
});

export const startOrGetConversation = asyncHandler(async (req, res) => {
  const { recipient_id, property_id } = req.validatedBody;
  if (recipient_id === req.user.id) {
    throw new AppError('Cannot start a chat conversation with yourself.', 400);
  }

  const recipientRows = await query('SELECT id, full_name FROM users WHERE id = ? AND is_active = 1 LIMIT 1', [
    recipient_id,
  ]);
  if (!recipientRows.length) throw new AppError('Recipient user not found.', 404);

  const p1 = Math.min(req.user.id, recipient_id);
  const p2 = Math.max(req.user.id, recipient_id);
  const propId = property_id || null;

  let existing;
  if (propId) {
    existing = await query(
      `SELECT id FROM conversations
       WHERE property_id = ? AND participant_one_id = ? AND participant_two_id = ? LIMIT 1`,
      [propId, p1, p2]
    );
  } else {
    existing = await query(
      `SELECT id FROM conversations
       WHERE property_id IS NULL AND participant_one_id = ? AND participant_two_id = ? LIMIT 1`,
      [p1, p2]
    );
  }

  let conversationId;
  if (existing.length) {
    conversationId = existing[0].id;
  } else {
    const ins = await query(
      `INSERT INTO conversations (property_id, participant_one_id, participant_two_id, last_message_at)
       VALUES (?, ?, ?, NOW())`,
      [propId, p1, p2]
    );
    conversationId = ins.insertId;
  }

  res.status(201).json({ success: true, conversation_id: conversationId });
});

export const getConversationMessages = asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id);
  const convRows = await query('SELECT * FROM conversations WHERE id = ? LIMIT 1', [conversationId]);
  if (!convRows.length) throw new AppError('Conversation not found.', 404);

  const conv = convRows[0];
  if (conv.participant_one_id !== req.user.id && conv.participant_two_id !== req.user.id) {
    throw new AppError('Unauthorized to view this conversation.', 403);
  }

  await query(
    'UPDATE messages SET is_read = 1, read_at = NOW() WHERE conversation_id = ? AND sender_id <> ? AND is_read = 0',
    [conversationId, req.user.id]
  );

  const messages = await query(
    `SELECT m.*, u.full_name AS sender_name, u.avatar_url AS sender_avatar
     FROM messages m
     JOIN users u ON u.id = m.sender_id
     WHERE m.conversation_id = ?
     ORDER BY m.created_at ASC
     LIMIT 200`,
    [conversationId]
  );

  res.json({ success: true, messages });
});

export const sendMessage = asyncHandler(async (req, res) => {
  const conversationId = Number(req.params.id);
  const { content } = req.validatedBody;

  const convRows = await query('SELECT * FROM conversations WHERE id = ? LIMIT 1', [conversationId]);
  if (!convRows.length) throw new AppError('Conversation not found.', 404);
  const conv = convRows[0];

  if (conv.participant_one_id !== req.user.id && conv.participant_two_id !== req.user.id) {
    throw new AppError('Unauthorized to post in this conversation.', 403);
  }

  const result = await query(
    'INSERT INTO messages (conversation_id, sender_id, content) VALUES (?, ?, ?)',
    [conversationId, req.user.id, content]
  );
  await query('UPDATE conversations SET last_message_at = NOW() WHERE id = ?', [conversationId]);

  const [created] = await query(
    `SELECT m.*, u.full_name AS sender_name, u.avatar_url AS sender_avatar
     FROM messages m
     JOIN users u ON u.id = m.sender_id
     WHERE m.id = ?`,
    [result.insertId]
  );

  const recipientId =
    conv.participant_one_id === req.user.id ? conv.participant_two_id : conv.participant_one_id;

  const io = getSocketIO();
  if (io) {
    io.to(`conversation:${conversationId}`).emit('message:new', created);
    io.to(`user:${recipientId}`).emit('conversation:updated', {
      conversation_id: conversationId,
      last_message: content,
      sender_id: req.user.id,
    });
  }

  await createNotification({
    userId: recipientId,
    type: 'new_message',
    title: `Message from ${req.user.full_name}`,
    message: content.slice(0, 120),
    linkUrl: `/messages?conversation=${conversationId}`,
  });

  res.status(201).json({ success: true, message: created });
});

export const listNotifications = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`,
    [req.user.id]
  );
  const unreadCount = rows.filter((n) => !n.is_read).length;
  res.json({ success: true, notifications: rows, unreadCount });
});

export const markNotificationRead = asyncHandler(async (req, res) => {
  const notifId = Number(req.params.id);
  await query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [
    notifId,
    req.user.id,
  ]);
  res.json({ success: true });
});

export const markAllNotificationsRead = asyncHandler(async (req, res) => {
  await query('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [
    req.user.id,
  ]);
  res.json({ success: true, message: 'All notifications marked as read.' });
});
