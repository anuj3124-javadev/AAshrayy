import { Router } from 'express';
import {
  createVisitRequest,
  createVisitSchema,
  getMyVisits,
  getOwnerVisits,
  updateVisit,
  updateVisitSchema,
} from '../controllers/visits.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authenticate);

router.post('/', validateBody(createVisitSchema), createVisitRequest);
router.get('/my', getMyVisits);
router.get('/owner', authorizeRoles('owner', 'admin'), getOwnerVisits);
router.patch('/:id', validateBody(updateVisitSchema), updateVisit);

export default router;
