const Dataset = require('../models/Dataset');
const Analysis = require('../models/Analysis');
const TransactionResult = require('../models/TransactionResult');
const Edge = require('../models/Edge');
const Community = require('../models/Community');
const ApiError = require('../utils/ApiError');
const config = require('../config');
const modelClient = require('./model.client');
const { computeAnalysis } = require('./pipeline');

const clearResults = (analysisId) =>
  Promise.all([
    TransactionResult.deleteMany({ analysisId }),
    Edge.deleteMany({ analysisId }),
    Community.deleteMany({ analysisId }),
  ]);

// Atomically marks the dataset as "analyzing" so two runs can't start at once.
async function claimDataset(datasetId) {
  const ds = await Dataset.findOneAndUpdate(
    { _id: datasetId, status: { $in: ['ready', 'analyzed'] }, 'validation.passed': true },
    { status: 'analyzing' },
    { new: true }
  );
  if (ds) return ds;
  const cur = await Dataset.findById(datasetId);
  if (!cur) throw new ApiError(404, 'Dataset not found', 'NOT_FOUND');
  if (cur.status === 'analyzing') throw new ApiError(409, 'An analysis is already running for this dataset', 'ANALYSIS_IN_PROGRESS');
  throw new ApiError(409, 'Dataset must pass validation before analysis', 'DATASET_NOT_READY');
}

async function runAnalysis(analysisId) {
  const a = await Analysis.findById(analysisId);
  if (!a) return;
  const ds = await Dataset.findById(a.datasetId);
  // progress writes are chained so they never overlap each other or the final status write
  let stageChain = Promise.resolve();
  const setStage = (stage, progress, message) => Analysis.updateOne({ _id: analysisId }, { stage, progress, message });
  const queueStage = (s, p, m) => { stageChain = stageChain.then(() => setStage(s, p, m)).catch(() => {}); };
  const base = { analysisId, datasetId: a.datasetId };
  try {
    await clearResults(analysisId);
    await Analysis.updateOne({ _id: analysisId }, { status: 'running', startedAt: new Date(), error: null, stage: 'loading_data', progress: 0 });

    const paths = { transactions: ds.files.transactions.storedPath, edges: ds.files.edges.storedPath, classes: ds.files.classes.storedPath };
    const sink = {
      edges: (batch) => Edge.insertMany(batch.map((e) => ({ ...base, ...e })), { ordered: false, lean: true }),
      results: (docs) => TransactionResult.insertMany(docs.map((d) => ({ ...base, ...d })), { ordered: false, lean: true }),
    };
    const out = await computeAnalysis({
      analysisId: String(analysisId),
      paths, model: a.model, featureSet: a.featureSet,
      settings: { threshold: a.settings.threshold, riskBands: a.settings.riskBands.toObject?.() || a.settings.riskBands, minCommunitySize: a.settings.minCommunitySize },
      labelCounts: ds.summary?.classCounts,
      modelClient, sink, batchSize: config.modelService.batchSize,
      onStage: queueStage,
    });

    await stageChain; // let pending progress writes land before the final status update
    if (out.communities.length) await Community.insertMany(out.communities.map((c) => ({ ...base, ...c })), { ordered: false, lean: true });
    await Analysis.updateOne({ _id: analysisId }, {
      status: 'completed', stage: 'completed', progress: 100, message: 'Analysis complete',
      summary: out.summary, byTimeStep: out.byTimeStep, modelInfo: out.modelInfo, completedAt: new Date(),
    });
    await Dataset.updateOne({ _id: a.datasetId }, { status: 'analyzed' });
  } catch (e) {
    console.error(`analysis ${analysisId} failed:`, e.message);
    await stageChain;
    await clearResults(analysisId).catch(() => {});
    await Analysis.updateOne({ _id: analysisId }, { status: 'failed', stage: 'failed', error: e.message, message: 'Analysis failed' });
    await Dataset.updateOne({ _id: a.datasetId }, { status: 'ready' });
  }
  finally {
  await modelClient.releaseGraph(
    String(analysisId)
  ).catch(() => {});
}
}

async function deleteAnalysis(analysisId) {
  const a = await Analysis.findById(analysisId);
  if (!a) throw new ApiError(404, 'Analysis not found', 'NOT_FOUND');
  if (a.status === 'running' || a.status === 'queued') throw new ApiError(409, 'Analysis is still running', 'ANALYSIS_IN_PROGRESS');
  await clearResults(a._id);
  await require('./evaluation.service').onAnalysisDeleted(a._id);
  await a.deleteOne();
}

// Called at server start: runs cannot survive a restart.
async function recoverInterrupted() {
  await Analysis.updateMany({ status: { $in: ['queued', 'running'] } }, { status: 'failed', stage: 'failed', error: 'Interrupted by server restart' });
  await Dataset.updateMany({ status: 'analyzing' }, { status: 'ready' });
}

module.exports = { claimDataset, runAnalysis, deleteAnalysis, recoverInterrupted, clearResults };
