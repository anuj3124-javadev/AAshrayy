import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import nodemailer from 'nodemailer';
import { query } from '../db/pool.js';

export function generateOtpCode() {
  return String(crypto.randomInt(100000, 999999));
}

export async function issueOtp({ userId = null, identifier, purpose }) {
  const code = generateOtpCode();
  const otpHash = await bcrypt.hash(code, 8);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  // Invalidate previous unconsumed OTPs for same identifier & purpose
  await query(
    `UPDATE otp_verifications
     SET consumed_at = NOW()
     WHERE identifier = ? AND purpose = ? AND consumed_at IS NULL`,
    [identifier, purpose]
  );

  await query(
    `INSERT INTO otp_verifications (user_id, identifier, purpose, otp_hash, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, identifier, purpose, otpHash, expiresAt]
  );

  await deliverOtpEmailOrLog({ identifier, code, purpose });
  return { code, expiresAt };
}

export async function verifyOtp({ identifier, purpose, code }) {
  const rows = await query(
    `SELECT * FROM otp_verifications
     WHERE identifier = ? AND purpose = ? AND consumed_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [identifier, purpose]
  );

  if (!rows.length) {
    return { valid: false, reason: 'No active OTP found. Please request a new code.' };
  }

  const record = rows[0];
  if (new Date(record.expires_at) < new Date()) {
    return { valid: false, reason: 'OTP has expired. Please request a new code.' };
  }
  if (record.attempts >= 5) {
    return { valid: false, reason: 'Too many invalid attempts. Please request a new OTP.' };
  }

  const matches = await bcrypt.compare(String(code), record.otp_hash);
  if (!matches) {
    await query('UPDATE otp_verifications SET attempts = attempts + 1 WHERE id = ?', [record.id]);
    return { valid: false, reason: 'Invalid OTP code.' };
  }

  await query('UPDATE otp_verifications SET consumed_at = NOW() WHERE id = ?', [record.id]);
  return { valid: true, record };
}

async function deliverOtpEmailOrLog({ identifier, code, purpose }) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  if (SMTP_HOST && SMTP_USER && SMTP_PASS && identifier.includes('@')) {
    try {
      const transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: Number(SMTP_PORT || 587),
        secure: Number(SMTP_PORT) === 465,
        auth: { user: SMTP_USER, pass: SMTP_PASS },
      });
      await transporter.sendMail({
        from: SMTP_FROM || 'noreply@aashray.local',
        to: identifier,
        subject: `Aashray Verification Code (${purpose})`,
        text: `Your Aashray verification code is ${code}. It is valid for 10 minutes.`,
      });
      return;
    } catch (err) {
      console.warn('[otp] SMTP send failed, falling back to log:', err.message);
    }
  }
  if (process.env.NODE_ENV !== 'test') {
    console.log(`[OTP] purpose=${purpose} identifier=${identifier} code=${code}`);
  }
}
