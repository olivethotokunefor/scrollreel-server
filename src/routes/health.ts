import { Router } from 'express';
import { captureQueue } from '../services/captureQueue.js';

export const healthRouter = Router();

healthRouter.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'scrollreel-server',
    uptimeSeconds: Math.floor(process.uptime()),
    queue: captureQueue.getStats(),
    timestamp: new Date().toISOString(),
  });
});
