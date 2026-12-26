import type { RequestHandler } from 'express';

/**
 * Restricts browser cross-origin API access to the configured frontend origin(s).
 * Non-browser requests without an Origin header (e.g. health checks) pass through.
 */
export function createCorsMiddleware(allowedOrigins: readonly string[]): RequestHandler {
  const allowSet = new Set(allowedOrigins.map((origin) => origin.replace(/\/$/, '')));

  return (req, res, next) => {
    const originHeader = req.headers.origin;
    if (!originHeader) {
      next();
      return;
    }

    const normalized = originHeader.replace(/\/$/, '');
    if (!allowSet.has(normalized)) {
      res.status(403).json({ error: 'Origin not allowed.' });
      return;
    }

    res.set({
      'Access-Control-Allow-Origin': normalized,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Expose-Headers':
        'X-Capture-Width, X-Capture-Height, X-Capture-Truncated, X-Capture-Duration-Ms',
      'Access-Control-Max-Age': '600',
    });

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}
