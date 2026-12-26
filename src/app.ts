import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { env } from './config/env.js';
import { createCorsMiddleware } from './middleware/cors.js';
import { captureRouter } from './routes/capture.js';
import { healthRouter } from './routes/health.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  // Trust the first proxy hop (Render) so rate limiting uses the real client IP.
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));

  app.use(healthRouter);
  app.use('/api', createCorsMiddleware(env.allowedOrigins), captureRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const message =
        err instanceof Error ? err.message : 'Internal server error';
      console.error('[server error]', message);
      res.status(500).json({ error: 'Internal server error' });
    },
  );

  return app;
}
