import { Router } from 'express';
import {
  agreementSchema,
  contactSchema,
  createAgreement,
  createRentRecord,
  getMyReports,
  getMyVerifications,
  getPublicPlatformInfo,
  listAgreements,
  listRentRecords,
  listSubscriptionPlans,
  rentRecordSchema,
  reportSchema,
  submitContactMessage,
  submitReport,
  submitVerification,
  subscribeToPlan,
  updateAgreementStatus,
  updateRentRecordStatus,
} from '../controllers/extras.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { uploadVerificationDoc } from '../middleware/upload.js';

const router = Router();

router.post('/public/contact', validateBody(contactSchema), submitContactMessage);
router.get('/public/settings', getPublicPlatformInfo);
router.get('/subscriptions/plans', listSubscriptionPlans);

router.use(authenticate);

router.post('/verifications', uploadVerificationDoc.single('document'), submitVerification);
router.get('/verifications/my', getMyVerifications);

router.post('/reports', validateBody(reportSchema), submitReport);
router.get('/reports/my', getMyReports);

router.get('/agreements', listAgreements);
router.post('/agreements', authorizeRoles('owner', 'admin'), validateBody(agreementSchema), createAgreement);
router.patch('/agreements/:id/status', updateAgreementStatus);

router.get('/rent-records', listRentRecords);
router.post('/rent-records', authorizeRoles('owner', 'admin'), validateBody(rentRecordSchema), createRentRecord);
router.patch('/rent-records/:id', authorizeRoles('owner', 'admin'), updateRentRecordStatus);

router.post('/subscriptions/subscribe', subscribeToPlan);

export default router;
