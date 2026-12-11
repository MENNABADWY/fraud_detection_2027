const { openCsv } = require('./csv');
const { CHECKS, CLASS_LABELS, KINDS } = require('../utils/constants');

const MAX_DETAILS = 50;

function pendingChecks() {
  return CHECKS.map(([key, label]) => ({ key, label, status: 'pending', errorCount: 0, message: 'Not run', details: [] }));
}

// Streams one CSV. Row numbers include the header (header = row 1), as the UI states.
async function scan(file, state, onHeader, onRow) {
  let row = 0;
  for await (const rec of openCsv(file, state)) {
    row++;
    if (row === 1) {
      if (!onHeader(rec.map((s) => s.trim()))) return false;
      continue;
    }
    onRow(rec, row);
  }
  return row > 0;
}

/**
 * Pure function (no DB): validates the three CSV files and returns the 8 check results.
 * paths = { transactions, edges, classes }
 */
async function validateFiles(paths, { trainedFeatures = false } = {}) {
  const checks = Object.fromEntries(
    CHECKS.map(([key, label, ok]) => [key, { key, label, status: 'passed', errorCount: 0, details: [], message: ok }])
  );
  const issue = (key, file, row, message) => {
    const c = checks[key];
    c.status = 'failed';
    c.errorCount++;
    if (c.details.length < MAX_DETAILS) c.details.push({ file, row, message });
  };
  const state = { badEncoding: false };
  const summary = {
    transactionRows: 0, transactionColumns: 0, timeStepMin: null, timeStepMax: null,
    edgeRows: 0, classCounts: { licit: 0, illicit: 0, unknown: 0 },
  };
  const safeScan = async (file, name, onHeader, onRow) => {
    try { return await scan(file, state, onHeader, onRow); }
    catch (e) { issue('file_compatibility', name, null, `Could not parse ${name}: ${e.message}`); return false; }
  };
  const cell = (rec, i) => (rec[i] ?? '').trim();

  // ---- transactions.csv ----
  const txIds = new Set();
  let H, idIdx, tsIdx, featIdx;
  const txOk = await safeScan(paths.transactions, 'transactions.csv', (h) => {
    H = h;
    idIdx = h.indexOf('transaction_id');
    tsIdx = h.indexOf('time_step');
    featIdx = h.map((x, i) => (/^feature_\d+$/.test(x) ? i : -1)).filter((i) => i >= 0);
    summary.transactionColumns = h.length;
    const miss = [];
    if (idIdx < 0) miss.push('transaction_id');
    if (tsIdx < 0) miss.push('time_step');
    if (!featIdx.length) miss.push('feature_1…');
    if (miss.length) { issue('missing_columns', 'transactions.csv', 1, `Missing column(s): ${miss.join(', ')}`); return false; }
    if (trainedFeatures) {
      const expected = ['transaction_id', 'time_step', ...Array.from({ length: 165 }, (_, i) => `feature_${i + 1}`)];
      if (h.length !== expected.length || new Set(h).size !== expected.length || !expected.every(name => h.includes(name))) {
        issue('missing_columns', 'transactions.csv', 1, 'Trained models require transaction_id, time_step and exactly feature_1 through feature_165');
        return false;
      }
    }
    return true;
  }, (rec, row) => {
    const F = 'transactions.csv';
    summary.transactionRows++;
    if (rec.length !== H.length) issue('file_compatibility', F, row, `Expected ${H.length} columns, found ${rec.length}`);
    const id = cell(rec, idIdx);
    if (!id) issue('missing_values', F, row, 'transaction_id is blank');
    else if (txIds.has(id)) issue('duplicate_ids', F, row, `Duplicate transaction_id ${id}`);
    else txIds.add(id);
    const ts = cell(rec, tsIdx);
    if (!ts) issue('missing_values', F, row, 'time_step is blank');
    else if (!/^-?\d+$/.test(ts)) issue('file_compatibility', F, row, `time_step must be an integer (got "${ts.slice(0, 20)}")`);
    else {
      const n = Number(ts);
      if (summary.timeStepMin === null || n < summary.timeStepMin) summary.timeStepMin = n;
      if (summary.timeStepMax === null || n > summary.timeStepMax) summary.timeStepMax = n;
    }
    for (const i of featIdx) {
      const v = cell(rec, i);
      if (v === '') issue('missing_values', F, row, `${H[i]} is blank`);
      else if (!Number.isFinite(Number(v))) issue('file_compatibility', F, row, `${H[i]} is not numeric (got "${v.slice(0, 20)}")`);
    }
  });

  // ---- edges.csv ----
  const seenEdges = new Set();
  let sIdx, tIdx;
  await safeScan(paths.edges, 'edges.csv', (h) => {
    sIdx = h.indexOf('source_id');
    tIdx = h.indexOf('target_id');
    const miss = [];
    if (sIdx < 0) miss.push('source_id');
    if (tIdx < 0) miss.push('target_id');
    if (miss.length) { issue('missing_columns', 'edges.csv', 1, `Missing column(s): ${miss.join(', ')}`); return false; }
    return true;
  }, (rec, row) => {
    const F = 'edges.csv';
    summary.edgeRows++;
    const s = cell(rec, sIdx), t = cell(rec, tIdx);
    if (!s || !t) { issue('missing_values', F, row, `${!s ? 'source_id' : 'target_id'} is blank`); return; }
    if (s === t) issue('self_loops', F, row, `Self-loop on ${s}`);
    const key = `${s}\u0000${t}`;
    if (seenEdges.has(key)) issue('duplicate_edges', F, row, `Repeated pair ${s} → ${t}`);
    else seenEdges.add(key);
    if (txOk) {
      if (!txIds.has(s)) issue('invalid_edge_refs', F, row, `Endpoint ${s} not found in transactions`);
      else if (!txIds.has(t)) issue('invalid_edge_refs', F, row, `Endpoint ${t} not found in transactions`);
    }
  });

  // ---- classes.csv ----
  const classed = new Set();
  let cIdIdx, clsIdx;
  const clsOk = await safeScan(paths.classes, 'classes.csv', (h) => {
    cIdIdx = h.indexOf('transaction_id');
    clsIdx = h.indexOf('class');
    const miss = [];
    if (cIdIdx < 0) miss.push('transaction_id');
    if (clsIdx < 0) miss.push('class');
    if (miss.length) { issue('missing_columns', 'classes.csv', 1, `Missing column(s): ${miss.join(', ')}`); return false; }
    return true;
  }, (rec, row) => {
    const F = 'classes.csv';
    const id = cell(rec, cIdIdx), cls = cell(rec, clsIdx);
    if (!id || !cls) { issue('missing_values', F, row, `${!id ? 'transaction_id' : 'class'} is blank`); return; }
    if (!CLASS_LABELS.includes(cls)) issue('invalid_class_labels', F, row, `${cls} is not licit, illicit or unknown`);
    else summary.classCounts[cls]++;
    if (classed.has(id)) issue('duplicate_ids', F, row, `Duplicate transaction_id ${id} in classes.csv`);
    classed.add(id);
    if (txOk && !txIds.has(id)) issue('invalid_class_labels', F, row, `${id} not found in transactions`);
  });
  if (txOk && clsOk) {
    let covered = 0;
    for (const id of classed) if (txIds.has(id)) covered++;
    if (txIds.size - covered > 0) issue('invalid_class_labels', 'classes.csv', null, `${txIds.size - covered} transactions have no class row`);
  }

  if (state.badEncoding) issue('file_compatibility', 'all', null, 'File is not valid UTF-8');

  // ---- finalize ----
  let blockingIssues = 0;
  const list = CHECKS.map(([key]) => {
    const c = checks[key];
    blockingIssues += c.errorCount;
    if (c.errorCount) {
      c.message = c.errorCount === 1 ? c.details[0].message : `${c.errorCount} issues · e.g. ${c.details[0].message}`;
    }
    return c;
  });
  return { checks: list, summary, blockingIssues, passed: blockingIssues === 0 };
}

// DB-aware runner, executed in the background after POST /validate returns 202.
async function runValidation(datasetId) {
  const Dataset = require('../models/Dataset');
  const ds = await Dataset.findById(datasetId);
  if (!ds) return;
  try {
    const paths = Object.fromEntries(KINDS.map((k) => [k, ds.files[k].storedPath]));
    const r = await validateFiles(paths, { trainedFeatures: require('../config').modelService.mode === 'http' });
    ds.validation = { ranAt: new Date(), passed: r.passed, blockingIssues: r.blockingIssues, checks: r.checks };
    ds.summary = r.summary;
    ds.status = r.passed ? 'ready' : 'needs_attention';
  } catch (e) {
    ds.status = 'failed';
    ds.validation = { ranAt: new Date(), passed: false, blockingIssues: 0, error: e.message, checks: pendingChecks() };
  }
  await ds.save();
}

module.exports = { validateFiles, runValidation, pendingChecks };
