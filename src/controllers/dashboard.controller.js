const Dataset = require('../models/Dataset');
const Analysis = require('../models/Analysis');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { MODELS, FEATURE_SETS } = require('../utils/constants');

const pct = (n, d) => (d ? Math.round((n / d) * 10000) / 100 : 0);

/**
 * GET /api/dashboard[?datasetId=&analysisId=]
 * state: "no_dataset"  -> empty "Upload your data" screen
 *        "no_analysis" -> dataset exists but nothing completed yet (see activeAnalysis / dataset.status)
 *        "analyzed"    -> "Analysis overview" screen
 * Defaults to the latest dataset and its latest completed analysis.
 */
exports.get = asyncHandler(async (req, res) => {
  const datasets = await Dataset.find().sort({ createdAt: -1 }).limit(100).select('name status updatedAt');
  const datasetOptions = datasets.map((d) => ({ id: d._id, name: d.name, status: d.status }));
  if (!datasets.length) return res.json({ state: 'no_dataset', datasets: [], lastAnalysisAt: null, sidebar: { riskAlerts: 0 } });

  let analysis = null;
  let ds = null;
  if (req.query.analysisId) {
    analysis = await Analysis.findOne({ _id: req.query.analysisId, status: 'completed' });
    if (!analysis) throw new ApiError(404, 'Completed analysis not found', 'NOT_FOUND');
    ds = datasets.find((d) => String(d._id) === String(analysis.datasetId)) || (await Dataset.findById(analysis.datasetId));
  } else {
    ds = req.query.datasetId ? datasets.find((d) => String(d._id) === req.query.datasetId) : datasets[0];
    if (!ds) throw new ApiError(404, 'Dataset not found', 'NOT_FOUND');
    analysis = await Analysis.findOne({ datasetId: ds._id, status: 'completed' }).sort({ completedAt: -1 });
  }

  const base = { datasets: datasetOptions, dataset: { id: ds._id, name: ds.name, status: ds.status } };

  if (!analysis) {
    const active = await Analysis.findOne({ datasetId: ds._id, status: { $in: ['queued', 'running', 'failed'] } })
      .sort({ createdAt: -1 }).select('status stage progress message error model featureSet');
    return res.json({ state: 'no_analysis', ...base, activeAnalysis: active, lastAnalysisAt: null, sidebar: { riskAlerts: 0 } });
  }

  const s = analysis.summary;
  const total = s.totalTransactions;
  const lc = s.labelCounts;
  const recent = await Analysis.find({ datasetId: ds._id, status: 'completed' }).sort({ completedAt: -1 }).limit(5)
    .select('model featureSet completedAt evaluationStatus');

  res.json({
    state: 'analyzed',
    ...base,
    analysisId: analysis._id,
    lastAnalysisAt: analysis.completedAt,
    cards: {
      totalTransactions: total,
      totalEdges: s.totalEdges,
      timeSteps: s.timeSteps,
      illicit: { count: lc.illicit, pct: pct(lc.illicit, total) },
      unknown: { count: lc.unknown, pct: pct(lc.unknown, total) },
    },
    classDistribution: {
      total,
      items: ['licit', 'illicit', 'unknown'].map((k) => ({ label: k, count: lc[k], pct: pct(lc[k], total) })),
    },
    transactionsOverTime: analysis.byTimeStep, // [{ timeStep, total, flagged }]
    riskOverview: { flaggedPct: s.modelFlaggedPct, flagged: s.predictedIllicit, nonFlagged: s.predictedLicit },
    recentAnalyses: recent.map((r) => ({
      id: r._id,
      modelName: MODELS[r.model]?.name || r.model,
      featureSet: r.featureSet,
      featureSetLabel: FEATURE_SETS[r.featureSet] || r.featureSet,
      analysisDate: r.completedAt,
      evaluationStatus: r.evaluationStatus, // not_configured | completed
    })),
    sidebar: { riskAlerts: s.predictedIllicit },
    footer: `${total.toLocaleString('en-US')} transactions | ${s.totalEdges.toLocaleString('en-US')} graph edges | ${s.timeSteps} time steps`,
  });
});
