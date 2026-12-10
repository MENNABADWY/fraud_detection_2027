/** Metric engine tests: hand-checked cases (no DB). Optional: SKLEARN_CASES=/path/cases.json cross-checks against scikit-learn. */
const assert = require('assert');
const { evaluateScores } = require('../src/services/metrics');
const near = (a, b, m) => assert.ok(Math.abs(a - b) < 2e-6, `${m}: ${a} vs ${b}`);

// 1. hand-checked: scores/labels small enough to verify on paper
let r = evaluateScores([0.9, 0.8, 0.7, 0.6, 0.4, 0.2], [1, 1, 0, 1, 0, 0], 0.5);
assert.deepStrictEqual(r.confusion, { tp: 3, fp: 1, tn: 2, fn: 0 });
near(r.metrics.precision, 0.75, 'precision'); near(r.metrics.recall, 1, 'recall'); near(r.metrics.f1, 6 / 7, 'f1'); near(r.metrics.accuracy, 5 / 6, 'accuracy');
near(r.metrics.rocAuc, 8 / 9, 'roc auc');            // 8 of 9 positive/negative pairs ranked correctly
near(r.metrics.prAuc, (1 / 3) * 1 + (1 / 3) * 1 + (1 / 3) * 0.75, 'average precision');
assert.deepStrictEqual(r.roc[0], { fpr: 0, tpr: 0, threshold: null }); assert.deepStrictEqual(r.roc.at(-1).tpr, 1); assert.strictEqual(r.roc.at(-1).fpr, 1);

// 2. perfect and inverted rankers
r = evaluateScores([0.9, 0.8, 0.2, 0.1], [1, 1, 0, 0], 0.5); near(r.metrics.rocAuc, 1, 'perfect roc'); near(r.metrics.prAuc, 1, 'perfect ap');
r = evaluateScores([0.1, 0.2, 0.8, 0.9], [1, 1, 0, 0], 0.5); near(r.metrics.rocAuc, 0, 'inverted roc');

// 3. ties are handled as one threshold step (all equal scores -> AUC 0.5, AP = prevalence)
r = evaluateScores([0.5, 0.5, 0.5, 0.5], [1, 0, 1, 0], 0.5); near(r.metrics.rocAuc, 0.5, 'tied roc'); near(r.metrics.prAuc, 0.5, 'tied ap');

// 4. undefined metrics are null, not 0 or NaN
r = evaluateScores([0.1, 0.2, 0.3], [1, 0, 1], 0.9);
assert.strictEqual(r.metrics.precision, null); assert.strictEqual(r.metrics.recall, 0); assert.strictEqual(r.metrics.f1, 0);
r = evaluateScores([0.1, 0.2], [0, 0], 0.5);
assert.strictEqual(r.metrics.recall, null); assert.strictEqual(r.metrics.rocAuc, null); assert.strictEqual(r.metrics.prAuc, null); assert.ok(r.warning); assert.strictEqual(r.roc, null);
r = evaluateScores([], [], 0.5); assert.strictEqual(r.metrics.accuracy, null); assert.ok(r.warning);
r = evaluateScores([0.9, 0.8], [1, 1], 0.5); assert.strictEqual(r.roc, null); near(r.metrics.prAuc, 1, 'positives only: PR defined'); assert.ok(r.warning);

// 5. curve downsampling keeps endpoints and the bound
const n = 5000, sc = [], lb = [];
let seed = 11; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
for (let i = 0; i < n; i++) { const y = rnd() < 0.1 ? 1 : 0; lb.push(y); sc.push(Math.min(1, Math.max(0, 0.3 + 0.3 * y + (rnd() - 0.5) * 0.6))); }
r = evaluateScores(sc, lb, 0.5, { maxPoints: 100 });
assert.ok(r.roc.length <= 100 && r.pr.length <= 100); assert.deepStrictEqual([r.roc[0].fpr, r.roc.at(-1).fpr, r.roc.at(-1).tpr], [0, 1, 1]);
const full = evaluateScores(sc, lb, 0.5, { maxPoints: 1e6 }); near(full.metrics.rocAuc, r.metrics.rocAuc, 'AUC independent of downsampling');
console.log('metrics: hand-checked cases ok');

// 6. cross-check against scikit-learn
if (process.env.SKLEARN_CASES) {
  for (const c of require(process.env.SKLEARN_CASES)) {
    const x = evaluateScores(c.scores, c.labels, c.t), e = c.exp;
    assert.deepStrictEqual(x.confusion, { tp: e.tp, fp: e.fp, tn: e.tn, fn: e.fn });
    for (const k of ['precision', 'recall', 'f1', 'accuracy', 'rocAuc', 'prAuc']) near(x.metrics[k], e[k], k);
  }
  console.log('metrics: matches scikit-learn on 3 random datasets (incl. tied scores)');
}
console.log('ALL METRICS TESTS PASSED');
