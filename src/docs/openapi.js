/** OpenAPI 3.0 description of the FraudGuard API. Served at /api/openapi.json, UI at /api/docs. `npm run test:docs` fails if a route is missing here. */
const id = (name = 'id', description = 'MongoDB ObjectId') => ({ name, in: 'path', required: true, description, schema: { type: 'string', pattern: '^[a-f0-9]{24}$' } });
const q = (name, description, schema = { type: 'string' }, extra = {}) => ({ name, in: 'query', required: false, description, schema, ...extra });
const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
const json = (schema, description = 'OK') => ({ description, content: { 'application/json': { schema } } });
const file = (description, type) => ({ description, headers: { 'Content-Disposition': { schema: { type: 'string' } } }, content: { [type]: { schema: { type: 'string' } } } });
const err = (description) => ({ description, content: { 'application/json': { schema: ref('Error') } } });
const E = { 400: err('Invalid request'), 404: err('Not found'), 409: err('Conflict with current state'), 413: err('File exceeds 1024 MB'), 429: err('Rate limited'), 507: err('Server storage is full') };
const op = (tag, summary, { params = [], body, ok = json({ type: 'object' }), status = '200', errors = [] } = {}) => ({
  tags: [tag], summary, parameters: params,
  ...(body ? { requestBody: body } : {}),
  responses: { [status]: ok, ...Object.fromEntries(errors.map((c) => [c, E[c]])), 429: E[429] },
});
const bodyJson = (schema) => ({ required: true, content: { 'application/json': { schema } } });
const page = [q('page', 'Page number', { type: 'integer', minimum: 1, default: 1 }), q('pageSize', 'Rows per page (max 100)', { type: 'integer', minimum: 1, maximum: 100, default: 10 })];
const graphParams = [
  q('transactionId', 'Centre transaction (1-2 hop neighborhood). Omit for the top flagged connected transaction.'), q('communityId', 'Show a whole community, e.g. C-018. Not with transactionId.'),
  q('hops', '1 or 2', { type: 'integer', enum: [1, 2], default: 1 }), q('timeStep', 'Limit neighbors to one time step', { type: 'integer' }),
  q('maxNodes', 'Node cap (graph max 300, export max 5000)', { type: 'integer', minimum: 5, default: 60 }),
  q('nodeSize', 'Size basis', { type: 'string', enum: ['pagerank', 'degree', 'score', 'fixed'], default: 'pagerank' }),
  q('nodeColor', 'Color basis', { type: 'string', enum: ['prediction', 'riskLevel', 'community', 'knownLabel'], default: 'prediction' }),
];
const A = id('id', 'Analysis id');
const N = (p) => `/api/analyses/{id}/network${p}`;

module.exports = {
  openapi: '3.0.3',
  info: {
    title: 'FraudGuard AI API', version: '0.6.0',
    description: 'Dataset upload and validation, fraud analysis (ML scoring + graph metrics), dashboard and risk alerts, network explorer, and model evaluation.\n\n**No authentication:** this API is open. Run it on a trusted network or behind your own gateway.\n\nErrors use `{ "error": { "message", "code", "details?" } }`. Rate limits return **429** with `Retry-After` and `RateLimit-*` headers.',
  },
  servers: [{ url: '/' }],
  tags: ['System', 'Datasets', 'Analyses', 'Alerts', 'Dashboard', 'Network', 'Evaluations', 'Performance'].map((name) => ({ name })),
  paths: {
    '/api/health': { get: op('System', 'Health check (not rate limited)', { ok: json({ type: 'object', properties: { status: { type: 'string' }, time: { type: 'string', format: 'date-time' } } }) }) },
    '/api/models': { get: op('System', 'Models and feature sets the analysis can use') },

    '/api/datasets': {
      post: op('Datasets', 'Create a dataset', { body: bodyJson({ type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }), status: '201', errors: [400] }),
      get: op('Datasets', 'List datasets'),
    },
    '/api/datasets/{id}': {
      get: op('Datasets', 'Dataset with file status, summary and readiness', { params: [id('id', 'Dataset id')], errors: [404] }),
      delete: op('Datasets', 'Delete a dataset with its analyses, results and files', { params: [id('id', 'Dataset id')], status: '204', ok: { description: 'Deleted' }, errors: [404, 409] }),
    },
    '/api/datasets/{id}/files': {
      post: op('Datasets', 'Upload or replace one CSV (multipart field "file"; max 1024 MB)', {
        params: [id('id', 'Dataset id'), q('kind', 'Which file (auto-detected when omitted)', { type: 'string', enum: ['transactions', 'edges', 'classes'] })],
        body: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } }, required: ['file'] } } } }, status: '201', errors: [400, 404, 409, 413, 507],
      }),
    },
    '/api/datasets/{id}/files/{kind}': {
      delete: op('Datasets', 'Remove an uploaded file and return the updated dataset', { params: [id('id', 'Dataset id'), { name: 'kind', in: 'path', required: true, schema: { type: 'string', enum: ['transactions', 'edges', 'classes'] } }], errors: [404, 409] }),
    },
    '/api/datasets/{id}/validate': { post: op('Datasets', 'Run the 8 validation checks', { params: [id('id', 'Dataset id')], errors: [404, 409] }) },
    '/api/datasets/{id}/validation': { get: op('Datasets', 'Latest validation report and readiness state', { params: [id('id', 'Dataset id')], errors: [404] }) },

    '/api/analyses': {
      post: op('Analyses', 'Start an analysis (runs in the background, poll GET /api/analyses/{id})', {
        body: bodyJson({ type: 'object', properties: { datasetId: { type: 'string' }, model: { type: 'string', enum: ['logistic_regression', 'random_forest', 'xgboost'] }, featureSet: { type: 'string', enum: ['local', 'local_graph', 'all_reference'] }, threshold: { type: 'number', minimum: 0, maximum: 1, default: 0.5 } }, required: ['datasetId', 'model', 'featureSet'] }),
        status: '202', errors: [400, 404, 409],
      }),
      get: op('Analyses', 'Recent analyses', { params: [q('datasetId', 'Filter by dataset'), q('limit', 'Max rows', { type: 'integer' })] }),
    },
    '/api/analyses/{id}': {
      get: op('Analyses', 'Analysis status, stage, summary', { params: [A], errors: [404] }),
      delete: op('Analyses', 'Delete an analysis and its results (and evaluations built on it)', { params: [A], status: '204', ok: { description: 'Deleted' }, errors: [404, 409] }),
    },
    '/api/analyses/{id}/retry': { post: op('Analyses', 'Retry a failed analysis', { params: [A], status: '202', errors: [404, 409] }) },

    '/api/analyses/{id}/alerts/summary': { get: op('Alerts', 'Risk alerts summary cards and model information', { params: [A], errors: [404, 409] }) },
    '/api/analyses/{id}/alerts/filters': { get: op('Alerts', 'Filter options (time steps, communities, ...)', { params: [A], errors: [404, 409] }) },
    '/api/analyses/{id}/transactions': {
      get: op('Alerts', 'Search, filter, sort and page the scored transactions', {
        params: [A, ...page, q('search', 'Transaction id prefix'), q('timeStep', 'Time step', { type: 'integer' }), q('prediction', 'illicit or licit', { type: 'string', enum: ['illicit', 'licit'] }),
          q('riskLevel', 'high, medium or low', { type: 'string', enum: ['high', 'medium', 'low'] }), q('communityId', 'e.g. C-018'), q('sort', 'Sort field'), q('order', 'asc or desc', { type: 'string', enum: ['asc', 'desc'] })], errors: [400, 404, 409],
      }),
    },
    '/api/analyses/{id}/transactions/export': { get: op('Alerts', 'Export the filtered transactions as CSV (same filters as the list)', { params: [A], ok: file('CSV file', 'text/csv'), errors: [400, 404, 409] }) },
    '/api/analyses/{id}/transactions/{transactionId}': { get: op('Alerts', 'One transaction with its score and network metrics', { params: [A, id('transactionId', 'Transaction id')], errors: [404, 409] }) },

    '/api/dashboard': { get: op('Dashboard', 'Dashboard overview: cards, class distribution, transactions over time, recent analyses', { params: [q('datasetId', 'Dataset (default: latest analyzed)'), q('analysisId', 'Analysis (default: latest completed)')], errors: [404] }) },

    [N('/overview')]: { get: op('Network', 'Header, 4 cards and filter options', { params: [A], errors: [404, 409] }) },
    [N('/suggestions')]: { get: op('Network', 'Transaction id autocomplete (top flagged when no search)', { params: [A, q('search', 'Id prefix'), q('limit', 'Max 50', { type: 'integer', default: 10 })], errors: [400, 404, 409] }) },
    [N('/graph')]: { get: op('Network', 'Nodes and edges for the Transaction network panel', { params: [A, ...graphParams], errors: [400, 404, 409] }) },
    [N('/export')]: { get: op('Network', 'Export the current view (JSON, or CSV nodes/edges)', { params: [A, ...graphParams, q('format', 'json or csv', { type: 'string', enum: ['json', 'csv'], default: 'json' }), q('part', 'CSV part', { type: 'string', enum: ['nodes', 'edges'], default: 'nodes' })], ok: file('JSON or CSV file', 'application/json'), errors: [400, 404, 409] }) },
    [N('/transactions/{transactionId}')]: { get: op('Network', 'Selected Transaction panel', { params: [A, id('transactionId', 'Transaction id')], errors: [404, 409] }) },
    [N('/transactions/{transactionId}/neighbors')]: {
      get: op('Network', 'Transaction neighborhood table', { params: [A, id('transactionId', 'Transaction id'), ...page, q('direction', 'all, incoming or outgoing', { type: 'string', enum: ['all', 'incoming', 'outgoing'] }), q('sort', 'score, timeStep or transactionId'), q('order', 'asc or desc')], errors: [400, 404, 409] }),
    },
    [N('/communities')]: { get: op('Network', 'Communities list', { params: [A, ...page, q('sort', 'flagged, size, avgScore, maxScore or id'), q('order', 'asc or desc'), q('minFlagged', 'Minimum flagged transactions', { type: 'integer' })], errors: [400, 404, 409] }) },
    [N('/communities/{communityId}')]: { get: op('Network', 'Community details', { params: [A, id('communityId', 'e.g. C-018')], errors: [404, 409] }) },
    [N('/communities/{communityId}/members')]: { get: op('Network', 'Community members table', { params: [A, id('communityId', 'e.g. C-018'), ...page, q('selected', 'Transaction id to mark as selected'), q('riskLevel', 'high, medium or low'), q('sort', 'score, timeStep, transactionId or pagerank'), q('order', 'asc or desc')], errors: [400, 404, 409] }) },

    '/api/evaluations/config-options': { get: op('Evaluations', 'Options for the Configure evaluation form', { params: [q('datasetId', 'Dataset', { type: 'string' }, { required: true })], errors: [400, 404] }) },
    '/api/evaluations': {
      post: op('Evaluations', 'Start an evaluation (background; poll GET /api/evaluations/{id})', {
        body: bodyJson({ type: 'object', properties: { datasetId: { type: 'string' }, model: { type: 'string' }, testFromTimeStep: { type: 'integer' }, testToTimeStep: { type: 'integer' }, threshold: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, default: 0.5 }, target: { type: 'string', enum: ['illicit_vs_licit'] }, baselineAnalysisId: { type: 'string' }, graphAnalysisId: { type: 'string' } }, required: ['datasetId', 'model'] }),
        status: '202', errors: [400, 404, 409],
      }),
      get: op('Evaluations', 'List evaluations (curves omitted)', { params: [q('datasetId', 'Dataset'), q('model', 'Model'), q('status', 'queued, running, completed or failed'), q('limit', 'Max 100', { type: 'integer' })] }),
    },
    '/api/evaluations/{id}': {
      get: op('Evaluations', 'Evaluation with metrics, confusion matrix and ROC/PR curves', { params: [id('id', 'Evaluation id')], errors: [404] }),
      delete: op('Evaluations', 'Delete an evaluation', { params: [id('id', 'Evaluation id')], status: '204', ok: { description: 'Deleted' }, errors: [404, 409] }),
    },
    '/api/evaluations/{id}/export': { get: op('Evaluations', 'Export results (JSON or CSV)', { params: [id('id', 'Evaluation id'), q('format', 'json or csv', { type: 'string', enum: ['json', 'csv'], default: 'json' })], ok: file('JSON or CSV file', 'application/json'), errors: [400, 404, 409] }) },

    '/api/performance': { get: op('Performance', 'Performance overview tab', { params: [q('datasetId', 'Dataset'), q('model', 'Model key'), q('variant', 'baseline or graph', { type: 'string', enum: ['baseline', 'graph'], default: 'baseline' })], errors: [400, 404] }) },
    '/api/performance/comparison': { get: op('Performance', 'Baseline vs Graph-Enhanced tab', { params: [q('datasetId', 'Dataset'), q('model', 'Model key')], errors: [400, 404] }) },
  },
  components: {
    schemas: { Error: { type: 'object', properties: { error: { type: 'object', properties: { message: { type: 'string' }, code: { type: 'string' }, details: { type: 'object' } }, required: ['message', 'code'] } } } },
  },
};
