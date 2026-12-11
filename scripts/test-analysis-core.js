// Tests graph metrics + the scoring pipeline end to end WITHOUT MongoDB (in-memory sink).
process.env.NODE_ENV = 'test';
process.env.MODEL_SERVICE_MODE = 'mock';
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { computeGraphMetrics } = require('../src/services/graph.service');
const { computeAnalysis } = require('../src/services/pipeline');
const modelClient = require('../src/services/model.client');

const BIG = process.env.BIG === '1';
const N = BIG ? 203769 : 5000;
const E = BIG ? 234355 : 6000;

(async () => {
  // --- graph metrics on a known structure: two triangles joined by one edge + 1 isolated node
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'z'];
  const edges = [['a', 'b'], ['b', 'c'], ['c', 'a'], ['d', 'e'], ['e', 'f'], ['f', 'd'], ['c', 'd']];
  const m = computeGraphMetrics(ids, edges, { minCommunitySize: 2 });
  assert.strictEqual(m.communities.length, 2);
  assert.strictEqual(m.communities[0].communityId, 'C-001');
  assert.strictEqual(m.nodes.get('z').communityId, null);
  assert.strictEqual(m.nodes.get('c').outDegree, 2);
  assert.strictEqual(m.nodes.get('c').inDegree, 1);
  assert.strictEqual(m.nodes.get('c').totalDegree, 3);
  const prSum = [...m.nodes.values()].reduce((s, n) => s + n.pagerank, 0);
  assert.ok(Math.abs(prSum - 1) < 1e-3, 'pagerank sums to ~1');
  console.log('graph metrics: ok');

  // --- synthetic dataset
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fg2-'));
  const tx = ['transaction_id,time_step,feature_1,feature_2,feature_3'];
  const cl = ['transaction_id,class'];
  const L = ['licit', 'illicit', 'unknown'];
  for (let i = 0; i < N; i++) {
    tx.push(`T${i},${(i % 49) + 1},${(i % 7) / 7},${(i % 11) / 11},${(i % 13) / 13}`);
    cl.push(`T${i},${L[i % 3]}`);
  }
  const ed = ['source_id,target_id'];
  const seen = new Set();
  let seed = 42;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  while (ed.length - 1 < E) {
    const s = Math.floor(rnd() * N), t = Math.floor(rnd() * N);
    if (s === t || seen.has(s * N + t)) continue;
    seen.add(s * N + t);
    ed.push(`T${s},T${t}`);
  }
  const paths = {
    transactions: path.join(dir, 't.csv'), edges: path.join(dir, 'e.csv'), classes: path.join(dir, 'c.csv'),
  };
  fs.writeFileSync(paths.transactions, tx.join('\n'));
  fs.writeFileSync(paths.edges, ed.join('\n'));
  fs.writeFileSync(paths.classes, cl.join('\n'));

  const mem = { edges: [], results: [] };
  const stages = [];
  const t0 = Date.now();
  const out = await computeAnalysis({
    paths, model: 'random_forest', featureSet: 'graph_enhanced',
    settings: { threshold: 0.5, riskBands: { high: 0.9, medium: 0.75 }, minCommunitySize: 2 },
    labelCounts: { licit: 1, illicit: 1, unknown: 1 },
    modelClient, batchSize: 1000,
    sink: { edges: async (b) => mem.edges.push(...b), results: async (d) => mem.results.push(...d) },
    onStage: (s, p) => stages.push([s, p]),
  });
  const secs = ((Date.now() - t0) / 1000).toFixed(1);

  assert.strictEqual(mem.results.length, N);
  assert.strictEqual(mem.edges.length, E);
  assert.strictEqual(out.summary.totalScored, N);
  assert.strictEqual(out.summary.totalEdges, E);
  assert.strictEqual(out.summary.predictedIllicit + out.summary.predictedLicit, N);
  const rc = out.summary.riskCounts;
  assert.strictEqual(rc.high + rc.medium + rc.low, N);
  assert.strictEqual(out.byTimeStep.reduce((s, t) => s + t.total, 0), N);
  assert.strictEqual(out.byTimeStep.length, 49);
  assert.ok(out.communities.length > 0);
  assert.ok(out.communities.every((c) => c.size >= 2));
  assert.strictEqual(out.modelInfo.name, 'random_forest');
  const r = mem.results[0];
  for (const k of ['transactionId', 'timeStep', 'label', 'score', 'prediction', 'riskLevel', 'pagerank', 'inDegree', 'outDegree', 'totalDegree']) assert.ok(k in r, k);
  assert.ok(stages.some(([s]) => s === 'graph_metrics') && stages[stages.length - 1][1] <= 95);
  console.log(`pipeline: ok (${N} tx / ${E} edges in ${secs}s) -> illicit ${out.summary.predictedIllicit}, communities ${out.communities.length}, top community size ${out.communities[0].size}`);

  // --- failure path: model returns a bad score
  await assert.rejects(computeAnalysis({
    paths, model: 'xgboost', featureSet: 'local',
    settings: { threshold: 0.5, riskBands: { high: 0.9, medium: 0.75 }, minCommunitySize: 2 },
    modelClient: { predict: async ({ instances }) => ({ scores: instances.map((i) => ({ id: i.id, score: 7 })) }) },
    sink: { edges: async () => {}, results: async () => {} },
  }), /no valid score/);
  console.log('bad model output: rejected');
  console.log('ALL ANALYSIS CORE TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
