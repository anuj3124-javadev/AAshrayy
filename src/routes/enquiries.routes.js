import { Router } from 'express';
import {
  confirmRentalOutcome,
  confirmRentalOutcomeSchema,
  createEnquiry,
  createEnquirySchema,
  getMyEnquiries,
  withdrawEnquiry,
} from '../controllers/enquiries.controller.js';
import { authenticate } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authenticate);

router.post('/', validateBody(createEnquirySchema), createEnquiry);
router.get('/my', getMyEnquiries);
router.patch('/:id/withdraw', withdrawEnquiry);
router.post('/:id/confirm-rental', validateBody(confirmRentalOutcomeSchema), confirmRentalOutcome);

export default router;
