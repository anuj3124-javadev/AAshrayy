import { Router } from 'express';
import {
  adminCreateLocality,
  adminListAuditLogs,
  adminListLocations,
  adminListProperties,
  adminListReports,
  adminListSettings,
  adminListUsers,
  adminReviewProperty,
  adminRunFreshnessScan,
  adminUpdateLocality,
  adminUpdateReport,
  adminUpdateSettings,
  adminUpdateUser,
  getAdminAnalytics,
  getAdminDashboard,
  getPendingProperties,
} from '../controllers/admin.controller.js';
import {
  adminCreateLead,
  adminListFeedback,
  adminListLeads,
  adminListTickets,
  adminUpdateFeedback,
  adminUpdateLead,
  adminUpdateTicket,
  leadSchema,
} from '../controllers/operations.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authenticate, authorizeRoles('admin'));

router.get('/dashboard', getAdminDashboard);
router.get('/analytics', getAdminAnalytics);
router.get('/properties/pending', getPendingProperties);
router.get('/properties', adminListProperties);
router.patch('/properties/:id/review', adminReviewProperty);
router.get('/reports', adminListReports);
router.patch('/reports/:id', adminUpdateReport);
router.get('/users', adminListUsers);
router.patch('/users/:id', adminUpdateUser);
router.post('/freshness-scan', adminRunFreshnessScan);

// Locations & Settings
router.get('/locations', adminListLocations);
router.post('/localities', adminCreateLocality);
router.patch('/localities/:id', adminUpdateLocality);
router.get('/settings', adminListSettings);
router.put('/settings', adminUpdateSettings);
router.get('/audit-logs', adminListAuditLogs);

// Founder Owner Acquisition CRM
router.get('/leads', adminListLeads);
router.post('/leads', validateBody(leadSchema), adminCreateLead);
router.patch('/leads/:id', adminUpdateLead);

// Support Tickets & Feedback
router.get('/tickets', adminListTickets);
router.patch('/tickets/:id', adminUpdateTicket);
router.get('/feedback', adminListFeedback);
router.patch('/feedback/:id', adminUpdateFeedback);

export default router;
