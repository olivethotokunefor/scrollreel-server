import { Router } from 'express';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { UnsafeUrlError } from '../security/urlGuard.js';
import {
  QueueAbortedError,
  QueueFullError,
} from '../services/captureQueue.js';
import { captureWebsite } from '../services/captureService.js';
import type { DeviceType } from '../types/capture.js';

export const captureRouter = Router();

const captureRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
});

function parseDevice(raw: unknown): DeviceType | null {
  if (raw === undefined || raw === null || raw === '') return 'desktop';
  if (raw === 'desktop' || raw === 'phone') return raw;
  return null;
}

captureRouter.post('/capture', captureRateLimit, async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';

  if (!rawUrl) {
    res.status(400).json({ error: 'Please provide a valid URL.' });
    return;
  }

  const device = parseDevice(body.device);
  if (!device) {
    res
      .status(400)
      .json({ error: 'Device must be either "desktop" or "phone".' });
    return;
  }

  // Cancel queued work if the client disconnects before capture starts.
  const abortController = new AbortController();
  const handleDisconnect = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  res.on('close', handleDisconnect);

  try {
    const queuedAt = Date.now();
    const result = await captureWebsite(rawUrl, device, abortController.signal);
    const totalMs = Date.now() - queuedAt;

    if (res.writableEnded || res.destroyed) return;

    res
      .status(200)
      .set({
        'Content-Type': result.contentType,
        'Cache-Control': 'no-store',
        'X-Capture-Width': String(result.width),
        'X-Capture-Height': String(result.height),
        'X-Capture-Truncated': result.truncated ? 'true' : 'false',
        'X-Capture-Duration-Ms': String(totalMs),
      })
      .send(result.buffer);
  } catch (err) {
    if (err instanceof QueueAbortedError || res.writableEnded || res.destroyed) {
      return;
    }

    if (err instanceof QueueFullError) {
      res.set('Retry-After', '15');
      res.status(503).json({ error: err.message });
      return;
    }

    if (err instanceof UnsafeUrlError) {
      res.status(400).json({ error: err.message, code: err.code });
      return;
    }

    const message = err instanceof Error ? err.message : 'Capture failed.';
    console.error('[capture error]', rawUrl, message);

    const isTimeout = /timeout/i.test(message);
    res.status(isTimeout ? 504 : 502).json({
      error: isTimeout
        ? 'The website took too long to load. Please try again.'
        : 'Could not capture that website. Please check the URL and try again.',
    });
  } finally {
    res.off('close', handleDisconnect);
  }
});
