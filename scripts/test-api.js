/**
 * End-to-end API test (needs a MongoDB-compatible server). Usage:
 *   MONGO_URI=mongodb://127.0.0.1:27017 node scripts/test-api.js
 * Uses a throw-away database and upload folder, then cleans up.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const mongoose = require('mongoose');

const dbName = `fraudguard_test_${Date.now()}`;
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fg-up-'));
process.env.NODE_ENV = 'test';
process.env.MODEL_SERVICE_MODE = 'mock';
process.env.MODEL_BATCH_SIZE = '500';
const app = require('../src/app');
const { recoverInterrupted } = require('../src/services/analysis.service');

let base;
const api = async (method, url, body, raw) => {
  const res = await fetch(base + url, { method, headers: body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
  if (raw) return res;
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
};
const upload = (id, name, text, kind) => {
  const fd = new FormData();
  fd.append('file', new Blob([text], { type: 'text/csv' }), name);
  return api('POST', `/api/datasets/${id}/files${kind ? '?kind=' + kind : ''}`, fd);
};
const poll = async (fn, done, label) => {
  for (let i = 0; i < (Number(process.env.POLL_MAX) || 200); i++) { const r = await fn(); if (done(r)) return r; if (process.env.DEBUG_POLL && i % 100 === 0) console.log('   poll', label, i, JSON.stringify({ s: r.body?.status, st: r.body?.stage, p: r.body?.progress, m: r.body?.message })); await new Promise((r) => setTimeout(r, 150)); }
  throw new Error('timeout waiting for ' + label);
};
const ok = (m) => console.log('  ✓', m);

function cleanData(N = 4000, E = 5000) {
  const tx = ['transaction_id,time_step,feature_1,feature_2'], cl = ['transaction_id,class'], ed = ['source_id,target_id'];
  const L = ['licit', 'illicit', 'unknown'];
  for (let i = 0; i < N; i++) {
    const id = i === 0 ? '=EVIL1' : `T${i}`; // formula-looking id to test CSV injection guard
    tx.push(`${id},${(i % 49) + 1},${i % 7},${i % 5}`); cl.push(`${id},${L[i % 3]}`);
  }
  const seen = new Set(); let seed = 7;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const name = (n) => (n === 0 ? '=EVIL1' : `T${n}`);
  while (ed.length - 1 < E) {
    const s = Math.floor(rnd() * N), t = Math.floor(rnd() * N);
    if (s === t || seen.has(s * N + t)) continue;
    seen.add(s * N + t); ed.push(`${name(s)},${name(t)}`);
  }
  return { tx: tx.join('\n'), ed: ed.join('\n'), cl: cl.join('\n') };
}

(async () => {
  await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017', { dbName });
  await recoverInterrupted();
  const server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  try {
    console.log('Health + empty dashboard');
    assert.strictEqual((await api('GET', '/api/health')).body.status, 'ok');
    let r = await api('GET', '/api/dashboard');
    assert.strictEqual(r.body.state, 'no_dataset'); ok('dashboard: no_dataset');
    assert.strictEqual((await api('GET', '/api/nope')).status, 404);

    console.log('Increment 1: upload + validation');
    r = await api('POST', '/api/datasets', { name: 'October transactions' });
    assert.strictEqual(r.status, 201);
    const id = r.body._id;
    assert.deepStrictEqual(r.body.readiness.missingFiles, ['transactions', 'edges', 'classes']);
    assert.strictEqual((await upload(id, 'x.txt', 'a,b\n1,2')).status, 415); ok('wrong type rejected (415)');
    assert.strictEqual((await upload(id, 'e.csv', '')).status, 422); ok('empty file rejected (422)');
    assert.strictEqual((await upload(id, 'z.csv', 'foo,bar\n1,2')).status, 422); ok('unrecognized columns rejected (422)');
    // dirty set
    r = await upload(id, 'transactions.csv', 'transaction_id,time_step,feature_1\nTX001,1,0.42\nTX002,1,0.18\nTX002,,0.73\n');
    assert.strictEqual(r.body.kind, 'transactions');
    assert.strictEqual(r.body.dataset.files.transactions.storedPath, undefined);
    r = await api('POST', `/api/datasets/${id}/validate`);
    assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error.code, 'MISSING_FILES'); ok('validate blocked while files missing');
    assert.strictEqual((await upload(id, 'edges.csv', 'source_id,target_id\nTX001,TX002\nTX001,TX002\nTX009,TX001\nTX001,TX001\n')).body.kind, 'edges');
    assert.strictEqual((await upload(id, 'classes.csv', 'transaction_id,class\nTX001,licit\nTX002,suspicious\n')).body.kind, 'classes'); ok('3 files auto-detected');
    assert.strictEqual((await api('POST', `/api/datasets/${id}/validate`)).status, 202);
    r = await poll(() => api('GET', `/api/datasets/${id}/validation`), (x) => x.body.status !== 'validating', 'validation');
    assert.strictEqual(r.body.status, 'needs_attention');
    assert.strictEqual(r.body.readiness.badge, 'needs_attention');
    assert.ok(r.body.validation.blockingIssues >= 6);
    const failed = r.body.validation.checks.filter((c) => c.status === 'failed').map((c) => c.key);
    for (const k of ['duplicate_ids', 'missing_values', 'invalid_edge_refs', 'duplicate_edges', 'self_loops', 'invalid_class_labels']) assert.ok(failed.includes(k), k);
    ok(`dirty dataset flagged: ${r.body.validation.blockingIssues} blocking issues`);
    const d = cleanData();
    await upload(id, 'transactions.csv', d.tx); await upload(id, 'edges.csv', d.ed); await upload(id, 'classes.csv', d.cl);
    r = await api('GET', `/api/datasets/${id}`);
    assert.strictEqual(r.body.validation.ranAt, null); ok('replacing files resets validation');
    await api('POST', `/api/datasets/${id}/validate`);
    r = await poll(() => api('GET', `/api/datasets/${id}/validation`), (x) => x.body.status !== 'validating', 'validation 2');
    assert.strictEqual(r.body.status, 'ready'); assert.strictEqual(r.body.readiness.canStartAnalysis, true);
    assert.strictEqual(r.body.summary.transactionRows, 4000); ok('clean dataset -> ready');
    const uploaded = await require('../src/models/Dataset').findById(id);
    uploaded.status = 'validating'; await uploaded.save();
    assert.strictEqual((await api('DELETE', `/api/datasets/${id}/files/edges`)).status, 409);
    assert.strictEqual((await upload(id, 'edges.csv', d.ed)).status, 409);
    uploaded.status = 'ready'; await uploaded.save();
    const removedPath = uploaded.files.edges.storedPath;
    r = await api('DELETE', `/api/datasets/${id}/files/edges`);
    assert.strictEqual(r.status, 200);
    assert.ok(!r.body.files.edges && !fs.existsSync(removedPath));
    assert.strictEqual(r.body.summary, undefined);
    assert.strictEqual(r.body.validation.ranAt, null);
    assert.strictEqual(r.body.readiness.canStartAnalysis, false);
    assert.strictEqual((await api('POST', `/api/datasets/${id}/validate`)).status, 409);
    assert.strictEqual((await api('POST', '/api/analyses', { datasetId: id, model: 'random_forest', featureSet: 'local' })).status, 409);
    await upload(id, 'edges.csv', d.ed);
    await api('POST', `/api/datasets/${id}/validate`);
    r = await poll(() => api('GET', `/api/datasets/${id}/validation`), (x) => x.body.status !== 'validating', 'validation after removal');
    assert.strictEqual(r.body.readiness.canStartAnalysis, true);
    ok('validation locks file changes; remove clears server file/summary/readiness; replacement revalidates');
    r = await api('GET', '/api/dashboard');
    assert.strictEqual(r.body.state, 'no_analysis'); ok('dashboard: no_analysis');

    console.log('Increment 2: analysis');
    assert.strictEqual((await api('POST', '/api/analyses', { datasetId: id, model: 'nope', featureSet: 'local' })).status, 400);
    assert.strictEqual((await api('POST', '/api/analyses', { datasetId: id, model: 'xgboost', featureSet: 'local', threshold: 2 })).status, 400);
    r = await api('GET', '/api/models'); assert.strictEqual(r.body.models.length, 3); ok('models + validation of settings');
    r = await api('POST', '/api/analyses', { datasetId: id, model: 'random_forest', featureSet: 'local_graph' });
    assert.strictEqual(r.status, 202);
    const aid = r.body._id;
    r = await api('POST', '/api/analyses', { datasetId: id, model: 'xgboost', featureSet: 'local' });
    assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error.code, 'ANALYSIS_IN_PROGRESS'); ok('second run blocked (409)');
    assert.strictEqual((await upload(id, 'edges.csv', d.ed)).status, 409); ok('upload blocked during analysis');
    r = await poll(() => api('GET', `/api/analyses/${aid}`), (x) => ['completed', 'failed'].includes(x.body.status), 'analysis');
    assert.strictEqual(r.body.status, 'completed', r.body.error);
    const S = r.body.summary;
    assert.strictEqual(S.totalScored, 4000); assert.strictEqual(S.totalEdges, 5000);
    assert.strictEqual(r.body.byTimeStep.length, 49);
    ok(`analysis completed: ${S.predictedIllicit} flagged, ${S.communities} communities`);
    assert.strictEqual((await api('GET', `/api/datasets/${id}`)).body.status, 'analyzed');

    console.log('Increment 3: dashboard');
    r = await api('GET', '/api/dashboard');
    assert.strictEqual(r.body.state, 'analyzed');
    assert.strictEqual(r.body.cards.totalTransactions, 4000);
    assert.strictEqual(r.body.cards.illicit.count, 1333);
    assert.strictEqual(r.body.classDistribution.items.reduce((s, i) => s + i.count, 0), 4000);
    assert.strictEqual(r.body.transactionsOverTime.length, 49);
    assert.strictEqual(r.body.recentAnalyses.length, 1);
    assert.strictEqual(r.body.sidebar.riskAlerts, S.predictedIllicit);
    assert.strictEqual(r.body.riskOverview.flagged + r.body.riskOverview.nonFlagged, 4000);
    ok(`overview cards: ${r.body.footer}`);

    console.log('Increment 3: risk alerts');
    r = await api('GET', `/api/analyses/${aid}/alerts/summary`);
    assert.strictEqual(r.body.cards.totalScored.count, 4000);
    assert.strictEqual(r.body.cards.predictedIllicit.count, S.predictedIllicit);
    assert.strictEqual(r.body.cards.predictedIllicit.rule, 'Risk score ≥ 0.5');
    assert.strictEqual(r.body.modelInfo.featureSet, 'local_graph'); ok('summary cards + model info');
    r = await api('GET', `/api/analyses/${aid}/alerts/filters`);
    assert.strictEqual(r.body.timeSteps.length, 49); assert.ok(r.body.communities.length > 0); ok('filter options');

    const T = (qs) => api('GET', `/api/analyses/${aid}/transactions${qs}`);
    r = await T('');
    assert.strictEqual(r.body.total, 4000); assert.strictEqual(r.body.items.length, 10); assert.strictEqual(r.body.totalPages, 400);
    const scores = r.body.items.map((i) => i.score);
    assert.deepStrictEqual(scores, [...scores].sort((a, b) => b - a)); ok('default: all rows, score desc, paged');
    r = await T('?riskLevel=high&prediction=illicit');
    const highTotal = r.body.total;
    assert.strictEqual(highTotal, S.highRiskPredicted); assert.ok(r.body.items.every((i) => i.riskLevel === 'high' && i.score >= 0.9)); ok(`risk=high filter (${highTotal} rows)`);
    r = await T('?prediction=illicit&pageSize=5&page=2');
    assert.strictEqual(r.body.total, S.predictedIllicit); assert.strictEqual(r.body.from, 6); assert.strictEqual(r.body.to, 10);
    const p1 = (await T('?prediction=illicit&pageSize=5&page=1')).body.items.map((i) => i.transactionId);
    assert.ok(!r.body.items.some((i) => p1.includes(i.transactionId))); ok('pagination has no overlap');
    r = await T('?timeStep=5');
    assert.ok(r.body.total > 0 && r.body.items.every((i) => i.timeStep === 5)); ok('time step filter');
    r = await T('?search=t17&pageSize=100');
    assert.ok(r.body.total > 0 && r.body.items.every((i) => /t17/i.test(i.transactionId))); ok(`search (case-insensitive, ${r.body.total} rows)`);
    r = await T('?search=' + encodeURIComponent('.*'));
    assert.strictEqual(r.body.total, 0); ok('regex characters in search are escaped');
    const comm = (await api('GET', `/api/analyses/${aid}/alerts/filters`)).body.communities[0];
    r = await T(`?communityId=${comm.communityId}&pageSize=100`);
    assert.ok(r.body.total > 0 && r.body.items.every((i) => i.communityId === comm.communityId)); ok('community filter');
    r = await T('?communityId=none');
    assert.ok(r.body.items.every((i) => i.communityId === null)); ok('community "none" filter');
    r = await T('?sort=transactionId&order=asc&pageSize=3');
    const ids3 = r.body.items.map((i) => i.transactionId); assert.deepStrictEqual(ids3, [...ids3].sort()); ok('sort by id asc');
    for (const bad of ['?prediction=x', '?riskLevel=x', '?timeStep=abc', '?sort=x', '?page=0', '?pageSize=1000', '?communityId=zzz']) assert.strictEqual((await T(bad)).status, 400);
    ok('invalid filters rejected (400)');

    const detailId = (await T('?riskLevel=high&pageSize=1')).body.items[0].transactionId;
    r = await api('GET', `/api/analyses/${aid}/transactions/${encodeURIComponent(detailId)}`);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.exceedsThreshold, true);
    assert.ok(r.body.headline.includes('exceeds the 0.5 prediction threshold'));
    assert.ok(typeof r.body.network.pagerank === 'number' && r.body.network.totalDegree === r.body.network.inDegree + r.body.network.outDegree);
    ok(`detail panel for ${detailId}: ${r.body.headline}`);
    assert.strictEqual((await api('GET', `/api/analyses/${aid}/transactions/NOPE`)).status, 404);

    console.log('Increment 3: export of filtered view');
    const csvOf = async (qs) => {
      const res = await api('GET', `/api/analyses/${aid}/transactions/export${qs}`, null, true);
      assert.strictEqual(res.status, 200);
      assert.ok(res.headers.get('content-disposition').includes('attachment'));
      const text = await res.text();
      const lines = text.replace(/^\uFEFF/, '').trim().split('\r\n');
      return { header: lines[0], rows: lines.slice(1), total: Number(res.headers.get('x-total-rows')), text };
    };
    let e = await csvOf('?prediction=illicit&riskLevel=high&page=3&pageSize=2');
    assert.strictEqual(e.rows.length, highTotal); assert.strictEqual(e.total, highTotal);
    assert.ok(e.header.startsWith('transaction_id,time_step,prediction,risk_score,risk_level')); ok(`export = filtered view (${e.rows.length} rows, paging ignored)`);
    e = await csvOf('?timeStep=5');
    assert.strictEqual(e.rows.length, (await T('?timeStep=5')).body.total); ok('export with time step filter');
    e = await csvOf('');
    assert.strictEqual(e.rows.length, 4000);
    assert.ok(e.text.includes("'=EVIL1")); assert.ok(!/^=EVIL1/m.test(e.text)); ok('full export: 4000 rows, formula-like id neutralised');
    assert.strictEqual((await api('GET', `/api/analyses/${aid}/transactions/export?riskLevel=zzz`)).status, 400);

    console.log('Increment 4: network explorer');
    const N = (p) => `/api/analyses/${aid}/network${p}`;
    // independent ground truth from the uploaded edge list
    const edgeList = d.ed.split('\n').slice(1).map((l) => l.split(','));
    const outOf = new Map(), inOf = new Map();
    for (const [s, t] of edgeList) { (outOf.get(s) || outOf.set(s, []).get(s)).push(t); (inOf.get(t) || inOf.set(t, []).get(t)).push(s); }

    r = await api('GET', N('/overview'));
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.cards.nodes.count, 4000); assert.strictEqual(r.body.cards.edges.count, 5000);
    assert.strictEqual(r.body.cards.communities.count, S.communities); assert.strictEqual(r.body.cards.flagged.count, S.predictedIllicit);
    assert.strictEqual(r.body.filterOptions.timeSteps.length, 49); assert.strictEqual(r.body.dataset.name, 'October transactions');
    ok(`overview cards: ${r.body.cards.nodes.count} nodes, ${r.body.cards.edges.count} edges, ${r.body.cards.communities.count} communities`);
    r = await api('GET', N('/suggestions'));
    assert.strictEqual(r.body.mode, 'top_flagged'); assert.ok(r.body.items.length === 10 && r.body.items.every((i) => i.prediction === 'illicit'));
    r = await api('GET', N('/suggestions?search=t17&limit=5'));
    assert.ok(r.body.items.length > 0 && r.body.items.every((i) => /^t17/i.test(i.transactionId))); ok('suggestions (top flagged / prefix search)');

    // default view = top flagged transaction, 1 hop
    r = await api('GET', N('/graph'));
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.view.type, 'transaction'); assert.strictEqual(r.body.view.hops, 1);
    const deg = (x) => (outOf.get(x) || []).length + (inOf.get(x) || []).length;
    const topConnected = (await T('?prediction=illicit&pageSize=100')).body.items.map((i) => i.transactionId).find((x) => deg(x) > 0);
    assert.strictEqual(r.body.view.transactionId, topConnected); assert.ok(r.body.nodes.length > 1);
    ok(`default view centres on top flagged connected tx ${topConnected}: ${r.body.caption}`);

    // 1-hop neighbourhood must match the edge list exactly (pick a tx with a few neighbours)
    const cand = (await T('?prediction=illicit&pageSize=100')).body.items.map((i) => i.transactionId)
      .find((id) => { const n = (outOf.get(id) || []).length + (inOf.get(id) || []).length; return n >= 3 && n <= 12; });
    assert.ok(cand, 'need a flagged tx with 3-12 neighbours');
    r = await api('GET', N(`/graph?transactionId=${encodeURIComponent(cand)}`));
    const expNb = new Set([...(outOf.get(cand) || []), ...(inOf.get(cand) || []), cand]);
    assert.deepStrictEqual(r.body.nodes.map((n) => n.id).sort(), [...expNb].sort());
    const centers = r.body.nodes.filter((n) => n.isCenter); assert.strictEqual(centers.length, 1); assert.strictEqual(centers[0].id, cand);
    for (const e of r.body.edges) assert.ok(expNb.has(e.source) && expNb.has(e.target));
    const expEdges = edgeList.filter(([s, t]) => expNb.has(s) && expNb.has(t)).length;
    assert.strictEqual(r.body.edges.length, expEdges); assert.strictEqual(r.body.truncated, false);
    assert.ok(r.body.nodes.every((n) => ['flagged', 'not_flagged', 'not_scored'].includes(n.status) && n.size >= 0 && n.size <= 1));
    assert.ok(r.body.nodes.every((n) => (n.status === 'flagged') === (n.score >= 0.5)));
    ok(`1-hop graph for ${cand} matches the edge list (${r.body.nodes.length} nodes, ${expEdges} edges)`);
    // 2 hops reaches strictly more (or equal) and every extra node is within 2 steps
    const g2 = (await api('GET', N(`/graph?transactionId=${encodeURIComponent(cand)}&hops=2&maxNodes=300`))).body;
    assert.ok(g2.nodes.length >= r.body.nodes.length);
    const adj = (x) => [...(outOf.get(x) || []), ...(inOf.get(x) || [])];
    const within2 = new Set([cand]); for (const a1 of adj(cand)) { within2.add(a1); for (const a2 of adj(a1)) within2.add(a2); }
    assert.ok(g2.nodes.every((n) => within2.has(n.id))); assert.strictEqual(g2.view.hops, 2);
    if (!g2.truncated) assert.strictEqual(g2.nodes.length, within2.size);
    ok(`2-hop graph: ${g2.nodes.length} nodes (expected ${within2.size})`);
    // maxNodes cap keeps the centre and sets truncated
    const g3 = (await api('GET', N(`/graph?transactionId=${encodeURIComponent(cand)}&hops=2&maxNodes=5`))).body;
    assert.ok(g3.nodes.length <= 5 && g3.truncated === true && g3.nodes.some((n) => n.id === cand)); ok('maxNodes cap keeps the selected tx and flags truncation');
    // node colour / size options
    const gc = (await api('GET', N(`/graph?transactionId=${encodeURIComponent(cand)}&nodeColor=riskLevel&nodeSize=degree`))).body;
    assert.ok(gc.nodes.every((n) => n.colorKey === n.riskLevel)); ok('nodeColor / nodeSize options');
    // formula-looking id is addressable and returned as-is in JSON
    r = await api('GET', N('/graph?transactionId=' + encodeURIComponent('=EVIL1')));
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.view.transactionId, '=EVIL1');
    // time step filter on the default view
    r = await api('GET', N('/graph?timeStep=5'));
    assert.strictEqual(r.status, 200); assert.ok(r.body.nodes.length > 0 && r.body.nodes.every((n) => n.timeStep === 5 || n.isCenter));
    ok('time step filter on graph');

    // community view
    const bigComm = (await api('GET', N('/communities?sort=size&pageSize=1'))).body.items[0];
    r = await api('GET', N(`/graph?communityId=${bigComm.communityId}&maxNodes=300`));
    assert.strictEqual(r.body.view.type, 'community'); assert.strictEqual(r.body.nodes.length, Math.min(bigComm.size, 300));
    assert.ok(r.body.nodes.every((n) => n.communityId === bigComm.communityId));
    const nodeSet = new Set(r.body.nodes.map((n) => n.id)); assert.ok(r.body.edges.every((e) => nodeSet.has(e.source) && nodeSet.has(e.target)));
    assert.strictEqual(r.body.edges.length, edgeList.filter(([s, t]) => nodeSet.has(s) && nodeSet.has(t)).length);
    ok(`community view ${bigComm.communityId}: ${r.body.nodes.length} nodes, ${r.body.edges.length} edges`);

    // selected transaction panel
    r = await api('GET', N(`/transactions/${encodeURIComponent(cand)}`));
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.riskScoreMax, 1); assert.strictEqual(r.body.modelPrediction, 'Model flagged');
    assert.strictEqual(r.body.network.inDegree, (inOf.get(cand) || []).length); assert.strictEqual(r.body.network.outDegree, (outOf.get(cand) || []).length);
    assert.strictEqual(r.body.network.totalDegree, r.body.network.inDegree + r.body.network.outDegree); ok('selected transaction panel (degrees match edge list)');

    // neighbourhood table
    r = await api('GET', N(`/transactions/${encodeURIComponent(cand)}/neighbors?pageSize=100`));
    assert.strictEqual(r.body.counts.incoming, (inOf.get(cand) || []).length); assert.strictEqual(r.body.counts.outgoing, (outOf.get(cand) || []).length);
    assert.strictEqual(r.body.total, r.body.counts.total);
    for (const it of r.body.items) assert.ok(it.direction === 'incoming' ? (inOf.get(cand) || []).includes(it.transactionId) : (outOf.get(cand) || []).includes(it.transactionId));
    const sc = r.body.items.map((i) => i.score); assert.deepStrictEqual(sc, [...sc].sort((a, b) => b - a));
    const nIn = (await api('GET', N(`/transactions/${encodeURIComponent(cand)}/neighbors?direction=incoming`))).body;
    assert.ok(nIn.items.every((i) => i.direction === 'incoming') && nIn.total === r.body.counts.incoming);
    const pg = (await api('GET', N(`/transactions/${encodeURIComponent(cand)}/neighbors?pageSize=2&page=2`))).body;
    assert.strictEqual(pg.from, 3); assert.ok(pg.items.length <= 2);
    ok(`neighbourhood table: ${r.body.counts.incoming} in / ${r.body.counts.outgoing} out`);

    // communities list + details + members
    r = await api('GET', N('/communities?minFlagged=1&pageSize=5'));
    assert.ok(r.body.items.length > 0 && r.body.items.every((c) => c.flaggedCount >= 1));
    const fl = r.body.items.map((c) => c.flaggedCount); assert.deepStrictEqual(fl, [...fl].sort((a, b) => b - a)); ok('communities list (most flagged first)');
    const cm = bigComm.communityId;
    r = await api('GET', N(`/communities/${cm}`));
    assert.strictEqual(r.body.size, bigComm.size); assert.strictEqual(r.body.riskCounts.high + r.body.riskCounts.medium + r.body.riskCounts.low, bigComm.size);
    assert.strictEqual(r.body.knownLabels.illicit + r.body.knownLabels.licit + r.body.knownLabels.unknown, bigComm.size); assert.ok(r.body.mostCentral.transactionId);
    r = await api('GET', N(`/communities/${cm}/members?pageSize=100&selected=${encodeURIComponent(bigComm.communityId ? (await api('GET', N(`/communities/${cm}/members?pageSize=1`))).body.items[0].transactionId : '')}`));
    assert.strictEqual(r.body.total, bigComm.size); assert.strictEqual(r.body.items.filter((i) => i.context === 'selected').length, 1);
    assert.ok(r.body.items.every((i) => i.communityId === cm));
    const hi = (await api('GET', N(`/communities/${cm}/members?riskLevel=high`))).body; assert.ok(hi.items.every((i) => i.riskLevel === 'high'));
    ok(`community details + ${r.body.total} members`);

    // export of the current view
    const ex = await api('GET', N(`/export?transactionId=${encodeURIComponent(cand)}&format=json`), null, true);
    assert.strictEqual(ex.status, 200); assert.ok(ex.headers.get('content-disposition').includes('attachment'));
    const exj = JSON.parse(await ex.text());
    assert.strictEqual(exj.nodes.length, expNb.size); assert.strictEqual(exj.edges.length, expEdges); assert.strictEqual(exj.meta.view.transactionId, cand);
    assert.strictEqual(ex.headers.get('x-total-nodes'), String(expNb.size));
    const exn = await api('GET', N(`/export?transactionId=${encodeURIComponent(cand)}&format=csv&part=nodes`), null, true);
    const nl = (await exn.text()).replace(/^\uFEFF/, '').trim().split('\r\n'); assert.strictEqual(nl.length - 1, expNb.size); assert.ok(nl[0].startsWith('transaction_id,time_step'));
    const exe = await api('GET', N(`/export?communityId=${cm}&format=csv&part=edges`), null, true);
    const el = (await exe.text()).replace(/^\uFEFF/, '').trim().split('\r\n'); assert.strictEqual(el[0], 'source_id,target_id'); assert.ok(el.length > 1);
    const exf = await api('GET', N('/export?transactionId=' + encodeURIComponent('=EVIL1') + '&format=csv&part=nodes'), null, true);
    assert.ok((await exf.text()).includes("'=EVIL1")); ok('export JSON / CSV nodes / CSV edges, formula-like id neutralised');

    // validation + errors
    for (const bad of ['/graph?hops=3', '/graph?maxNodes=2', '/graph?maxNodes=100000', '/graph?nodeSize=x', '/graph?nodeColor=x', '/graph?communityId=zzz', '/graph?timeStep=abc',
      `/graph?transactionId=a&communityId=${cm}`, '/export?format=xml', '/export?part=x', '/communities?sort=x', '/communities?pageSize=0']) assert.strictEqual((await api('GET', N(bad))).status, 400, bad);
    for (const nf of ['/graph?transactionId=NOPE', '/transactions/NOPE', '/transactions/NOPE/neighbors', '/communities/C-999999', '/communities/C-999999/members', '/graph?communityId=C-999999']) assert.strictEqual((await api('GET', N(nf))).status, 404, nf);
    assert.strictEqual((await api('GET', `/api/analyses/000000000000000000000000/network/overview`)).status, 404);
    ok('invalid params -> 400, unknown ids -> 404');

    console.log('Increment 5: model performance');
    const { evaluateScores } = require('../src/services/metrics');
    const E = (p) => `/api/evaluations${p}`;
    const awaitEval = async (evId) => (await poll(() => api('GET', E('/' + evId)), (x) => ['completed', 'failed'].includes(x.body.status), 'evaluation')).body;

    // before any evaluation
    r = await api('GET', '/api/performance');
    assert.strictEqual(r.body.state, 'not_configured'); assert.strictEqual(r.body.evaluationStatus, 'not_configured'); assert.ok(r.body.banner);
    assert.strictEqual(r.body.models.length, 3); assert.ok(r.body.models.every((m) => m.evaluationStatus === 'awaiting_evaluation'));
    assert.strictEqual(r.body.selected.metrics, null); assert.strictEqual(r.body.diagnostics.confusionMatrix, null);
    r = await api('GET', '/api/performance/comparison');
    assert.strictEqual(r.body.state, 'not_configured'); assert.strictEqual(r.body.impact.state, 'not_evaluated'); assert.ok(r.body.fairComparison.every((c) => c.status === 'not_evaluated' || c.status === 'by_design'));
    ok('empty state: "Evaluation not configured" for both tabs');

    r = await api('GET', E(`/config-options?datasetId=${id}`));
    assert.deepStrictEqual(r.body.timeSteps, { min: 1, max: 49 }); assert.strictEqual(r.body.defaults.testFromTimeStep, 35); assert.strictEqual(r.body.defaults.threshold, 0.5);
    const rfOpt = r.body.models.find((m) => m.key === 'random_forest');
    assert.strictEqual(rfOpt.canEvaluate, true); assert.strictEqual(rfOpt.canCompare, false); assert.strictEqual(rfOpt.graphAnalyses.length, 1);
    assert.strictEqual(r.body.models.find((m) => m.key === 'xgboost').canEvaluate, false);
    assert.strictEqual((await api('GET', E('/config-options'))).status, 400); ok('config options (defaults 35-49, which analyses can be evaluated)');

    // validation
    const bodyOk = { datasetId: id, model: 'random_forest' };
    for (const b of [{ ...bodyOk, model: 'nope' }, { ...bodyOk, testFromTimeStep: 1 }, { ...bodyOk, testFromTimeStep: 60 }, { ...bodyOk, testFromTimeStep: 40, testToTimeStep: 30 }, { ...bodyOk, testFromTimeStep: 4.5 },
      { ...bodyOk, threshold: 0 }, { ...bodyOk, threshold: 1 }, { ...bodyOk, threshold: 'x' }, { ...bodyOk, target: 'x' }, { ...bodyOk, baselineAnalysisId: aid }]) {
      const x = await api('POST', E(''), b); assert.strictEqual(x.status, 400, JSON.stringify(b));
    }
    assert.strictEqual((await api('POST', E(''), { model: 'random_forest' })).status, 400);
    r = await api('POST', E(''), { datasetId: id, model: 'xgboost' }); assert.strictEqual(r.status, 409); assert.strictEqual(r.body.error.code, 'NO_ANALYSIS');
    assert.strictEqual((await api('POST', E(''), { datasetId: '000000000000000000000000', model: 'xgboost' })).status, 404);
    assert.strictEqual((await api('GET', E('/000000000000000000000000'))).status, 404);
    ok('invalid settings -> 400, no analysis for the model -> 409, unknown ids -> 404');

    // ground truth for the plumbing: the exported risk scores + the labels/time steps we generated
    const expCsv = await (await api('GET', `/api/analyses/${aid}/transactions/export`, null, true)).text();
    const rowsAll = expCsv.replace(/^\uFEFF/, '').trim().split('\r\n').slice(1).map((l) => { const f = l.split(','); return { ts: Number(f[1]), score: Number(f[3]), label: f.at(-1) }; });
    const manual = (rows, from, to, thr) => {
      const t = rows.filter((x) => x.ts >= from && x.ts <= to && x.label !== 'unknown');
      const c = { tp: 0, fp: 0, tn: 0, fn: 0 };
      for (const x of t) { const pos = x.label === 'illicit', pred = x.score >= thr; if (pos && pred) c.tp++; else if (!pos && pred) c.fp++; else if (pos) c.fn++; else c.tn++; }
      return { n: t.length, pos: c.tp + c.fn, unknown: rows.filter((x) => x.ts >= from && x.ts <= to && x.label === 'unknown').length, c };
    };

    // graph-only evaluation (only the local_graph analysis exists so far), defaults
    r = await api('POST', E(''), bodyOk); assert.strictEqual(r.status, 202);
    assert.strictEqual(r.body.config.testFromTimeStep, 35); assert.strictEqual(r.body.config.trainThroughTimeStep, 34); assert.ok(!r.body.baseline?.analysisId);
    let ev = await awaitEval(r.body._id);
    assert.strictEqual(ev.status, 'completed', ev.error); assert.deepStrictEqual(Object.keys(ev.results), ['graph']);
    let m1 = manual(rowsAll, 35, 49, 0.5), G = ev.results.graph;
    assert.strictEqual(G.counts.testRows, m1.n); assert.strictEqual(G.counts.positives, m1.pos); assert.strictEqual(G.counts.excludedUnknown, m1.unknown);
    assert.deepStrictEqual(G.confusion, m1.c);
    assert.strictEqual(G.pr[0].precision, 1); assert.deepStrictEqual([G.roc.at(-1).fpr, G.roc.at(-1).tpr], [1, 1]); assert.ok(G.roc.length <= 200 && G.metrics.rocAuc >= 0 && G.metrics.rocAuc <= 1);
    ok(`graph-only evaluation matches an independent count: ${m1.n} test rows, TP ${m1.c.tp} FP ${m1.c.fp} TN ${m1.c.tn} FN ${m1.c.fn}`);
    r = await api('GET', '/api/performance?model=random_forest&variant=baseline');
    assert.strictEqual(r.body.state, 'configured'); assert.strictEqual(r.body.selected.available, false); assert.strictEqual(r.body.selected.metrics, null);
    r = await api('GET', '/api/performance?model=random_forest&variant=graph');
    assert.strictEqual(r.body.selected.available, true); assert.strictEqual(r.body.selected.metrics.f1, G.metrics.f1); assert.ok(r.body.diagnostics.rocCurve.points.length > 2);
    assert.strictEqual(r.body.models.find((x) => x.key === 'random_forest').evaluationStatus, 'evaluated'); assert.strictEqual(r.body.comparison.filter((x) => x.evaluated).length, 1);
    assert.strictEqual((await api('GET', `/api/analyses/${aid}`)).body.evaluationStatus, 'completed'); ok('overview: variant without an analysis is "not available", analysis marked evaluated');
    r = await api('GET', '/api/performance/comparison?model=random_forest');
    assert.strictEqual(r.body.impact.state, 'not_evaluated'); assert.strictEqual(r.body.baseline.status, 'awaiting_evaluation'); assert.strictEqual(r.body.graphEnhanced.status, 'evaluated');

    // baseline analysis, then compare
    r = await api('POST', '/api/analyses', { datasetId: id, model: 'random_forest', featureSet: 'local' }); assert.strictEqual(r.status, 202); const baseAid = r.body._id;
    await poll(() => api('GET', `/api/analyses/${baseAid}`), (x) => ['completed', 'failed'].includes(x.body.status), 'baseline analysis');
    assert.strictEqual((await api('GET', `/api/analyses/${baseAid}`)).body.evaluationStatus, 'not_configured');
    assert.strictEqual((await api('GET', E(`/config-options?datasetId=${id}`))).body.models.find((m) => m.key === 'random_forest').canCompare, true);
    // wrong feature set / wrong role is rejected
    assert.strictEqual((await api('POST', E(''), { ...bodyOk, graphAnalysisId: baseAid })).status, 400);
    assert.strictEqual((await api('POST', E(''), { ...bodyOk, baselineAnalysisId: aid })).status, 400);
    r = await api('POST', E(''), { ...bodyOk, testFromTimeStep: 40, threshold: 0.8 });
    ev = await awaitEval(r.body._id); assert.strictEqual(ev.status, 'completed', ev.error);
    assert.deepStrictEqual(Object.keys(ev.results).sort(), ['baseline', 'graph']);
    const near6 = (x, y) => assert.ok(Math.abs(x - y) < 2e-6, `${x} vs ${y}`);
    const evId = ev._id; const m2 = manual(rowsAll, 40, 49, 0.8); assert.deepStrictEqual(ev.results.graph.confusion, m2.c); assert.notDeepStrictEqual(m2.c, m1.c);
    const baseCsv = await (await api('GET', `/api/analyses/${baseAid}/transactions/export`, null, true)).text();
    const rowsBase = baseCsv.replace(/^\uFEFF/, '').trim().split('\r\n').slice(1).map((l) => { const f = l.split(','); return { ts: Number(f[1]), score: Number(f[3]), label: f.at(-1) }; });
    assert.deepStrictEqual(ev.results.baseline.confusion, manual(rowsBase, 40, 49, 0.8).c);
    assert.strictEqual(ev.results.baseline.featureSet, 'local'); assert.strictEqual(ev.results.graph.featureSet, 'local_graph');
    ok('baseline + graph evaluation with custom split (40-49) and threshold 0.8 matches independent counts');
    assert.strictEqual((await api('GET', `/api/analyses/${baseAid}`)).body.evaluationStatus, 'completed');

    r = await api('GET', '/api/performance/comparison?model=random_forest'); const C = r.body;
    assert.strictEqual(C.state, 'configured'); assert.strictEqual(C.evaluationId, evId);
    for (const row of C.featureSetPerformance.rows) {
      if (row.baseline !== null && row.graph !== null) near6(row.delta, row.graph - row.baseline);
    }
    assert.deepStrictEqual(C.featureSetPerformance.rows.map((x) => x.metric), ['precision', 'recall', 'f1', 'prAuc']);
    assert.ok(['improved', 'declined', 'no_meaningful_change'].includes(C.impact.state));
    const dPr = ev.results.graph.metrics.prAuc - ev.results.baseline.metrics.prAuc;
    assert.strictEqual(C.impact.state, dPr > 0.005 ? 'improved' : dPr < -0.005 ? 'declined' : 'no_meaningful_change');
    assert.strictEqual(C.configuration.testingSteps, '40-49'); assert.strictEqual(C.configuration.trainingSteps, '1-39'); assert.strictEqual(C.configuration.threshold, 0.8);
    assert.ok(C.fairComparison.filter((x) => x.status === 'met').length === 4 && C.fairComparison.find((x) => x.key === 'label_free_graph_features').status === 'by_design');
    ok(`baseline vs graph: PR-AUC ${ev.results.baseline.metrics.prAuc} -> ${ev.results.graph.metrics.prAuc} (${C.impact.state}); fair-comparison checks computed`);
    r = await api('GET', '/api/performance?model=random_forest&variant=baseline');
    assert.strictEqual(r.body.selected.metrics.precision, ev.results.baseline.metrics.precision); assert.strictEqual(r.body.diagnostics.confusionMatrix.tp, ev.results.baseline.confusion.tp);
    assert.ok(r.body.selected.note.includes('0.8') && r.body.selected.note.includes('40-49'));
    assert.strictEqual((await api('GET', '/api/performance?variant=x')).status, 400); assert.strictEqual((await api('GET', '/api/performance?model=x')).status, 400);
    r = await api('GET', '/api/performance?model=xgboost'); assert.strictEqual(r.body.selected.available, false); assert.strictEqual(r.body.models.find((x) => x.key === 'xgboost').evaluationStatus, 'awaiting_evaluation');
    r = await api('GET', '/api/dashboard'); assert.ok(r.body.recentAnalyses.every((x) => x.evaluationStatus === 'completed')); ok('overview per model/variant, dashboard shows evaluation status');

    // list, export, delete
    r = await api('GET', E(`?datasetId=${id}`)); assert.strictEqual(r.body.items.length, 2); assert.strictEqual(r.body.items[0].results.graph.roc, undefined);
    const xcsv = await api('GET', E(`/${evId}/export?format=csv`), null, true); assert.ok(xcsv.headers.get('content-disposition').includes('attachment'));
    const xlines = (await xcsv.text()).replace(/^\uFEFF/, '').trim().split('\r\n'); assert.strictEqual(xlines.length, 3); assert.ok(xlines[0].startsWith('model,variant')); assert.ok(xlines[1].startsWith('random_forest,baseline,local,0.8,40,49'));
    const xjson = await api('GET', E(`/${evId}/export?format=json`), null, true); assert.ok(JSON.parse(await xjson.text()).results.graph.roc.length > 2);
    assert.strictEqual((await api('GET', E(`/${evId}/export?format=xml`))).status, 400);
    assert.strictEqual((await api('DELETE', E(`/${evId}`))).status, 204);
    assert.strictEqual((await api('GET', `/api/analyses/${baseAid}`)).body.evaluationStatus, 'not_configured'); // only the deleted evaluation covered it
    assert.strictEqual((await api('GET', `/api/analyses/${aid}`)).body.evaluationStatus, 'completed'); // the first evaluation still covers it
    ok('export CSV/JSON; deleting an evaluation resets only the analyses it alone covered');
    // deleting an analysis removes the evaluations built on it
    r = await api('POST', E(''), bodyOk); const ev3 = await awaitEval(r.body._id); assert.strictEqual(ev3.status, 'completed', ev3.error);
    assert.strictEqual((await api('DELETE', `/api/analyses/${baseAid}`)).status, 204);
    r = await api('GET', E(`?datasetId=${id}`)); assert.strictEqual(r.body.items.length, 1); assert.deepStrictEqual(r.body.items[0].results.baseline, undefined);
    assert.strictEqual((await api('GET', `/api/analyses/${aid}`)).body.evaluationStatus, 'completed');
    assert.strictEqual((await api('DELETE', E(`/${r.body.items[0]._id}`))).status, 204);
    assert.strictEqual((await api('GET', `/api/analyses/${aid}`)).body.evaluationStatus, 'not_configured');
    assert.strictEqual(await require('../src/models/Evaluation').countDocuments(), 0); ok('deleting an analysis removes evaluations that used it');

    console.log('Increment 2: failure + retry');
    const Dataset = require('../src/models/Dataset');
    const ds = await Dataset.findById(id);
    const tp = ds.files.transactions.storedPath, backup = tp + '.bak';
    fs.renameSync(tp, backup);
    r = await api('POST', '/api/analyses', { datasetId: id, model: 'xgboost', featureSet: 'local' });
    assert.strictEqual(r.status, 202); const bid = r.body._id;
    r = await poll(() => api('GET', `/api/analyses/${bid}`), (x) => ['completed', 'failed'].includes(x.body.status), 'failing analysis');
    assert.strictEqual(r.body.status, 'failed'); assert.strictEqual(r.body.canRetry, true);
    assert.strictEqual((await api('GET', `/api/analyses/${bid}/transactions`)).status, 409);
    assert.strictEqual((await api('GET', `/api/datasets/${id}`)).body.status, 'ready'); ok('failure recorded, dataset released, results blocked (409)');
    fs.renameSync(backup, tp);
    assert.strictEqual((await api('POST', `/api/analyses/${bid}/retry`)).status, 202);
    r = await poll(() => api('GET', `/api/analyses/${bid}`), (x) => ['completed', 'failed'].includes(x.body.status), 'retry');
    assert.strictEqual(r.body.status, 'completed'); assert.strictEqual(r.body.attempt, 2); ok('retry succeeded (attempt 2)');
    r = await api('GET', '/api/analyses?limit=5'); assert.strictEqual(r.body.items.length, 2);
    r = await api('GET', '/api/dashboard'); assert.strictEqual(r.body.recentAnalyses.length, 2); ok('recent analyses list');

    console.log('Cleanup / cascade');
    assert.strictEqual((await api('DELETE', `/api/analyses/${bid}`)).status, 204);
    assert.strictEqual((await api('DELETE', `/api/datasets/${id}`)).status, 204);
    for (const m of ['TransactionResult', 'Edge', 'Community', 'Analysis', 'Dataset', 'Evaluation']) assert.strictEqual(await require(`../src/models/${m}`).countDocuments(), 0, m);
    assert.ok(!fs.existsSync(path.join(process.env.UPLOAD_DIR, id))); ok('delete dataset cascades to analyses, results, edges, files');
    console.log('\nALL API TESTS PASSED');
  } finally {
    server.close();
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
  }
})().catch((e) => { console.error('\nFAILED:', e.message); if (e.stack) console.error(e.stack.split('\n').slice(1, 4).join('\n')); process.exit(1); });
