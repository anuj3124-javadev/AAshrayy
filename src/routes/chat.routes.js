import { Router } from 'express';
import {
  getConversationMessages,
  listConversations,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  sendMessage,
  sendMessageSchema,
  startConversationSchema,
  startOrGetConversation,
} from '../controllers/chat.controller.js';
import { authenticate } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authenticate);

router.get('/chat/conversations', listConversations);
router.post('/chat/conversations', validateBody(startConversationSchema), startOrGetConversation);
router.get('/chat/conversations/:id/messages', getConversationMessages);
router.post('/chat/conversations/:id/messages', validateBody(sendMessageSchema), sendMessage);

router.get('/notifications', listNotifications);
router.patch('/notifications/read-all', markAllNotificationsRead);
router.patch('/notifications/:id/read', markNotificationRead);

export default router;
