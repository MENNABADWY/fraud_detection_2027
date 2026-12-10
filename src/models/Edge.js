const { Schema, model } = require('mongoose');

const schema = new Schema(
  {
    analysisId: { type: Schema.Types.ObjectId, required: true },
    source: { type: String, required: true },
    target: { type: String, required: true },
  },
  { versionKey: false }
);
schema.index({ analysisId: 1, source: 1 });
schema.index({ analysisId: 1, target: 1 });

module.exports = model('Edge', schema);
