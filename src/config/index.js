const path = require('path');
require('dotenv').config();

module.exports = {
  env: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 4000,
  mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/fraudguard',
  uploadDir: path.resolve(process.env.UPLOAD_DIR || 'uploads'),
  maxUploadBytes: 1024 * 1024 * 1024, // 1 GiB per file, including the full Elliptic features CSV
  // set TRUST_PROXY=1 when running behind nginx / a load balancer so rate limits see the real client IP
  trustProxy: process.env.TRUST_PROXY === undefined || process.env.TRUST_PROXY === '' ? false
    : /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY === 'true' ? true : process.env.TRUST_PROXY,
  rateLimit: {
    enabled: process.env.RATE_LIMIT_ENABLED !== 'false' && process.env.NODE_ENV !== 'test',
    windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS) || 60 * 1000,
    general: Number(process.env.RATE_LIMIT_MAX) || 600, // per IP per window; generous because the UI polls progress
    heavy: Number(process.env.RATE_LIMIT_HEAVY_MAX) || 20, // start/retry analysis, start evaluation
    upload: Number(process.env.RATE_LIMIT_UPLOAD_MAX) || 60, // CSV uploads
    export: Number(process.env.RATE_LIMIT_EXPORT_MAX) || 30, // CSV/JSON exports
  },
  corsOrigin: process.env.CORS_ORIGIN || '*',
  modelService: {
    mode: process.env.MODEL_SERVICE_MODE || (process.env.NODE_ENV === 'test' ? 'mock' : 'http'), // 'mock' | 'http'
    url: (process.env.MODEL_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, ''),
    timeoutMs: Number(process.env.MODEL_SERVICE_TIMEOUT_MS) || 60000,
    batchSize: Number(process.env.MODEL_BATCH_SIZE) || 1000,
    retries: 3,
  },
};
