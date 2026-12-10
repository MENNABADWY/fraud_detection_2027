const { computeGraphMetrics } = require('./graph.service');
const { openCsv } = require('./csv');
async function* dataRows(file) {
  let header = null;
  for await (const rec of openCsv(file)) {
    if (!header) { header = rec.map((s) => s.trim()); continue; }
    yield { header, rec };
  }
}

const riskLevelOf = (score, b) => (score >= b.high ? 'high' : score >= b.medium ? 'medium' : 'low');

/**
 * Runs: labels -> graph -> PageRank/degree/communities -> batched model scoring.
 * sink = { edges(batch), results(batch) }  (Mongo in production, memory in tests)
 * onStage(stage, progress, message) reports progress.
 */
async function computeAnalysis({
  analysisId,
  paths,
  settings,
  model,
  featureSet,
  labelCounts,
  modelClient,
  sink,
  onStage,
  batchSize = 1000
}) {
  const stage = (s, p, m) => onStage && onStage(s, p, m);

  // 1. ground-truth labels
  stage('loading_data', 2, 'Reading class labels');
  const labels = new Map();
  let li, lc;
  for await (const { header, rec } of dataRows(paths.classes)) {
    if (li === undefined) { li = header.indexOf('transaction_id'); lc = header.indexOf('class'); }
    labels.set(rec[li].trim(), rec[lc].trim());
  }

  // 2. transaction ids
  stage('loading_data', 6, 'Indexing transactions');
  const ids = [];
  let ti;
  for await (const { header, rec } of dataRows(paths.transactions)) {
    if (ti === undefined) ti = header.indexOf('transaction_id');
    ids.push(rec[ti].trim());
  }

  // 3. edges (kept in memory for the graph, persisted in batches for the network explorer)
  stage('building_graph', 12, 'Building transaction graph');
  const edges = [];
  let si, di, eb = [];
  for await (const { header, rec } of dataRows(paths.edges)) {
    if (si === undefined) { si = header.indexOf('source_id'); di = header.indexOf('target_id'); }
    const s = rec[si].trim(), t = rec[di].trim();
    edges.push([s, t]);
    eb.push({ source: s, target: t });
    if (eb.length >= 5000) { await sink.edges(eb); eb = []; }
  }
  if (eb.length) await sink.edges(eb);

  // 4. graph metrics
  stage('graph_metrics', 25, 'Computing PageRank, degrees and communities');
  const remoteGraph = await modelClient.prepareGraph?.({
    analysisId: String(analysisId),
    transactionsPath: paths.transactions,
    edgesPath: paths.edges,
  });
  const graph = remoteGraph ?? computeGraphMetrics(ids, edges, settings);
  const remoteCommunityIds = new Map();
  const communitiesForAnalysis = remoteGraph
    ? remoteGraph.communities.filter(({ size }) => size >= (settings.minCommunitySize ?? 2))
      .sort((a, b) => b.size - a.size || String(a.communityId).localeCompare(String(b.communityId)))
      .map(({ communityId, size }, index) => {
        const label = `C-${String(index + 1).padStart(3, '0')}`;
        remoteCommunityIds.set(communityId, label);
        return { communityId: label, size };
      })
    : graph.communities;
  // 5. scoring
  const total = ids.length;
  const acc = {
    scored: 0, illicit: 0, highPred: 0,
    risk: { high: 0, medium: 0, low: 0 },
  };
  const byTs = new Map();
  const commAgg = new Map();
  let modelInfo = null;
  let cols = null;
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    const resp = await modelClient.predict({
      analysisId: String(analysisId),
      model,
      featureSet,
      instances: batch,
    });
    if (!modelInfo) modelInfo = { name: resp.model || model, version: resp.modelVersion, runId: resp.runId, source: resp.source };
    const scores = new Map((resp.scores || []).map((s) => [String(s.id), s]));
    const docs = [];
    for (const b of batch) {
      const result = scores.get(b.id);
      const score = result?.score;
      const g = result?.graph ?? b.graph;
      if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) {
        throw new Error(`Model service returned no valid score (0-1) for transaction ${b.id}`);
      }
      if (!g) throw new Error(`Model service returned no graph metrics for transaction ${b.id}`);
      const communityId = remoteGraph ? remoteCommunityIds.get(g.communityId) ?? null : g.communityId;
      const prediction = score >= settings.threshold ? 'illicit' : 'licit';
      const riskLevel = riskLevelOf(score, settings.riskBands);
       
      docs.push({
        transactionId: b.id, timeStep: b.timeStep, label: labels.get(b.id) || 'unknown',
        score, prediction, riskLevel, communityId,
        pagerank: g.pagerank, inDegree: g.inDegree, outDegree: g.outDegree, totalDegree: g.totalDegree,
      });
      acc.scored++;
      acc.risk[riskLevel]++;
      const flagged = prediction === 'illicit';
      if (flagged) { acc.illicit++; if (riskLevel === 'high') acc.highPred++; }
      const t = byTs.get(b.timeStep) || { timeStep: b.timeStep, total: 0, flagged: 0 };
      t.total++; if (flagged) t.flagged++;
      byTs.set(b.timeStep, t);
      if (communityId) {
        const c = commAgg.get(communityId) || { flagged: 0, sum: 0, max: 0, n: 0 };
        c.n++; c.sum += score; c.max = Math.max(c.max, score); if (flagged) c.flagged++;
        commAgg.set(communityId, c);
      }
    }
    await sink.results(docs);
    batch = [];
    stage('scoring', 30 + Math.round(65 * (acc.scored / total)), `Scored ${acc.scored.toLocaleString()} of ${total.toLocaleString()} transactions`);
  };

  stage('scoring', 30, 'Scoring transactions');
  for await (const { header, rec } of dataRows(paths.transactions)) {
    if (!cols) {
      cols = {
        id: header.indexOf('transaction_id'),
        ts: header.indexOf('time_step'),
        feats: header.map((name, index) => ({ number: Number(/^feature_(\d+)$/.exec(name)?.[1]), index }))
          .filter(({ number }) => Number.isInteger(number))
          .sort((a, b) => a.number - b.number)
          .map(({ index, number }) => ({ index, number })),
      };
      if (remoteGraph && (cols.feats.length !== 165 || cols.feats.some(({ number }, index) => number !== index + 1))) {
        throw new Error('Trained inference requires every column from feature_1 through feature_165 exactly once.');
      }
    }
    const id = rec[cols.id].trim();
    batch.push({
      id,
      timeStep: Number(rec[cols.ts]),
      features: cols.feats.map(({ index }) => Number(rec[index])),
      ...(!remoteGraph && { graph: graph.nodes.get(id) }),
    });
    if (batch.length >= batchSize) await flush();
  }
  await flush();

  // 6. aggregates
  const communities = communitiesForAnalysis.map(({ communityId, size }) => {
    const c = commAgg.get(communityId) || { flagged: 0, sum: 0, max: 0, n: 0 };
    return { communityId, size, flaggedCount: c.flagged, avgScore: c.n ? c.sum / c.n : 0, maxScore: c.max };
  });
  const byTimeStep = [...byTs.values()].sort((a, b) => a.timeStep - b.timeStep);
  const lc2 = labelCounts || { licit: 0, illicit: 0, unknown: 0 };
  const summary = {
    totalTransactions: total,
    totalEdges: graph.edgeCount,
    totalScored: acc.scored,
    predictedIllicit: acc.illicit,
    predictedLicit: acc.scored - acc.illicit,
    highRiskPredicted: acc.highPred,
    riskCounts: acc.risk,
    communities: communities.length,
    labelCounts: { licit: lc2.licit || 0, illicit: lc2.illicit || 0, unknown: lc2.unknown || 0 },
    timeSteps: byTimeStep.length,
    modelFlaggedPct: acc.scored ? Math.round((acc.illicit / acc.scored) * 10000) / 100 : 0,
  };
  return { summary, byTimeStep, communities, modelInfo };
}

module.exports = { computeAnalysis, riskLevelOf };
