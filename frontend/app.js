'use strict';

const app = document.querySelector('#app');
const feedback = document.querySelector('#feedback');
const nav = document.querySelector('#nav');
const pages = {
  dashboard: ['◈', 'Dashboard'], upload: ['↑', 'Upload dataset'], analysis: ['▤', 'Analysis overview'],
  results: ['◎', 'Fraud detection'], network: ['✣', 'Network investigation'],
  community: ['▦', 'Communities'], performance: ['▥', 'Model performance'],
  compare: ['⇄', 'Baseline vs Graph-Enhanced'],
};
const fileKinds = ['transactions', 'edges', 'classes'];
const metricNames = { accuracy: 'Accuracy', precision: 'Precision', recall: 'Recall', f1: 'F1', prAuc: 'PR-AUC', rocAuc: 'ROC-AUC' };
const state = { page: 'dashboard', datasetId: '', analysisId: '', results: { riskLevel: 'high', page: 1 }, network: {}, communities: 1, community: '', members: 1, model: '', variant: 'baseline' };
let renderId = 0;
let busy = false;

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const segment = (value) => encodeURIComponent(value);
const count = (value) => value == null ? '—' : Number(value).toLocaleString('en-US');
const decimal = (value) => value == null ? '—' : Number(value).toFixed(3);
const date = (value) => value ? new Date(value).toLocaleString() : '—';
const query = (params) => new URLSearchParams(Object.entries(params).filter(([, value]) => value !== '' && value != null)).toString();
const datasetRoute = () => '/datasets/' + segment(state.datasetId);
const analysisRoute = () => '/analyses/' + segment(state.analysisId);
const networkRoute = () => analysisRoute() + '/network';
const option = (value, label, selected) => `<option value="${esc(value)}" ${String(value) === String(selected) ? 'selected' : ''}>${esc(label)}</option>`;
const select = (name, items, selected, label) => `<label>${esc(label)} <select class="field" name="${name}">${items.map(([value, text]) => option(value, text, selected)).join('')}</select></label>`;
const button = (label, action, value = '') => `<button type="button" class="btn secondary" data-action="${action}" data-value="${esc(value)}">${esc(label)}</button>`;
const go = (page, label = pages[page][1]) => button(label, 'go', page);
const head = (title, sub = '', action = '') => `<div class="pagehead"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${action}</div>`;
const panel = (title, body) => `<section class="panel"><div class="panelhead"><h3>${esc(title)}</h3></div>${body}</section>`;
const empty = (message, action = '') => `<div class="panel empty"><p>${esc(message)}</p>${action}</div>`;
const stats = (items) => `<div class="grid stats">${items.map(([label, value, note]) => `<div class="stat"><div class="statlabel">${esc(label)}</div><div class="statvalue">${esc(value)}</div><div class="muted">${esc(note)}</div></div>`).join('')}</div>`;
const table = (cols, rows) => rows.length ? `<div class="tablewrap"><table><thead><tr>${cols.map(col => `<th>${esc(col)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="empty">No matching records.</p>';
const dataTable = (cols, rows) => table(cols, rows.map(row => row.map(esc)));
const pagination = (result, action) => `<div class="filters paging">${result.page > 1 ? button('Previous', action, result.page - 1) : ''}<span>Page ${count(result.page)} of ${count(result.totalPages)} · ${count(result.total)} records</span>${result.page < result.totalPages ? button('Next', action, result.page + 1) : ''}</div>`;
const errorText = (error) => typeof error === 'string' ? error : error?.message;

async function api(path, { method = 'GET', json, body, file } = {}) {
  const response = await fetch('/api' + path, {
    method,
    headers: json === undefined ? {} : { 'Content-Type': 'application/json' },
    body: json === undefined ? body : JSON.stringify(json),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(errorText(payload?.error) || `Request failed (HTTP ${response.status}).`);
  }
  if (file) return response;
  return response.status === 204 ? null : response.json();
}

async function download(path, fallback) {
  const response = await api(path, { file: true });
  const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '')?.[1] || fallback;
  const url = URL.createObjectURL(await response.blob());
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function resetAnalysis() {
  state.analysisId = '';
  state.transaction = '';
  state.results.page = 1;
  state.network = {};
  state.communities = 1;
  state.community = '';
  state.members = 1;
}

async function show(page = state.page, { refresh = false } = {}) {
  state.page = page;
  const id = ++renderId;
  document.querySelector('#crumb').textContent = pages[page][1];
  nav.querySelectorAll('button').forEach(item => {
    const active = item.dataset.value === page;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  if (!refresh) {
    feedback.textContent = '';
    app.innerHTML = '<p class="empty">Loading…</p>';
    window.scrollTo(0, 0);
  }
  try {
    const html = await screens[page]();
    if (id !== renderId) return;
    app.innerHTML = html;
    document.querySelector('#connection').textContent = 'API connected';
  } catch (error) {
    if (id !== renderId) return;
    app.innerHTML = empty(error.message === 'Failed to fetch' ? 'Could not reach the FraudGuard API.' : error.message, button('Try again', 'refresh'));
  }
}

function refreshWhenRunning(active) {
  if (!active) return;
  const id = renderId;
  setTimeout(() => { if (id === renderId && !busy) show(state.page, { refresh: true }); }, 2200);
}

const running = (item) => ['queued', 'running', 'validating'].includes(item?.status);
const datasetOptions = (items) => select('datasetId', items.map(d => [d.id || d._id, d.name]), state.datasetId, 'Dataset');
const uploadLink = () => go('upload', 'Upload dataset');

function distribution({ total, items }) {
  const colors = { licit: '#0d8879', illicit: '#d95c62', unknown: '#e7bd70' };
  let start = 0;
  const slices = items.map(({ label, count: amount }) => {
    const end = start + (total ? 100 * amount / total : 0);
    const segment = `${colors[label] || '#e8eeee'} ${start}% ${end}%`;
    start = end;
    return segment;
  });
  return `<div class="donut" style="background:${total && slices.length ? 'conic-gradient(' + slices.join(',') + ')' : '#e8eeee'}"><b>${count(total)}</b></div>`
    + dataTable(['Class', 'Count', 'Share'], items.map(item => [item.label, count(item.count), item.pct + '%']));
}

async function dashboard() {
  const data = await api('/dashboard?' + query({ datasetId: state.datasetId }));
  if (!state.datasetId && data.dataset) state.datasetId = data.dataset.id;
  const controls = data.datasets.length ? `<div class="filters">${datasetOptions(data.datasets)} ${go('analysis', 'Run analysis')}</div>` : '';
  const title = head('Dashboard', '', uploadLink()) + controls;
  if (data.state !== 'analyzed') {
    refreshWhenRunning(running(data.activeAnalysis));
    return title + empty(data.activeAnalysis?.message || 'Upload and validate a dataset, then run an analysis to see results.', go(data.dataset ? 'analysis' : 'upload'));
  }
  const cards = data.cards;
  const series = data.transactionsOverTime;
  const peak = Math.max(1, ...series.map(item => item.total));
  const chart = `<div class="chart"><div class="bars">${series.map(item => `<i style="height:${100 * item.total / peak}%" title="Step ${item.timeStep}: ${count(item.total)} transactions"></i>`).join('')}</div></div>`;
  return title + stats([
    ['Transactions', count(cards.totalTransactions)], ['Edges', count(cards.totalEdges)],
    ['Known illicit', count(cards.illicit.count)], ['Unknown class', count(cards.unknown.count)],
  ]) + `<div class="grid two">${panel('Transaction class distribution', distribution(data.classDistribution))}${panel('Transactions by time step', chart)}</div>`
    + panel('Recent analyses', table(['Model', 'Features', 'Completed', 'Evaluation', ''], data.recentAnalyses.map(row => [
      esc(row.modelName), esc(row.featureSetLabel), esc(date(row.analysisDate)), esc(row.evaluationStatus), button('View results', 'analysis', row.id),
    ]))) + panel('Risk overview', stats([['Flagged', count(data.riskOverview.flagged), data.riskOverview.flaggedPct + '%'], ['Unflagged', count(data.riskOverview.nonFlagged)]]))
    + panel('Quick actions', `<div class="filters">${go('upload')}${go('network')}${go('compare')}</div>`);
}

async function upload() {
  const { items } = await api('/datasets');
  if (!state.datasetId && items.length) state.datasetId = items[0]._id;
  const ds = items.find(item => item._id === state.datasetId);
  const active = ds?.status === 'validating';
  refreshWhenRunning(active);
  const checks = ds?.validation?.checks || [];
  const validation = checks.length ? dataTable(['Check', 'Status', 'Issues'], checks.map(item => [item.label || item.name || item.key, item.status, count(item.count)])) : '';
  const files = fileKinds.map(kind => `<label class="summary"><b>${kind}.csv</b><span>${esc(ds?.files?.[kind]?.originalName || 'Choose CSV')}</span><input type="file" name="${kind}" accept=".csv" aria-label="${kind}.csv"></label>`).join('');
  return head('Upload Dataset', 'Upload transactions, edges and classes as CSV files.')
    + panel('Dataset', `<div class="filters">${items.length ? datasetOptions(items) : ''}</div><form id="create-dataset" class="filters"><input class="field" name="name" required maxlength="100" placeholder="Dataset name" aria-label="Dataset name"><button class="btn">Create dataset</button></form>`)
    + (ds ? panel('CSV files', `<form id="upload-files"><div class="grid file-grid">${files}</div><p>Up to 100 MB per file.</p><button class="btn" ${active ? 'disabled' : ''}>Upload selected files</button></form>`)
      + panel('Validation', `<p>${esc(ds.status)} ${esc(ds.validation?.error)}</p>${validation}<div class="filters"><button class="btn" type="button" data-action="validate" ${active || ds.readiness.missingFiles.length ? 'disabled' : ''}>Validate dataset</button>${ds.readiness.canStartAnalysis ? go('analysis', 'Configure analysis') : ''}</div>`) : '');
}

async function analysis() {
  if (!state.datasetId) {
    const dash = await api('/dashboard');
    if (!dash.dataset) return head('Analysis overview') + empty('Upload and validate a dataset first.', uploadLink());
    state.datasetId = dash.dataset.id;
  }
  const [ds, catalog, history] = await Promise.all([api(datasetRoute()), api('/models'), api('/analyses?' + query({ datasetId: state.datasetId }))]);
  refreshWhenRunning(history.items.some(running));
  const models = catalog.models.map(model => ({ ...model, features: (model.featureSets || []).filter(key => catalog.featureSets[key]) })).filter(model => model.available && model.features.length);
  const selected = models.find(model => model.key === state.analysisModel) || models[0];
  const form = selected ? `<form id="start-analysis" class="filters">${select('analysisModel', models.map(model => [model.key, model.name]), selected.key, 'Model')}
    ${select('featureSet', selected.features.map(key => [key, catalog.featureSets[key]]), '', 'Features')}
    <label>Threshold <input class="field" type="number" name="threshold" step="any" min="0.001" max="0.999" value="${catalog.defaults.threshold}" required></label>
    <button class="btn" ${!ds.readiness.canStartAnalysis || history.items.some(running) ? 'disabled' : ''}>Start analysis</button></form>` : '<p>No model is available. Check the Python model service.</p>';
  const rows = history.items.map(item => [
    item.modelName, item.featureSetLabel, item.status,
    errorText(item.error) || item.message || '',
  ].map(esc).concat([
    item.status === 'completed' ? button('View results', 'analysis', item._id) : item.status === 'failed' ? button('Retry', 'retry-analysis', item._id) : esc((item.progress || 0) + '%'),
  ]));
  return head('Analysis overview', ds.name, uploadLink())
    + panel('Configure analysis', (catalog.mode === 'mock' ? '<p>Mock scoring is enabled. Scores are for testing.</p>' : '') + (!ds.readiness.canStartAnalysis ? '<p>Validate all three CSV files to start analysis.</p>' : '') + form)
    + panel('Analysis history', table(['Model', 'Features', 'Status', 'Message', 'Action'], rows));
}

async function ensureAnalysis() {
  if (state.analysisId) return true;
  const dash = await api('/dashboard?' + query({ datasetId: state.datasetId }));
  if (dash.dataset) state.datasetId = dash.dataset.id;
  state.analysisId = dash.analysisId || '';
  return Boolean(state.analysisId);
}

const noAnalysis = () => empty('Run an analysis to see this view.', go('analysis', 'Go to analysis'));
const transactionRows = (items, action = 'transaction') => items.map(row => [
  esc(row.transactionId), esc(row.timeStep), esc(row.prediction), esc(decimal(row.score)), esc(row.riskLevel),
  esc(row.communityId || '—'), button('View', action, row.transactionId),
]);
const transactionTable = (items, action) => table(['Transaction ID', 'Time step', 'Prediction', 'Score', 'Risk level', 'Community', ''], transactionRows(items, action));
function transactionDetail(item) {
  return panel('Selected transaction', dataTable(['Transaction ID', 'Known label', 'Prediction', 'Risk score', 'PageRank', 'Degree'], [[
    item.transactionId, item.knownLabel, item.prediction, decimal(item.score ?? item.riskScore), decimal(item.network?.pagerank), count(item.network?.totalDegree),
  ]]) + `<p>${esc(item.headline || item.riskNote)}</p>`
    + (state.page === 'results' ? button('Investigate network', 'trace', item.transactionId) : ''));
}

async function results() {
  if (!await ensureAnalysis()) return head('Fraud Detection Results') + noAnalysis();
  const path = analysisRoute();
  const f = state.results;
  const [summary, list, filters, detail] = await Promise.all([
    api(path + '/alerts/summary'), api(path + '/transactions?' + query(f)), api(path + '/alerts/filters'),
    state.transaction ? api(path + '/transactions/' + segment(state.transaction)) : null,
  ]);
  const cards = summary.cards;
  const any = [['', 'All']];
  return head('Fraud Detection Results', '', button('Export results', 'export-results'))
    + stats([['Analyzed', count(cards.totalScored.count)], ['Predicted illicit', count(cards.predictedIllicit.count)], ['Predicted licit', count(cards.predictedLicit.count)], ['High risk', count(cards.highRisk.count)]])
    + panel('Model information', `<b>${esc(summary.modelInfo.name)}</b><p>${esc(summary.modelInfo.featureSetLabel)} · ${esc(summary.modelInfo.source)} · Threshold ${esc(summary.modelInfo.threshold)}</p>`)
    + panel('Transactions', `<form id="transaction-filters" class="filters"><input class="field" name="search" placeholder="Transaction ID" aria-label="Transaction ID" value="${esc(f.search)}">
      ${select('riskLevel', any.concat(filters.riskLevels.map(key => [key, key])), f.riskLevel, 'Risk')}
      ${select('prediction', any.concat(filters.predictions.map(key => [key, key])), f.prediction, 'Prediction')}
      ${select('timeStep', any.concat(filters.timeSteps.map(key => [key, key])), f.timeStep, 'Time step')}
      <button class="btn">Apply filters</button></form>` + transactionTable(list.items) + pagination(list, 'results-page'))
    + (detail ? transactionDetail(detail) : '');
}

function graphView(data) {
  if (!data.nodes.length) return '<p class="empty">No nodes in this view.</p>';
  const outer = data.nodes.filter(node => !node.isCenter);
  const positions = new Map(outer.map((node, index) => {
    const angle = index * 2.399963;
    const radius = Math.sqrt((index + 1) / outer.length);
    return [node.id, [310 + 267 * radius * Math.cos(angle), 162 + 135 * radius * Math.sin(angle)]];
  }));
  data.nodes.filter(node => node.isCenter).forEach(node => positions.set(node.id, [310, 162]));
  const edges = data.edges.map(({ source, target }) => {
    const a = positions.get(source), b = positions.get(target);
    return a && b ? `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#90aba5"/>` : '';
  }).join('');
  const nodes = data.nodes.map(node => {
    const [x, y] = positions.get(node.id);
    const color = node.status === 'flagged' ? 'hot' : node.status === 'not_scored' ? 'mid' : '';
    return `<g role="button" tabindex="0" aria-label="Transaction ${esc(node.id)}" data-action="network-node" data-value="${esc(node.id)}"><circle cx="${x}" cy="${y}" r="${5 + 8 * (node.size || 0)}" class="node ${color}"/><title>${esc(node.id)}</title></g>`;
  }).join('');
  return `<div class="nodegraph"><svg viewBox="0 0 620 324" aria-label="Interactive transaction network">${edges}${nodes}</svg></div>
    <p class="muted">Red: flagged · Green: unflagged · Amber: not scored${data.truncated ? ' · View limited to the displayed nodes' : ''}</p>`;
}

async function network() {
  if (!await ensureAnalysis()) return head('Network Investigation') + noAnalysis();
  const path = networkRoute();
  const filter = state.network;
  const [overview, graph, suggestions] = await Promise.all([
    api(path + '/overview'), api(path + '/graph?' + query(filter)), api(path + '/suggestions'),
  ]);
  const tid = filter.transactionId || graph.view.transactionId;
  const [selected, neighbors] = tid ? await Promise.all([
    api(path + '/transactions/' + segment(tid)), api(path + '/transactions/' + segment(tid) + '/neighbors'),
  ]) : [null, null];
  const controls = `<form id="network-filters" class="filters"><label>Transaction ID <input class="field" name="transactionId" list="network-ids" value="${esc(tid)}" maxlength="64"></label>
    <datalist id="network-ids">${suggestions.items.map(row => option(row.transactionId, row.transactionId)).join('')}</datalist>
    ${select('hops', [[1, '1'], [2, '2']], filter.hops || 1, 'Hops')}
    ${select('timeStep', [['', 'All'], ...overview.filterOptions.timeSteps.map(step => [step, step])], filter.timeStep, 'Time step')}
    <button class="btn">Show network</button>${button('Reset view', 'reset-network')}</form>`;
  return head('Network Investigation', overview.dataset?.name, button('Export network', 'export-network'))
    + stats(Object.entries(overview.cards).map(([label, item]) => [label, count(item.count), item.note]))
    + panel('Transaction network', controls + graphView(graph))
    + (selected ? transactionDetail(selected) : '')
    + (neighbors ? panel('Transaction neighborhood', table(['Transaction ID', 'Direction', 'Time step', 'Prediction', 'Score', ''], neighbors.items.map(row => [
      esc(row.transactionId), esc(row.direction), esc(row.timeStep), esc(row.prediction), esc(decimal(row.score)), button('Center graph', 'network-node', row.transactionId),
    ]))) : '');
}

async function community() {
  if (!await ensureAnalysis()) return head('Communities') + noAnalysis();
  const path = networkRoute() + '/communities';
  const result = await api(path + '?' + query({ page: state.communities }));
  const id = state.community;
  const [details, members] = id ? await Promise.all([
    api(path + '/' + segment(id)), api(path + '/' + segment(id) + '/members?' + query({ page: state.members })),
  ]) : [null, null];
  return head('Communities', 'Explore connected groups of transactions.')
    + panel('Community list', table(['Community', 'Transactions', 'Flagged', 'Average score', ''], result.items.map(row => [
      esc(row.communityId), esc(count(row.size)), esc(count(row.flaggedCount)), esc(decimal(row.avgScore)), button('View members', 'community', row.communityId),
    ])) + pagination(result, 'community-page'))
    + (members ? panel('Community ' + id, `<p>${count(details.size)} transactions · ${count(details.flaggedCount)} flagged</p>`
      + button('View community network', 'trace-community', id)
      + transactionTable(members.items, 'trace') + pagination(members, 'members-page')) : '');
}

async function evaluationOptions() {
  if (!state.datasetId) {
    const dash = await api('/dashboard');
    if (!dash.dataset) return null;
    state.datasetId = dash.dataset.id;
  }
  return api('/evaluations/config-options?' + query({ datasetId: state.datasetId }));
}

function curve(points, x, y) {
  if (!points?.length) return '<p>No curve available for this split.</p>';
  const data = points.map(item => `${35 + 270 * item[x]},${175 - 155 * item[y]}`).join(' ');
  return `<svg class="curve" viewBox="0 0 330 205" role="img" aria-label="${esc(x)} vs ${esc(y)}"><path d="M35 20V175H305" fill="none" stroke="#8ca8a1"/><polyline points="${esc(data)}" fill="none" stroke="#087d70" stroke-width="2"/><text x="14" y="25">1</text><text x="21" y="179">0</text><text x="302" y="195">1</text><text x="161" y="195">${esc(x)}</text><text x="2" y="100">${esc(y)}</text></svg>`;
}

async function performance() {
  const options = await evaluationOptions();
  if (!options) return head('Model Performance & Evaluation') + empty('Upload a dataset first.', uploadLink());
  const data = await api('/performance?' + query({ datasetId: state.datasetId, model: state.model, variant: state.variant }));
  refreshWhenRunning(running(data.activeEvaluation));
  const selected = data.selected;
  const available = options.models.filter(model => model.canEvaluate);
  const controls = `<div class="filters">${select('performanceModel', options.models.map(model => [model.key, model.name]), selected.model, 'Model')}
    ${select('variant', [['baseline', 'Baseline'], ['graph', 'Graph-enhanced']], state.variant, 'Variant')}</div>`;
  const form = available.length && options.timeSteps?.max > options.timeSteps?.min ? `<form id="evaluate" class="filters">
    ${select('model', available.map(model => [model.key, model.name]), selected.model, 'Evaluate model')}
    <label>Test from <input class="field" type="number" name="testFromTimeStep" required min="${options.timeSteps.min + 1}" max="${options.timeSteps.max}" value="${options.defaults.testFromTimeStep}"></label>
    <label>Test to <input class="field" type="number" name="testToTimeStep" required min="${options.timeSteps.min + 1}" max="${options.timeSteps.max}" value="${options.defaults.testToTimeStep}"></label>
    <label>Threshold <input class="field" type="number" step="any" min="0.001" max="0.999" name="threshold" required value="${options.defaults.threshold}"></label>
    <button class="btn" ${running(data.activeEvaluation) ? 'disabled' : ''}>Run evaluation</button></form>` : '<p>Complete an analysis on a dataset with at least two time steps.</p>';
  const matrix = data.diagnostics.confusionMatrix;
  const diagnostics = selected.available ? stats(Object.entries(metricNames).map(([key, label]) => [label, decimal(selected.metrics[key])]))
    + (matrix ? panel('Confusion matrix', dataTable(['True positive', 'False positive', 'True negative', 'False negative'], [[matrix.tp, matrix.fp, matrix.tn, matrix.fn].map(count)])) : '')
    + `<div class="grid two">${panel('Precision–recall curve', curve(data.diagnostics.prCurve?.points, 'recall', 'precision'))}${panel('ROC curve', curve(data.diagnostics.rocCurve?.points, 'fpr', 'tpr'))}</div>` : empty(selected.note);
  return head('Model Performance & Evaluation', data.dataset.name, selected.evaluationId ? button('Export evaluation', 'export-evaluation', selected.evaluationId) : '')
    + controls + panel('Configure evaluation', form + `<p>${esc(data.activeEvaluation?.status)} ${esc(errorText(data.activeEvaluation?.error))}</p>`)
    + (selected.warning ? `<p>${esc(selected.warning)}</p>` : '') + diagnostics
    + panel('Model comparison', dataTable(['Model', 'Precision', 'Recall', 'F1', 'PR-AUC'], data.comparison.map(row => [row.name, decimal(row.precision), decimal(row.recall), decimal(row.f1), decimal(row.prAuc)])));
}

async function compare() {
  const options = await evaluationOptions();
  if (!options) return head('Baseline vs Graph-Enhanced') + empty('Upload a dataset first.', uploadLink());
  const data = await api('/performance/comparison?' + query({ datasetId: state.datasetId, model: state.model }));
  const summary = [data.baseline, data.graphEnhanced].map(item => panel(item.title, `<p>${esc(item.featureSetLabel || item.status)}</p>`)).join('');
  return head('Baseline vs Graph-Enhanced', data.dataset.name, data.evaluationId ? button('Export comparison', 'export-evaluation', data.evaluationId) : go('performance', 'Configure evaluation'))
    + `<div class="filters">${select('performanceModel', options.models.map(model => [model.key, model.name]), data.model.key, 'Model')}</div><div class="grid compare">${summary}</div>`
    + panel('Feature set performance', dataTable(['Metric', 'Baseline', 'Graph-enhanced', 'Difference'], data.featureSetPerformance.rows.map(row => [row.label, decimal(row.baseline), decimal(row.graph), decimal(row.delta)])) + `<p>${esc(data.featureSetPerformance.note)}</p>`)
    + panel(data.impact.title, `<p>${esc(data.impact.text)}</p>`)
    + panel('Comparison checks', dataTable(['Check', 'Status', 'Detail'], data.fairComparison.map(item => [item.label, item.status, item.detail])));
}

const screens = { dashboard, upload, analysis, results, network, community, performance, compare };

async function submit(form) {
  const data = Object.fromEntries(new FormData(form));
  switch (form.id) {
    case 'create-dataset': {
      const name = data.name.trim();
      if (!name) throw new Error('Enter a dataset name.');
      const ds = await api('/datasets', { method: 'POST', json: { name } });
      state.datasetId = ds._id;
      resetAnalysis();
      break;
    }
    case 'upload-files': {
      const selected = fileKinds.filter(kind => data[kind]?.name);
      if (!selected.length) throw new Error('Choose at least one CSV file.');
      for (const kind of selected) {
        const body = new FormData();
        body.append('file', data[kind]);
        await api(datasetRoute() + '/files?' + query({ kind }), { method: 'POST', body });
      }
      break;
    }
    case 'start-analysis':
      await api('/analyses', { method: 'POST', json: { datasetId: state.datasetId, model: data.analysisModel, featureSet: data.featureSet, threshold: Number(data.threshold) } });
      break;
    case 'transaction-filters':
      state.results = { ...data, search: data.search.trim(), page: 1 };
      state.transaction = '';
      break;
    case 'network-filters':
      state.network = { ...data, transactionId: data.transactionId.trim() };
      break;
    case 'evaluate':
      await api('/evaluations', { method: 'POST', json: { datasetId: state.datasetId, model: data.model, testFromTimeStep: Number(data.testFromTimeStep), testToTimeStep: Number(data.testToTimeStep), threshold: Number(data.threshold) } });
      state.model = data.model;
      break;
  }
}

async function handleAction(action, value) {
  switch (action) {
    case 'go': return value;
    case 'analysis': resetAnalysis(); state.analysisId = value; return 'results';
    case 'validate': await api(datasetRoute() + '/validate', { method: 'POST' }); break;
    case 'retry-analysis': await api('/analyses/' + segment(value) + '/retry', { method: 'POST' }); break;
    case 'transaction': state.transaction = value; break;
    case 'results-page': state.results.page = Number(value); break;
    case 'trace':
    case 'network-node': state.network = { ...state.network, transactionId: value, communityId: '' }; return 'network';
    case 'trace-community': state.network = { communityId: value }; return 'network';
    case 'reset-network': state.network = {}; break;
    case 'community': state.community = value; state.members = 1; break;
    case 'community-page': state.communities = Number(value); break;
    case 'members-page': state.members = Number(value); break;
    case 'export-results': await download(analysisRoute() + '/transactions/export?' + query(state.results), 'risk-results.csv'); return false;
    case 'export-network': await download(networkRoute() + '/export?' + query({ maxNodes: 60, ...state.network }), 'network.json'); return false;
    case 'export-evaluation': await download('/evaluations/' + segment(value) + '/export?format=csv', 'evaluation.csv'); return false;
  }
}

async function run(task) {
  if (busy) return;
  busy = true;
  ++renderId;
  feedback.textContent = 'Working…';
  try {
    const next = await task();
    feedback.textContent = '';
    if (next !== false) await show(next || state.page, { refresh: !next });
  } catch (error) {
    await show(state.page, { refresh: true });
    feedback.textContent = error.message;
  } finally {
    busy = false;
  }
}

nav.innerHTML = Object.entries(pages).map(([key, [icon, label]]) => `<button type="button" data-action="go" data-value="${key}" aria-label="${esc(label)}"><b aria-hidden="true">${icon}</b> <span>${esc(label)}</span></button>`).join('');

document.addEventListener('click', event => {
  const trigger = event.target.closest('[data-action]');
  if (trigger) run(() => handleAction(trigger.dataset.action, trigger.dataset.value));
});
document.addEventListener('keydown', event => {
  if (event.target.matches('svg [role="button"]') && ['Enter', ' '].includes(event.key)) {
    event.preventDefault();
    run(() => handleAction(event.target.dataset.action, event.target.dataset.value));
  }
});
document.addEventListener('submit', event => {
  event.preventDefault();
  run(() => submit(event.target));
});
document.addEventListener('change', event => {
  const { name, value } = event.target;
  if (name === 'datasetId') run(() => { state.datasetId = value; resetAnalysis(); });
  if (name === 'analysisModel') run(() => { state.analysisModel = value; });
  if (name === 'performanceModel') run(() => { state.model = value; });
  if (name === 'variant') run(() => { state.variant = value; });
});

show();
