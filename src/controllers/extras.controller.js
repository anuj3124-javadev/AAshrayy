import { z } from 'zod';
import { query } from '../db/pool.js';
import { AppError, asyncHandler } from '../utils/errors.js';
import { logAudit } from '../utils/audit.js';
import { createNotification } from '../utils/notify.js';

export const verificationSchema = z.object({
  request_type: z.enum(['user_kyc', 'property_ownership']),
  property_id: z.coerce.number().int().positive().optional().nullable(),
  document_type: z.string().trim().min(2).max(80),
  document_number_masked: z.string().trim().max(60).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const reportSchema = z.object({
  target_type: z.enum(['property', 'user', 'platform', 'other']),
  target_property_id: z.coerce.number().int().positive().optional().nullable(),
  target_user_id: z.coerce.number().int().positive().optional().nullable(),
  category: z.string().trim().min(2).max(80),
  subject: z.string().trim().min(4).max(180),
  description: z.string().trim().min(10).max(3000),
});

export const agreementSchema = z.object({
  property_id: z.coerce.number().int().positive(),
  tenant_id: z.coerce.number().int().positive().optional().nullable(),
  tenant_name: z.string().trim().min(2).max(120),
  template_name: z.string().trim().min(3).max(120),
  monthly_rent: z.coerce.number().positive(),
  security_deposit: z.coerce.number().min(0),
  lease_start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  lease_months: z.coerce.number().int().min(1).max(60).default(11),
  notice_period_days: z.coerce.number().int().min(7).max(180).default(30),
  custom_clauses: z.string().trim().max(2000).optional().nullable(),
});

export const rentRecordSchema = z.object({
  property_id: z.coerce.number().int().positive(),
  tenant_id: z.coerce.number().int().positive().optional().nullable(),
  tenant_name: z.string().trim().min(2).max(120),
  billing_month: z.string().regex(/^\d{4}-\d{2}$/, 'Billing month must be YYYY-MM'),
  amount: z.coerce.number().positive(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')).nullable(),
  payment_method: z.string().trim().max(60).optional().nullable(),
  reference_no: z.string().trim().max(100).optional().nullable(),
  status: z.enum(['pending', 'paid', 'overdue']).default('pending'),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const contactSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().max(20).optional().nullable(),
  subject: z.string().trim().min(3).max(180),
  message: z.string().trim().min(10).max(3000),
});

export const submitVerification = asyncHandler(async (req, res) => {
  const parsed = verificationSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new AppError(parsed.error.errors[0]?.message || 'Invalid verification payload.', 400);
  }
  if (!req.file) {
    throw new AppError('Please upload a supporting verification document (JPG, PNG, or PDF).', 400);
  }

  const { request_type, property_id, document_type, document_number_masked, notes } = parsed.data;
  if (request_type === 'property_ownership') {
    if (!property_id) throw new AppError('Property selection is required for ownership verification.', 400);
    const props = await query('SELECT owner_id FROM properties WHERE id = ? LIMIT 1', [property_id]);
    if (!props.length || (props[0].owner_id !== req.user.id && req.user.role !== 'admin')) {
      throw new AppError('You can only verify properties that you own.', 403);
    }
  }

  const docUrl = `/uploads/verifications/${req.file.filename}`;
  const result = await query(
    `INSERT INTO verification_requests
     (user_id, property_id, request_type, document_type, document_number_masked, document_url, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      req.user.id,
      property_id || null,
      request_type,
      document_type,
      document_number_masked || null,
      docUrl,
      notes || null,
    ]
  );

  await logAudit({
    actorId: req.user.id,
    action: 'VERIFICATION_SUBMITTED',
    entityType: 'verification_request',
    entityId: result.insertId,
    details: { request_type, property_id },
    ipAddress: req.ip,
  });

  res.status(201).json({
    success: true,
    message: 'Verification request submitted for Trust & Safety review.',
    id: result.insertId,
  });
});

export const getMyVerifications = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT vr.id, vr.request_type, vr.property_id, vr.document_type, vr.document_number_masked,
            vr.status, vr.review_notes, vr.created_at, vr.reviewed_at, p.title AS property_title
     FROM verification_requests vr
     LEFT JOIN properties p ON p.id = vr.property_id
     WHERE vr.user_id = ?
     ORDER BY vr.created_at DESC`,
    [req.user.id]
  );
  res.json({ success: true, verifications: rows });
});

export const submitReport = asyncHandler(async (req, res) => {
  const data = req.validatedBody;
  const result = await query(
    `INSERT INTO complaints_reports
     (reporter_id, target_type, target_property_id, target_user_id, category, subject, description)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      req.user.id,
      data.target_type,
      data.target_property_id || null,
      data.target_user_id || null,
      data.category,
      data.subject,
      data.description,
    ]
  );

  await logAudit({
    actorId: req.user.id,
    action: 'REPORT_SUBMITTED',
    entityType: 'complaints_reports',
    entityId: result.insertId,
    ipAddress: req.ip,
  });

  res.status(201).json({
    success: true,
    message: 'Complaint/report logged. Our Trust & Safety team will investigate.',
    id: result.insertId,
  });
});

export const getMyReports = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT cr.*, p.title AS property_title
     FROM complaints_reports cr
     LEFT JOIN properties p ON p.id = cr.target_property_id
     WHERE cr.reporter_id = ?
     ORDER BY cr.created_at DESC`,
    [req.user.id]
  );
  res.json({ success: true, reports: rows });
});

function renderAgreementDocument({ property, ownerName, tenantName, payload }) {
  return [
    `RESIDENTIAL RENTAL AGREEMENT (${payload.template_name.toUpperCase()})`,
    `Generated via Aashray Verified Marketplace`,
    ``,
    `1. PARTIES`,
    `Licensor (Owner): ${ownerName}`,
    `Licensee (Tenant): ${tenantName}`,
    ``,
    `2. SCHEDULED PREMISES`,
    `${property.title}`,
    `${property.address_line}, ${property.locality}, ${property.city}, ${property.state} - ${property.pincode}`,
    ``,
    `3. TERM & RENT`,
    `- Lease Duration: ${payload.lease_months} months commencing on ${payload.lease_start_date}`,
    `- Monthly Rent: INR ${Number(payload.monthly_rent).toLocaleString('en-IN')} payable on or before the 5th of each month`,
    `- Refundable Security Deposit: INR ${Number(payload.security_deposit).toLocaleString('en-IN')}`,
    `- Notice Period: ${payload.notice_period_days} days written notice by either party`,
    ``,
    `4. STANDARD COVENANTS`,
    `- The premises shall be used strictly for residential purposes.`,
    `- Utility bills (electricity, water, internet) shall be borne by the Licensee as per actual meter/usage.`,
    `- No structural alterations shall be carried out without prior written consent of the Licensor.`,
    payload.custom_clauses ? `\n5. ADDITIONAL CLAUSES\n${payload.custom_clauses}` : '',
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

export const listAgreements = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT ra.*, p.title AS property_title, p.city, u.full_name AS owner_name
     FROM rental_agreements ra
     JOIN properties p ON p.id = ra.property_id
     JOIN users u ON u.id = ra.owner_id
     WHERE ra.owner_id = ? OR ra.tenant_id = ?
     ORDER BY ra.created_at DESC`,
    [req.user.id, req.user.id]
  );
  res.json({ success: true, agreements: rows });
});

export const createAgreement = asyncHandler(async (req, res) => {
  const data = req.validatedBody;
  const props = await query('SELECT * FROM properties WHERE id = ? LIMIT 1', [data.property_id]);
  if (!props.length) throw new AppError('Property not found.', 404);
  if (props[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Only the property owner can generate agreements for this property.', 403);
  }

  const renderedText = renderAgreementDocument({
    property: props[0],
    ownerName: req.user.full_name,
    tenantName: data.tenant_name,
    payload: data,
  });

  const result = await query(
    `INSERT INTO rental_agreements
     (property_id, owner_id, tenant_id, tenant_name, template_name, monthly_rent, security_deposit,
      lease_start_date, lease_months, notice_period_days, terms_json, rendered_text, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.property_id,
      req.user.id,
      data.tenant_id || null,
      data.tenant_name,
      data.template_name,
      data.monthly_rent,
      data.security_deposit,
      data.lease_start_date,
      data.lease_months,
      data.notice_period_days,
      JSON.stringify({ custom_clauses: data.custom_clauses || '' }),
      renderedText,
      data.tenant_id ? 'shared' : 'draft',
    ]
  );

  if (data.tenant_id) {
    await createNotification({
      userId: data.tenant_id,
      type: 'agreement_shared',
      title: 'Rental Agreement Shared',
      message: `${req.user.full_name} shared a rental agreement for "${props[0].title}".`,
      linkUrl: '/tenant/dashboard?tab=agreements',
    });
  }

  const [created] = await query('SELECT * FROM rental_agreements WHERE id = ?', [result.insertId]);
  res.status(201).json({ success: true, message: 'Rental agreement generated.', agreement: created });
});

export const updateAgreementStatus = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body;
  if (!['draft', 'shared', 'signed'].includes(status)) {
    throw new AppError('Invalid agreement status.', 400);
  }
  const rows = await query('SELECT * FROM rental_agreements WHERE id = ? LIMIT 1', [id]);
  if (!rows.length) throw new AppError('Agreement not found.', 404);
  if (rows[0].owner_id !== req.user.id && rows[0].tenant_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }
  await query('UPDATE rental_agreements SET status = ? WHERE id = ?', [status, id]);
  res.json({ success: true, message: `Agreement marked as ${status}.` });
});

export const listRentRecords = asyncHandler(async (req, res) => {
  const rows = await query(
    `SELECT rr.*, p.title AS property_title, p.city
     FROM rent_records rr
     JOIN properties p ON p.id = rr.property_id
     WHERE rr.owner_id = ? OR rr.tenant_id = ?
     ORDER BY rr.billing_month DESC, rr.due_date DESC`,
    [req.user.id, req.user.id]
  );
  res.json({ success: true, records: rows });
});

export const createRentRecord = asyncHandler(async (req, res) => {
  const data = req.validatedBody;
  const props = await query('SELECT owner_id FROM properties WHERE id = ? LIMIT 1', [data.property_id]);
  if (!props.length) throw new AppError('Property not found.', 404);
  if (props[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }

  const result = await query(
    `INSERT INTO rent_records
     (property_id, owner_id, tenant_id, tenant_name, billing_month, amount, due_date, paid_date,
      payment_method, reference_no, status, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.property_id,
      req.user.id,
      data.tenant_id || null,
      data.tenant_name,
      data.billing_month,
      data.amount,
      data.due_date,
      data.paid_date || null,
      data.payment_method || null,
      data.reference_no || null,
      data.status,
      data.notes || null,
    ]
  );

  const [created] = await query('SELECT * FROM rent_records WHERE id = ?', [result.insertId]);
  res.status(201).json({ success: true, message: 'Rent record added.', record: created });
});

export const updateRentRecordStatus = asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const { status, paid_date, payment_method, reference_no } = req.body;
  if (!['pending', 'paid', 'overdue'].includes(status)) {
    throw new AppError('Invalid rent status.', 400);
  }

  const rows = await query('SELECT * FROM rent_records WHERE id = ? LIMIT 1', [id]);
  if (!rows.length) throw new AppError('Rent record not found.', 404);
  if (rows[0].owner_id !== req.user.id && req.user.role !== 'admin') {
    throw new AppError('Unauthorized.', 403);
  }

  await query(
    `UPDATE rent_records
     SET status = ?, paid_date = COALESCE(?, paid_date),
         payment_method = COALESCE(?, payment_method),
         reference_no = COALESCE(?, reference_no)
     WHERE id = ?`,
    [status, paid_date || null, payment_method || null, reference_no || null, id]
  );

  res.json({ success: true, message: 'Rent record updated.' });
});

export const listSubscriptionPlans = asyncHandler(async (_req, res) => {
  const rows = await query('SELECT * FROM subscription_plans WHERE is_active = 1 ORDER BY price_monthly ASC');
  res.json({
    success: true,
    plans: rows.map((p) => ({
      ...p,
      features: typeof p.features_json === 'string' ? JSON.parse(p.features_json) : p.features_json || [],
    })),
  });
});

export const subscribeToPlan = asyncHandler(async (req, res) => {
  const { plan_id, billing_cycle = 'monthly' } = req.body;
  if (!['monthly', 'yearly'].includes(billing_cycle)) {
    throw new AppError('Invalid billing cycle.', 400);
  }
  const plans = await query('SELECT * FROM subscription_plans WHERE id = ? AND is_active = 1 LIMIT 1', [
    Number(plan_id),
  ]);
  if (!plans.length) throw new AppError('Subscription plan not found.', 404);
  const plan = plans[0];

  await query("UPDATE user_subscriptions SET status = 'cancelled' WHERE user_id = ? AND status = 'active'", [
    req.user.id,
  ]);

  const days = billing_cycle === 'yearly' ? 365 : 30;
  await query(
    `INSERT INTO user_subscriptions (user_id, plan_id, billing_cycle, status, expires_at)
     VALUES (?, ?, ?, 'active', DATE_ADD(NOW(), INTERVAL ? DAY))`,
    [req.user.id, plan.id, billing_cycle, days]
  );

  await logAudit({
    actorId: req.user.id,
    action: 'SUBSCRIPTION_ACTIVATED',
    entityType: 'subscription',
    entityId: plan.id,
    details: { plan_code: plan.code, billing_cycle },
    ipAddress: req.ip,
  });

  res.json({ success: true, message: `Subscribed to ${plan.name} (${billing_cycle}).` });
});

export const submitContactMessage = asyncHandler(async (req, res) => {
  const data = req.validatedBody;
  await query(
    'INSERT INTO contact_messages (name, email, phone, subject, message) VALUES (?, ?, ?, ?, ?)',
    [data.name, data.email, data.phone || null, data.subject, data.message]
  );
  res.status(201).json({
    success: true,
    message: 'Thank you for contacting Aashray. Our support team will respond shortly.',
  });
});

export const getPublicPlatformInfo = asyncHandler(async (_req, res) => {
  const rows = await query(
    "SELECT setting_key, setting_value FROM platform_settings WHERE setting_key IN ('site_name', 'support_email', 'support_phone')"
  );
  const settings = Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value]));
  res.json({ success: true, settings });
});
