const { once } = require('events');
const Analysis = require('../models/Analysis');
const TransactionResult = require('../models/TransactionResult');
const Community = require('../models/Community');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { csvRow } = require('../utils/csvWriter');
const { FEATURE_SETS } = require('../utils/constants');
const { buildTransactionQuery, PREDICTIONS, RISK_LEVELS, SORT_FIELDS } = require('../services/transactions.query');

const pct = (n, d) => (d ? Math.round((n / d) * 10000) / 100 : 0);

async function loadCompleted(id) {
  const a = await Analysis.findById(id);
  if (!a) throw new ApiError(404, 'Analysis not found', 'NOT_FOUND');
  if (a.status !== 'completed') throw new ApiError(409, `Analysis is ${a.status}, results are not available yet`, 'ANALYSIS_NOT_COMPLETE', { status: a.status });
  return a;
}

// GET /api/analyses/:id/alerts/summary  -> the 4 cards + "Model Information" panel
exports.summary = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const s = a.summary;
  const t = a.settings.threshold;
  const b = a.settings.riskBands;
  res.json({
    analysisId: a._id,
    status: 'complete',
    completedAt: a.completedAt,
    cards: {
      totalScored: { count: s.totalScored, note: 'Transactions scored in this analysis', rule: 'All predictions' },
      predictedIllicit: { count: s.predictedIllicit, pct: pct(s.predictedIllicit, s.totalScored), note: `${pct(s.predictedIllicit, s.totalScored)}% of scored transactions`, rule: `Risk score ≥ ${t}` },
      predictedLicit: { count: s.predictedLicit, pct: pct(s.predictedLicit, s.totalScored), note: `${pct(s.predictedLicit, s.totalScored)}% of scored transactions`, rule: `Risk score < ${t}` },
      highRisk: { count: s.highRiskPredicted, pct: pct(s.highRiskPredicted, s.predictedIllicit), note: `${pct(s.highRiskPredicted, s.predictedIllicit)}% of predicted illicit transactions`, rule: `Configured risk score ≥ ${b.high}` },
    },
    modelInfo: {
      name: a.modelInfo?.name || a.model,
      version: a.modelInfo?.version,
      runId: a.modelInfo?.runId,
      source: a.modelInfo?.source,
      featureSet: a.featureSet,
      featureSetLabel: FEATURE_SETS[a.featureSet],
      threshold: t,
      riskBands: b,
      scoreNote: 'Anomaly score 0–1 · Higher = more anomalous, not a fraud probability',
      bandsNote: `High ≥ ${b.high} · Medium ${b.medium}–${b.high} · Low < ${b.medium}. Risk bands are separate from the model prediction threshold (${t}).`,
    },
    sidebarBadge: s.predictedIllicit,
  });
});

// GET /api/analyses/:id/alerts/filters  -> options for the filter bar dropdowns
exports.filters = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const [communities, totalCommunities] = await Promise.all([
    Community.find({ analysisId: a._id, flaggedCount: { $gt: 0 } }).sort({ flaggedCount: -1, size: -1 }).limit(200).select('communityId size flaggedCount -_id').lean(),
    Community.countDocuments({ analysisId: a._id }),
  ]);
  res.json({
    timeSteps: (a.byTimeStep || []).map((t) => t.timeStep),
    predictions: PREDICTIONS,
    riskLevels: RISK_LEVELS,
    sortOptions: Object.keys(SORT_FIELDS),
    communities, // communities with at least one flagged member, most flagged first (max 200)
    totalCommunities,
  });
});

// GET /api/analyses/:id/transactions?...  -> the results table
exports.list = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const { filter, sort, page, pageSize } = buildTransactionQuery(a._id, req.query);
  const skip = (page - 1) * pageSize;
  const [total, items] = await Promise.all([
    TransactionResult.countDocuments(filter),
    TransactionResult.find(filter).sort(sort).skip(skip).limit(pageSize)
      .select('transactionId timeStep prediction score riskLevel communityId -_id').lean(),
  ]);
  res.json({
    items, page, pageSize, total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    from: total ? skip + 1 : 0,
    to: skip + items.length,
  });
});

// GET /api/analyses/:id/transactions/export?...  -> CSV of the CURRENT FILTERED VIEW (page params ignored)
exports.exportCsv = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const { filter, sort } = buildTransactionQuery(a._id, req.query);
  const total = await TransactionResult.countDocuments(filter);

  const day = new Date().toISOString().slice(0, 10);
  res.status(200);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="risk-alerts-${a.model}-${day}.csv"`);
  res.setHeader('X-Total-Rows', String(total));
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Rows');

  let buf = ['\uFEFF' + csvRow(['transaction_id', 'time_step', 'prediction', 'risk_score', 'risk_level', 'community_id', 'pagerank', 'in_degree', 'out_degree', 'total_degree', 'known_label'])];
  const flush = async () => {
    if (!buf.length) return;
    const ok = res.write(buf.join(''));
    buf = [];
    if (!ok && !res.destroyed) await Promise.race([once(res, 'drain'), once(res, 'close')]);
  };
  try {
    const cursor = TransactionResult.find(filter).sort(sort)
      .select('transactionId timeStep prediction score riskLevel communityId pagerank inDegree outDegree totalDegree label -_id').lean().cursor();
    for await (const d of cursor) {
      if (res.destroyed) break;
      buf.push(csvRow([d.transactionId, d.timeStep, d.prediction, Number(d.score.toFixed(6)), d.riskLevel, d.communityId, Number((d.pagerank ?? 0).toFixed(8)), d.inDegree, d.outDegree, d.totalDegree, d.label]));
      if (buf.length >= 1000) await flush();
    }
    await flush();
    res.end();
  } catch (e) {
    console.error('export failed', e);
    res.destroy(e); // headers already sent; abort so the client sees a failed download
  }
});

// GET /api/analyses/:id/transactions/:transactionId  -> the "selected transaction" panel
exports.detail = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const t = await TransactionResult.findOne({ analysisId: a._id, transactionId: req.params.transactionId }).select('-_id -analysisId -datasetId').lean();
  if (!t) throw new ApiError(404, 'Transaction not found in this analysis', 'NOT_FOUND');
  const community = t.communityId ? await Community.findOne({ analysisId: a._id, communityId: t.communityId }).select('-_id -analysisId').lean() : null;
  const threshold = a.settings.threshold;
  const exceeds = t.score >= threshold;
  res.json({
    transactionId: t.transactionId,
    timeStep: t.timeStep,
    prediction: t.prediction,
    riskLevel: t.riskLevel,
    score: t.score,
    knownLabel: t.label, // ground truth: licit | illicit | unknown
    headline: `${t.score.toFixed(2)} risk score · ${exceeds ? 'exceeds' : 'is below'} the ${threshold} prediction threshold`,
    threshold,
    exceedsThreshold: exceeds,
    communityId: t.communityId,
    network: {
      pagerank: t.pagerank, inDegree: t.inDegree, outDegree: t.outDegree, totalDegree: t.totalDegree,
      communitySize: community?.size ?? 1,
    },
    community,
  });
});
