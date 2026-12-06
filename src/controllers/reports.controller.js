import { z } from 'zod';
import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { logAudit } from '../utils/audit.js';
import { sendSuccess } from '../utils/response.js';

export const REPORT_REASONS = [
  'Fake listing',
  'Incorrect rent',
  'Misleading property photographs',
  'Impersonation',
  'Suspicious payment requests',
  'Incorrect availability',
  'Inappropriate content',
  'Harassment or misuse',
];

export const createReportSchema = z.object({
  property_id: z.coerce.number().int().positive(),
  reason: z.string().trim().min(3, 'Reason is required').max(120),
  description: z.string().trim().min(10, 'Please describe the issue in at least 10 characters').max(2000),
});

export const contactSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().max(20).optional().nullable(),
  subject: z.string().trim().min(3).max(180),
  message: z.string().trim().min(10).max(3000),
});

export const submitPropertyReport = asyncHandler(async (req, res) => {
  const { property_id, reason, description } = req.validatedBody;
  const props = await query('SELECT id FROM properties WHERE id = ? LIMIT 1', [property_id]);
  if (!props.length) throw new AppError('Property not found.', 404);

  const result = await query(
    `INSERT INTO property_reports (property_id, reporter_id, reason, description, status)
     VALUES (?, ?, ?, ?, 'Open')`,
    [property_id, req.user.id, reason, description]
  );

  await logAudit({
    actorId: req.user.id,
    action: 'PROPERTY_REPORTED',
    entityType: 'property_reports',
    entityId: result.insertId,
    details: { property_id, reason },
    ipAddress: req.ip,
  });

  return sendSuccess(res, {
    statusCode: 201,
    message: 'Thank you. Your report has been logged for Trust & Safety review.',
    data: { id: result.insertId },
  });
});

export const submitContactMessage = asyncHandler(async (req, res) => {
  const { name, email, phone, subject, message } = req.validatedBody;
  await query(
    'INSERT INTO contact_messages (name, email, phone, subject, message) VALUES (?, ?, ?, ?, ?)',
    [name, email, phone || null, subject, message]
  );
  return sendSuccess(res, {
    statusCode: 201,
    message: 'Thank you for reaching out. Our Noida & Ghaziabad support team will respond shortly.',
  });
});

export const listMyNotifications = asyncHandler(async (req, res) => {
  const notifications = await query(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30',
    [req.user.id]
  );
  const unreadCount = notifications.filter((n) => !n.is_read).length;
  return sendSuccess(res, {
    message: 'Notifications fetched.',
    data: { notifications, unreadCount },
  });
});

export const markNotificationRead = asyncHandler(async (req, res) => {
  await query('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
  return sendSuccess(res, { message: 'Notification marked as read.' });
});

export const markAllNotificationsRead = asyncHandler(async (req, res) => {
  await query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user.id]);
  return sendSuccess(res, { message: 'All notifications marked as read.' });
});
