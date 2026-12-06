import { verifyAccessToken } from '../utils/jwt.js';
import { query } from '../db/pool.js';
import { setSocketIO } from '../utils/notify.js';

export function initializeSocket(io) {
  setSocketIO(io);

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Authentication required'));
      const decoded = verifyAccessToken(token);
      const rows = await query(
        "SELECT id, full_name, role, is_active, account_status FROM users WHERE id = ? LIMIT 1",
        [decoded.sub]
      );
      if (!rows.length || !rows[0].is_active || rows[0].account_status !== 'active') {
        return next(new Error('Invalid user'));
      }
      socket.user = rows[0];
      return next();
    } catch {
      return next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.user.id}`);
  });
}
