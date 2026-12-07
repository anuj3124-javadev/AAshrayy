import dotenv from 'dotenv';

dotenv.config();

const REQUIRED_IN_ALL = ['DB_HOST', 'DB_USER', 'DB_NAME'];

export function validateEnv() {
  const missing = REQUIRED_IN_ALL.filter((key) => !process.env[key]);

  if (!process.env.JWT_ACCESS_SECRET && !process.env.JWT_SECRET) {
    missing.push('JWT_ACCESS_SECRET');
  }
  if (!process.env.JWT_REFRESH_SECRET && !process.env.JWT_SECRET) {
    missing.push('JWT_REFRESH_SECRET');
  }

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  if (process.env.NODE_ENV === 'production') {
    const accessSecret = process.env.JWT_ACCESS_SECRET || '';
    const refreshSecret = process.env.JWT_REFRESH_SECRET || '';
    if (accessSecret.length < 32 || refreshSecret.length < 32) {
      throw new Error('JWT secrets must be at least 32 characters in production.');
    }
    if (accessSecret === refreshSecret) {
      throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct in production.');
    }
  }
}

function parseAllowedOrigins(rawValue) {
  return String(rawValue || '')
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const configuredOrigins = parseAllowedOrigins(process.env.CLIENT_URL || 'http://localhost:5173');
const extraOrigins = parseAllowedOrigins(process.env.CORS_ORIGINS || '');
const allowedOrigins = Array.from(new Set([...configuredOrigins, ...extraOrigins]));

export const env = {
  port: Number(process.env.PORT || 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  clientUrl: configuredOrigins[0] || 'http://localhost:5173',
  allowedOrigins: allowedOrigins.length > 0 ? allowedOrigins : ['http://localhost:5173'],
  uploadDir: process.env.UPLOAD_DIR || 'uploads',
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD ?? '',
    name: process.env.DB_NAME || 'aashray_db',
    ssl: String(process.env.DB_SSL || '').toLowerCase() === 'true',
  },
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET,
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    refreshExpiresDays: Number(process.env.JWT_REFRESH_EXPIRES_DAYS || 7),
  },
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 587),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'noreply@aashray.local',
    isConfigured: Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS),
  },
  freshness: {
    reminderDays: Number(process.env.FRESHNESS_REMINDER_DAYS || 21),
    staleDays: Number(process.env.STALE_THRESHOLD_DAYS || 45),
  },
};
