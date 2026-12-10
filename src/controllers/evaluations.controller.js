const Evaluation = require('../models/Evaluation');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { csvRow } = require('../utils/csvWriter');
const { MODELS, FEATURE_SETS } = require('../utils/constants');
const svc = require('../services/evaluation.service');

function serialize(ev, { curves = true } = {}) {
  const o = ev.toObject ? ev.toObject({ versionKey: false }) : ev;
  o.modelName = MODELS[o.model]?.name || o.model;
  for (const k of ['baseline', 'graph']) if (o[k]?.featureSet) o[k].featureSetLabel = FEATURE_SETS[o[k].featureSet];
  if (!curves && o.results) {
    o.results = Object.fromEntries(Object.entries(o.results).map(([k, v]) => { const { roc, pr, ...rest } = v; return [k, rest]; }));
  }
  return o;
}

// GET /api/evaluations/config-options?datasetId=   ("Configure evaluation" form)
exports.configOptions = asyncHandler(async (req, res) => {
  if (!req.query.datasetId) throw new ApiError(400, 'datasetId is required', 'INVALID_EVALUATION');
  res.json(await svc.configOptions(req.query.datasetId));
});

// POST /api/evaluations  -> 202, poll GET /api/evaluations/:id
exports.create = asyncHandler(async (req, res) => {
  const ev = await svc.createEvaluation(req.body || {});
  setImmediate(() => svc.runEvaluation(ev._id).catch((e) => console.error('evaluation crashed', e)));
  res.status(202).json(serialize(ev));
});

// GET /api/evaluations?datasetId=&model=&status=&limit=
exports.list = asyncHandler(async (req, res) => {
  const q = {};
  for (const k of ['datasetId', 'model', 'status']) if (req.query[k]) q[k] = req.query[k];
  const limit = Math.min(Number(req.query.limit) || 20, 100);
  const items = await Evaluation.find(q).sort({ createdAt: -1 }).limit(limit);
  res.json({ items: items.map((e) => serialize(e, { curves: false })) });
});

exports.get = asyncHandler(async (req, res) => {
  const ev = await Evaluation.findById(req.params.id);
  if (!ev) throw new ApiError(404, 'Evaluation not found', 'NOT_FOUND');
  res.json(serialize(ev));
});

exports.remove = asyncHandler(async (req, res) => {
  await svc.deleteEvaluation(req.params.id);
  res.status(204).end();
});

// GET /api/evaluations/:id/export?format=json|csv   ("Export Results")
exports.exportResults = asyncHandler(async (req, res) => {
  const ev = await Evaluation.findById(req.params.id);
  if (!ev) throw new ApiError(404, 'Evaluation not found', 'NOT_FOUND');
  if (ev.status !== 'completed') throw new ApiError(409, `Evaluation is ${ev.status}`, 'EVALUATION_NOT_COMPLETE');
  const format = req.query.format || 'json';
  if (!['json', 'csv'].includes(format)) throw new ApiError(400, 'format must be json or csv', 'INVALID_QUERY');
  const day = new Date().toISOString().slice(0, 10);
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="evaluation-${ev.model}-${day}.json"`);
    return res.send(JSON.stringify(serialize(ev), null, 2));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="evaluation-${ev.model}-${day}.csv"`);
  let out = '\uFEFF' + csvRow(['model', 'variant', 'feature_set', 'threshold', 'test_from_step', 'test_to_step', 'test_rows', 'positives', 'precision', 'recall', 'f1', 'pr_auc', 'roc_auc', 'accuracy', 'tp', 'fp', 'tn', 'fn']);
  for (const k of ['baseline', 'graph']) {
    const r = ev.results?.[k];
    if (!r) continue;
    out += csvRow([ev.model, k === 'graph' ? 'graph_enhanced' : 'baseline', r.featureSet, ev.config.threshold, ev.config.testFromTimeStep, ev.config.testToTimeStep, r.counts.testRows, r.counts.positives,
      r.metrics.precision, r.metrics.recall, r.metrics.f1, r.metrics.prAuc, r.metrics.rocAuc, r.metrics.accuracy, r.confusion.tp, r.confusion.fp, r.confusion.tn, r.confusion.fn]);
  }
  res.send(out);
});
