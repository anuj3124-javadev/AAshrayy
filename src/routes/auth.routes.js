import { Router } from 'express';
import {
  changePasswordHandler,
  changePasswordSchema,
  completeOwnerOnboarding,
  forgotPassword,
  getMe,
  login,
  loginSchema,
  logout,
  ownerOnboardingSchema,
  privacySchema,
  refreshSession,
  register,
  registerSchema,
  resetPassword,
  resetPasswordSchema,
  updatePrivacySettings,
  updateProfile,
  updateProfileSchema,
  uploadAvatarHandler,
} from '../controllers/auth.controller.js';
import { authenticate, optionalAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { uploadAvatar } from '../middleware/upload.js';

const router = Router();

router.post('/register', validateBody(registerSchema), register);
router.post('/login', validateBody(loginSchema), login);
router.post('/refresh', refreshSession);
router.post('/logout', optionalAuth, logout);
router.post('/forgot-password', forgotPassword);
router.post('/reset-password', validateBody(resetPasswordSchema), resetPassword);

router.get('/me', authenticate, getMe);
router.post('/owner-onboarding', authenticate, validateBody(ownerOnboardingSchema), completeOwnerOnboarding);
router.put('/profile', authenticate, validateBody(updateProfileSchema), updateProfile);
router.put('/privacy', authenticate, validateBody(privacySchema), updatePrivacySettings);
router.post('/avatar', authenticate, uploadAvatar.single('avatar'), uploadAvatarHandler);
router.put('/change-password', authenticate, validateBody(changePasswordSchema), changePasswordHandler);

export default router;
