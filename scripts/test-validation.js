// Runs the validation engine on sample CSVs (no MongoDB needed).
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { validateFiles } = require('../src/services/validation.service');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fg-'));
const w = (n, s) => { const p = path.join(dir, n); fs.writeFileSync(p, s); return p; };

(async () => {
  // Clean dataset -> all 8 checks pass
  let r = await validateFiles({
    transactions: w('t1.csv', 'transaction_id,time_step,feature_1\nTX001,1,0.42\nTX002,1,0.18\nTX003,2,0.73\n'),
    edges: w('e1.csv', 'source_id,target_id\nTX001,TX002\nTX002,TX003\n'),
    classes: w('c1.csv', 'transaction_id,class\nTX001,licit\nTX002,illicit\nTX003,unknown\n'),
  });
  assert.strictEqual(r.passed, true);
  assert.strictEqual(r.summary.transactionRows, 3);
  assert.deepStrictEqual(r.summary.classCounts, { licit: 1, illicit: 1, unknown: 1 });
  console.log('clean dataset: passed');

  // Dirty dataset -> mirrors the "7 blocking issues" screen
  r = await validateFiles({
    transactions: w('t2.csv', 'transaction_id,time_step,feature_1\nTX001,1,0.42\nTX002,1,0.18\nTX002,,0.73\nTX004,2,\n'),
    edges: w('e2.csv', 'source_id,target_id\nTX001,TX002\nTX001,TX002\nTX003x,TX001\nTX004,TX004\n'),
    classes: w('c2.csv', 'transaction_id,class\nTX001,licit\nTX002,illicit\nTX004,suspicious\n'),
  });
  const by = Object.fromEntries(r.checks.map((c) => [c.key, c]));
  assert.strictEqual(r.passed, false);
  assert.strictEqual(by.duplicate_ids.errorCount, 1);
  assert.strictEqual(by.missing_values.errorCount, 2);
  assert.strictEqual(by.duplicate_edges.errorCount, 1);
  assert.strictEqual(by.self_loops.errorCount, 1);
  assert.strictEqual(by.invalid_edge_refs.errorCount, 1);
  assert.ok(by.invalid_class_labels.errorCount >= 1);
  assert.strictEqual(by.duplicate_ids.details[0].row, 4); // row numbers count the header
  console.log('dirty dataset: failed as expected ->', r.checks.filter((c) => c.errorCount).map((c) => `${c.key}:${c.errorCount}`).join(', '));

  // Missing columns
  r = await validateFiles({
    transactions: w('t3.csv', 'id,time_step\nA,1\n'),
    edges: w('e3.csv', 'source_id,target_id\n'),
    classes: w('c3.csv', 'transaction_id,class\n'),
  });
  assert.strictEqual(r.checks.find((c) => c.key === 'missing_columns').status, 'failed');
  console.log('missing columns: detected');
  const strictPaths = { transactions: path.join(dir, 't1.csv'), edges: path.join(dir, 'e1.csv'), classes: path.join(dir, 'c1.csv') };
  r = await validateFiles(strictPaths, { trainedFeatures: true });
  assert.strictEqual(r.passed, false);
  assert.match(r.checks.find(c => c.key === 'missing_columns').message, /165/);
  const header = ['transaction_id', 'time_step', ...Array.from({ length: 165 }, (_, i) => `feature_${i + 1}`)];
  strictPaths.transactions = w('full.csv', header.join(',') + '\n' + ['TX001', 1, ...Array(165).fill(0)].join(',') + '\n');
  strictPaths.edges = w('full-edges.csv', 'source_id,target_id\n');
  strictPaths.classes = w('full-classes.csv', 'transaction_id,class\nTX001,licit\n');
  assert.strictEqual((await validateFiles(strictPaths, { trainedFeatures: true })).passed, true);
  header[3] = 'feature_1';
  strictPaths.transactions = w('duplicate-header.csv', header.join(',') + '\n');
  assert.strictEqual((await validateFiles(strictPaths, { trainedFeatures: true })).passed, false);
  console.log('trained inference: requires all 165 unique feature columns');
  console.log('ALL VALIDATION TESTS PASSED');
})().catch((e) => { console.error(e); process.exit(1); });
