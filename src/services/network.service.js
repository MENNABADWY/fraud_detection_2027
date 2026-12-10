const TransactionResult = require('../models/TransactionResult');
const Edge = require('../models/Edge');
const Community = require('../models/Community');
const ApiError = require('../utils/ApiError');

const bad = (m) => new ApiError(400, m, 'INVALID_QUERY');
const NODE_SIZE = ['pagerank', 'degree', 'score', 'fixed'];
const NODE_COLOR = ['prediction', 'riskLevel', 'community', 'knownLabel'];
const NODE_FIELDS = 'transactionId timeStep label score prediction riskLevel communityId pagerank inDegree outDegree totalDegree -_id';

function intParam(v, name, def, min, max) {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} must be an integer between ${min} and ${max}`);
  return n;
}

/** Parses the Network explorer filter bar. Shared by the graph route and the export route. */
function parseGraphQuery(q = {}, { maxNodesDefault = 60, maxNodesCap = 300 } = {}) {
  const out = {
    transactionId: q.transactionId ? String(q.transactionId).trim() : null,
    communityId: q.communityId && q.communityId !== 'all' ? String(q.communityId) : null,
    hops: intParam(q.hops, 'hops', 1, 1, 2),
    maxNodes: intParam(q.maxNodes, 'maxNodes', maxNodesDefault, 5, maxNodesCap),
    timeStep: q.timeStep === undefined || q.timeStep === '' || q.timeStep === 'all' ? null : intParam(q.timeStep, 'timeStep', null, -1e9, 1e9),
    nodeSize: q.nodeSize || 'pagerank',
    nodeColor: q.nodeColor || 'prediction',
  };
  if (out.transactionId && out.transactionId.length > 128) throw bad('transactionId is too long');
  if (out.communityId && !/^C-\d{3,}$/.test(out.communityId)) throw bad('communityId must look like C-018');
  if (out.transactionId && out.communityId) throw bad('Use either transactionId or communityId, not both');
  if (!NODE_SIZE.includes(out.nodeSize)) throw bad(`nodeSize must be one of ${NODE_SIZE.join(', ')}`);
  if (!NODE_COLOR.includes(out.nodeColor)) throw bad(`nodeColor must be one of ${NODE_COLOR.join(', ')}`);
  return out;
}

const statusOf = (n) => (!n ? 'not_scored' : n.prediction === 'illicit' ? 'flagged' : 'not_flagged');

function toNode(n, centerId) {
  return {
    id: n.transactionId, timeStep: n.timeStep, status: statusOf(n), prediction: n.prediction, score: n.score,
    riskLevel: n.riskLevel, knownLabel: n.label, communityId: n.communityId,
    pagerank: n.pagerank, inDegree: n.inDegree, outDegree: n.outDegree, totalDegree: n.totalDegree,
    isCenter: n.transactionId === centerId,
  };
}

/** Adds the visual hints the UI needs ("Node size: PageRank", "Node color: Model prediction"). */
function decorate(nodes, { nodeSize, nodeColor }) {
  const val = (n) => (nodeSize === 'pagerank' ? n.pagerank : nodeSize === 'degree' ? n.totalDegree : nodeSize === 'score' ? n.score : 1) || 0;
  let lo = Infinity, hi = -Infinity;
  for (const n of nodes) { const v = val(n); if (v < lo) lo = v; if (v > hi) hi = v; }
  for (const n of nodes) {
    n.size = nodeSize === 'fixed' || hi === lo ? 0.5 : Math.round(((val(n) - lo) / (hi - lo)) * 1000) / 1000; // 0-1, UI maps to px
    n.colorKey = nodeColor === 'prediction' ? n.status : nodeColor === 'riskLevel' ? n.riskLevel || 'none' : nodeColor === 'community' ? n.communityId || 'none' : n.knownLabel;
  }
  return nodes;
}

async function resolveCenter(analysis, p) {
  if (p.transactionId) {
    const c = await TransactionResult.findOne({ analysisId: analysis._id, transactionId: p.transactionId }).select(NODE_FIELDS).lean();
    if (!c) throw new ApiError(404, 'Transaction not found in this analysis', 'NOT_FOUND');
    return c;
  }
  // default view: the highest-scoring flagged transaction that actually has connections (an isolated node makes an empty graph)
  const f = { analysisId: analysis._id, prediction: 'illicit' };
  if (p.timeStep !== null) f.timeStep = p.timeStep;
  const pick = (extra) => TransactionResult.findOne({ ...extra }).sort({ score: -1, transactionId: 1 }).select(NODE_FIELDS).lean();
  let c = await pick({ ...f, totalDegree: { $gt: 0 } });
  if (!c) c = await pick(f);
  if (!c) c = await pick({ analysisId: analysis._id, ...(p.timeStep !== null ? { timeStep: p.timeStep } : {}), totalDegree: { $gt: 0 } });
  if (!c && p.timeStep !== null) c = await pick({ analysisId: analysis._id, timeStep: p.timeStep });
  return c; // may be null for an empty analysis
}

async function bfsNeighborhood(analysis, center, p) {
  const aid = analysis._id;
  const keep = new Map([[center.transactionId, center]]);
  let frontier = [center.transactionId];
  let truncated = false;
  for (let hop = 0; hop < p.hops && frontier.length; hop++) {
    const edges = await Edge.find({ analysisId: aid, $or: [{ source: { $in: frontier } }, { target: { $in: frontier } }] }).limit(20000).select('source target -_id').lean();
    if (edges.length >= 20000) truncated = true;
    const cand = new Set();
    for (const e of edges) { if (!keep.has(e.source)) cand.add(e.source); if (!keep.has(e.target)) cand.add(e.target); }
    if (!cand.size) break;
    const rows = await TransactionResult.find({ analysisId: aid, transactionId: { $in: [...cand] } }).select(NODE_FIELDS).lean();
    let usable = p.timeStep !== null ? rows.filter((r) => r.timeStep === p.timeStep) : rows;
    const room = p.maxNodes - keep.size;
    if (usable.length > room) { truncated = true; usable = usable.sort((a, b) => b.score - a.score || (a.transactionId < b.transactionId ? -1 : 1)).slice(0, Math.max(room, 0)); }
    frontier = [];
    for (const r of usable) { keep.set(r.transactionId, r); frontier.push(r.transactionId); }
    if (keep.size >= p.maxNodes) break;
  }
  return { keep, truncated };
}

async function communityMembers(analysis, communityId, p) {
  const aid = analysis._id;
  const total = await TransactionResult.countDocuments({ analysisId: aid, communityId });
  if (!total) throw new ApiError(404, 'Community not found in this analysis', 'NOT_FOUND');
  let rows = await TransactionResult.find({ analysisId: aid, communityId }).sort({ score: -1, transactionId: 1 }).limit(p.maxNodes).select(NODE_FIELDS).lean();
  return { keep: new Map(rows.map((r) => [r.transactionId, r])), truncated: total > rows.length, total };
}

/**
 * Builds the subgraph for the "Transaction network" panel (and the export).
 * View = a transaction's 1-2 hop neighborhood, or a whole community (largest members first, capped).
 */
async function buildGraph(analysis, p) {
  const aid = analysis._id;
  let center = null, keep, truncated, view;
  if (p.communityId) {
    ({ keep, truncated } = await communityMembers(analysis, p.communityId, p));
    view = { type: 'community', communityId: p.communityId };
  } else {
    center = await resolveCenter(analysis, p);
    if (!center) return { view: { type: 'empty' }, nodes: [], edges: [], truncated: false, stats: { nodes: 0, edges: 0, communities: 0 } };
    ({ keep, truncated } = await bfsNeighborhood(analysis, center, p));
    view = { type: 'transaction', transactionId: center.transactionId, hops: p.hops, communityId: center.communityId };
  }
  const ids = [...keep.keys()];
  const edges = await Edge.find({ analysisId: aid, source: { $in: ids }, target: { $in: ids } }).select('source target -_id').lean();
  const nodes = decorate(ids.map((id) => toNode(keep.get(id), center?.transactionId)), p);
  const communities = new Set(nodes.map((n) => n.communityId).filter(Boolean));
  const label = view.type === 'community'
    ? `Current view: ${view.communityId} · community`
    : `Current view: ${view.communityId ? view.communityId + ' · ' : ''}${p.hops}-hop neighbor${p.hops > 1 ? 's' : ''}`;
  return {
    view: { ...view, label, timeStep: p.timeStep, nodeSize: p.nodeSize, nodeColor: p.nodeColor },
    nodes, edges: edges.map((e) => ({ source: e.source, target: e.target })), truncated,
    maxNodes: p.maxNodes,
    stats: { nodes: nodes.length, edges: edges.length, communities: communities.size },
    caption: `${nodes.length} transactions · ${edges.length} directed relationships · ${communities.size} ${communities.size === 1 ? 'community' : 'communities'}`,
    legend: { flagged: 'Model flagged', not_flagged: 'Model not flagged', not_scored: 'Not scored' },
  };
}

module.exports = { parseGraphQuery, buildGraph, NODE_FIELDS, NODE_SIZE, NODE_COLOR, statusOf, toNode, intParam };
