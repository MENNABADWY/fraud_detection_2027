const { once } = require('events');
const Analysis = require('../models/Analysis');
const Dataset = require('../models/Dataset');
const TransactionResult = require('../models/TransactionResult');
const Edge = require('../models/Edge');
const Community = require('../models/Community');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { csvRow } = require('../utils/csvWriter');
const { parseGraphQuery, buildGraph, NODE_FIELDS, NODE_SIZE, NODE_COLOR, intParam } = require('../services/network.service');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RISK_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };

async function loadCompleted(id) {
  const a = await Analysis.findById(id);
  if (!a) throw new ApiError(404, 'Analysis not found', 'NOT_FOUND');
  if (a.status !== 'completed') throw new ApiError(409, `Analysis is ${a.status}, results are not available yet`, 'ANALYSIS_NOT_COMPLETE', { status: a.status });
  return a;
}
const paging = (q, def = 10) => ({
  page: intParam(q.page, 'page', 1, 1, 1e7),
  pageSize: intParam(q.pageSize, 'pageSize', def, 1, 100),
});
const pageMeta = (total, page, pageSize, n) => ({
  page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)),
  from: total ? (page - 1) * pageSize + 1 : 0, to: (page - 1) * pageSize + n,
});

// GET /api/analyses/:id/network/overview -> header line + 4 cards + filter bar options
exports.overview = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const ds = await Dataset.findById(a.datasetId).select('name');
  const s = a.summary;
  res.json({
    analysisId: a._id,
    dataset: ds ? { id: ds._id, name: ds.name } : null,
    lastAnalysisAt: a.completedAt,
    status: 'completed',
    cards: {
      nodes: { count: s.totalTransactions, note: 'Each transaction is a node in the graph' },
      edges: { count: s.totalEdges, note: 'Directed connections between transactions' },
      communities: { count: s.communities, note: 'Groups of closely connected transactions' },
      flagged: { count: s.predictedIllicit, note: `Model prediction · risk score ≥ ${a.settings.threshold}` },
    },
    filterOptions: {
      timeSteps: (a.byTimeStep || []).map((t) => t.timeStep),
      nodeSize: NODE_SIZE, nodeColor: NODE_COLOR, hops: [1, 2],
      defaults: { hops: 1, nodeSize: 'pagerank', nodeColor: 'prediction', maxNodes: 60 },
    },
    sidebar: { riskAlerts: s.predictedIllicit },
  });
});

// GET /api/analyses/:id/network/suggestions?search=&limit= -> "Recent Transaction ID" dropdown (autocomplete)
exports.suggestions = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const limit = intParam(req.query.limit, 'limit', 10, 1, 50);
  const search = String(req.query.search || '').trim();
  if (search.length > 64) throw new ApiError(400, 'search must be at most 64 characters', 'INVALID_QUERY');
  const f = { analysisId: a._id };
  if (search) f.transactionId = { $regex: '^' + escapeRegex(search), $options: 'i' };
  else f.prediction = 'illicit';
  const items = await TransactionResult.find(f).sort(search ? { transactionId: 1 } : { score: -1, transactionId: 1 }).limit(limit)
    .select('transactionId timeStep prediction score communityId -_id').lean();
  res.json({ items, mode: search ? 'prefix' : 'top_flagged' });
});

// GET /api/analyses/:id/network/graph?transactionId=|communityId=&hops=&timeStep=&maxNodes=&nodeSize=&nodeColor=
exports.graph = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  res.json({ analysisId: a._id, ...(await buildGraph(a, parseGraphQuery(req.query))) });
});

// GET /api/analyses/:id/network/transactions/:transactionId -> "Selected Transaction" panel
exports.selected = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const t = await TransactionResult.findOne({ analysisId: a._id, transactionId: req.params.transactionId }).select(NODE_FIELDS).lean();
  if (!t) throw new ApiError(404, 'Transaction not found in this analysis', 'NOT_FOUND');
  const c = t.communityId ? await Community.findOne({ analysisId: a._id, communityId: t.communityId }).select('size -_id').lean() : null;
  res.json({
    transactionId: t.transactionId, timeStep: t.timeStep, prediction: t.prediction,
    status: t.prediction === 'illicit' ? 'flagged' : 'not_flagged', modelPrediction: t.prediction === 'illicit' ? 'Model flagged' : 'Model not flagged',
    riskLevel: t.riskLevel, riskScore: t.score, riskScoreMax: 1,
    riskNote: 'Anomaly score, not a fraud probability', knownLabel: t.label,
    network: { pagerank: t.pagerank, inDegree: t.inDegree, outDegree: t.outDegree, totalDegree: t.totalDegree, communityId: t.communityId, communitySize: c?.size ?? 1 },
  });
});

// GET /api/analyses/:id/network/transactions/:transactionId/neighbors?direction=&sort=&order=&page=&pageSize=
// "Transaction neighborhood" table. direction: incoming = neighbor -> selected, outgoing = selected -> neighbor
exports.neighbors = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const tid = req.params.transactionId;
  const center = await TransactionResult.findOne({ analysisId: a._id, transactionId: tid }).select('transactionId communityId -_id').lean();
  if (!center) throw new ApiError(404, 'Transaction not found in this analysis', 'NOT_FOUND');

  const direction = req.query.direction || 'all';
  if (!['all', 'incoming', 'outgoing'].includes(direction)) throw new ApiError(400, 'direction must be all, incoming or outgoing', 'INVALID_QUERY');
  const sort = req.query.sort || 'score';
  if (!['score', 'timeStep', 'transactionId'].includes(sort)) throw new ApiError(400, 'sort must be score, timeStep or transactionId', 'INVALID_QUERY');
  const order = req.query.order || (sort === 'transactionId' ? 'asc' : 'desc');
  if (!['asc', 'desc'].includes(order)) throw new ApiError(400, 'order must be asc or desc', 'INVALID_QUERY');
  const { page, pageSize } = paging(req.query);

  const CAP = 5000;
  const [inc, out] = await Promise.all([
    direction === 'outgoing' ? [] : Edge.find({ analysisId: a._id, target: tid }).limit(CAP).select('source -_id').lean(),
    direction === 'incoming' ? [] : Edge.find({ analysisId: a._id, source: tid }).limit(CAP).select('target -_id').lean(),
  ]);
  const rel = new Map(); // neighbor id -> direction (a neighbor can be both; incoming is listed once per direction)
  const links = [...inc.map((e) => ({ id: e.source, direction: 'incoming' })), ...out.map((e) => ({ id: e.target, direction: 'outgoing' }))];
  const rows = await TransactionResult.find({ analysisId: a._id, transactionId: { $in: [...new Set(links.map((l) => l.id))] } })
    .select('transactionId timeStep prediction score riskLevel communityId -_id').lean();
  const by = new Map(rows.map((r) => [r.transactionId, r]));
  const dir = order === 'asc' ? 1 : -1;
  const key = { score: (r) => r.score, timeStep: (r) => r.timeStep, transactionId: (r) => r.transactionId }[sort];
  const items = links.filter((l) => by.has(l.id)).map((l) => {
    const r = by.get(l.id);
    return {
      transactionId: r.transactionId, timeStep: r.timeStep, prediction: r.prediction,
      modelPrediction: r.prediction === 'illicit' ? 'Model flagged' : 'Model not flagged',
      score: r.score, riskLevel: r.riskLevel, communityId: r.communityId,
      direction: l.direction, directionLabel: l.direction === 'incoming' ? 'Incoming → selected' : 'Selected → outgoing',
    };
  }).sort((x, y) => { const kx = key(x), ky = key(y); return (kx < ky ? -1 : kx > ky ? 1 : x.transactionId < y.transactionId ? -1 : 1) * dir; });
  const slice = items.slice((page - 1) * pageSize, page * pageSize);
  res.json({
    transactionId: tid, counts: { incoming: inc.length, outgoing: out.length, total: items.length },
    caption: `Direct connections around ${tid} · Showing ${slice.length} of ${items.length} connected transactions`,
    truncated: inc.length >= CAP || out.length >= CAP,
    items: slice, ...pageMeta(items.length, page, pageSize, slice.length),
  });
});

// GET /api/analyses/:id/network/communities?sort=&order=&minFlagged=&page=&pageSize=
exports.communities = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const SORTS = { flagged: 'flaggedCount', size: 'size', avgScore: 'avgScore', maxScore: 'maxScore', id: 'communityId' };
  const sort = req.query.sort || 'flagged';
  if (!SORTS[sort]) throw new ApiError(400, `sort must be one of ${Object.keys(SORTS).join(', ')}`, 'INVALID_QUERY');
  const order = req.query.order || (sort === 'id' ? 'asc' : 'desc');
  if (!['asc', 'desc'].includes(order)) throw new ApiError(400, 'order must be asc or desc', 'INVALID_QUERY');
  const minFlagged = intParam(req.query.minFlagged, 'minFlagged', 0, 0, 1e9);
  const { page, pageSize } = paging(req.query);
  const f = { analysisId: a._id, flaggedCount: { $gte: minFlagged } };
  const [total, items] = await Promise.all([
    Community.countDocuments(f),
    Community.find(f).sort({ [SORTS[sort]]: order === 'asc' ? 1 : -1, communityId: 1 }).skip((page - 1) * pageSize).limit(pageSize).select('-_id -analysisId').lean(),
  ]);
  res.json({ items, ...pageMeta(total, page, pageSize, items.length) });
});

// GET /api/analyses/:id/network/communities/:communityId -> community summary (+ risk mix, time steps)
exports.community = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const cid = req.params.communityId;
  const c = await Community.findOne({ analysisId: a._id, communityId: cid }).select('-_id -analysisId').lean();
  if (!c) throw new ApiError(404, 'Community not found in this analysis', 'NOT_FOUND');
  // plain $group (portable): one row per risk level x known label, folded in JS
  const groups = await TransactionResult.aggregate([
    { $match: { analysisId: a._id, communityId: cid } },
    { $group: { _id: { risk: '$riskLevel', label: '$label' }, n: { $sum: 1 } } },
  ]);
  const riskCounts = { high: 0, medium: 0, low: 0 };
  const knownLabels = { illicit: 0, licit: 0, unknown: 0 };
  for (const g of groups) {
    if (riskCounts[g._id.risk] !== undefined) riskCounts[g._id.risk] += g.n;
    if (knownLabels[g._id.label] !== undefined) knownLabels[g._id.label] += g.n;
  }
  const [first, last] = await Promise.all([
    TransactionResult.findOne({ analysisId: a._id, communityId: cid }).sort({ timeStep: 1 }).select('timeStep -_id').lean(),
    TransactionResult.findOne({ analysisId: a._id, communityId: cid }).sort({ timeStep: -1 }).select('timeStep -_id').lean(),
  ]);
  const top = await TransactionResult.findOne({ analysisId: a._id, communityId: cid }).sort({ pagerank: -1, transactionId: 1 }).select('transactionId pagerank score -_id').lean();
  res.json({
    ...c,
    flaggedPct: c.size ? Math.round((c.flaggedCount / c.size) * 10000) / 100 : 0,
    riskCounts, knownLabels,
    timeSteps: first ? { min: first.timeStep, max: last.timeStep } : null,
    mostCentral: top,
    note: 'Risk scores are model anomaly scores, not probabilities of fraud',
  });
});

// GET /api/analyses/:id/network/communities/:communityId/members?selected=&riskLevel=&sort=&order=&page=&pageSize=
// "Community members" table. The dataset has transactions (no account entity), so members are transactions.
exports.members = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const cid = req.params.communityId;
  const SORTS = { score: 'score', timeStep: 'timeStep', transactionId: 'transactionId', pagerank: 'pagerank' };
  const sort = req.query.sort || 'score';
  if (!SORTS[sort]) throw new ApiError(400, `sort must be one of ${Object.keys(SORTS).join(', ')}`, 'INVALID_QUERY');
  const order = req.query.order || (sort === 'transactionId' ? 'asc' : 'desc');
  if (!['asc', 'desc'].includes(order)) throw new ApiError(400, 'order must be asc or desc', 'INVALID_QUERY');
  const { page, pageSize } = paging(req.query);
  const f = { analysisId: a._id, communityId: cid };
  if (req.query.riskLevel && req.query.riskLevel !== 'all') {
    if (!RISK_LABEL[req.query.riskLevel]) throw new ApiError(400, 'riskLevel must be high, medium or low', 'INVALID_QUERY');
    f.riskLevel = req.query.riskLevel;
  }
  const community = await Community.findOne({ analysisId: a._id, communityId: cid }).select('size -_id').lean();
  if (!community) throw new ApiError(404, 'Community not found in this analysis', 'NOT_FOUND');
  const [total, rows] = await Promise.all([
    TransactionResult.countDocuments(f),
    TransactionResult.find(f).sort({ [SORTS[sort]]: order === 'asc' ? 1 : -1, transactionId: 1 }).skip((page - 1) * pageSize).limit(pageSize)
      .select('transactionId timeStep prediction score riskLevel communityId -_id').lean(),
  ]);
  const selected = req.query.selected ? String(req.query.selected) : null;
  const items = rows.map((r) => ({
    transactionId: r.transactionId, timeStep: r.timeStep, prediction: r.prediction,
    riskLevel: r.riskLevel || 'unknown', riskLabel: RISK_LABEL[r.riskLevel] || 'Unknown', score: r.score,
    communityId: r.communityId, context: r.transactionId === selected ? 'selected' : 'member',
    contextLabel: r.transactionId === selected ? 'Selected transaction' : 'Member transaction',
  }));
  res.json({
    communityId: cid, communitySize: community.size,
    caption: `All ${community.size} transactions in ${cid}. Risk is a configured score band, not a probability of fraud.`,
    items, ...pageMeta(total, page, pageSize, items.length),
  });
});

// GET /api/analyses/:id/network/export?<same params as /network/graph>&format=json|csv&part=nodes|edges
// "Export Network": exports the CURRENT VIEW (same filters as the graph). Larger cap than the on-screen graph.
exports.exportNetwork = asyncHandler(async (req, res) => {
  const a = await loadCompleted(req.params.id);
  const format = req.query.format || 'json';
  const part = req.query.part || 'nodes';
  if (!['json', 'csv'].includes(format)) throw new ApiError(400, 'format must be json or csv', 'INVALID_QUERY');
  if (!['nodes', 'edges'].includes(part)) throw new ApiError(400, 'part must be nodes or edges', 'INVALID_QUERY');
  const g = await buildGraph(a, parseGraphQuery(req.query, { maxNodesDefault: 500, maxNodesCap: 5000 }));
  const day = new Date().toISOString().slice(0, 10);
  const tag = g.view.type === 'community' ? g.view.communityId : g.view.transactionId || 'network';
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Nodes, X-Total-Edges, X-Truncated');
  res.setHeader('X-Total-Nodes', String(g.nodes.length));
  res.setHeader('X-Total-Edges', String(g.edges.length));
  res.setHeader('X-Truncated', String(g.truncated));
  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="network-${tag}-${day}.json"`);
    const nodes = g.nodes.map(({ size, colorKey, ...n }) => n);
    return res.send(JSON.stringify({
      meta: { analysisId: a._id, model: a.model, featureSet: a.featureSet, generatedAt: new Date().toISOString(), view: g.view, truncated: g.truncated, maxNodes: g.maxNodes },
      nodes, edges: g.edges,
    }, null, 2));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="network-${part}-${tag}-${day}.csv"`);
  if (part === 'nodes') {
    res.write('\uFEFF' + csvRow(['transaction_id', 'time_step', 'prediction', 'risk_score', 'risk_level', 'community_id', 'pagerank', 'in_degree', 'out_degree', 'total_degree', 'known_label', 'is_selected']));
    for (const n of g.nodes) res.write(csvRow([n.id, n.timeStep, n.prediction, n.score === undefined ? null : Number(n.score.toFixed(6)), n.riskLevel, n.communityId, Number((n.pagerank ?? 0).toFixed(8)), n.inDegree, n.outDegree, n.totalDegree, n.knownLabel, n.isCenter ? 'true' : 'false']));
  } else {
    res.write('\uFEFF' + csvRow(['source_id', 'target_id']));
    for (const e of g.edges) res.write(csvRow([e.source, e.target]));
  }
  res.end();
});
