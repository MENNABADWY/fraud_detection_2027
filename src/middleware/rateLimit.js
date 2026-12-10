const { rateLimit } = require('express-rate-limit');

const make = (windowMs, limit, name) =>
  rateLimit({
    windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res, _next, options) => {
      const retryAfter = Math.max(1, Math.ceil((req.rateLimit?.resetTime ? req.rateLimit.resetTime - Date.now() : windowMs) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(options.statusCode).json({ error: { message: `Too many requests (${name}). Try again in ${retryAfter}s.`, code: 'RATE_LIMITED', details: { retryAfterSeconds: retryAfter } } });
    },
  });

/** Which limiter a request belongs to. Heavy and export routes are limited on top of the general limit. */
function classify(req) {
  const p = req.path.replace(/\/+$/, '');
  if (req.method === 'POST' && (p === '/analyses' || /^\/analyses\/[^/]+\/retry$/.test(p) || p === '/evaluations')) return 'heavy';
  if (req.method === 'POST' && /^\/datasets\/[^/]+\/files$/.test(p)) return 'upload';
  if (req.method === 'GET' && /\/export$/.test(p)) return 'export';
  return null;
}

/**
 * Mounts rate limiting on /api. Per client IP, fixed window. /api/health and the docs are exempt.
 * Returns the number of limiters created (0 when disabled).
 */
function applyRateLimits(app, cfg) {
  if (!cfg.enabled) return 0;
  const general = make(cfg.windowMs, cfg.general, 'general');
  const byKind = {
    heavy: make(cfg.windowMs, cfg.heavy, 'analysis and evaluation starts'),
    upload: make(cfg.windowMs, cfg.upload, 'uploads'),
    export: make(cfg.windowMs, cfg.export, 'exports'),
  };
  app.use('/api', (req, res, next) => (req.path === '/health' || req.path.startsWith('/docs') || req.path === '/openapi.json' ? next() : general(req, res, next)));
  app.use('/api', (req, res, next) => {
    const kind = classify(req);
    return kind ? byKind[kind](req, res, next) : next();
  });
  return 4;
}

module.exports = { applyRateLimits, classify };
