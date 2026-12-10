'use strict';

const app = document.querySelector('#app');
const feedback = document.querySelector('#feedback');
const nav = document.querySelector('#nav');
const pages = {
  dashboard: ['▦', 'Dashboard'], upload: ['↑', 'Upload dataset'], analysis: ['▤', 'Analysis overview'],
  results: ['⚐', 'Risk alerts'], network: ['✣', 'Network explorer'],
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
    const active = item.dataset.navKey !== 'datasets' && item.dataset.value === ({ analysis: 'dashboard', community: 'network', compare: 'performance' }[page] || page);
    item.classList.toggle('active', active);
    const source = navArt[item.dataset.navKey]?.[active ? 1 : 0];
    if (source) item.querySelector('img').src = 'assets/figma/' + source;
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
    const dialog = app.querySelector('.figma-screen dialog');
    if (dialog) {
      dialog.addEventListener('close', () => { state.showEvaluation = false; });
      dialog.showModal();
    }
    document.querySelector('#connection').textContent = 'API connected';
  } catch (error) {
    if (id !== renderId) return;
    document.querySelector('#connection').textContent = 'Could not load this view';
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
const icon = (name) => `<img src="assets/${name}.svg" alt="">`;
const uploadLink = () => `<button type="button" class="btn" data-action="go" data-value="upload">${icon('uploadAction')}Upload Dataset</button>`;

function distribution({ total, items }) {
  const colors = { licit: '#0d8879', illicit: '#d95c62', unknown: '#a6bac2' };
  let start = 0;
  const slices = items.map(({ label, count: amount }) => {
    const end = start + (total ? 100 * amount / total : 0);
    const segment = `${colors[label] || '#e8eeee'} ${start}% ${end}%`;
    start = end;
    return segment;
  });
  return `<div class="class-distribution"><div class="donut" style="background:${total && slices.length ? 'conic-gradient(' + slices.join(',') + ')' : '#e8eeee'}"><b>${count(total)}<small>transactions</small></b></div><ul>${items.map(item => `<li><i style="background:${colors[item.label] || '#a6bac2'}"></i><span>${esc(item.label)}<small>${count(item.count)} · ${esc(item.pct)}%</small></span></li>`).join('')}</ul></div>`;
}

async function dashboard() {
  const data = await api('/dashboard?' + query({ datasetId: state.datasetId }));
  if (!state.datasetId && data.dataset) state.datasetId = data.dataset.id;
  if (figmaDesktop()) {
    refreshWhenRunning(running(data.activeAnalysis));
    return figmaDashboard(data);
  }
  const analyzed = data.state === 'analyzed';
  const alerts = nav.querySelector('[data-value="results"]');
  alerts.querySelector('.nav-count')?.remove();
  if (data.sidebar?.riskAlerts) alerts.insertAdjacentHTML('beforeend', `<small class="nav-count">${count(data.sidebar.riskAlerts)}</small>`);
  const title = head(analyzed ? 'Analysis overview' : 'Dashboard', analyzed
    ? 'Explore transaction classes, graph structure, and model outcomes.'
    : 'Monitor transaction activity and potential fraud patterns', uploadLink());
  if (!analyzed) {
    refreshWhenRunning(running(data.activeAnalysis));
    const steps = [
      ['01 / Prepare', 'Upload & validate', 'Import transaction, edge, and class CSVs. Check required fields before analysis.'],
      ['02 / Analyze', 'Connect the activity', 'Run a trained model and explore transaction relationships and network communities.'],
      ['03 / Investigate', 'Review risk signals', 'Prioritize flagged transactions, inspect model scores, and investigate connected groups.'],
    ];
    return title + `<div class="analysis-context">${data.datasets.length ? datasetOptions(data.datasets) : `<span class="field dataset-placeholder">${icon('database')}Dataset <span>No datasets uploaded</span></span>`}<small class="with-icon">${icon('clock')} Last analysis: Not run yet</small></div>
      <section class="panel first-upload"><span class="eyebrow">Your investigation starts here</span>
        <img class="dataset-emblem" src="assets/illustration.svg" alt="">
        <h2>${data.dataset ? 'Run your first analysis' : 'Upload your data'}</h2>
        <p>${esc(data.activeAnalysis?.message || (data.dataset ? 'Validate your files, then select a model to start scoring transactions.' : 'Upload a transaction dataset to start detecting suspicious activity and exploring financial networks.'))}</p>
        ${data.dataset ? go('analysis', 'Configure analysis') : uploadLink()}
        <small>Your data is validated before any model runs.</small>
      </section>
      <h3 class="section-title">From transactions to investigation</h3><div class="grid three">${steps.map(([step, label, description]) => `<section class="panel step-card"><span class="eyebrow">${step}</span><h3>${esc(label)}</h3><p>${esc(description)}</p></section>`).join('')}</div>
      <div class="notice"><b>Prepare your CSV files</b><p>Upload the three original Elliptic CSVs, or use the transactions, edges, and classes schemas on the upload screen.</p></div>`;
  }
  const cards = data.cards;
  const series = data.transactionsOverTime;
  const peak = Math.max(1, ...series.map(item => item.total));
  const chart = `<div class="chart"><div class="bars">${series.map(item => `<i style="height:${100 * item.total / peak}%" title="Step ${item.timeStep}: ${count(item.total)} transactions"></i>`).join('')}</div><div class="chart-caption">Time step</div></div>`;
  const risk = data.riskOverview;
  const riskChart = `<div class="risk-overview"><strong>${esc(risk.flaggedPct)}%</strong><p>Model-flagged transactions</p><div class="risk-track" style="--flagged:${Number(risk.flaggedPct) || 0}%"></div><dl><dt>Model-flagged</dt><dd>${count(risk.flagged)}</dd><dt>Non-flagged</dt><dd>${count(risk.nonFlagged)}</dd></dl></div>`;
  const quickActions = [['results', 'Explore Transactions', 'Search and filter the transaction dataset.'], ['network', 'View Network', 'Investigate connections in the graph.'], ['compare', 'Compare Models', 'Compare evaluation metrics side by side.']];
  return title + `<div class="analysis-context">${datasetOptions(data.datasets)} ${go('analysis', 'Run analysis')}</div>` + stats([
    ['Total Transactions', count(cards.totalTransactions), `Across ${series.length} time steps`],
    ['Total Graph Edges', count(cards.totalEdges), 'Transaction-to-transaction links'],
    ['Illicit Transactions', count(cards.illicit.count), `${cards.illicit.pct}% of all transactions`],
    ['Unknown Transactions', count(cards.unknown.count), `${cards.unknown.pct}% of all transactions`],
  ]) + `<div class="grid overview-grid">${panel('Transaction Class Distribution', distribution(data.classDistribution))}${panel('Transactions Over Time', chart)}${panel('Risk Overview', riskChart)}</div>`
    + panel('Recent Analysis', table(['Model Name', 'Feature Set', 'Analysis Date', 'Evaluation Status', 'View Results'], data.recentAnalyses.map(row => [
      esc(row.modelName), esc(row.featureSetLabel), esc(date(row.analysisDate)), esc(row.evaluationStatus), button('View results ↗', 'analysis', row.id),
    ]))) + `<h3 class="section-title">Quick Actions</h3><div class="grid three">${quickActions.map(([page, title, description]) => `<button class="panel quick-action" data-action="go" data-value="${page}"><b>${title}</b><span>${description}</span></button>`).join('')}</div>`;
}

async function upload() {
  const { items } = await api('/datasets');
  if (!state.datasetId && items.length && !state.newDataset) state.datasetId = items[0]._id;
  const ds = items.find(item => item._id === state.datasetId);
  const active = ds?.status === 'validating';
  const locked = active || ds?.status === 'analyzing';
  refreshWhenRunning(active);
  if (figmaDesktop()) return figmaUpload(ds, items);
  const readiness = ds?.readiness;
  const checks = ds?.validation?.checks || [];
  const steps = ['Upload file', 'Validate dataset', 'Ready for analysis'];
  const validation = checks.length ? dataTable(['Check', 'Result', 'Status'], checks.map(item => [item.label, item.message, item.status])) : '<p>Upload all three CSV files to run validation.</p>';
  const missing = readiness?.missingFiles.length ?? 3;
  const ready = readiness?.canStartAnalysis;
  const files = fileKinds.map(kind => `<label class="summary upload-file"><b>${kind}.csv</b><span>${esc(ds?.files?.[kind]?.originalName || 'Choose CSV')}</span><input type="file" name="${kind}" accept=".csv" aria-label="${kind}.csv" ${locked ? 'disabled' : ''}></label>`).join('');
  const preview = fileKinds.map(kind => {
    const file = ds?.files?.[kind];
    const columns = file?.preview?.columns ?? [];
    return panel(file?.originalName || kind + '.csv', file ? '<p>' + columns.length + ' of ' + file.columnCount + ' columns shown</p>'
      + dataTable(columns, file.preview.rows.map(row => columns.map(column => row[column]))) : '<p>No data to preview.</p>');
  }).join('');
  const summary = ds?.summary;
  const coverage = summary?.timeStepMin == null ? '—' : `${summary.timeStepMin}–${summary.timeStepMax}`;
  return head('Upload Dataset', 'Bring your transaction graph together. Preview, validate, then start analysis.')
    + `<ol class="panel upload-steps">${steps.map((label, i) => { const step = readiness?.steps[i]?.state || (i === 0 ? 'current' : 'upcoming'); return `<li class="${step}"><b>${step === 'complete' ? '✓' : i + 1}</b>${label}</li>`; }).join('')}</ol>
      <div class="grid upload-grid">${panel('Choose CSV files', `<form id="upload-files"><div class="upload-drop"><strong>Choose or drop the three Elliptic CSVs below</strong><p>Transactions, edges, and classes · Up to 600 MB per file</p><div class="grid file-grid">${files}</div></div>
        <div class="filters upload-actions">${items.length ? datasetOptions(items) : ''}${ds ? '' : '<input class="field" name="datasetName" required maxlength="100" placeholder="Dataset name" aria-label="Dataset name">'}<button class="btn" ${locked ? 'disabled' : ''}>Upload selected files</button>${ds ? '<button class="btn secondary" type="button" data-action="new-dataset">New dataset</button>' : ''}</div></form>`)}
      ${panel('Dataset summary', `<div class="grid summary-grid">${[['Transaction rows', summary?.transactionRows], ['Transaction columns', summary?.transactionColumns ?? ds?.files?.transactions?.columnCount], ['Time-step coverage', coverage], ['Edge rows', summary?.edgeRows]].map(([key, value]) => `<div><strong>${typeof value === 'number' ? count(value) : esc(value ?? '—')}</strong><small>${key}</small></div>`).join('')}</div>
      <p>${summary ? Object.entries(summary.classCounts).map(([label, value]) => `${esc(label)}: ${count(value)}`).join(' · ') : 'Validate all three files to see class label counts.'}</p>`)}</div>
      <h3 class="section-title">Preview Data</h3><div class="grid three preview-grid">${preview}</div>
      <div class="grid upload-grid">${panel('Data Validation', validation)}
      ${panel('Expected schemas', '<dl class="schemas"><dt>Transactions · 167 columns</dt><dd>transaction_id, time_step, feature_1 … feature_165</dd><dt>Edges · 2 columns</dt><dd>source_id, target_id</dd><dt>Classes · 2 columns</dt><dd>transaction_id, class</dd></dl><p>Original Elliptic CSVs are accepted as well.</p>')}</div>
      <section class="notice upload-status"><div><b>${ready ? 'Your dataset is ready for analysis' : missing ? `${missing} required file${missing === 1 ? ' is' : 's are'} missing` : 'Validate your dataset'}</b><p>${esc(ds?.validation?.error || (ready ? 'All validation checks passed.' : 'Review the checks after validation.'))}</p></div><div class="filters"><button class="btn secondary" type="button" data-action="validate" ${locked || missing ? 'disabled' : ''}>Run Validation</button><button class="btn" type="button" data-action="go" data-value="analysis" ${!ready || locked ? 'disabled' : ''}>Start Analysis</button></div></section>`;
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
  const variant = selected?.features.includes(state.featureSet) ? state.featureSet : selected?.features[0];
  const trainedThreshold = Number(selected?.thresholds?.[variant]);
  const threshold = trainedThreshold > 0 && trainedThreshold < 1 ? trainedThreshold : catalog.defaults.threshold;
  const form = selected ? `<form id="start-analysis" class="filters">${select('analysisModel', models.map(model => [model.key, model.name]), selected.key, 'Model')}
    ${select('featureSet', selected.features.map(key => [key, catalog.featureSets[key]]), variant, 'Features')}
    <label>Threshold <input class="field" type="number" name="threshold" step="any" min="0.001" max="0.999" value="${threshold}" required></label>
    <button class="btn" ${!ds.readiness.canStartAnalysis || history.items.some(running) ? 'disabled' : ''}>Start analysis</button></form>` : `<div class="notice"><b>Trained models unavailable</b><p>${esc(catalog.error || 'The Python service did not return any loaded models.')}</p></div>`;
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
  const f = { ...state.results, ...(figmaDesktop() && { pageSize: 6 }) };
  const [summary, list, filters, detail] = await Promise.all([
    api(path + '/alerts/summary'), api(path + '/transactions?' + query(f)), api(path + '/alerts/filters'),
    state.transaction ? api(path + '/transactions/' + segment(state.transaction)) : null,
  ]);
  if (figmaDesktop()) return figmaResults(summary, list, filters, detail, f);
  const cards = summary.cards;
  const any = [['', 'All']];
  return head('Bitcoin Transaction Results', 'Review model predictions and prioritize suspicious Bitcoin transactions for investigation.', button('Export Result ↓', 'export-results'))
    + '<h3 class="section-title">Analysis Summary</h3>'
    + stats([['Total Scored Transactions', count(cards.totalScored.count)], ['Predicted Illicit Transactions', count(cards.predictedIllicit.count)], ['Predicted Licit Transactions', count(cards.predictedLicit.count)], ['High-Risk Predictions', count(cards.highRisk.count)]])
    + panel('Model Information', `<div class="notice model-info"><b>${esc(summary.modelInfo.name)}</b><p>${esc(summary.modelInfo.featureSetLabel)} · ${esc(summary.modelInfo.source)} · Threshold ${esc(summary.modelInfo.threshold)}</p></div>`)
    + panel('Transactions', `<form id="transaction-filters" class="filters"><input class="field" name="search" placeholder="Transaction ID" aria-label="Transaction ID" value="${esc(f.search)}">
      ${select('riskLevel', any.concat(filters.riskLevels.map(key => [key, key])), f.riskLevel, 'Risk')}
      ${select('prediction', any.concat(filters.predictions.map(key => [key, key])), f.prediction, 'Prediction')}
      ${select('timeStep', any.concat(filters.timeSteps.map(key => [key, key])), f.timeStep, 'Time step')}
      ${select('communityId', any.concat((filters.communities || []).map(item => [item.communityId, item.communityId])), f.communityId, 'Community ID')}
      ${select('sort', [['score', 'Risk Score ↓'], ['timeStep', 'Time step'], ['transactionId', 'Transaction ID']], f.sort || 'score', 'Sort by')}
      <button class="btn">Apply filters</button></form>` + transactionTable(list.items) + pagination(list, 'results-page'))
    + (detail ? transactionDetail(detail) : '');
}

const graphViewport = { width: 912, height: 650 };

function graphView(data) {
  if (!data.nodes.length) return '<p class="empty">No nodes in this view.</p>';
  const { width, height } = graphViewport;
  const center = data.nodes.find(node => node.isCenter);
  const groups = Map.groupBy(data.nodes, node => node.communityId || '');
  const ordered = [...groups].sort(([keyA,nodesA],[keyB,nodesB]) =>
    Number(keyB === (center?.communityId || '')) - Number(keyA === (center?.communityId || '')) || nodesB.length-nodesA.length);
  const positions = new Map();
  const areas = [];
  for (const [group, [id, nodes]] of ordered.entries()) {
    const angle = group * Math.PI * (3 - Math.sqrt(5));
    const radius = group === 0 ? 248 : Math.max(33, Math.min(102, 30 + 12 * Math.sqrt(nodes.length)));
    const x = group === 0 ? 446 : 446 + 326 * Math.cos(angle);
    const y = group === 0 ? 331 : 331 + 225 * Math.sin(angle);
    if (id) areas.push('<circle cx="' + x + '" cy="' + y + '" r="' + radius + '" fill="#d8eeeb" opacity="' + (group ? '.48' : '.32')
      + '"/><text x="' + (x-radius*.65) + '" y="' + (y-radius+18) + '" class="node-anatomy">' + esc(id) + '</text>');
    const neighbors = nodes.filter(node => node !== center);
    for (const [i, node] of neighbors.entries()) {
      const phase = i * Math.PI * (3 - Math.sqrt(5)) - Math.PI/2;
      const orbit = radius * (.3 + .58 * Math.sqrt((i+.5)/Math.max(1,neighbors.length)));
      positions.set(node.id,[x + orbit * Math.cos(phase),y + orbit * Math.sin(phase)]);
    }
    if (nodes.includes(center)) positions.set(center.id,[x,y]);
  }
  const sizes = new Map(data.nodes.map(node => [node.id,node.isCenter ? 24 : 7 + 10*(node.size || 0)]));
  const colors = { flagged:'#ef4145', not_flagged:'#15b982',not_scored:'#899ca6', high:'#ef4145',medium:'#e9a522',low:'#15b982',licit:'#15b982',illicit:'#ef4145',unknown:'#899ca6' };
  const palette = ['#0f766e','#55a9ba','#9574a2','#d2923e','#568a66'];
  const edges = data.edges.map(({ source, target }) => {
    const from = positions.get(source), to = positions.get(target);
    if (!from || !to) return '';
    const [x1,y1] = from;
    const [x2,y2] = to;
    const dist = Math.hypot(x2-x1,y2-y1) || 1;
    const sourceGap=(sizes.get(source)+1)/dist,targetGap=(sizes.get(target)+3)/dist;
    const focus = source === center?.id || target === center?.id;
    return '<line x1="' + (x1+(x2-x1)*sourceGap) + '" y1="' + (y1+(y2-y1)*sourceGap)
      + '" x2="' + (x2-(x2-x1)*targetGap) + '" y2="' + (y2-(y2-y1)*targetGap) + '" stroke="' + (focus ? '#0f766e' : '#a7bec0')
      + '" stroke-width="' + (focus ? 1.9 : 1.1) + '" marker-end="url(#network-arrow)"/>';
  }).join('');
  const nodes = data.nodes.map(node => {
    const [x,y] = positions.get(node.id);
    const r = sizes.get(node.id);
    const key = node.colorKey || node.status;
    const color = colors[key] || (key === 'none' ? '#899ca6' : palette[ordered.findIndex(([id])=>id===node.communityId)%palette.length] || '#899ca6');
    return '<g role="button" tabindex="0" aria-label="Transaction ' + esc(node.id) + '" data-action="network-node" data-value="' + esc(node.id) + '">'
      + (node.isCenter ? '<circle cx="' + x + '" cy="' + y + '" r="32" fill="#fff" stroke="#0f766e" stroke-width="2"/>' : '')
      + '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + color + '" stroke="#fff" stroke-width="2"/>'
      + (data.nodes.length <= 26 || node.isCenter ? '<text class="node-anatomy" text-anchor="middle" x="' + x + '" y="' + (y+r+15) + '">' + esc(node.id) + '</text>' : '')
      + '<title>' + esc(node.id) + '</title></g>';
  }).join('');
  return '<div class="nodegraph"><svg viewBox="0 0 ' + width + ' ' + height + '" aria-label="Interactive transaction network">'
    + '<defs><marker id="network-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 1L10 5L0 9Z" fill="#65838b"/></marker></defs>'
    + areas.join('') + edges + nodes + '</svg></div><div class="graph-legend">'
    + '<span style="--marker:var(--red)">Model flagged</span><span style="--marker:#15b982">Model not flagged</span><span style="--marker:#899ca6">Not scored</span></div>'
    + (data.truncated ? '<p>View limited to the displayed nodes.</p>' : '');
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
  if (figmaDesktop()) return figmaNetwork(overview, graph, suggestions, selected, neighbors, filter);
  const controls = `<form id="network-filters" class="filters"><label>Transaction ID <input class="field" name="transactionId" list="network-ids" value="${esc(tid)}" maxlength="64"></label>
    <datalist id="network-ids">${suggestions.items.map(row => option(row.transactionId, row.transactionId)).join('')}</datalist>
    ${select('hops', [[1, '1'], [2, '2']], filter.hops || 1, 'Hops')}
    ${select('timeStep', [['', 'All'], ...overview.filterOptions.timeSteps.map(step => [step, step])], filter.timeStep, 'Time step')}
    ${select('nodeSize', [['pagerank', 'PageRank'], ['degree', 'Degree'], ['score', 'Risk score'], ['fixed', 'Fixed']], filter.nodeSize || 'pagerank', 'Node size')}
    <button class="btn">Apply filters</button></form>`;
  const actions = `<div class="filters">${go('results', 'Back to Results')}${button('Export Network', 'export-network')}</div>`;
  return head('Fraud Network Explorer', 'Explore transaction relationships, trace model flags, and investigate connected communities.', actions)
    + stats(Object.entries(overview.cards).map(([key, item]) => [({ nodes: 'Total Transactions (Nodes)', edges: 'Total Connections (Edges)', communities: 'Detected Communities', flagged: 'Flagged Transactions' })[key], count(item.count), item.note]))
    + `<section class="panel">${controls}</section><div class="grid network-layout">${panel('Transaction network', `<div class="filters graph-controls">${button('Zoom In', 'zoom-network', 'in')}${button('Zoom Out', 'zoom-network', 'out')}${button('Fit to Screen', 'zoom-network', 'fit')}${button('Reset Graph', 'reset-network')}${go('community', 'Communities')}</div>` + graphView(graph))}${selected ? transactionDetail(selected) : panel('Selected Transaction', '<p>Click a node to inspect its transaction.</p>')}</div>`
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
    api(path + '/' + segment(id)), api(path + '/' + segment(id) + '/members?' + query({ page: state.members, ...(figmaDesktop() && { pageSize: 12 }) })),
  ]) : [null, null];
  return head('Communities', 'Explore connected groups of transactions.')
    + panel('Community list', table(['Community', 'Transactions', 'Flagged', 'Average score', ''], result.items.map(row => [
      esc(row.communityId), esc(count(row.size)), esc(count(row.flaggedCount)), esc(decimal(row.avgScore)), button('View members', 'community', row.communityId),
    ])) + pagination(result, 'community-page'))
    + (members && figmaDesktop() ? figmaMembers(id, details, members) + pagination(members, 'members-page') : members ? panel('Community ' + id, `<p>${count(details.size)} transactions · ${count(details.flaggedCount)} flagged</p>`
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

const evaluationTabs = (page) => `<nav class="evaluation-tabs" aria-label="Evaluation">${['performance', 'compare'].map(key => `<button type="button" data-action="go" data-value="${key}" ${key === page ? 'aria-current="page"' : ''}>${key === 'performance' ? 'Performance overview' : 'Baseline vs Graph-Enhanced'}</button>`).join('')}</nav>`;

async function performance() {
  const options = await evaluationOptions();
  if (!options) return head('Model Performance & Evaluation') + empty('Upload a dataset first.', uploadLink());
  const data = await api('/performance?' + query({ datasetId: state.datasetId, model: state.model, variant: state.variant }));
  refreshWhenRunning(running(data.activeEvaluation));
  const selected = data.selected;
  const available = options.models.filter(model => model.canEvaluate);
  const controls = `<h3 class="section-title">Select model</h3><div class="grid three model-list">${data.models.map(model => `<button type="button" class="panel model-card" data-action="performance-model" data-value="${esc(model.key ?? model.model)}" aria-pressed="${(model.key ?? model.model) === selected.model}"><strong>${esc(model.name)}</strong><small>Supervised classifier</small><small>${esc(String(model.evaluationStatus).replaceAll('_', ' '))}</small></button>`).join('')}</div>
    <div class="analysis-context"><h3>${esc(data.models.find(model => (model.key ?? model.model) === selected.model)?.name || 'Selected model')}</h3>${select('variant', [['baseline', 'Baseline'], ['graph', 'Graph-enhanced']], state.variant, 'Model variant')}</div>`;
  const form = available.length && options.timeSteps?.max > options.timeSteps?.min ? `<form id="evaluate" class="filters">
    ${select('model', available.map(model => [model.key, model.name]), selected.model, 'Evaluate model')}
    <label>Test from <input class="field" type="number" name="testFromTimeStep" required min="${options.timeSteps.min + 1}" max="${options.timeSteps.max}" value="${options.defaults.testFromTimeStep}"></label>
    <label>Test to <input class="field" type="number" name="testToTimeStep" required min="${options.timeSteps.min + 1}" max="${options.timeSteps.max}" value="${options.defaults.testToTimeStep}"></label>
    <label>Threshold <input class="field" type="number" step="any" min="0.001" max="0.999" name="threshold" required value="${options.defaults.threshold}"></label>
    <button class="btn" ${running(data.activeEvaluation) ? 'disabled' : ''}>Run evaluation</button></form>` : '<p>Complete an analysis on a dataset with at least two time steps.</p>';
  if (figmaDesktop()) return figmaPerformance(data, form);
  const matrix = data.diagnostics.confusionMatrix;
  const diagnostics = stats(['precision', 'recall', 'f1', 'prAuc', 'accuracy'].map(key => [metricNames[key], decimal(selected.metrics?.[key])])) + (selected.available ? '' : `<div class="notice"><b>Evaluation not configured</b><p>${esc(selected.note)}</p></div>`)
    + (matrix ? panel('Confusion matrix', dataTable(['True positive', 'False positive', 'True negative', 'False negative'], [[matrix.tp, matrix.fp, matrix.tn, matrix.fn].map(count)])) : '')
    + `<div class="grid two">${panel('Precision–recall curve', curve(data.diagnostics.prCurve?.points, 'recall', 'precision'))}${panel('ROC curve', curve(data.diagnostics.rocCurve?.points, 'fpr', 'tpr'))}</div>`;
  return head('Model Performance & Evaluation', data.dataset.name, selected.evaluationId ? button('Export evaluation', 'export-evaluation', selected.evaluationId) : '')
    + evaluationTabs('performance') + controls + panel('Configure evaluation', form + `<p>${esc(data.activeEvaluation?.status)} ${esc(errorText(data.activeEvaluation?.error))}</p>`)
    + (selected.warning ? `<p>${esc(selected.warning)}</p>` : '') + diagnostics
    + panel('Model comparison', dataTable(['Model', 'Precision', 'Recall', 'F1', 'PR-AUC'], data.comparison.map(row => [row.name, decimal(row.precision), decimal(row.recall), decimal(row.f1), decimal(row.prAuc)])));
}

async function compare() {
  const options = await evaluationOptions();
  if (!options) return head('Baseline vs Graph-Enhanced') + empty('Upload a dataset first.', uploadLink());
  const data = await api('/performance/comparison?' + query({ datasetId: state.datasetId, model: state.model }));
  if (figmaDesktop()) return figmaComparison(data, options);
  const summary = [data.baseline, data.graphEnhanced].map(item => panel(item.title, `<p>${esc(item.featureSetLabel || item.status)}</p>`)).join('');
  return head('Baseline vs Graph-Enhanced', data.dataset.name, data.evaluationId ? button('Export comparison', 'export-evaluation', data.evaluationId) : go('performance', 'Configure evaluation'))
    + evaluationTabs('compare') + `<div class="filters comparison-model">${select('performanceModel', options.models.map(model => [model.key, model.name]), data.model.key, 'Model view')}</div><div class="grid compare">${summary}</div>`
    + panel('Feature set performance', dataTable(['Metric', 'Baseline', 'Graph-enhanced', 'Difference'], data.featureSetPerformance.rows.map(row => [row.label, decimal(row.baseline), decimal(row.graph), decimal(row.delta)])) + `<p>${esc(data.featureSetPerformance.note)}</p>`)
    + panel(data.impact.title, `<p>${esc(data.impact.text)}</p>`)
    + panel('Comparison checks', dataTable(['Check', 'Status', 'Detail'], data.fairComparison.map(item => [item.label, item.status, item.detail])));
}

const screens = { dashboard, upload, analysis, results, network, community, performance, compare };

async function submit(form) {
  const data = Object.fromEntries(new FormData(form));
  switch (form.id) {
    case 'upload-files': {
      const selected = fileKinds.filter(kind => data[kind]?.name);
      if (!selected.length) throw new Error('Choose at least one CSV file.');
      if (!state.datasetId) {
        const ds = await api('/datasets', { method: 'POST', json: { name: data.datasetName.trim() } });
        state.datasetId = ds._id;
        state.newDataset = false;
      }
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
      state.showEvaluation = false;
      break;
  }
}

async function handleAction(action, value) {
  switch (action) {
    case 'go': state.showEvaluation = false; return value;
    case 'figma-config': state.showEvaluation = true; return 'performance';
    case 'figma-browse': document.querySelector('#fg-file-picker')?.click(); return false;
    case 'figma-upload': await uploadFigmaFiles(); break;
    case 'figma-submit-network': await submit(document.querySelector('#network-filters')); break;
    case 'figma-toggle-hops': state.network = { ...state.network, transactionId: value, communityId: '', hops: Number(state.network.hops || 1) === 1 ? 2 : 1 }; break;
    case 'transaction-inspect': {
      const item = await api(analysisRoute() + '/transactions/' + segment(value));
      showFigmaDialog('Transaction details', transactionDetail(item));
      return false;
    }
    case 'figma-neighbors': {
      const result = await api(networkRoute() + '/transactions/' + segment(value) + '/neighbors?' + query({ pageSize: 100 }));
      showFigmaDialog('Transaction neighborhood', transactionTable(result.items,'network-node'));
      return false;
    }
    case 'analysis': resetAnalysis(); state.analysisId = value; return 'results';
    case 'performance-model': state.model = value; break;
    case 'new-dataset': state.newDataset = true; state.datasetId = ''; resetAnalysis(); break;
    case 'validate': await api(datasetRoute() + '/validate', { method: 'POST' }); break;
    case 'retry-analysis': await api('/analyses/' + segment(value) + '/retry', { method: 'POST' }); break;
    case 'transaction': state.transaction = value; break;
    case 'results-page': state.results.page = Number(value); break;
    case 'trace':
    case 'network-node': state.network = { ...state.network, transactionId: value, communityId: '' }; return 'network';
    case 'trace-community': state.network = { communityId: value }; return 'network';
    case 'zoom-network': {
      const svg = app.querySelector('.nodegraph svg');
      if (!svg) return false;
      const bounds = svg.viewBox.baseVal;
      const { width: baseWidth, height: baseHeight } = graphViewport;
      const width = value === 'fit' ? baseWidth : Math.min(baseWidth * 1.6, Math.max(baseWidth * 0.29, bounds.width * (value === 'in' ? 0.8 : 1.25)));
      const height = width * baseHeight / baseWidth;
      svg.setAttribute('viewBox', `${(baseWidth - width) / 2} ${(baseHeight - height) / 2} ${width} ${height}`);
      return false;
    }
    case 'reset-network': state.network = {}; break;
    case 'figma-community': state.community = value; state.members = 1; return 'community';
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

const navArt = {
  "dashboard": [
    "d1cdfc5e98f1c6f0.svg",
    "aa16c5026bc3f9a1.svg"
  ],
  "upload": [
    "925908821d9e292a.svg",
    "e44009637b990f3e.svg"
  ],
  "network": [
    "05fbc8c09af4adcb.svg",
    "d37581f84de5c85d.svg"
  ],
  "results": [
    "9ae3ccf60a37a5a8.svg",
    "7f96bcb147f53685.svg"
  ],
  "performance": [
    "667f990bc1e8065e.svg",
    "821c3a2bd8ee013b.svg"
  ],
  "datasets": [
    "446825ce9c8b6a1a.svg",
    "446825ce9c8b6a1a.svg"
  ]
};
const navItem = (key) => {
  const page = key === 'datasets' ? 'upload' : key;
  const label = key === 'datasets' ? 'Datasets' : pages[key][1];
  return `<button type="button" data-action="go" data-nav-key="${key}" data-value="${page}" aria-label="${esc(label)}"><b aria-hidden="true"><img src="assets/figma/${navArt[key][0]}" alt=""></b><span>${esc(label)}</span></button>`;
};
nav.innerHTML = '<span class="nav-label">Investigate</span>' + ['dashboard', 'upload', 'datasets', 'network', 'results'].map(navItem).join('') + '<span class="nav-label">Evaluate</span>' + navItem('performance');

document.addEventListener('click', event => {
  const trigger = event.target.closest('[data-action]');
  if (trigger) run(() => handleAction(trigger.dataset.action, trigger.dataset.value));
});
document.addEventListener('keydown', event => {
  if (event.target.matches('svg [role="button"], .figma-screen [role="button"][data-action]') && ['Enter', ' '].includes(event.key)) {
    event.preventDefault();
    run(() => handleAction(event.target.dataset.action, event.target.dataset.value));
  }
});
document.addEventListener('submit', event => {
  if (event.target.method === 'dialog') return;
  event.preventDefault();
  run(() => submit(event.target));
});
document.addEventListener('change', event => {
  const { name, value } = event.target;
  if (event.target.id === 'fg-file-picker') updateFigmaUpload(event.target.files);
  if (event.target.form?.dataset.submitOnChange === 'true') event.target.form.requestSubmit();
  if (name === 'datasetId') run(() => { state.newDataset = false; state.datasetId = value; resetAnalysis(); });
  if (name === 'analysisModel') run(() => { state.analysisModel = value; state.featureSet = ''; });
  if (name === 'featureSet') run(() => { state.featureSet = value; });
  if (name === 'performanceModel') run(() => { state.model = value; });
  if (name === 'variant') run(() => { state.variant = value; });
});

document.addEventListener('dragover', event => {
  if (event.target.closest('.upload-file input, .fg-drop')) event.preventDefault();
});
document.addEventListener('drop', event => {
  const picker = event.target.closest('.fg-drop')?.querySelector('#fg-file-picker');
  if (picker && !picker.disabled) {
    event.preventDefault();
    picker.files = event.dataTransfer.files;
    updateFigmaUpload(picker.files);
    return;
  }
  const field = event.target.closest('.upload-file input');
  if (!field || field.disabled || !event.dataTransfer.files.length) return;
  event.preventDefault();
  const files = new DataTransfer();
  files.items.add(event.dataTransfer.files[0]);
  field.files = files.files;
});
function showFigmaDialog(title, contents) {
  const dialog = document.createElement('dialog');
  dialog.className = 'fg-dialog';
  dialog.innerHTML = '<form method="dialog"><button class="btn secondary">Close</button></form><h2>' + esc(title) + '</h2>' + contents;
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

function updateFigmaUpload(files) {
  const status = document.querySelector('#fg-file-status');
  const trigger = document.querySelector('#fg-file-submit');
  if (!status || !trigger) return;
  status.textContent = files.length ? Array.from(files, file => file.name).join(' · ') : 'Select files to enable upload.';
  trigger.setAttribute('aria-disabled', String(!files.length));
  trigger.tabIndex = files.length ? 0 : -1;
  if (files.length) trigger.dataset.action = 'figma-upload';
  else delete trigger.dataset.action;
}

async function uploadFigmaFiles() {
  const files = Array.from(document.querySelector('#fg-file-picker')?.files || []);
  if (!files.length) throw new Error('Choose one or more CSV files.');
  if (files.length > 3 || files.some(file => !file.name.toLowerCase().endsWith('.csv'))) throw new Error('Select up to three CSV files.');
  if (!state.datasetId) {
    const dataset = await api('/datasets', { method: 'POST', json: { name: 'Elliptic · ' + files[0].name.replace(/\.csv$/i, '').slice(0, 80) } });
    state.datasetId = dataset._id;
    state.newDataset = false;
  }
  for (const file of files) {
    const body = new FormData();
    body.append('file', file);
    await api(datasetRoute() + '/files', { method: 'POST', body });
  }
}
show();
