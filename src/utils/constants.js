const KINDS = ['transactions', 'edges', 'classes'];

const SCHEMAS = {
  transactions: 'transaction_id, time_step, feature_1 … feature_165 (unique text ID, integer time step, numeric features)',
  edges: 'source_id, target_id (both IDs must exist in transactions; no duplicates or self-loops)',
  classes: 'transaction_id, class (one row per transaction; class: licit, illicit or unknown)',
};

const CLASS_LABELS = ['licit', 'illicit', 'unknown'];

const CHECKS = [
  ['missing_columns', 'Missing required columns', 'All required headers present'],
  ['duplicate_ids', 'Duplicate transaction IDs', '0 duplicates - unique transaction_id values'],
  ['missing_values', 'Missing values', '0 blanks in required fields'],
  ['invalid_edge_refs', 'Invalid edge references', 'All endpoints exist in transaction_id'],
  ['duplicate_edges', 'Duplicate edges', '0 repeated source/target pairs'],
  ['self_loops', 'Self-loops', '0 edges with identical endpoints'],
  ['invalid_class_labels', 'Invalid class labels', 'Only licit, illicit or unknown'],
  ['file_compatibility', 'File compatibility', 'UTF-8 CSV - matching IDs and numeric types'],
];

module.exports = { KINDS, SCHEMAS, CLASS_LABELS, CHECKS };

// ---- Increment 2: analysis ----
const MODELS = {
  logistic_regression: {
    name: 'Logistic Regression',
    type: 'Supervised classifier'
  },

  random_forest: {
    name: 'Random Forest',
    type: 'Supervised classifier'
  },

  xgboost: {
    name: 'XGBoost',
    type: 'Supervised classifier'
  }
};

const FEATURE_SETS = {
  local: 'Local features',
  local_graph: 'Local + Graph features',
  all_reference: 'All reference features'
};
const DEFAULT_SETTINGS = {
  threshold: 0.5, // score >= threshold => predicted illicit
  riskBands: { high: 0.9, medium: 0.75 }, // separate from the prediction threshold (see Risk alerts UI)
  minCommunitySize: 2, // singletons are not reported as communities
};
module.exports.MODELS = MODELS;
module.exports.FEATURE_SETS = FEATURE_SETS;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
