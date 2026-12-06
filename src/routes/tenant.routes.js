import { Router } from 'express';
import {
  blockUser,
  createSavedSearch,
  deleteSavedSearch,
  getRecentlyViewed,
  listBlockedUsers,
  listSavedSearches,
  savedSearchSchema,
  unblockUser,
} from '../controllers/tenant.controller.js';
import { authenticate } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authenticate);

router.get('/recently-viewed', getRecentlyViewed);
router.get('/saved-searches', listSavedSearches);
router.post('/saved-searches', validateBody(savedSearchSchema), createSavedSearch);
router.delete('/saved-searches/:id', deleteSavedSearch);

router.get('/blocks', listBlockedUsers);
router.post('/blocks', blockUser);
router.delete('/blocks/:blockedUserId', unblockUser);

export default router;
