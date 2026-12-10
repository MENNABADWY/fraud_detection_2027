const Dataset = require('../models/Dataset');
const Analysis = require('../models/Analysis');
const Evaluation = require('../models/Evaluation');
const TransactionResult = require('../models/TransactionResult');
const ApiError = require('../utils/ApiError');
const { MODELS } = require('../utils/constants');
const { evaluateScores } = require('./metrics');

const BASELINE_SETS = ['local', 'local_aggregated'];
const GRAPH_SETS = ['local_graph', 'graph_enhanced'];
const bad = (m) => new ApiError(400, m, 'INVALID_EVALUATION');

/** Default split mirrors the usual 1-34 train / 35-49 test split on a 49-step dataset (first 70% train). */
function defaultTestFrom(min, max) {
  const steps = max - min + 1;
  return steps >= 10 ? min + Math.floor(0.7 * steps) : max;
}

async function completedAnalyses(datasetId, model) {
  return Analysis.find({ datasetId, model, status: 'completed' }).sort({ completedAt: -1 }).select('model featureSet completedAt settings summary');
}

/** Options for the "Configure evaluation" form. */
async function configOptions(datasetId) {
  const ds = await Dataset.findById(datasetId).select('name summary');
  if (!ds) throw new ApiError(404, 'Dataset not found', 'NOT_FOUND');
  const min = ds.summary?.timeStepMin, max = ds.summary?.timeStepMax;
  const analyses = await Analysis.find({ datasetId, status: 'completed' }).sort({ completedAt: -1 }).select('model featureSet completedAt settings');
  const models = Object.entries(MODELS).map(([key, m]) => {
    const mine = analyses.filter((a) => a.model === key);
    const pick = (sets) => mine.filter((a) => sets.includes(a.featureSet)).map((a) => ({ analysisId: a._id, featureSet: a.featureSet, completedAt: a.completedAt }));
    const baseline = pick(BASELINE_SETS), graph = pick(GRAPH_SETS);
    return { key, name: m.name, type: m.type, baselineAnalyses: baseline, graphAnalyses: graph, canEvaluate: baseline.length > 0 || graph.length > 0, canCompare: baseline.length > 0 && graph.length > 0 };
  });
  return {
    dataset: { id: ds._id, name: ds.name },
    timeSteps: min === undefined ? null : { min, max },
    defaults: { testFromTimeStep: min === undefined ? null : defaultTestFrom(min, max), testToTimeStep: max ?? null, threshold: 0.5, target: 'illicit_vs_licit' },
    targets: [{ key: 'illicit_vs_licit', label: 'Illicit vs licit (unknown labels excluded)' }],
    models,
    dataSplit: { method: 'temporal', note: 'Transactions in time steps from testFromTimeStep to testToTimeStep are the test set. The model service must have been trained only on earlier steps.' },
  };
}

function parseConfig(body, ds) {
  const min = ds.summary?.timeStepMin, max = ds.summary?.timeStepMax;
  if (min === undefined) throw new ApiError(409, 'Dataset has no time step range yet', 'DATASET_NOT_READY');
  const from = body.testFromTimeStep ?? defaultTestFrom(min, max);
  const to = body.testToTimeStep ?? max;
  const threshold = body.threshold ?? 0.5;
  const target = body.target ?? 'illicit_vs_licit';
  if (!Number.isInteger(from) || !Number.isInteger(to)) throw bad('testFromTimeStep and testToTimeStep must be integers');
  if (from < min || to > max || from > to) throw bad(`Test range must satisfy ${min} <= testFromTimeStep <= testToTimeStep <= ${max}`);
  if (from === min) throw bad('The test range cannot start at the first time step: nothing would be left for training');
  if (typeof threshold !== 'number' || !(threshold > 0 && threshold < 1)) throw bad('threshold must be a number between 0 and 1');
  if (target !== 'illicit_vs_licit') throw bad('target must be illicit_vs_licit');
  return { testFromTimeStep: from, testToTimeStep: to, trainThroughTimeStep: from - 1, threshold, target };
}

async function pickAnalysis({ id, datasetId, model, sets, label }) {
  if (id) {
    const a = await Analysis.findById(id).select('datasetId model featureSet status');
    if (!a) throw new ApiError(404, `${label} analysis not found`, 'NOT_FOUND');
    if (String(a.datasetId) !== String(datasetId)) throw bad(`${label} analysis belongs to a different dataset`);
    if (a.model !== model) throw bad(`${label} analysis used model ${a.model}, not ${model}`);
    if (a.status !== 'completed') throw new ApiError(409, `${label} analysis is ${a.status}`, 'ANALYSIS_NOT_COMPLETE');
    if (!sets.includes(a.featureSet)) throw bad(`${label} analysis must use one of: ${sets.join(', ')} (got ${a.featureSet})`);
    return a;
  }
  return Analysis.findOne({ datasetId, model, status: 'completed', featureSet: { $in: sets } }).sort({ completedAt: -1 }).select('datasetId model featureSet status');
}

/** Validates and creates a queued evaluation. Analyses are auto-selected (latest completed) when not given. */
async function createEvaluation(body = {}) {
  const { datasetId, model } = body;
  if (!datasetId) throw bad('datasetId is required');
  if (!MODELS[model]) throw bad(`model must be one of ${Object.keys(MODELS).join(', ')}`);
  const ds = await Dataset.findById(datasetId).select('name summary');
  if (!ds) throw new ApiError(404, 'Dataset not found', 'NOT_FOUND');
  const config = parseConfig(body, ds);
  const [baseline, graph] = await Promise.all([
    pickAnalysis({ id: body.baselineAnalysisId, datasetId, model, sets: BASELINE_SETS, label: 'Baseline' }),
    pickAnalysis({ id: body.graphAnalysisId, datasetId, model, sets: GRAPH_SETS, label: 'Graph-enhanced' }),
  ]);
  if (!baseline && !graph) {
    throw new ApiError(409, `No completed analysis for ${MODELS[model].name} on this dataset. Run an analysis first.`, 'NO_ANALYSIS');
  }
  return Evaluation.create({
    datasetId, model, config, status: 'queued',
    baseline: baseline ? { analysisId: baseline._id, featureSet: baseline.featureSet } : undefined,
    graph: graph ? { analysisId: graph._id, featureSet: graph.featureSet } : undefined,
  });
}

async function evaluateAnalysis(analysisId, cfg) {
  const filter = { analysisId, label: { $in: ['licit', 'illicit'] }, timeStep: { $gte: cfg.testFromTimeStep, $lte: cfg.testToTimeStep } };
  const scores = [], labels = [];
  const cursor = TransactionResult.find(filter).select('score label -_id').lean().cursor();
  for await (const d of cursor) { scores.push(d.score); labels.push(d.label === 'illicit' ? 1 : 0); }
  const excludedUnknown = await TransactionResult.countDocuments({ analysisId, label: 'unknown', timeStep: { $gte: cfg.testFromTimeStep, $lte: cfg.testToTimeStep } });
  const r = evaluateScores(scores, labels, cfg.threshold);
  r.counts.excludedUnknown = excludedUnknown;
  return r;
}

async function runEvaluation(id) {
  const ev = await Evaluation.findById(id);
  if (!ev) return;
  try {
    await Evaluation.updateOne({ _id: id }, { status: 'running', error: null });
    const cfg = ev.config;
    const results = {};
    for (const key of ['baseline', 'graph']) {
      if (!ev[key]?.analysisId) continue;
      const a = await Analysis.findById(ev[key].analysisId).select('status');
      if (!a || a.status !== 'completed') throw new Error(`The ${key} analysis is no longer available`);
      results[key] = { analysisId: ev[key].analysisId, featureSet: ev[key].featureSet, ...(await evaluateAnalysis(ev[key].analysisId, cfg)) };
    }
    await Evaluation.updateOne({ _id: id }, { status: 'completed', results, completedAt: new Date() });
    const ids = ['baseline', 'graph'].map((k) => ev[k]?.analysisId).filter(Boolean);
    await Analysis.updateMany({ _id: { $in: ids } }, { evaluationStatus: 'completed' });
  } catch (e) {
    console.error(`evaluation ${id} failed:`, e.message);
    await Evaluation.updateOne({ _id: id }, { status: 'failed', error: e.message });
  }
}

/** When an analysis is deleted, evaluations built on it go too; other analyses lose "completed" if nothing else covers them. */
async function onAnalysisDeleted(analysisId) {
  const evs = await Evaluation.find({ $or: [{ 'baseline.analysisId': analysisId }, { 'graph.analysisId': analysisId }] }).select('baseline graph');
  if (!evs.length) return;
  await Evaluation.deleteMany({ _id: { $in: evs.map((e) => e._id) } });
  const others = new Set();
  for (const e of evs) for (const k of ['baseline', 'graph']) if (e[k]?.analysisId && String(e[k].analysisId) !== String(analysisId)) others.add(String(e[k].analysisId));
  for (const oid of others) {
    const still = await Evaluation.exists({ status: 'completed', $or: [{ 'baseline.analysisId': oid }, { 'graph.analysisId': oid }] });
    if (!still) await Analysis.updateOne({ _id: oid }, { evaluationStatus: 'not_configured' });
  }
}

async function deleteEvaluation(id) {
  const ev = await Evaluation.findById(id);
  if (!ev) throw new ApiError(404, 'Evaluation not found', 'NOT_FOUND');
  if (ev.status === 'running' || ev.status === 'queued') throw new ApiError(409, 'Evaluation is still running', 'EVALUATION_IN_PROGRESS');
  await ev.deleteOne();
  for (const k of ['baseline', 'graph']) {
    const aid = ev[k]?.analysisId;
    if (!aid) continue;
    const still = await Evaluation.exists({ status: 'completed', $or: [{ 'baseline.analysisId': aid }, { 'graph.analysisId': aid }] });
    if (!still) await Analysis.updateOne({ _id: aid }, { evaluationStatus: 'not_configured' });
  }
}

async function recoverInterruptedEvaluations() {
  await Evaluation.updateMany({ status: { $in: ['queued', 'running'] } }, { status: 'failed', error: 'Interrupted by server restart' });
}

module.exports = { configOptions, createEvaluation, runEvaluation, deleteEvaluation, onAnalysisDeleted, recoverInterruptedEvaluations, defaultTestFrom, BASELINE_SETS, GRAPH_SETS };
