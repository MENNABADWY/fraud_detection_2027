const { Schema, model } = require('mongoose');
const variant = { analysisId: { type: Schema.Types.ObjectId, ref: 'Analysis' }, featureSet: String };
const schema = new Schema(
  {
    datasetId: { type: Schema.Types.ObjectId, ref: 'Dataset', required: true, index: true },
    model: { type: String, required: true },
    status: { type: String, enum: ['queued', 'running', 'completed', 'failed'], default: 'queued', index: true },
    error: String,
    config: {
      testFromTimeStep: Number,
      testToTimeStep: Number,
      trainThroughTimeStep: Number, // informational: testFromTimeStep - 1
      threshold: Number,
      target: { type: String, default: 'illicit_vs_licit' },
    },
    baseline: variant, // analysis scored with local / local_aggregated features
    graph: variant, // analysis scored with graph_enhanced features
    // { baseline?: VariantResult, graph?: VariantResult } - counts, metrics, confusion, roc[], pr[]
    results: { type: Schema.Types.Mixed, default: {} },
    completedAt: Date,
  },
  { timestamps: true }
);
schema.index({ datasetId: 1, model: 1, status: 1, completedAt: -1 });
module.exports = model('Evaluation', schema);
