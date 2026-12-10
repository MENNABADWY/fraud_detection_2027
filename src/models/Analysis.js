const { Schema, model } = require('mongoose');

const analysisSchema = new Schema(
  {
    datasetId: { type: Schema.Types.ObjectId, ref: 'Dataset', required: true, index: true },
    model: { type: String, required: true },
    featureSet: { type: String, required: true },
    settings: {
      threshold: Number,
      riskBands: { high: Number, medium: Number },
      minCommunitySize: Number,
    },
    status: { type: String, enum: ['queued', 'running', 'completed', 'failed'], default: 'queued', index: true },
    stage: { type: String, default: 'queued' },
    progress: { type: Number, default: 0 },
    message: String,
    error: String,
    attempt: { type: Number, default: 1 },
    modelInfo: { name: String, version: String, runId: String, source: String },
    summary: {
      totalTransactions: Number,
      totalEdges: Number,
      totalScored: Number,
      predictedIllicit: Number,
      predictedLicit: Number,
      highRiskPredicted: Number,
      riskCounts: { high: Number, medium: Number, low: Number },
      communities: Number,
      labelCounts: { licit: Number, illicit: Number, unknown: Number },
      timeSteps: Number,
      modelFlaggedPct: Number,
    },
    byTimeStep: [{ timeStep: Number, total: Number, flagged: Number, _id: false }],
    evaluationStatus: { type: String, enum: ['not_configured', 'completed'], default: 'not_configured' },
    startedAt: Date,
    completedAt: Date,
  },
  { timestamps: true }
);

module.exports = model('Analysis', analysisSchema);
