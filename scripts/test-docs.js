/** Docs + rate limiting tests (no database needed). */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const http = require('http');
const express = require('express');
const app = require('../src/app');
const spec = require('../src/docs/openapi');
const { applyRateLimits, classify } = require('../src/middleware/rateLimit');
const config = require('../src/config');
const { errorHandler } = require('../src/middleware/error');
const multer = require('multer');
assert.strictEqual(config.maxUploadBytes, 1073741824);
let errorStatus, errorBody;
const response = { status(s) { errorStatus = s; return this; }, json(b) { errorBody = b; } };
errorHandler(new multer.MulterError('LIMIT_FILE_SIZE'), {}, response);
assert.strictEqual(errorStatus, 413); assert.match(errorBody.error.message, /1024 MB/);
const originalEnv = config.env; config.env = 'production';
const originalLog = console.error; console.error = () => {};
try { errorHandler(Object.assign(new Error('disk exhausted'), { code: 'ENOSPC' }), {}, response); }
finally { config.env = originalEnv; console.error = originalLog; }
assert.strictEqual(errorStatus, 507); assert.strictEqual(errorBody.error.code, 'STORAGE_FULL');
assert.match(errorBody.error.message, /storage is full/);

// ---- 1. every Express route is documented, and every documented route exists
function collect(stack, prefix = '') {
  const out = [];
  for (const l of stack) {
    if (l.route) { for (const m of Object.keys(l.route.methods)) out.push(`${m.toUpperCase()} ${prefix}${l.route.path}`); }
    else if (l.name === 'router' && l.handle.stack) {
      let k = 0;
      const src = l.regexp.source.replace('^', '').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/')
        .split('(?:/([^/]+?))').reduce((acc, part, i) => (i === 0 ? part : acc + '/:' + l.keys[k++].name + part), '');
      out.push(...collect(l.handle.stack, prefix + src));
    }
  }
  return out;
}
const toSpec = (r) => r.replace(/:(\w+)/g, '{$1}').replace(/\/$/, '');
const code = new Set(collect(app._router.stack).map((r) => toSpec(r)).filter((r) => !/\/api\/(docs|openapi\.json)/.test(r)));
const docs = new Set();
for (const [p, ops] of Object.entries(spec.paths)) for (const m of Object.keys(ops)) docs.add(`${m.toUpperCase()} ${p}`);
const undocumented = [...code].filter((r) => !docs.has(r)), stale = [...docs].filter((r) => !code.has(r));
assert.deepStrictEqual(undocumented, [], 'routes missing from the OpenAPI spec: ' + undocumented);
assert.deepStrictEqual(stale, [], 'spec lists routes that do not exist: ' + stale);
assert.ok(code.size >= 35, `expected 35+ routes, found ${code.size}`);
console.log(`docs: all ${code.size} routes are documented, none are stale`);

// every {param} in a path has a matching path parameter
for (const [p, ops] of Object.entries(spec.paths)) for (const [m, o] of Object.entries(ops)) {
  const need = [...p.matchAll(/\{(\w+)\}/g)].map((x) => x[1]), have = o.parameters.filter((x) => x.in === 'path').map((x) => x.name);
  assert.deepStrictEqual(need.sort(), have.sort(), `${m} ${p} path parameters`);
}
console.log('docs: path parameters declared for every route');

// ---- 2. rate limiter classification
const c = (method, path) => classify({ method, path });
assert.strictEqual(c('POST', '/analyses'), 'heavy'); assert.strictEqual(c('POST', '/analyses/abc/retry'), 'heavy'); assert.strictEqual(c('POST', '/evaluations'), 'heavy');
assert.strictEqual(c('POST', '/datasets/abc/files'), 'upload'); assert.strictEqual(c('GET', '/analyses/abc/network/export'), 'export'); assert.strictEqual(c('GET', '/evaluations/abc/export'), 'export');
assert.strictEqual(c('GET', '/analyses'), null); assert.strictEqual(c('GET', '/analyses/abc'), null); assert.strictEqual(c('DELETE', '/analyses/abc'), null);
console.log('rate limit: routes classified');

// ---- 3. behaviour on a small app (no DB)
const call = (port, method, path) => new Promise((resolve, reject) => {
  const r = http.request({ port, method, path }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); });
  r.on('error', reject); r.end();
});
(async () => {
  const mini = express();
  mini.set('trust proxy', 1);
  const n = applyRateLimits(mini, { enabled: true, windowMs: 60000, general: 6, heavy: 2, upload: 2, export: 2 });
  assert.ok(n > 0);
  mini.use('/api', (req, res) => res.json({ ok: true }));
  const srv = mini.listen(0); const port = srv.address().port;
  try {
    let r = await call(port, 'POST', '/api/analyses'); assert.strictEqual(r.status, 200); assert.ok(r.headers['ratelimit'] || r.headers['ratelimit-policy'], 'RateLimit headers present');
    await call(port, 'POST', '/api/analyses');
    r = await call(port, 'POST', '/api/analyses'); // 3rd heavy call (also 3rd general)
    assert.strictEqual(r.status, 429); assert.strictEqual(JSON.parse(r.body).error.code, 'RATE_LIMITED'); assert.ok(Number(r.headers['retry-after']) >= 1);
    r = await call(port, 'GET', '/api/health'); assert.strictEqual(r.status, 200); // exempt
    for (let i = 0; i < 2; i++) r = await call(port, 'GET', '/api/analyses'); // general budget: 6 total, 3 used + 2 = 5
    r = await call(port, 'GET', '/api/analyses'); assert.strictEqual(r.status, 200); // 6th
    r = await call(port, 'GET', '/api/analyses'); assert.strictEqual(r.status, 429); // 7th
    for (let i = 0; i < 10; i++) assert.strictEqual((await call(port, 'GET', '/api/health')).status, 200); // health never limited
    console.log('rate limit: heavy and general limits enforced, 429 body + Retry-After, health exempt');
    // different client IP (via trusted proxy header) has its own budget
    r = await new Promise((resolve) => { const q = http.request({ port, method: 'GET', path: '/api/analyses', headers: { 'X-Forwarded-For': '203.0.113.9' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); q.end(); });
    assert.strictEqual(r, 200); console.log('rate limit: limits are per client IP (trust proxy)');
  } finally { srv.close(); }

  // ---- 4. docs are served by the real app (even though helmet is on for the API)
  const real = app.listen(0); const rp = real.address().port;
  try {
    let r = await call(rp, 'GET', '/api/openapi.json'); assert.strictEqual(r.status, 200); assert.strictEqual(JSON.parse(r.body).info.title, 'FraudGuard AI API');
    r = await call(rp, 'GET', '/api/docs/'); assert.strictEqual(r.status, 200); assert.ok(r.body.includes('swagger-ui'));
    assert.ok(!r.headers['content-security-policy'], 'docs page is not blocked by the API CSP');
    r = await call(rp, 'GET', '/api/health'); assert.strictEqual(r.status, 200); assert.ok(r.headers['content-security-policy'], 'API keeps helmet headers');
    // limiter disabled under NODE_ENV=test, so e2e polling is never throttled
    for (let i = 0; i < 40; i++) await call(rp, 'GET', '/api/health');
    console.log('docs: /api/docs and /api/openapi.json served; API keeps security headers');
  } finally { real.close(); }
  console.log('ALL DOCS + RATE LIMIT TESTS PASSED');
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
