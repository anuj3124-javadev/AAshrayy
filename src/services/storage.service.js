import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '../..');
export const uploadsRoot = path.resolve(backendRoot, env.uploadDir || 'uploads');

export function ensureUploadDirectory(subFolder = '') {
  const target = subFolder ? path.join(uploadsRoot, subFolder) : uploadsRoot;
  if (!fsSync.existsSync(target)) {
    fsSync.mkdirSync(target, { recursive: true });
  }
  return target;
}

export function generateSecureFilename(originalName) {
  const ext = path.extname(String(originalName || '')).toLowerCase();
  const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
  return `${Date.now()}-${crypto.randomUUID()}${safeExt}`;
}

/**
 * Inspects file magic bytes to verify the uploaded file is genuinely JPEG, PNG, or WebP.
 * Prevents extension spoofing attacks.
 */
export async function validateImageMagicBytes(filePath) {
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(12);
    const { bytesRead } = await handle.read(buffer, 0, 12, 0);
    if (bytesRead < 4) return false;

    // JPEG: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return true;
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      return true;
    }
    // WebP: RIFF....WEBP
    if (
      bytesRead >= 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP'
    ) {
      return true;
    }
    return false;
  } finally {
    await handle.close();
  }
}

/**
 * Storage abstraction so local disk storage can later be replaced with S3 / GCS / R2
 * without modifying property controllers.
 */
export const storageService = {
  getPublicUrl(subFolder, filename) {
    return `/uploads/${subFolder}/${filename}`;
  },

  async validateAndFinalizeUploadedImages(files, subFolder = 'properties') {
    const valid = [];
    for (const file of files || []) {
      const ok = await validateImageMagicBytes(file.path).catch(() => false);
      if (!ok) {
        await fs.unlink(file.path).catch(() => {});
        throw new Error(`Invalid or corrupted image file: ${file.originalname}`);
      }
      valid.push({
        filename: file.filename,
        url: this.getPublicUrl(subFolder, file.filename),
        size: file.size,
        mimetype: file.mimetype,
      });
    }
    return valid;
  },

  async deleteByPublicUrl(publicUrl) {
    if (!publicUrl || !publicUrl.startsWith('/uploads/')) return;
    const relative = publicUrl.replace(/^\/uploads\//, '');
    const resolved = path.resolve(uploadsRoot, relative);
    if (!resolved.startsWith(uploadsRoot)) return;
    await fs.unlink(resolved).catch(() => {});
  },
};
