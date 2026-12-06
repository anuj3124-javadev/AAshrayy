import { Router } from 'express';
import {
  createEnquiry,
  createEnquirySchema,
  createVisit,
  createVisitSchema,
  getOwnerEnquiries,
  getOwnerVisits,
  getTenantEnquiries,
  getTenantVisits,
  replyEnquirySchema,
  replyToEnquiry,
  updateVisitStatus,
  updateVisitStatusSchema,
} from '../controllers/interaction.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authenticate);

router.post('/enquiries', validateBody(createEnquirySchema), createEnquiry);
router.get('/enquiries/tenant', getTenantEnquiries);
router.get('/enquiries/owner', authorizeRoles('owner', 'admin'), getOwnerEnquiries);
router.patch('/enquiries/:id/reply', authorizeRoles('owner', 'admin'), validateBody(replyEnquirySchema), replyToEnquiry);

router.post('/visits', validateBody(createVisitSchema), createVisit);
router.get('/visits/tenant', getTenantVisits);
router.get('/visits/owner', authorizeRoles('owner', 'admin'), getOwnerVisits);
router.patch('/visits/:id/status', validateBody(updateVisitStatusSchema), updateVisitStatus);

export default router;
