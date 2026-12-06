import bcrypt from 'bcrypt';
import { z } from 'zod';
import { query, withTransaction } from '../db/pool.js';
import { env } from '../config/env.js';
import { normalizeAndValidateCity } from '../config/locations.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import {
  clearRefreshCookie,
  generateRefreshToken,
  hashRefreshToken,
  REFRESH_COOKIE_NAME,
  setRefreshCookie,
  signAccessToken,
} from '../utils/jwt.js';
import { issueOtp, verifyOtp } from '../utils/otp.js';
import { logAudit } from '../utils/audit.js';
import { createNotification } from '../utils/notify.js';
import { sendSuccess } from '../utils/response.js';
import { storageService } from '../services/storage.service.js';

export const registerSchema = z
  .object({
    full_name: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
    email: z.string().trim().email('Valid email address is required').max(160),
    phone: z
      .string()
      .trim()
      .regex(/^[+]?[0-9\s-]{10,16}$/, 'Please enter a valid 10-digit mobile number'),
    password: z.string().min(8, 'Password must be at least 8 characters').max(100),
    confirm_password: z.string().min(8, 'Please confirm your password'),
    role: z.enum(['tenant', 'owner'], {
      errorMap: () => ({ message: 'Account type must be Tenant or Owner.' }),
    }),
    city: z.string().trim().max(80).optional().or(z.literal('')),
    locality: z.string().trim().max(120).optional().or(z.literal('')),
    owner_type: z.enum(['Owner', 'Authorised Representative', 'Broker']).optional(),
    address_line: z.string().trim().max(255).optional().or(z.literal('')),
    pincode: z.string().trim().max(15).optional().or(z.literal('')),
    bio: z.string().trim().max(1000).optional().or(z.literal('')),
    authority_confirmed: z.boolean().optional(),
    terms_accepted: z.literal(true, {
      errorMap: () => ({ message: 'You must accept the Terms of Service and Privacy Policy.' }),
    }),
  })
  .refine((data) => data.password === data.confirm_password, {
    message: 'Passwords do not match.',
    path: ['confirm_password'],
  })
  .superRefine((data, ctx) => {
    if (data.role === 'owner') {
      if (!data.city || !data.city.trim()) {
        ctx.addIssue({ code: 'custom', path: ['city'], message: 'Operating city (Noida or Ghaziabad) is required for Owners.' });
      }
      if (!data.owner_type) {
        ctx.addIssue({ code: 'custom', path: ['owner_type'], message: 'Please select your listing capacity.' });
      }
      if (!data.address_line || data.address_line.trim().length < 5) {
        ctx.addIssue({ code: 'custom', path: ['address_line'], message: 'Residential or office address is required for Owners.' });
      }
      if (!data.pincode || !/^[0-9]{6}$/.test(data.pincode.trim())) {
        ctx.addIssue({ code: 'custom', path: ['pincode'], message: 'Valid 6-digit pincode is required for Owners.' });
      }
      if (data.authority_confirmed !== true) {
        ctx.addIssue({
          code: 'custom',
          path: ['authority_confirmed'],
          message: 'Owners must confirm authority to list residential properties.',
        });
      }
    }
  });

export const ownerOnboardingSchema = z.object({
  current_password: z.string().min(1, 'Current password is required to authorize owner onboarding'),
  full_name: z.string().trim().min(2, 'Full name is required').max(120),
  phone: z
    .string()
    .trim()
    .regex(/^[+]?[0-9\s-]{10,16}$/, 'Please enter a valid 10-digit mobile number'),
  city: z.string().trim().min(2, 'Operating city is required').max(80),
  locality: z.string().trim().min(2, 'Locality or sector is required').max(120),
  owner_type: z.enum(['Owner', 'Authorised Representative', 'Broker'], {
    errorMap: () => ({ message: 'Please select Owner, Authorised Representative, or Broker.' }),
  }),
  address_line: z.string().trim().min(5, 'Full address is required').max(255),
  pincode: z.string().trim().regex(/^[0-9]{6}$/, 'Valid 6-digit pincode is required'),
  bio: z.string().trim().max(1000).optional().or(z.literal('')),
  authority_confirmed: z.literal(true, {
    errorMap: () => ({ message: 'You must confirm authority to list residential properties.' }),
  }),
  terms_accepted: z.literal(true, {
    errorMap: () => ({ message: 'You must agree to Aashray Owner & Freshness terms.' }),
  }),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

export const resetPasswordSchema = z.object({
  email: z.string().trim().email(),
  code: z.string().trim().length(6, 'Verification code must be 6 digits'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(100),
});

export const updateProfileSchema = z.object({
  full_name: z.string().trim().min(2).max(120),
  phone: z
    .string()
    .trim()
    .regex(/^[+]?[0-9\s-]{10,16}$/, 'Valid mobile number is required')
    .optional()
    .or(z.literal(''))
    .nullable(),
  city: z.string().trim().max(80).optional().or(z.literal('')).nullable(),
  preferred_locality: z.string().trim().max(120).optional().or(z.literal('')).nullable(),
  bio: z.string().trim().max(1000).optional().or(z.literal('')).nullable(),
  preferred_budget_min: z.coerce.number().min(0).max(10000000).optional().nullable(),
  preferred_budget_max: z.coerce.number().min(0).max(10000000).optional().nullable(),
  preferred_bhk: z.string().trim().max(30).optional().or(z.literal('')).nullable(),
});

export const privacySchema = z.object({
  privacy_show_phone: z.boolean(),
  privacy_show_email: z.boolean(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(100),
});

function sanitizeUser(row, profile = null, ownerProfile = null) {
  if (!row) return null;
  return {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    avatar_url: row.avatar_url || profile?.profile_image || null,
    bio: profile?.bio ?? row.bio ?? '',
    city: profile?.preferred_city ?? row.city ?? '',
    preferred_locality: profile?.preferred_locality || '',
    preferred_budget_min: profile?.preferred_budget_min ? Number(profile.preferred_budget_min) : null,
    preferred_budget_max: profile?.preferred_budget_max ? Number(profile.preferred_budget_max) : null,
    preferred_bhk: profile?.preferred_bhk || row.preferred_bhk || '',
    owner_profile: ownerProfile
      ? {
          owner_type: ownerProfile.owner_type,
          city: ownerProfile.city,
          locality: ownerProfile.locality,
          address_line: ownerProfile.address_line,
          pincode: ownerProfile.pincode,
        }
      : null,
    is_email_verified: Boolean(row.is_email_verified || row.email_verified_at),
    is_phone_verified: Boolean(row.is_phone_verified || row.phone_verified_at),
    email_verified_at: row.email_verified_at,
    phone_verified_at: row.phone_verified_at,
    account_status: row.account_status || (row.is_active ? 'active' : 'suspended'),
    privacy_show_phone: Boolean(row.privacy_show_phone),
    privacy_show_email: Boolean(row.privacy_show_email),
    created_at: row.created_at,
  };
}

async function getFullUserById(userId) {
  const rows = await query('SELECT * FROM users WHERE id = ? LIMIT 1', [userId]);
  if (!rows.length) return null;
  const profiles = await query('SELECT * FROM user_profiles WHERE user_id = ? LIMIT 1', [userId]);
  const ownerProfiles = await query('SELECT * FROM owner_profiles WHERE user_id = ? LIMIT 1', [userId]);
  return sanitizeUser(rows[0], profiles[0] || null, ownerProfiles[0] || null);
}

async function createAndAttachSession(res, req, user) {
  const accessToken = signAccessToken({ sub: user.id, role: user.role });
  const rawRefresh = generateRefreshToken();
  const tokenHash = hashRefreshToken(rawRefresh);
  const expiresAt = new Date(Date.now() + env.jwt.refreshExpiresDays * 24 * 60 * 60 * 1000);

  await query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, user_agent, ip_address)
     VALUES (?, ?, ?, ?, ?)`,
    [user.id, tokenHash, expiresAt, String(req.headers['user-agent'] || '').slice(0, 250), req.ip || null]
  );

  setRefreshCookie(res, rawRefresh);
  return accessToken;
}

export const register = asyncHandler(async (req, res) => {
  const {
    full_name,
    email,
    phone,
    password,
    role,
    city,
    locality,
    owner_type,
    address_line,
    pincode,
    bio,
  } = req.validatedBody;
  const normalizedEmail = email.toLowerCase();
  const normalizedPhone = phone.trim();

  let validatedCity = null;
  if (city && city.trim()) {
    const foundCity = await normalizeAndValidateCity(city);
    if (!foundCity) {
      throw new AppError('Aashray currently operates only in Noida and Ghaziabad.', 400);
    }
    validatedCity = foundCity.name;
  }

  const existingEmail = await query('SELECT id FROM users WHERE email = ? LIMIT 1', [normalizedEmail]);
  if (existingEmail.length) {
    throw new AppError('An account with this email already exists.', 409);
  }

  const existingPhone = await query('SELECT id FROM users WHERE phone = ? LIMIT 1', [normalizedPhone]);
  if (existingPhone.length) {
    throw new AppError('An account with this mobile number already exists.', 409);
  }

  const passwordHash = await bcrypt.hash(password, 12);

  const userId = await withTransaction(async (conn) => {
    const [resInsert] = await conn.execute(
      `INSERT INTO users
       (full_name, email, phone, password_hash, role, city, bio, is_email_verified, is_phone_verified, is_active, account_status, terms_accepted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 1, 'active', NOW())`,
      [full_name, normalizedEmail, normalizedPhone, passwordHash, role, validatedCity, bio || null]
    );
    const createdId = resInsert.insertId;

    await conn.execute(
      `INSERT INTO user_profiles (user_id, bio, preferred_city, preferred_locality) VALUES (?, ?, ?, ?)`,
      [createdId, bio || null, validatedCity, locality || null]
    );

    if (role === 'owner') {
      await conn.execute(
        `INSERT INTO owner_profiles
         (user_id, owner_type, city, locality, address_line, pincode, bio, authority_confirmed_at, terms_accepted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [
          createdId,
          owner_type,
          validatedCity,
          locality || null,
          address_line.trim(),
          pincode.trim(),
          bio || null,
        ]
      );
    }

    return createdId;
  });

  await createNotification({
    userId,
    type: 'welcome',
    title: 'Welcome to Aashray',
    message:
      role === 'owner'
        ? 'Your owner account is ready. You can now submit residential listings in Noida and Ghaziabad.'
        : 'Your tenant account is ready. Save homes, contact owners, and track your enquiries.',
    linkUrl: role === 'owner' ? '/list-property' : '/properties',
  });

  await logAudit({
    actorId: userId,
    action: 'USER_REGISTERED',
    entityType: 'user',
    entityId: userId,
    details: { role },
    ipAddress: req.ip,
  });

  const user = await getFullUserById(userId);
  const accessToken = await createAndAttachSession(res, req, user);

  return sendSuccess(res, {
    statusCode: 201,
    message: 'Account created successfully.',
    data: { accessToken, user },
  });
});

export const completeOwnerOnboarding = asyncHandler(async (req, res) => {
  if (req.user.role !== 'tenant') {
    throw new AppError('Owner onboarding is only applicable for Tenant accounts.', 400);
  }

  const data = req.validatedBody;
  const foundCity = await normalizeAndValidateCity(data.city);
  if (!foundCity) {
    throw new AppError('Operating city must be Noida or Ghaziabad.', 400);
  }

  const userRows = await query('SELECT password_hash FROM users WHERE id = ? LIMIT 1', [req.user.id]);
  if (!userRows.length) throw new AppError('User account not found.', 404);

  const validPassword = await bcrypt.compare(data.current_password, userRows[0].password_hash);
  if (!validPassword) {
    throw new AppError('Incorrect current password. Please verify your password to complete owner onboarding.', 401);
  }

  const normalizedPhone = data.phone.trim();
  const dupPhone = await query('SELECT id FROM users WHERE phone = ? AND id <> ? LIMIT 1', [
    normalizedPhone,
    req.user.id,
  ]);
  if (dupPhone.length) {
    throw new AppError('This mobile number is already registered with another account.', 409);
  }

  await withTransaction(async (conn) => {
    await conn.execute(
      `UPDATE users SET role = 'both', full_name = ?, phone = ?, city = ?, bio = COALESCE(?, bio) WHERE id = ?`,
      [data.full_name, normalizedPhone, foundCity.name, data.bio || null, req.user.id]
    );

    await conn.execute(
      `INSERT INTO user_profiles (user_id, bio, preferred_city, preferred_locality)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         bio = COALESCE(VALUES(bio), bio),
         preferred_city = VALUES(preferred_city),
         preferred_locality = VALUES(preferred_locality)`,
      [req.user.id, data.bio || null, foundCity.name, data.locality]
    );

    await conn.execute(
      `INSERT INTO owner_profiles
       (user_id, owner_type, city, locality, address_line, pincode, bio, authority_confirmed_at, terms_accepted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
       ON DUPLICATE KEY UPDATE
         owner_type = VALUES(owner_type),
         city = VALUES(city),
         locality = VALUES(locality),
         address_line = VALUES(address_line),
         pincode = VALUES(pincode),
         bio = VALUES(bio),
         authority_confirmed_at = NOW(),
         terms_accepted_at = NOW()`,
      [
        req.user.id,
        data.owner_type,
        foundCity.name,
        data.locality,
        data.address_line,
        data.pincode,
        data.bio || null,
      ]
    );
  });

  await createNotification({
    userId: req.user.id,
    type: 'owner_onboarding_completed',
    title: 'Owner Onboarding Completed',
    message: 'Your owner profile is active. You can now submit property listings in Noida and Ghaziabad for review.',
    linkUrl: '/list-property',
  });

  await logAudit({
    actorId: req.user.id,
    action: 'OWNER_ONBOARDING_COMPLETED',
    entityType: 'user',
    entityId: req.user.id,
    details: { city: foundCity.name, owner_type: data.owner_type },
    ipAddress: req.ip,
  });

  const updatedUser = await getFullUserById(req.user.id);
  const accessToken = signAccessToken({ sub: updatedUser.id, role: updatedUser.role });

  return sendSuccess(res, {
    statusCode: 200,
    message: 'Owner onboarding completed! You can now submit property listings for moderation.',
    data: { accessToken, user: updatedUser },
  });
});

export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.validatedBody;
  const normalizedEmail = email.toLowerCase();

  const rows = await query('SELECT * FROM users WHERE email = ? LIMIT 1', [normalizedEmail]);
  if (!rows.length) {
    throw new AppError('Invalid email or password.', 401);
  }

  const userRow = rows[0];
  const validPassword = await bcrypt.compare(password, userRow.password_hash);
  if (!validPassword) {
    throw new AppError('Invalid email or password.', 401);
  }

  if (!userRow.is_active || userRow.account_status !== 'active') {
    throw new AppError('Your account has been suspended. Please contact support.', 403);
  }

  const user = await getFullUserById(userRow.id);
  const accessToken = await createAndAttachSession(res, req, user);

  await logAudit({
    actorId: user.id,
    action: 'USER_LOGIN',
    entityType: 'user',
    entityId: user.id,
    ipAddress: req.ip,
  });

  return sendSuccess(res, {
    message: 'Signed in successfully.',
    data: { accessToken, user },
  });
});

export const refreshSession = asyncHandler(async (req, res) => {
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  if (!rawToken) {
    throw new AppError('No active session.', 401);
  }

  const tokenHash = hashRefreshToken(rawToken);
  const rows = await query(
    `SELECT rt.*, u.is_active, u.account_status
     FROM refresh_tokens rt
     JOIN users u ON u.id = rt.user_id
     WHERE rt.token_hash = ? AND rt.revoked_at IS NULL AND rt.expires_at > NOW()
     LIMIT 1`,
    [tokenHash]
  );

  if (!rows.length) {
    clearRefreshCookie(res);
    throw new AppError('Session expired. Please sign in again.', 401);
  }

  const record = rows[0];
  if (!record.is_active || record.account_status !== 'active') {
    clearRefreshCookie(res);
    throw new AppError('Account is not active.', 403);
  }

  await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = ?', [record.id]);
  const user = await getFullUserById(record.user_id);
  const accessToken = await createAndAttachSession(res, req, user);

  return sendSuccess(res, {
    message: 'Session refreshed.',
    data: { accessToken, user },
  });
});

export const logout = asyncHandler(async (req, res) => {
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
  if (rawToken) {
    const tokenHash = hashRefreshToken(rawToken);
    await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = ?', [tokenHash]);
  }
  clearRefreshCookie(res);

  if (req.user) {
    await logAudit({
      actorId: req.user.id,
      action: 'USER_LOGOUT',
      entityType: 'user',
      entityId: req.user.id,
      ipAddress: req.ip,
    });
  }

  return sendSuccess(res, { message: 'Logged out successfully.' });
});

export const forgotPassword = asyncHandler(async (req, res) => {
  if (!env.smtp.isConfigured) {
    throw new AppError(
      'Automated password reset is unavailable because no email/SMS provider is configured. Please contact Aashray support for account recovery.',
      503
    );
  }

  const parsed = z.object({ email: z.string().trim().email() }).safeParse(req.body);
  if (!parsed.success) throw new AppError('Please provide a valid email address.', 400);

  const normalizedEmail = parsed.data.email.toLowerCase();
  const rows = await query('SELECT id FROM users WHERE email = ? LIMIT 1', [normalizedEmail]);
  if (rows.length) {
    await issueOtp({
      userId: rows[0].id,
      identifier: normalizedEmail,
      purpose: 'reset_password',
    });
  }

  return sendSuccess(res, {
    message: 'If an account exists for that email, a password reset code has been sent.',
  });
});

export const resetPassword = asyncHandler(async (req, res) => {
  if (!env.smtp.isConfigured) {
    throw new AppError(
      'Automated password reset is unavailable because no email/SMS provider is configured.',
      503
    );
  }

  const { email, code, newPassword } = req.validatedBody;
  const normalizedEmail = email.toLowerCase();

  const check = await verifyOtp({
    identifier: normalizedEmail,
    purpose: 'reset_password',
    code,
  });
  if (!check.valid) throw new AppError(check.reason, 400);

  const rows = await query('SELECT id FROM users WHERE email = ? LIMIT 1', [normalizedEmail]);
  if (!rows.length) throw new AppError('Account not found.', 404);

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await query('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, rows[0].id]);
  await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL', [
    rows[0].id,
  ]);

  await logAudit({
    actorId: rows[0].id,
    action: 'PASSWORD_RESET',
    entityType: 'user',
    entityId: rows[0].id,
    ipAddress: req.ip,
  });

  return sendSuccess(res, { message: 'Password reset successfully. Please sign in.' });
});

export const getMe = asyncHandler(async (req, res) => {
  const user = await getFullUserById(req.user.id);
  return sendSuccess(res, {
    message: 'User profile fetched.',
    data: { user },
  });
});

export const updateProfile = asyncHandler(async (req, res) => {
  const {
    full_name,
    phone,
    city,
    preferred_locality,
    bio,
    preferred_budget_min,
    preferred_budget_max,
    preferred_bhk,
  } = req.validatedBody;

  let validatedCity = null;
  if (city && city.trim()) {
    const foundCity = await normalizeAndValidateCity(city);
    if (!foundCity) {
      throw new AppError('Selected city must be Noida or Ghaziabad.', 400);
    }
    validatedCity = foundCity.name;
  }

  const cleanPhone = phone ? phone.trim() : null;
  if (cleanPhone) {
    const dup = await query('SELECT id FROM users WHERE phone = ? AND id <> ? LIMIT 1', [
      cleanPhone,
      req.user.id,
    ]);
    if (dup.length) throw new AppError('Mobile number is already linked to another account.', 409);
  }

  await withTransaction(async (conn) => {
    await conn.execute(
      `UPDATE users
       SET full_name = ?, phone = ?, city = ?, bio = ?, preferred_bhk = ?
       WHERE id = ?`,
      [full_name, cleanPhone, validatedCity, bio || null, preferred_bhk || null, req.user.id]
    );

    await conn.execute(
      `INSERT INTO user_profiles
       (user_id, bio, preferred_city, preferred_locality, preferred_budget_min, preferred_budget_max, preferred_bhk)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         bio = VALUES(bio),
         preferred_city = VALUES(preferred_city),
         preferred_locality = VALUES(preferred_locality),
         preferred_budget_min = VALUES(preferred_budget_min),
         preferred_budget_max = VALUES(preferred_budget_max),
         preferred_bhk = VALUES(preferred_bhk)`,
      [
        req.user.id,
        bio || null,
        validatedCity,
        preferred_locality || null,
        preferred_budget_min ?? null,
        preferred_budget_max ?? null,
        preferred_bhk || null,
      ]
    );
  });

  const user = await getFullUserById(req.user.id);
  return sendSuccess(res, {
    message: 'Profile updated successfully.',
    data: { user },
  });
});

export const updatePrivacySettings = asyncHandler(async (req, res) => {
  const { privacy_show_phone, privacy_show_email } = req.validatedBody;
  await query(
    `UPDATE users SET privacy_show_phone = ?, privacy_show_email = ? WHERE id = ?`,
    [privacy_show_phone ? 1 : 0, privacy_show_email ? 1 : 0, req.user.id]
  );
  const user = await getFullUserById(req.user.id);
  return sendSuccess(res, {
    message: 'Privacy settings updated.',
    data: { user },
  });
});

export const uploadAvatarHandler = asyncHandler(async (req, res) => {
  if (!req.file) throw new AppError('Please select an image file.', 400);

  let validated;
  try {
    validated = await storageService.validateAndFinalizeUploadedImages([req.file], 'avatars');
  } catch (err) {
    throw new AppError(err.message, 400);
  }

  const avatarUrl = validated[0].url;
  await query('UPDATE users SET avatar_url = ? WHERE id = ?', [avatarUrl, req.user.id]);
  await query(
    `INSERT INTO user_profiles (user_id, profile_image) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE profile_image = VALUES(profile_image)`,
    [req.user.id, avatarUrl]
  );

  const user = await getFullUserById(req.user.id);
  return sendSuccess(res, {
    message: 'Profile image updated.',
    data: { avatar_url: avatarUrl, user },
  });
});

export const changePasswordHandler = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.validatedBody;
  const rows = await query('SELECT password_hash FROM users WHERE id = ? LIMIT 1', [req.user.id]);
  if (!rows.length) throw new AppError('User not found.', 404);

  const matches = await bcrypt.compare(currentPassword, rows[0].password_hash);
  if (!matches) throw new AppError('Current password is incorrect.', 400);

  const newHash = await bcrypt.hash(newPassword, 12);
  await query('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, req.user.id]);
  await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL', [
    req.user.id,
  ]);

  return sendSuccess(res, { message: 'Password updated successfully.' });
});
