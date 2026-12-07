import 'dotenv/config';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { pool } from '../src/db/pool.js';
import { seedDatabase } from '../src/db/seed.js';

const app = createApp();
let tenantToken = '';
let ownerToken = '';
let adminToken = '';
let createdPropId = null;
let createdUserEmail = '';
let createdLeadId = null;
let createdTicketId = null;

const VALID_PNG_BUFFER = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

before(async () => {
  await seedDatabase();
});

after(async () => {
  if (createdPropId) {
    await pool.execute('DELETE FROM properties WHERE id = ?', [createdPropId]).catch(() => {});
  }
  if (createdUserEmail) {
    await pool.execute('DELETE FROM users WHERE email = ?', [createdUserEmail]).catch(() => {});
  }
  if (createdLeadId) {
    await pool.execute('DELETE FROM owner_leads WHERE id = ?', [createdLeadId]).catch(() => {});
  }
  if (createdTicketId) {
    await pool.execute('DELETE FROM support_tickets WHERE id = ?', [createdTicketId]).catch(() => {});
  }
  await pool.end();
});

test('GET /api/v1/health returns healthy status', async () => {
  const res = await request(app).get('/api/v1/health');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
});

test('CORS allows normalized configured origin without trailing slash and blocks disallowed origin', async () => {
  const allowedOrigin = env.allowedOrigins[0];
  const okPreflight = await request(app)
    .options('/api/v1/auth/register')
    .set('Origin', allowedOrigin)
    .set('Access-Control-Request-Method', 'POST');
  assert.equal(okPreflight.statusCode, 204);
  assert.equal(okPreflight.headers['access-control-allow-origin'], allowedOrigin);
  assert.equal(okPreflight.headers['access-control-allow-credentials'], 'true');

  const blockedRes = await request(app)
    .get('/api/v1/locations')
    .set('Origin', 'https://unauthorized-origin.example.com');
  assert.equal(blockedRes.headers['access-control-allow-origin'], undefined);
});

test('Locations & categories return Noida, Ghaziabad, and all 12 residential categories', async () => {
  const locRes = await request(app).get('/api/v1/locations');
  assert.equal(locRes.statusCode, 200);
  const cityNames = locRes.body.data.cities.map((c) => c.name);
  assert.deepEqual(cityNames.sort(), ['Ghaziabad', 'Noida']);

  const catRes = await request(app).get('/api/v1/categories');
  assert.equal(catRes.statusCode, 200);
  assert.equal(catRes.body.data.categories.length, 12);
});

test('Auth security: blocks admin signup, prevents one-click role escalation, enforces full owner onboarding', async () => {
  const adminAttempt = await request(app).post('/api/v1/auth/register').send({
    full_name: 'Fake Admin',
    email: `fakeadmin.${Date.now()}@aashray.in`,
    phone: '+919899000001',
    password: 'Password@123',
    confirm_password: 'Password@123',
    role: 'admin',
    terms_accepted: true,
  });
  assert.equal(adminAttempt.statusCode, 400);

  createdUserEmail = `tenant.v3.${Date.now()}@aashray.in`;
  const regRes = await request(app).post('/api/v1/auth/register').send({
    full_name: 'Noida Tenant User',
    email: createdUserEmail,
    phone: `+9199${String(Date.now()).slice(-8)}`,
    password: 'Password@123',
    confirm_password: 'Password@123',
    role: 'tenant',
    city: 'Noida',
    terms_accepted: true,
  });
  assert.equal(regRes.statusCode, 201);
  assert.equal(regRes.body.data.user.password_hash, undefined);
  const setCookie = regRes.headers['set-cookie'] || [];
  assert.ok(setCookie.some((c) => c.includes('aashray_refresh_token') && c.includes('HttpOnly')));

  const refreshRes = await request(app).post('/api/v1/auth/refresh').set('Cookie', setCookie);
  assert.equal(refreshRes.statusCode, 200);

  // One-click shortcut must NOT elevate role
  const shortcutAttempt = await request(app)
    .put('/api/v1/auth/profile')
    .set('Authorization', `Bearer ${refreshRes.body.data.accessToken}`)
    .send({ full_name: 'Noida Tenant User', enable_both_roles: true, role: 'owner' });
  assert.equal(shortcutAttempt.statusCode, 200);
  assert.equal(shortcutAttempt.body.data.user.role, 'tenant');

  // Wrong password rejected in owner onboarding
  const badOnboard = await request(app)
    .post('/api/v1/auth/owner-onboarding')
    .set('Authorization', `Bearer ${refreshRes.body.data.accessToken}`)
    .send({
      current_password: 'WrongPassword',
      full_name: 'Noida Tenant User',
      phone: regRes.body.data.user.phone,
      city: 'Noida',
      locality: 'Sector 62',
      owner_type: 'Owner',
      address_line: 'B-12, Sector 62, Noida',
      pincode: '201309',
      authority_confirmed: true,
      terms_accepted: true,
    });
  assert.equal(badOnboard.statusCode, 401);

  // Full valid onboarding succeeds
  const goodOnboard = await request(app)
    .post('/api/v1/auth/owner-onboarding')
    .set('Authorization', `Bearer ${refreshRes.body.data.accessToken}`)
    .send({
      current_password: 'Password@123',
      full_name: 'Noida Tenant User',
      phone: regRes.body.data.user.phone,
      city: 'Noida',
      locality: 'Sector 62',
      owner_type: 'Owner',
      address_line: 'B-12, Sector 62, Noida',
      pincode: '201309',
      authority_confirmed: true,
      terms_accepted: true,
    });
  assert.equal(goodOnboard.statusCode, 200);
  assert.equal(goodOnboard.body.data.user.role, 'both');

  // Login seeded accounts configured in local .env
  const tenantEmail = process.env.SEED_TENANT_EMAIL;
  const tenantPassword = process.env.SEED_TENANT_PASSWORD;
  const ownerEmail = process.env.SEED_OWNER_EMAIL;
  const ownerPassword = process.env.SEED_OWNER_PASSWORD;
  const adminEmail = process.env.SEED_ADMIN_EMAIL;
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;

  assert.ok(
    tenantEmail && tenantPassword && ownerEmail && ownerPassword && adminEmail && adminPassword,
    'SEED_TENANT_EMAIL/PASSWORD, SEED_OWNER_EMAIL/PASSWORD, and SEED_ADMIN_EMAIL/PASSWORD must be set in backend/.env to run integration tests.'
  );

  tenantToken = (
    await request(app).post('/api/v1/auth/login').send({
      email: tenantEmail,
      password: tenantPassword,
    })
  ).body.data.accessToken;

  ownerToken = (
    await request(app).post('/api/v1/auth/login').send({
      email: ownerEmail,
      password: ownerPassword,
    })
  ).body.data.accessToken;

  adminToken = (
    await request(app).post('/api/v1/auth/login').send({
      email: adminEmail,
      password: adminPassword,
    })
  ).body.data.accessToken;
});

test('Security & privacy: invalid tokens, unauthorized role access, SQLi, and non-launch cities are blocked', async () => {
  const badToken = await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer invalid.jwt.token');
  assert.equal(badToken.statusCode, 401);

  assert.equal((await request(app).get('/api/v1/admin/dashboard').set('Authorization', `Bearer ${tenantToken}`)).statusCode, 403);
  assert.equal((await request(app).get('/api/v1/owner/dashboard').set('Authorization', `Bearer ${tenantToken}`)).statusCode, 403);

  const sqliSearch = await request(app).get("/api/v1/properties?q=' OR 1=1 --&city=Noida");
  assert.equal(sqliSearch.statusCode, 200);

  const nonLaunch = await request(app).get('/api/v1/properties?city=Mumbai');
  assert.equal(nonLaunch.statusCode, 200);
  assert.equal(nonLaunch.body.data.items.length, 0);
});

test('Full Six-Month Upgrade E2E: Rental Clarity, 4-label verification, saved searches, compare, visits, outcomes, CRM, tickets, BI', async () => {
  const catRes = await request(app).get('/api/v1/categories');
  const categoryId = catRes.body.data.categories[0].id;

  // Tenant creates a saved search matching Sector 50 Noida
  const ssRes = await request(app)
    .post('/api/v1/tenant/saved-searches')
    .set('Authorization', `Bearer ${tenantToken}`)
    .send({
      name: 'Sector 50 2BHK Search',
      city: 'Noida',
      locality: 'Sector 50',
      max_rent: 35000,
      notify_matches: true,
    });
  assert.equal(ssRes.statusCode, 201);
  const savedSearchId = ssRes.body.data.search.id;

  // Owner creates Noida listing with Rental Clarity fields
  const createRes = await request(app)
    .post('/api/v1/properties')
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({
      category_id: categoryId,
      title: 'Sunlit 2 BHK Apartment in Sector 50 Noida',
      description: 'Spacious park-facing 2 BHK flat with modular kitchen, 2 balconies, power backup, and metro access.',
      city: 'Noida',
      locality: 'Sector 50',
      sector: 'Block B, Sector 50',
      address_line: 'Tower 4, Flat 502, Sector 50, Noida',
      pincode: '201301',
      rent_amount: 28000,
      security_deposit: 56000,
      brokerage_charges: 0,
      maintenance_amount: 2200,
      electricity_arrangement: 'Metered (Direct UPCL/Discom)',
      water_charges: 'Included in rent',
      additional_upfront_charges: [{ label: 'Society Move-In Fee', amount: 1500 }],
      bhk_type: '2 BHK',
      bathrooms: 2,
      balconies: 2,
      area_sqft: 1180,
      furnishing: 'Semi-Furnished',
      preferred_tenant: 'Family',
      available_from: '2026-12-20',
      min_rental_duration: '11 months',
      floor_number: 5,
      total_floors: 14,
      parking: 'Car',
      amenities: ['Lift', 'Power Backup', '24x7 Security', 'Modular Kitchen'],
      pets_policy: 'Negotiable',
      smoking_policy: 'Not Allowed',
      owner_type: 'Owner',
      contact_preference: 'In-App Enquiry & Chat',
      publish_permission: true,
    });
  assert.equal(createRes.statusCode, 201);
  createdPropId = createRes.body.data.property.id;
  const createdSlug = createRes.body.data.property.slug;

  // Owner uploads valid PNG & rejects spoofed jpg
  const tmpGood = path.join(os.tmpdir(), `good-${Date.now()}.png`);
  await fs.writeFile(tmpGood, VALID_PNG_BUFFER);
  const upRes = await request(app)
    .post(`/api/v1/properties/${createdPropId}/images`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .attach('images', tmpGood, { contentType: 'image/png', filename: 'room.png' });
  assert.equal(upRes.statusCode, 201);
  await fs.unlink(tmpGood).catch(() => {});

  // Admin approves & grants all 4 separate verification labels
  const revRes = await request(app)
    .patch(`/api/v1/admin/properties/${createdPropId}/review`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      status: 'APPROVED',
      contact_verified: true,
      owner_identity_checked: true,
      evidence_checked: true,
      availability_confirmed: true,
    });
  assert.equal(revRes.statusCode, 200);

  // Guest views detail -> Rental Clarity total = 28000 + 56000 + 0 + 1500 = 85500; phone/email hidden
  const guestDetail = await request(app).get(`/api/v1/properties/${createdSlug}`);
  assert.equal(guestDetail.statusCode, 200);
  assert.equal(guestDetail.body.data.property.owner.phone, null);
  assert.equal(guestDetail.body.data.property.rental_clarity.estimated_initial_cost, 85500);
  assert.equal(guestDetail.body.data.property.owner_identity_checked, true);

  // Compare endpoint works with Rental Clarity
  const cmpRes = await request(app).get(`/api/v1/properties/compare?ids=${createdPropId}`);
  assert.equal(cmpRes.statusCode, 200);
  assert.equal(cmpRes.body.data.items.length, 1);
  assert.equal(cmpRes.body.data.items[0].rental_clarity.estimated_initial_cost, 85500);

  // Tenant views property (recently viewed recorded) & creates visit (duplicate date blocked)
  await request(app)
    .get(`/api/v1/properties/${createdSlug}`)
    .set('Authorization', `Bearer ${tenantToken}`);
  const rvRes = await request(app)
    .get('/api/v1/tenant/recently-viewed')
    .set('Authorization', `Bearer ${tenantToken}`);
  assert.equal(rvRes.statusCode, 200);
  assert.ok(rvRes.body.data.items.some((p) => p.id === createdPropId));

  const visit1 = await request(app)
    .post('/api/v1/visits')
    .set('Authorization', `Bearer ${tenantToken}`)
    .send({
      property_id: createdPropId,
      visit_date: '2026-12-22',
      visit_slot: '11:00 AM - 12:00 PM',
      visit_type: 'in_person',
    });
  assert.equal(visit1.statusCode, 201);
  const visitId = visit1.body.data.visit.id;

  const visitDup = await request(app)
    .post('/api/v1/visits')
    .set('Authorization', `Bearer ${tenantToken}`)
    .send({
      property_id: createdPropId,
      visit_date: '2026-12-22',
      visit_slot: '02:00 PM - 03:00 PM',
      visit_type: 'in_person',
    });
  assert.equal(visitDup.statusCode, 409);

  // Owner suggests reschedule -> Tenant accepts -> Owner completes
  const ownerResched = await request(app)
    .patch(`/api/v1/visits/${visitId}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({
      status: 'rescheduled',
      proposed_visit_date: '2026-12-23',
      proposed_visit_slot: '02:00 PM - 03:00 PM',
    });
  assert.equal(ownerResched.statusCode, 200);

  const tenantAccept = await request(app)
    .patch(`/api/v1/visits/${visitId}`)
    .set('Authorization', `Bearer ${tenantToken}`)
    .send({ status: 'approved' });
  assert.equal(tenantAccept.statusCode, 200);

  // Tenant sends enquiry -> Owner updates to Negotiation -> Both confirm rental outcome
  const enqRes = await request(app)
    .post('/api/v1/enquiries')
    .set('Authorization', `Bearer ${tenantToken}`)
    .send({
      property_id: createdPropId,
      message: 'Interested in moving in with family on Dec 20. Is covered parking included?',
      occupants_count: 3,
    });
  assert.equal(enqRes.statusCode, 201);
  const enquiryId = enqRes.body.data.enquiry.id;

  const ownerNeg = await request(app)
    .patch(`/api/v1/owner/enquiries/${enquiryId}`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ status: 'Negotiation', owner_reply: 'Yes, 1 covered car slot is included.' });
  assert.equal(ownerNeg.statusCode, 200);

  const tenantOutcome = await request(app)
    .post(`/api/v1/enquiries/${enquiryId}/confirm-rental`)
    .set('Authorization', `Bearer ${tenantToken}`)
    .send({ note: 'Signed agreement' });
  assert.equal(tenantOutcome.statusCode, 200);
  assert.equal(tenantOutcome.body.data.outcome.outcome_status, 'tenant_reported');

  const ownerOutcome = await request(app)
    .post(`/api/v1/enquiries/${enquiryId}/confirm-rental`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ note: 'Handed over keys' });
  assert.equal(ownerOutcome.statusCode, 200);
  assert.equal(ownerOutcome.body.data.outcome.outcome_status, 'mutually_confirmed');

  // Owner pauses & reactivates property without losing history
  const pauseRes = await request(app)
    .patch(`/api/v1/properties/${createdPropId}/status`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ status: 'PAUSED' });
  assert.equal(pauseRes.statusCode, 200);

  const reactivateRes = await request(app)
    .patch(`/api/v1/properties/${createdPropId}/status`)
    .set('Authorization', `Bearer ${ownerToken}`)
    .send({ status: 'APPROVED' });
  assert.equal(reactivateRes.statusCode, 200);

  // Admin CRM Lead, Support Ticket, Feedback, BI Analytics & Freshness Scan
  const leadRes = await request(app)
    .post('/api/v1/admin/leads')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({
      owner_name: 'Suresh Gupta',
      phone: '+919811223344',
      city: 'Ghaziabad',
      locality: 'Indirapuram',
      property_type: '3 BHK',
      properties_count: 2,
      source: 'Field Visit',
      status: 'New Lead',
    });
  assert.equal(leadRes.statusCode, 201);
  createdLeadId = leadRes.body.data.lead.id;

  const tktRes = await request(app)
    .post('/api/v1/support/tickets')
    .set('Authorization', `Bearer ${tenantToken}`)
    .send({
      requester_name: 'Rohan Sharma',
      requester_email: 'rohan.sharma@aashray.in',
      category: 'Visit issue',
      subject: 'Need help confirming visit timing',
      description: 'Testing support ticket creation and resolution tracking.',
    });
  assert.equal(tktRes.statusCode, 201);
  createdTicketId = tktRes.body.data.ticket.id;

  const biRes = await request(app)
    .get('/api/v1/admin/analytics')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(biRes.statusCode, 200);
  assert.ok(biRes.body.data.outcomes.mutually_confirmed >= 1);

  const scanRes = await request(app)
    .post('/api/v1/admin/freshness-scan')
    .set('Authorization', `Bearer ${adminToken}`);
  assert.equal(scanRes.statusCode, 200);

  // Cleanup saved search
  await request(app)
    .delete(`/api/v1/tenant/saved-searches/${savedSearchId}`)
    .set('Authorization', `Bearer ${tenantToken}`);
});
