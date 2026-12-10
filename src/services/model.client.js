/**
 * Client for the Python model service.
 *
 *   GET  {MODEL_SERVICE_URL}/models   -> { models: [{ key, name, type, available, featureSets }] }
 *   POST {MODEL_SERVICE_URL}/predict  -> see contract in README
 *
 * MODEL_SERVICE_MODE=mock returns deterministic fake scores so the whole flow
 * can be exercised without the Python service. Set it to "http" for the real one.
 */
const config = require('../config');
const { MODELS, FEATURE_SETS } = require('../utils/constants');

const cfg = config.modelService;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const staticCatalog = () =>
  Object.entries(MODELS).map(([key, m]) => ({
    key, name: m.name, type: m.type, available: true, featureSets: Object.keys(FEATURE_SETS),
  }));

async function http(path, init = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
  try {
    const res = await fetch(cfg.url + path, {
      ...init,
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', ...(init.headers || {}) },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(`Model service responded ${res.status}: ${body.slice(0, 200)}`);
      err.retryable = res.status >= 500;
      throw err;
    }
    return await res.json();
  } catch (e) {
    if (e.name === 'AbortError') { e.message = 'Model service timed out'; e.retryable = true; }
    else if (e.retryable === undefined) { e.message = `Model service unreachable: ${e.cause?.code || e.message}`; e.retryable = true; }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Deterministic, signal-free score in [0,1] (~3% above 0.5). Placeholder only.
function mockScore(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.pow((h >>> 0) / 4294967295, 25);
}

async function listModels() {
  if (cfg.mode === 'mock') return { serviceReachable: true, mode: 'mock', models: staticCatalog() };
  try {
    const r = await http('/models');
    return { serviceReachable: true, mode: 'http', models: r.models };
  } catch (e) {
    return { serviceReachable: false, mode: 'http', error: e.message, models: staticCatalog().map((m) => ({ ...m, available: false })) };
  }
}

/** instances: [{ id, timeStep, features:number[], graph?:{pagerank,inDegree,outDegree,totalDegree,communitySize} }] */
async function predict({ 
  analysisId,
  model,
  featureSet,
  instances}) {
  if (cfg.mode === 'mock') {
    return {
      model, modelVersion: 'mock-0', runId: 'mock', source: 'Mock model - no real model connected',
      scores: instances.map((i) => ({ id: i.id, score: mockScore(i.id) })),
    };
  }
  let lastErr;
  for (let attempt = 1; attempt <= cfg.retries; attempt++) {
    try {
      return await http('/predict', { method: 'POST',body: JSON.stringify({
  analysisId,
  model,
  featureSet,
  instances
}) });
    } catch (e) {
      lastErr = e;
      if (!e.retryable || attempt === cfg.retries) break;
      await sleep(500 * attempt);
    }
  }
  throw lastErr;
}
async function prepareGraph({
  analysisId,
  transactionsPath,
  edgesPath
}) {

  if (cfg.mode === 'mock') return null;

  return await http('/prepare', {
    method: 'POST',

    body: JSON.stringify({
      analysisId,
      transactionsPath,
      edgesPath
    })
  });
}


async function releaseGraph(analysisId) {

  if (cfg.mode === 'mock') return;

  return await http(`/graph/${analysisId}`, {
    method: 'DELETE'
  });
}

module.exports = {
  listModels,
  predict,
  prepareGraph,
  releaseGraph,
  mockScore
};
