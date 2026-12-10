const Dataset = require('../models/Dataset');
const Analysis = require('../models/Analysis');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { MODELS, FEATURE_SETS, DEFAULT_SETTINGS } = require('../utils/constants');
const svc = require('../services/analysis.service');
const modelClient = require('../services/model.client');

function parseSettings(body = {}) {
  const t = body.threshold ?? DEFAULT_SETTINGS.threshold;
  const hi = body.riskBands?.high ?? DEFAULT_SETTINGS.riskBands.high;
  const med = body.riskBands?.medium ?? DEFAULT_SETTINGS.riskBands.medium;
  const minC = body.minCommunitySize ?? DEFAULT_SETTINGS.minCommunitySize;
  const bad = (m) => { throw new ApiError(400, m, 'INVALID_SETTINGS'); };
  if (typeof t !== 'number' || !(t > 0 && t < 1)) bad('threshold must be a number between 0 and 1');
  if (typeof hi !== 'number' || typeof med !== 'number' || !(0 < med && med < hi && hi <= 1)) bad('riskBands must satisfy 0 < medium < high <= 1');
  if (!Number.isInteger(minC) || minC < 2) bad('minCommunitySize must be an integer >= 2');
  return { threshold: t, riskBands: { high: hi, medium: med }, minCommunitySize: minC };
}

function serialize(a, datasetName) {
  const o = a.toObject ? a.toObject({ versionKey: false }) : a;
  o.modelName = MODELS[o.model]?.name || o.model;
  o.featureSetLabel = FEATURE_SETS[o.featureSet] || o.featureSet;
  if (datasetName) o.datasetName = datasetName;
  o.canRetry = o.status === 'failed';
  return o;
}

// POST /api/analyses
exports.create = asyncHandler(async (req, res) => {
  const { datasetId, model, featureSet } = req.body || {};
  if (!datasetId) throw new ApiError(400, 'datasetId is required', 'INVALID_SETTINGS');
  if (!MODELS[model]) throw new ApiError(400, `model must be one of ${Object.keys(MODELS).join(', ')}`, 'INVALID_SETTINGS');
  if (!FEATURE_SETS[featureSet]) throw new ApiError(400, `featureSet must be one of ${Object.keys(FEATURE_SETS).join(', ')}`, 'INVALID_SETTINGS');
  const settings = parseSettings(req.body);

  const ds = await svc.claimDataset(datasetId); // 404 / 409 when not allowed
  let a;
  try {
    a = await Analysis.create({ datasetId, model, featureSet, settings, status: 'queued', stage: 'queued', message: 'Queued' });
  } catch (e) {
    await Dataset.updateOne({ _id: datasetId }, { status: 'ready' });
    throw e;
  }
  setImmediate(() => svc.runAnalysis(a._id).catch((e) => console.error('analysis crashed', e)));
  res.status(202).json(serialize(a, ds.name));
});

// GET /api/analyses?datasetId=&status=&limit=
exports.list = asyncHandler(async (req, res) => {
  const q = {};
  if (req.query.datasetId) q.datasetId = req.query.datasetId;
  if (req.query.status) q.status = req.query.status;
  const limit = Math.min(Number(req.query.limit) || 20, 100);
  const items = await Analysis.find(q).sort({ createdAt: -1 }).limit(limit).select('-byTimeStep');
  const names = new Map((await Dataset.find({ _id: { $in: items.map((i) => i.datasetId) } }).select('name')).map((d) => [String(d._id), d.name]));
  res.json({ items: items.map((a) => serialize(a, names.get(String(a.datasetId)))) });
});

// GET /api/analyses/:id  (also the polling endpoint for stage / progress)
exports.get = asyncHandler(async (req, res) => {
  const a = await Analysis.findById(req.params.id);
  if (!a) throw new ApiError(404, 'Analysis not found', 'NOT_FOUND');
  const ds = await Dataset.findById(a.datasetId).select('name');
  res.json(serialize(a, ds?.name));
});

// POST /api/analyses/:id/retry   (UI: "Analysis error and retry")
exports.retry = asyncHandler(async (req, res) => {
  const a = await Analysis.findById(req.params.id);
  if (!a) throw new ApiError(404, 'Analysis not found', 'NOT_FOUND');
  if (a.status !== 'failed') throw new ApiError(409, 'Only failed analyses can be retried', 'NOT_RETRYABLE');
  const ds = await svc.claimDataset(a.datasetId);
  a.set({ status: 'queued', stage: 'queued', progress: 0, message: 'Queued', error: null, attempt: a.attempt + 1 });
  await a.save();
  setImmediate(() => svc.runAnalysis(a._id).catch((e) => console.error('analysis crashed', e)));
  res.status(202).json(serialize(a, ds.name));
});

exports.remove = asyncHandler(async (req, res) => {
  await svc.deleteAnalysis(req.params.id);
  res.status(204).end();
});

// GET /api/models  (populates the "Select model" cards)
exports.models = asyncHandler(async (req, res) => {
  res.json({ ...(await modelClient.listModels()), featureSets: FEATURE_SETS, defaults: DEFAULT_SETTINGS });
});
