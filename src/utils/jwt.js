import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export function signAccessToken(payload) {
  return jwt.sign(payload, env.jwt.accessSecret, {
    expiresIn: env.jwt.accessExpiresIn,
  });
}

export function verifyAccessToken(token) {
  return jwt.verify(token, env.jwt.accessSecret);
}

export function generateRefreshToken() {
  return crypto.randomBytes(48).toString('hex');
}

export function hashRefreshToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export const REFRESH_COOKIE_NAME = 'aashray_refresh_token';

export function getRefreshCookieOptions() {
  const useCrossSiteCookie =
    env.isProd || env.allowedOrigins.some((origin) => origin.startsWith('https://'));
  return {
    httpOnly: true,
    secure: useCrossSiteCookie,
    sameSite: useCrossSiteCookie ? 'none' : 'lax',
    path: '/api',
    maxAge: env.jwt.refreshExpiresDays * 24 * 60 * 60 * 1000,
  };
}

export function setRefreshCookie(res, rawToken) {
  res.cookie(REFRESH_COOKIE_NAME, rawToken, getRefreshCookieOptions());
}

export function clearRefreshCookie(res) {
  const { maxAge: _maxAge, ...clearOpts } = getRefreshCookieOptions();
  res.clearCookie(REFRESH_COOKIE_NAME, clearOpts);
}
