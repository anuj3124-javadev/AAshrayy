import { Router } from 'express';
import {
  getOwnerDashboard,
  getOwnerEnquiries,
  getOwnerProperties,
  updateOwnerEnquiry,
  updateOwnerEnquirySchema,
} from '../controllers/owner.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authenticate, authorizeRoles('owner', 'admin'));

router.get('/dashboard', getOwnerDashboard);
router.get('/properties', getOwnerProperties);
router.get('/enquiries', getOwnerEnquiries);
router.patch('/enquiries/:id', validateBody(updateOwnerEnquirySchema), updateOwnerEnquiry);

export default router;
