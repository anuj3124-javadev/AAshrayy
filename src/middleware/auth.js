import { query } from '../db/pool.js';
import { verifyAccessToken } from '../utils/jwt.js';
import { AppError } from '../utils/errors.js';

export function userHasRole(userRole, allowedRoles) {
  if (allowedRoles.includes(userRole)) return true;
  if (userRole === 'both') {
    return allowedRoles.includes('tenant') || allowedRoles.includes('owner');
  }
  return false;
}

export async function authenticate(req, _res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      return next(new AppError('Authentication required.', 401));
    }

    const decoded = verifyAccessToken(token);
    const rows = await query(
      `SELECT id, full_name, email, phone, role, avatar_url, city,
              is_email_verified, is_phone_verified, is_identity_verified, is_active, account_status
       FROM users WHERE id = ? LIMIT 1`,
      [decoded.sub]
    );

    if (!rows.length) {
      return next(new AppError('User account not found.', 401));
    }
    if (!rows[0].is_active || rows[0].account_status !== 'active') {
      return next(new AppError('Your account has been suspended or deactivated.', 403));
    }

    req.user = rows[0];
    return next();
  } catch {
    return next(new AppError('Invalid or expired access token.', 401));
  }
}

export async function optionalAuth(req, _res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  if (!token) return next();

  try {
    const decoded = verifyAccessToken(token);
    const rows = await query(
      `SELECT id, full_name, email, phone, role, avatar_url, city,
              is_email_verified, is_phone_verified, is_identity_verified, is_active, account_status
       FROM users WHERE id = ? AND is_active = 1 AND account_status = 'active' LIMIT 1`,
      [decoded.sub]
    );
    if (rows.length) {
      req.user = rows[0];
    }
  } catch {
    // Guest fallback when optional token is invalid/expired
  }
  return next();
}

export function authorizeRoles(...roles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required.', 401));
    }
    if (!userHasRole(req.user.role, roles)) {
      return next(new AppError('You do not have permission to perform this action.', 403));
    }
    return next();
  };
}
