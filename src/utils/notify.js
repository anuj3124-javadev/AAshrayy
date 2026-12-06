import { query } from '../db/pool.js';

let ioInstance = null;

export function setSocketIO(io) {
  ioInstance = io;
}

export function getSocketIO() {
  return ioInstance;
}

export async function createNotification({ userId, type = 'general', title, message, linkUrl = null }) {
  try {
    const result = await query(
      `INSERT INTO notifications (user_id, type, title, message, link_url)
       VALUES (?, ?, ?, ?, ?)`,
      [userId, type, title, message, linkUrl]
    );
    const notif = {
      id: result.insertId,
      user_id: userId,
      type,
      title,
      message,
      link_url: linkUrl,
      is_read: 0,
      created_at: new Date().toISOString(),
    };
    if (ioInstance) {
      ioInstance.to(`user:${userId}`).emit('notification:new', notif);
    }
    return notif;
  } catch (err) {
    console.error('[notify] Failed to create notification:', err.message);
    return null;
  }
}
