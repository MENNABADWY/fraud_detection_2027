const Dataset = require('../models/Dataset');
const Evaluation = require('../models/Evaluation');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { MODELS, FEATURE_SETS } = require('../utils/constants');

const METRIC_KEYS = ['precision', 'recall', 'f1', 'prAuc'];
const VARIANTS = ['baseline', 'graph'];
const EPS = 0.005; // PR-AUC differences smaller than this are reported as "no meaningful change"

async function resolveDataset(q) {
  if (q.datasetId) {
    const ds = await Dataset.findById(q.datasetId).select('name status summary');
    if (!ds) throw new ApiError(404, 'Dataset not found', 'NOT_FOUND');
    return ds;
  }
  return Dataset.findOne({ status: 'analyzed' }).sort({ updatedAt: -1 }).select('name status summary')
    || Dataset.findOne().sort({ createdAt: -1 }).select('name status summary');
}

const latestCompleted = (datasetId, model) => Evaluation.findOne({ datasetId, model, status: 'completed' }).sort({ completedAt: -1 });
const pickVariant = (q) => {
  const v = q.variant || 'baseline';
  if (!VARIANTS.includes(v)) throw new ApiError(400, 'variant must be baseline or graph', 'INVALID_QUERY');
  return v;
};
const pickModel = (q) => {
  if (q.model && !MODELS[q.model]) throw new ApiError(400, `model must be one of ${Object.keys(MODELS).join(', ')}`, 'INVALID_QUERY');
  return q.model || null;
};
const metricsOf = (r) => (r ? Object.fromEntries([...METRIC_KEYS, 'accuracy', 'rocAuc'].map((k) => [k, r.metrics[k]])) : null);
const delta = (g, b) => (g === null || g === undefined || b === null || b === undefined ? null : Math.round((g - b) * 1e6) / 1e6);

const THRESHOLD_NOTE = (c) => `Decision threshold ${c.threshold} · test steps ${c.testFromTimeStep}-${c.testToTimeStep} · positive class = illicit`;

/**
 * GET /api/performance?datasetId=&model=&variant=baseline|graph        ("Performance overview" tab)
 * model defaults to the most recently evaluated model (else logistic_regression).
 */
exports.overview = asyncHandler(async (req, res) => {
  const variant = pickVariant(req.query);
  const ds = await resolveDataset(req.query);
  if (!ds) return res.json({ state: 'no_dataset', evaluationStatus: 'not_configured', models: [] });

  const evals = await Evaluation.find({ datasetId: ds._id, status: 'completed' }).sort({ completedAt: -1 });
  const latestBy = new Map();
  for (const e of evals) if (!latestBy.has(e.model)) latestBy.set(e.model, e);
  const active = await Evaluation.findOne({ datasetId: ds._id, status: { $in: ['queued', 'running', 'failed'] } }).sort({ createdAt: -1 }).select('status error model');

  const model = pickModel(req.query) || evals[0]?.model || 'logistic_regression';
  const ev = latestBy.get(model) || null;
  const r = ev?.results?.[variant] || null;

  const models = Object.entries(MODELS).map(([key, m]) => {
    const e = latestBy.get(key);
    return { key, name: m.name, type: m.type, selected: key === model, evaluationStatus: e ? 'evaluated' : 'awaiting_evaluation', lastEvaluatedAt: e?.completedAt || null };
  });
  const comparison = Object.entries(MODELS).map(([key, m]) => {
    const rr = latestBy.get(key)?.results?.[variant];
    return { model: key, name: m.name, evaluated: !!rr, ...(rr ? { precision: rr.metrics.precision, recall: rr.metrics.recall, f1: rr.metrics.f1, prAuc: rr.metrics.prAuc } : { precision: null, recall: null, f1: null, prAuc: null }) };
  });

  const configured = latestBy.size > 0;
  res.json({
    state: configured ? 'configured' : 'not_configured',
    dataset: { id: ds._id, name: ds.name },
    evaluationStatus: configured ? 'completed' : 'not_configured',
    activeEvaluation: active ? { id: active._id, status: active.status, error: active.error, model: active.model } : null,
    banner: configured ? null : 'Evaluation not configured. No training or evaluation evidence has been supplied. Configure evaluation, or run an analysis first, to see real metrics.',
    models,
    selected: {
      model, modelName: MODELS[model].name, variant, variantLabel: variant === 'graph' ? 'Graph-enhanced' : 'Baseline',
      evaluationId: ev?._id || null,
      available: !!r,
      featureSet: r?.featureSet || null, featureSetLabel: r ? FEATURE_SETS[r.featureSet] : null,
      note: r ? THRESHOLD_NOTE(ev.config) : ev ? `This evaluation has no ${variant === 'graph' ? 'graph-enhanced' : 'baseline'} analysis. Run one and re-evaluate.` : 'Awaiting evaluation',
      warning: r?.warning || null,
      metrics: metricsOf(r),
      counts: r?.counts || null,
    },
    comparison,
    diagnostics: {
      confusionMatrix: r ? { ...r.confusion, labels: { actual: ['illicit', 'licit'], predicted: ['illicit', 'licit'] } } : null,
      prCurve: r ? { points: r.pr, baselinePrecision: r.counts.prevalence, auc: r.metrics.prAuc } : null,
      rocCurve: r ? { points: r.roc, auc: r.metrics.rocAuc } : null,
      comparisonChart: comparison.filter((c) => c.evaluated).map(({ model: m, name, precision, recall, f1, prAuc }) => ({ model: m, name, precision, recall, f1, prAuc })),
    },
  });
});

/** "A fair comparison" checklist: each item is computed from what was actually evaluated. */
function fairChecks(ev) {
  const b = ev?.results?.baseline, g = ev?.results?.graph;
  const both = !!(b && g);
  const mk = (key, label, ok, detail) => ({ key, label, status: !both ? 'not_evaluated' : ok ? 'met' : 'not_met', detail });
  return [
    mk('shared_split', 'Shared held-out split', both, both ? `Both feature sets are scored on test steps ${ev.config.testFromTimeStep}-${ev.config.testToTimeStep}.` : 'Needs a baseline and a graph-enhanced analysis.'),
    mk('same_test_set', 'Same test transactions', both && b.counts.testRows === g.counts.testRows && b.counts.positives === g.counts.positives, both ? `Baseline ${b.counts.testRows} rows / ${b.counts.positives} illicit; graph ${g.counts.testRows} / ${g.counts.positives}.` : 'Needs both variants.'),
    mk('same_model', 'Same model family', both, both ? `Both use ${MODELS[ev.model]?.name || ev.model}.` : 'Needs both variants.'),
    mk('same_threshold', 'Same decision threshold', both, both ? `Both use threshold ${ev.config.threshold}.` : 'Needs both variants.'),
    { key: 'label_free_graph_features', label: 'Graph features use no labels', status: 'by_design', detail: 'PageRank, degrees and communities are computed from edges only. Training on earlier time steps only is the model service’s responsibility and is not verified here.' },
  ];
}

function impact(ev) {
  const b = ev?.results?.baseline, g = ev?.results?.graph;
  if (!b || !g) return { state: 'not_evaluated', title: 'Graph feature impact: not yet evaluated', text: 'Run a baseline and a graph-enhanced analysis for the same model, then configure the evaluation to compare them.' };
  const d = delta(g.metrics.prAuc, b.metrics.prAuc);
  if (d === null) return { state: 'not_evaluated', title: 'Graph feature impact: not defined', text: 'PR-AUC is undefined for this test range.', prAucDelta: null };
  const state = d > EPS ? 'improved' : d < -EPS ? 'declined' : 'no_meaningful_change';
  const f1d = delta(g.metrics.f1, b.metrics.f1);
  const fmt = (x) => (x >= 0 ? '+' : '') + x.toFixed(3);
  const verb = { improved: 'improved', declined: 'decreased', no_meaningful_change: 'did not change meaningfully' }[state];
  return {
    state, prAucDelta: d, f1Delta: f1d,
    title: `Graph feature impact: ${state === 'improved' ? 'improvement' : state === 'declined' ? 'decline' : 'no meaningful change'}`,
    text: `PR-AUC ${verb} with graph features (${fmt(d)}${f1d === null ? '' : `, F1 ${fmt(f1d)}`}). This is one train/test split, not a significance test.`,
  };
}

/** GET /api/performance/comparison?datasetId=&model=      ("Baseline vs Graph-Enhanced" tab) */
exports.comparison = asyncHandler(async (req, res) => {
  const ds = await resolveDataset(req.query);
  if (!ds) return res.json({ state: 'no_dataset' });
  const evals = await Evaluation.find({ datasetId: ds._id, status: 'completed' }).sort({ completedAt: -1 }).select('model');
  const model = pickModel(req.query) || evals[0]?.model || 'logistic_regression';
  const ev = await latestCompleted(ds._id, model);
  const b = ev?.results?.baseline || null, g = ev?.results?.graph || null;
  const status = (r) => (r ? 'evaluated' : 'awaiting_evaluation');
  const rows = [['precision', 'Precision'], ['recall', 'Recall'], ['f1', 'F1-Score'], ['prAuc', 'PR-AUC']].map(([k, label]) => ({
    metric: k, label, baseline: b ? b.metrics[k] : null, graph: g ? g.metrics[k] : null, delta: delta(g?.metrics[k], b?.metrics[k]),
  }));
  res.json({
    state: ev ? 'configured' : 'not_configured',
    dataset: { id: ds._id, name: ds.name },
    model: { key: model, name: MODELS[model].name },
    evaluationId: ev?._id || null,
    baseline: { title: 'Baseline', description: 'Traditional transaction-level features, without graph-derived information or account-network features.', featureSet: b?.featureSet || null, featureSetLabel: b ? FEATURE_SETS[b.featureSet] : null, analysisId: b?.analysisId || null, status: status(b) },
    graphEnhanced: { title: 'Graph-Enhanced', description: 'Transaction-level features plus graph-derived features from account relationships and transaction networks.', featureSet: g?.featureSet || null, featureSetLabel: g ? FEATURE_SETS[g.featureSet] : null, analysisId: g?.analysisId || null, status: status(g), graphFeatures: ['pagerank', 'inDegree', 'outDegree', 'totalDegree', 'communityId', 'communitySize'] },
    featureSetPerformance: { note: ev ? THRESHOLD_NOTE(ev.config) : 'Both feature sets must be scored on the same transaction-level test split.', status: b && g ? 'evaluated' : 'not_evaluated', rows },
    impact: impact(ev),
    configuration: ev ? {
      trainingSteps: `${ds.summary?.timeStepMin}-${ev.config.trainThroughTimeStep}`, testingSteps: `${ev.config.testFromTimeStep}-${ev.config.testToTimeStep}`,
      dataSplitMethod: 'temporal', evaluationTarget: ev.config.target, threshold: ev.config.threshold,
      selectedFeaturesBaseline: b ? FEATURE_SETS[b.featureSet] : null, selectedFeaturesGraphEnhanced: g ? FEATURE_SETS[g.featureSet] : null,
      evaluationDate: ev.completedAt, testRows: b?.counts.testRows ?? g?.counts.testRows ?? null,
    } : null,
    fairComparison: fairChecks(ev),
  });
});
