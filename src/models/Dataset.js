const { Schema, model } = require('mongoose');

const fileSchema = new Schema(
  {
    originalName: String,
    storedPath: String,
    size: Number,
    columnCount: Number,
    headers: [String],
    preview: { columns: [String], rows: [Schema.Types.Mixed], totalColumns: Number },
    uploadedAt: Date,
  },
  { _id: false }
);

const checkSchema = new Schema(
  {
    key: String,
    label: String,
    status: { type: String, enum: ['pending', 'passed', 'failed'], default: 'pending' },
    errorCount: { type: Number, default: 0 },
    message: String,
    details: [{ file: String, row: Number, message: String, _id: false }],
  },
  { _id: false }
);

const datasetSchema = new Schema(
  {
    name: { type: String, default: 'Untitled dataset', trim: true },
    status: {
      type: String,
      enum: ['empty', 'incomplete', 'uploaded', 'validating', 'needs_attention', 'ready', 'analyzing', 'analyzed', 'failed'],
      default: 'empty',
      index: true,
    },
    files: {
      transactions: { type: fileSchema },
      edges: { type: fileSchema },
      classes: { type: fileSchema },
    },
    summary: {
      transactionRows: Number,
      transactionColumns: Number,
      timeStepMin: Number,
      timeStepMax: Number,
      edgeRows: Number,
      classCounts: { licit: Number, illicit: Number, unknown: Number },
    },
    validation: {
      ranAt: Date,
      passed: { type: Boolean, default: false },
      blockingIssues: { type: Number, default: 0 },
      error: String,
      checks: [checkSchema],
    },
  },
  { timestamps: true }
);

module.exports = model('Dataset', datasetSchema);
