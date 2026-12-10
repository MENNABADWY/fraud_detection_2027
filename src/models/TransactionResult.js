const { Schema, model } = require('mongoose');

const schema = new Schema(
  {
    analysisId: { type: Schema.Types.ObjectId, required: true },
    datasetId: { type: Schema.Types.ObjectId, required: true },
    transactionId: { type: String, required: true },
    timeStep: Number,
    label: { type: String, enum: ['licit', 'illicit', 'unknown'], default: 'unknown' }, // ground truth
    score: Number, // 0-1 model output
    prediction: { type: String, enum: ['licit', 'illicit'] },
    riskLevel: { type: String, enum: ['high', 'medium', 'low'] },
    communityId: { type: String, default: null }, // e.g. "C-018"; null = not in a reported community
    pagerank: Number,
    inDegree: Number,
    outDegree: Number,
    totalDegree: Number,
  },
  { versionKey: false }
);

schema.index({ analysisId: 1, transactionId: 1 }, { unique: true });
schema.index({ analysisId: 1, score: -1 });
schema.index({ analysisId: 1, timeStep: 1 });
schema.index({ analysisId: 1, communityId: 1 });
schema.index({ analysisId: 1, prediction: 1, riskLevel: 1 });

module.exports = model('TransactionResult', schema);
