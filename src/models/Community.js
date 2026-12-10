const { Schema, model } = require('mongoose');

const schema = new Schema(
  {
    analysisId: { type: Schema.Types.ObjectId, required: true },
    communityId: { type: String, required: true }, // "C-001" = largest
    size: Number,
    flaggedCount: Number, // members predicted illicit
    avgScore: Number,
    maxScore: Number,
  },
  { versionKey: false }
);
schema.index({ analysisId: 1, communityId: 1 }, { unique: true });
schema.index({ analysisId: 1, flaggedCount: -1 });

module.exports = model('Community', schema);
