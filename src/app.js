import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { env, validateEnv } from './config/env.js';
import { uploadsRoot } from './services/storage.service.js';
import { errorHandler } from './utils/errors.js';
import { validateBody } from './middleware/validate.js';
import { authenticate, optionalAuth } from './middleware/auth.js';
import {
  contactSchema,
  createReportSchema,
  listMyNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  submitContactMessage,
  submitPropertyReport,
} from './controllers/reports.controller.js';
import {
  createSupportTicket,
  createTicketSchema,
  feedbackSchema,
  getMySupportTickets,
  getSupportTicketDetails,
  replySupportTicket,
  submitFeedback,
} from './controllers/operations.controller.js';
import { listCategories, listLocations } from './controllers/property.controller.js';
import authRoutes from './routes/auth.routes.js';
import propertyRoutes from './routes/property.routes.js';
import favoritesRoutes from './routes/favorites.routes.js';
import enquiriesRoutes from './routes/enquiries.routes.js';
import visitsRoutes from './routes/visits.routes.js';
import tenantRoutes from './routes/tenant.routes.js';
import ownerRoutes from './routes/owner.routes.js';
import adminRoutes from './routes/admin.routes.js';

export const corsOptions = {
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    const normalized = origin.replace(/\/+$/, '');
    if (env.allowedOrigins.includes(normalized)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true,
};

export function createApp() {
  validateEnv();

  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  app.use(cors(corsOptions));

  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many authentication attempts. Please try again later.' },
  });

  const actionLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many requests. Please slow down.' },
  });

  app.use('/uploads', express.static(path.resolve(uploadsRoot)));

  app.get('/api/health', (_req, res) => {
    res.json({ success: true, message: 'Aashray API healthy', data: { timestamp: new Date().toISOString() } });
  });
  app.get('/api/v1/health', (_req, res) => {
    res.json({ success: true, message: 'Aashray API v1 healthy', data: { timestamp: new Date().toISOString() } });
  });

  // Public metadata & free launch info
  app.get('/api/v1/locations', listLocations);
  app.get('/api/v1/categories', listCategories);
  app.post('/api/v1/contact', actionLimiter, validateBody(contactSchema), submitContactMessage);

  // Support tickets & private feedback
  app.post('/api/v1/support/tickets', optionalAuth, actionLimiter, validateBody(createTicketSchema), createSupportTicket);
  app.get('/api/v1/support/tickets/my', authenticate, getMySupportTickets);
  app.get('/api/v1/support/tickets/:id', authenticate, getSupportTicketDetails);
  app.post('/api/v1/support/tickets/:id/reply', authenticate, replySupportTicket);
  app.post('/api/v1/feedback', optionalAuth, actionLimiter, validateBody(feedbackSchema), submitFeedback);

  // Versioned API routes
  app.use('/api/v1/auth', authLimiter, authRoutes);
  app.use('/api/v1/properties', propertyRoutes);
  app.use('/api/v1/favorites', favoritesRoutes);
  app.use('/api/v1/enquiries', actionLimiter, enquiriesRoutes);
  app.use('/api/v1/visits', actionLimiter, visitsRoutes);
  app.use('/api/v1/tenant', tenantRoutes);
  app.use('/api/v1/owner', ownerRoutes);
  app.use('/api/v1/admin', adminRoutes);
  app.post('/api/v1/reports', authenticate, actionLimiter, validateBody(createReportSchema), submitPropertyReport);

  app.get('/api/v1/notifications', authenticate, listMyNotifications);
  app.patch('/api/v1/notifications/read-all', authenticate, markAllNotificationsRead);
  app.patch('/api/v1/notifications/:id/read', authenticate, markNotificationRead);

  app.use((req, res) => {
    res.status(404).json({
      success: false,
      message: `Route not found: ${req.method} ${req.originalUrl}`,
    });
  });

  app.use(errorHandler);
  return app;
}
