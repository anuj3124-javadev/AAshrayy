import { Router } from 'express';
import {
  compareProperties,
  createProperty,
  deleteProperty,
  deletePropertyImageHandler,
  getFeaturedProperties,
  getPropertyDetails,
  getRecentProperties,
  listCategories,
  listLocations,
  propertySchema,
  reorderPropertyImagesHandler,
  searchProperties,
  setPrimaryImageHandler,
  trackSearchClick,
  updateProperty,
  updatePropertyStatus,
  uploadPropertyImagesHandler,
} from '../controllers/property.controller.js';
import { authenticate, authorizeRoles, optionalAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { uploadPropertyImages } from '../middleware/upload.js';

const router = Router();

router.get('/categories', listCategories);
router.get('/locations', listLocations);
router.get('/featured', optionalAuth, getFeaturedProperties);
router.get('/recent', optionalAuth, getRecentProperties);
router.get('/compare', optionalAuth, compareProperties);
router.get('/', optionalAuth, searchProperties);
router.post('/:id/search-click', optionalAuth, trackSearchClick);

router.post('/', authenticate, authorizeRoles('owner', 'admin'), validateBody(propertySchema), createProperty);
router.put('/:id', authenticate, authorizeRoles('owner', 'admin'), validateBody(propertySchema), updateProperty);
router.delete('/:id', authenticate, authorizeRoles('owner', 'admin'), deleteProperty);
router.patch('/:id/status', authenticate, authorizeRoles('owner', 'admin'), updatePropertyStatus);

router.post(
  '/:id/images',
  authenticate,
  authorizeRoles('owner', 'admin'),
  uploadPropertyImages.array('images', 10),
  uploadPropertyImagesHandler
);
router.delete('/:id/images/:imageId', authenticate, authorizeRoles('owner', 'admin'), deletePropertyImageHandler);
router.patch('/:id/images/:imageId/primary', authenticate, authorizeRoles('owner', 'admin'), setPrimaryImageHandler);
router.patch('/:id/images/reorder', authenticate, authorizeRoles('owner', 'admin'), reorderPropertyImagesHandler);

router.get('/:slug', optionalAuth, getPropertyDetails);

export default router;
