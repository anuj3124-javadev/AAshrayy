import multer from 'multer';
import { AppError } from '../utils/errors.js';
import { ensureUploadDirectory, generateSecureFilename } from '../services/storage.service.js';

export { uploadsRoot } from '../services/storage.service.js';

function createDiskStorage(subFolder) {
  const dest = ensureUploadDirectory(subFolder);
  return multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, dest),
    filename: (_req, file, cb) => {
      cb(null, generateSecureFilename(file.originalname));
    },
  });
}

const imageFilter = (_req, file, cb) => {
  const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
  if (!allowed.includes(file.mimetype)) {
    return cb(new AppError('Only JPEG, PNG, and WebP images are allowed.', 400));
  }
  return cb(null, true);
};

export const uploadPropertyImages = multer({
  storage: createDiskStorage('properties'),
  fileFilter: imageFilter,
  limits: { fileSize: 5 * 1024 * 1024, files: 10 },
});

export const uploadAvatar = multer({
  storage: createDiskStorage('avatars'),
  fileFilter: imageFilter,
  limits: { fileSize: 3 * 1024 * 1024, files: 1 },
});
