'use strict';

const figmaDesktop = () => window.innerWidth >= 1024;

function figmaView(name, bind) {
  const template = document.createElement('template');
  template.innerHTML = amlLayouts[name];
  const view = template.content.firstElementChild;
  const find = (id, root = view) => root.querySelector('[data-layer="1:' + id + '"]');
  const label = (id, value) => {
    const node = find(id);
    if (node) node.textContent = value ?? '—';
  };
  const labels = (values) => Object.entries(values).forEach(([id, value]) => label(id, value));
  const action = (id, name, value = '', disabled = false) => {
    const node = find(id);
    if (!node) return;
    Object.assign(node.dataset, { action: name, value });
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', disabled ? '-1' : '0');
    node.setAttribute('aria-disabled', String(disabled));
    if (disabled) delete node.dataset.action;
  };
  const html = (id, value) => {
    const node = find(id);
    if (node) node.innerHTML = value;
  };
  const remove = (...ids) => ids.forEach(id => find(id)?.remove());
  const field = (id, name, title, { value = '', items, overlay = true } = {}) => {
    const node = find(id);
    if (!node) return;
    const input = document.createElement(items ? 'select' : 'input');
    input.name = name;
    input.setAttribute('aria-label', title);
    if (items) {
      for (const [key, text] of items) {
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = text;
        input.append(opt);
      }
    } else {
      input.placeholder = title;
      input.autocomplete = 'off';
    }
    input.value = value ?? '';
    input.className = 'fg-input' + (overlay ? ' fg-overlay-input' : '');
    if (!overlay) node.replaceChildren(input);
    else node.append(input);
    return input;
  };
  const form = (id, formId) => {
    const node = find(id);
    if (!node) return;
    const el = document.createElement('form');
    for (const attribute of node.attributes) el.setAttribute(attribute.name, attribute.value);
    el.id = formId;
    el.append(...node.childNodes);
    node.replaceWith(el);
    return el;
  };
  bind({ view, find, label, labels, action, html, remove, field, form });
  return view.outerHTML;
}

const figmaDatasetOptions = items => items.map(item => [item.id || item._id, item.name]);
const percent = (value, total) => total ? (100 * value / total).toFixed(2) + '%' : '0.00%';
const cap = value => value ? value[0].toUpperCase() + value.slice(1) : '—';
const counts = (items, ids) => Object.fromEntries(ids.map((id, index) => [id, count(items[index])]));

function figmaDashboard(data) {
  if (data.state !== 'analyzed') return figmaView('welcome', ({ labels, action, field }) => {
    labels({87: data.dataset?.name || 'No datasets uploaded', 121: 'Your data is validated before any model runs.',
      153: 'Upload the transactions, edges, and classes CSV files. The original Elliptic files are supported.'});
    if (data.dataset) {
      labels({111: 'Run your first analysis', 112: data.activeAnalysis?.message || 'Validate the dataset, then choose a model to start your analysis.',
        117: 'Run Analysis'});
    }
    if (data.datasets.length) field(82, 'datasetId', 'Dataset', { value: state.datasetId, items: figmaDatasetOptions(data.datasets) });
    action(77, 'go', 'upload');
    action(114, 'go', data.dataset ? 'analysis' : 'upload');
  });
  return figmaView('overview', ({ view, find, labels, action, field, html, remove }) => {
    const cards = data.cards;
    const risk = data.riskOverview;
    const classes = new Map(data.classDistribution.items.map(item => [item.label, item]));
    const classLabel = key => count(classes.get(key)?.count) + ' · ' + (classes.get(key)?.pct ?? 0) + '%';
    labels({218: data.dataset?.name || 'Dataset overview', 223: count(cards.totalTransactions), 224: 'Across ' + cards.timeSteps + ' time steps',
      228: count(cards.totalEdges), 233: count(cards.illicit.count), 234: cards.illicit.pct + '% of all transactions',
      238: count(cards.unknown.count), 239: cards.unknown.pct + '% of all transactions',
      247: count(data.classDistribution.total), 251: classLabel('illicit'), 254: classLabel('licit'), 257: classLabel('unknown'),
      262: 'Transaction distribution · ' + cards.timeSteps + ' time steps', 332: 'Selected analysis',
      333: risk.flaggedPct + '%', 339: count(risk.flagged), 342: count(risk.nonFlagged),
      347: 'Select a result to inspect evaluation details', 389: data.footer, 390: ''});
    field(217, 'datasetId', 'Dataset', { items: figmaDatasetOptions(data.datasets), value: state.datasetId });
    action(219, 'go', 'upload');
    for (const [id, target] of [[348, 'analysis'], [377, 'results'], [381, 'network'], [385, 'compare']]) action(id, 'go', target);
    const colors = ['#ff383c', '#0f766e', '#a6bac2'];
    let offset = 0;
    const slices = ['illicit', 'licit', 'unknown'].map((key, index) => {
      const start = offset;
      offset += 100 * (classes.get(key)?.count || 0) / (data.classDistribution.total || 1);
      return colors[index] + ' ' + start + '% ' + offset + '%';
    });
    const donut = document.createElement('div');
    donut.className = 'fg-donut';
    donut.style.background = 'conic-gradient(' + slices.join(',') + ')';
    find(241).prepend(donut);
    const series = data.transactionsOverTime;
    const peak = Math.ceil(Math.max(1, ...series.map(row => row.total)) / 3);
    labels({265: count(peak * 3), 267: count(peak * 2), 269: count(peak)});
    const bars = document.createElement('div');
    bars.className = 'fg-live-bars';
    for (const row of series) {
      const bar = document.createElement('i');
      bar.style.height = 100 * row.total / (3 * peak) + '%';
      bar.title = 'Time step ' + row.timeStep + ': ' + count(row.total);
      bars.append(bar);
    }
    find(260).append(bars);
    find(336).style.width = 2.8 * Math.max(0, Math.min(100, risk.flaggedPct)) + 'px';
    const recent = data.recentAnalyses.slice(0, 3);
    for (const [i, group] of [[0, [356,357,358,360,361]], [1, [363,364,365,367,368]], [2,[370,371,372,374,375]]]) {
      const row = recent[i];
      if (!row) {
        remove(group[0], group[1], group[2], group[3] - 1, group[4]);
        continue;
      }
      labels({[group[0]]: row.modelName, [group[1]]: row.featureSetLabel, [group[2]]: date(row.analysisDate),
        [group[3]]: cap(String(row.evaluationStatus ?? '').replaceAll('_', ' '))});
      action(group[4], 'analysis', row.id);
    }
  });
}

const uploadLayouts = {
  upload: { drop: 546, browse: 552, upload: 556, title: 545, prompt: 550, note: 554, status: 555, summary: 560,
    previews: [575,592,605], check: 617, gate: 664, validate: 667, analyze: 669, steps: [535,538,541], badge: 531 },
  uploadFailed: { drop: 740, browse: 746, upload: 750, title: 739, prompt: 744, note: 748, status: 749, summary: 754,
    previews: [770,788,802], check: 821, gate: 873, validate: 876, analyze: 878, steps: [727,731,735], badge: 723 },
  uploadReady: { drop: 944, browse: 950, upload: 954, title: 943, prompt: 948, note: 952, status: 953, summary: 958,
    previews: [974,991,1004], check: 1021, gate: 1068, validate: 1071, analyze: 1073, steps: [933,936,939] },
};
const uploadChecks = ['Missing required columns','Duplicate transaction IDs','Missing values','Invalid edge references',
  'Duplicate edges','Self-loops','Invalid class labels','File compatibility'];

function figmaUpload(ds, items) {
  const ready = ds?.readiness?.canStartAnalysis && ds.status !== 'validating';
  const failed = ds?.status === 'needs_attention';
  const layout = ready ? 'uploadReady' : failed ? 'uploadFailed' : 'upload';
  const ui = uploadLayouts[layout];
  return figmaView(layout, ({ find, label, labels, action, field, html, remove }) => {
    const missing = ds?.readiness?.missingFiles ?? fileKinds;
    const locked = ['validating','analyzing'].includes(ds?.status);
    const filesReady = 3 - missing.length;
    labels({[ui.title]: 'Choose dataset files', [ui.prompt]: 'Drag and drop your Elliptic CSVs here',
      [ui.note]: 'Supported format: CSV (.csv) · Maximum file size: 600 MB per file',
      [ui.status]: 'Select files to enable upload.',
      [ui.summary]: ds?.name || 'No dataset uploaded',
      [ui.summary+1]: count(ds?.summary?.transactionRows),
      [ui.summary+3]: count(ds?.summary?.transactionColumns ?? ds?.files?.transactions?.columnCount),
      [ui.summary+5]: ds?.summary?.timeStepMin == null ? '—' : ds.summary.timeStepMin + '–' + ds.summary.timeStepMax,
      [ui.summary+7]: count(ds?.summary?.edgeRows),
      [ui.summary+11]: ds?.summary?.classCounts ? Object.entries(ds.summary.classCounts).map(([k,v]) => cap(k) + ': ' + count(v)).join(' · ') : 'Upload classes.csv to see label counts.',
      [ui.gate]: ready ? 'Your dataset is ready for analysis' : failed ? 'Resolve ' + count(ds.validation?.blockingIssues) + ' issues to unlock analysis' : missing.length ? missing.length + ' required ' + (missing.length === 1 ? 'file is' : 'files are') + ' missing' : 'Ready for validation',
      [ui.gate+1]: ready ? '3 / 3 files ready · 8 / 8 checks passed.' : locked ? 'Working…' : missing.length ? 'Upload ' + missing.map(kind => kind + '.csv').join(', ') + '.' : 'Run the validation checks before starting an analysis.',
      [ui.gate+2]: 'Uploading files does not start a model run.'});
    if (ui.badge && !missing.length) remove(ui.badge);
    if (layout === 'upload' && !missing.length) {
      find(ui.steps[0])?.parentElement.classList.add('fg-step-two');
    }
    const drop = find(ui.drop);
    drop.classList.add('fg-drop');
    const chooser = document.createElement('input');
    chooser.type = 'file';
    chooser.id = 'fg-file-picker';
    chooser.accept = '.csv';
    chooser.multiple = true;
    chooser.hidden = true;
    chooser.disabled = locked;
    drop.append(chooser);
    find(ui.status)?.setAttribute('id','fg-file-status');
    find(ui.upload)?.setAttribute('id','fg-file-submit');
    action(ui.browse,'figma-browse','',locked);
    action(ui.upload,'figma-upload','',true);
    action(ui.validate,'validate','',locked || missing.length > 0);
    action(ui.analyze,'go','analysis',!ready || locked);
    const datasetChoice = document.createElement('div');
    datasetChoice.className = 'fg-upload-dataset';
    if (items.length) datasetChoice.innerHTML = '<label>Dataset <select name="datasetId">' + figmaDatasetOptions(items).map(([id, name]) => option(id, name, state.datasetId)).join('') + '</select></label>';
    datasetChoice.innerHTML += '<button class="btn secondary" data-action="new-dataset" type="button">New dataset</button>';
    if (ds || items.length) find(ui.drop).parentElement.append(datasetChoice);
    for (const [index, id] of ui.previews.entries()) {
      const box = find(id);
      if (!box) continue;
      const kind = fileKinds[index];
      const file = ds?.files?.[kind];
      const cols = file?.preview?.columns || [
        ['transaction_id','time_step','feature_1'], ['source_id','target_id'], ['transaction_id','class']
      ][index];
      const rows = (file?.preview?.rows || []).slice(0, 3);
      const affectedRows = new Set((ds?.validation?.checks || []).flatMap(check => (check.details || [])
        .filter(detail => detail.file === kind + '.csv').map(detail => detail.row)));
      let body = rows.map((row, index) => '<tr' + (affectedRows.has(index + 2) ? ' class="fg-invalid-row"' : '') + '>'
        + cols.map(col => '<td>' + esc(row[col]) + '</td>').join('') + '</tr>').join('');
      if (!rows.length) body = '<tr><td colspan="' + cols.length + '">No data to preview</td></tr>';
      box.innerHTML = '<div class="fg-preview-title"><b>' + esc(file?.originalName || kind + '.csv') + '</b><small>'
        + (file ? cols.length + ' of ' + file.columnCount + ' columns shown' : 'Waiting for upload') + '</small></div><table><thead><tr>'
        + cols.map(col => '<th>' + esc(col) + '</th>').join('') + '</tr></thead><tbody>' + body
        + '</tbody></table><div class="fg-preview-caption">' + (rows.length ? 'Showing rows 1–' + rows.length : 'Upload ' + kind + '.csv to see its first rows.') + '</div>';
    }
    const validation = find(ui.check)?.parentElement;
    if (validation) {
      const checks = ds?.validation?.checks ?? [];
      validation.innerHTML = '<div class="fg-validation"><h3>Data Validation</h3><p>'
        + esc(ready ? 'All 8 checks passed · all required files are ready.' : failed ? count(ds.validation?.blockingIssues) + ' blocking issues · fix the source CSVs, replace, and run again.' : 'Upload all required files before running validation.')
        + '</p><table><tbody>' + uploadChecks.map((name,index) => {
          const check = checks[index];
          return '<tr><td>' + esc(name) + '</td><td>' + esc(check?.message || 'Not run') + '</td><td class="fg-check-' + esc(check?.status || 'pending') + '">'
            + esc(check?.status === 'failed' ? count(check.errorCount) + ' issues' : cap(check?.status || 'pending')) + '</td></tr>';
        }).join('') + '</tbody></table><small>Every check must pass. Uploading files does not start a model run.</small></div>';
    }
  });
}

function figmaResults(summary, list, filters, detail, f) {
  return figmaView('results', ({ find, labels, action, field, form, remove }) => {
    const card = summary.cards;
    const model = summary.modelInfo;
    const total = card.totalScored.count;
    const threshold = model.threshold ?? '—';
    const rows = list.items.slice(0, 6);
    labels({1146: count(total), 1154: count(card.predictedIllicit.count),1155: percent(card.predictedIllicit.count,total) + ' of scored transactions',
      1156: 'Risk score ≥ ' + threshold,1162: count(card.predictedLicit.count),1163: percent(card.predictedLicit.count,total) + ' of scored transactions',
      1164: 'Risk score < ' + threshold,1170: count(card.highRisk.count),1171: percent(card.highRisk.count,card.predictedIllicit.count) + ' of predicted illicit transactions',
      1172: 'Configured risk threshold',1180: model.name,1181: [model.runId,model.featureSetLabel].filter(Boolean).join(' · '),
      1184: 'Model risk score · 0–1 · Higher scores indicate higher model-estimated risk',
      1185: 'Prediction threshold: ' + threshold,1186: 'Source: ' + (model.source || 'Model service'),
      1191: count(list.total) + ' matching results',1357: rows.length ? 'Showing ' + ((list.page - 1) * 6 + 1) + '–' + ((list.page - 1) * 6 + rows.length) + ' of ' + count(list.total) : 'No matching transactions',
      1362: list.page,1363: 'of ' + Math.max(1,list.totalPages),1387:'Model flags support investigation. Review the underlying transactions before taking action.'});
    action(1132, 'export-results');
    action(1359, 'results-page', list.page - 1, list.page <= 1);
    action(1364, 'results-page', list.page + 1, list.page >= list.totalPages);
    const controls = form(1194,'transaction-filters');
    controls.dataset.submitOnChange = 'true';
    field(1197,'search','Search transaction ID…',{value:f.search,overlay:false});
    field(1201,'timeStep','Time step',{value:f.timeStep,items:[['','All time steps'],...filters.timeSteps.map(v=>[v,v])],overlay:false});
    field(1207,'prediction','Prediction',{value:f.prediction,items:[['','All predictions'],...filters.predictions.map(v=>[v,cap(v)])],overlay:false});
    field(1213,'riskLevel','Risk level',{value:f.riskLevel,items:[['','All risk levels'],...filters.riskLevels.map(v=>[v,cap(v)])],overlay:false});
    field(1219,'communityId','Community ID',{value:f.communityId,items:[['','All communities'],...filters.communities.map(v=>[v.communityId,v.communityId])],overlay:false});
    field(1225,'sort','Sort by',{value:f.sort || 'score',items:[['score','Risk Score ↓'],['timeStep','Time step'],['transactionId','Transaction ID']],overlay:false});
    const selected = detail || rows[0];
    for (let i = 0; i < 6; i++) {
      const start = 1242 + 19*i;
      const row = rows[i];
      if (!row) { find(start).style.visibility = 'hidden'; continue; }
      labels({[start+2]:row.transactionId,[start+4]:row.timeStep,[start+7]:cap(row.prediction),[start+9]:decimal(row.score),
        [start+14]:cap(row.riskLevel),[start+16]:row.communityId || '—'});
      find(start+10).style.width = 85 * Math.max(0,Math.min(1,row.score)) + 'px';
      find(start+6).dataset.tone = row.prediction === 'illicit' ? 'high' : 'low';
      find(start+13).dataset.tone = row.riskLevel;
      action(start+18,'transaction',row.transactionId);
    }
    if (!selected) { remove(1366); return; }
    labels({1368:selected.transactionId,1370:cap(selected.prediction),1372:cap(selected.riskLevel) + ' risk',
      1375:'Time Step ' + selected.timeStep + ' · ' + (selected.communityId || selected.network?.communityId || 'No community'),
      1378:decimal(selected.score ?? selected.riskScore) + ' model risk score · prediction threshold ' + threshold,
      1379:selected.headline || 'Review transaction details and connected transactions.'});
    find(1369).dataset.tone = selected.prediction === 'illicit' ? 'high' : 'low';
    find(1371).dataset.tone = selected.riskLevel;
    action(1381,'transaction-inspect',selected.transactionId);
    action(1383,'trace',selected.transactionId);
  });
}

function figmaNetwork(overview, graph, suggestions, selected, neighbors, filter) {
  return figmaView('network', ({ find, labels, action, field, html, form, remove }) => {
    const cards = overview.cards;
    const tid = selected?.transactionId || graph.view.transactionId || '';
    const members = graph.nodes.map(node => node.communityId).filter(Boolean);
    labels({1456:overview.dataset?.name || '—',1462:'Last analysis: ' + date(overview.lastAnalysisAt),
      ...counts([cards.nodes.count,cards.edges.count,cards.communities.count,cards.flagged.count],[1470,1478,1485,1493]),
      1487:'Communities in the analyzed dataset',1494:cards.flagged.note,
      1515:'Current view: ' + (filter.communityId || (tid ? tid + ' · ' + (filter.hops || 1) + ' hop' : 'Transaction network')),
      1516:overview.dataset?.name || '', 1520:count(graph.nodes.length) + ' transactions · ' + count(graph.edges.length) + ' directed relationships · ' + count(new Set(members).size) + ' communities',
      1535:(filter.hops || 1) + ' hop',1750:'Model flags support investigation. Review the underlying transactions and network relationships.'});
    action(1445,'go','results');
    action(1447,'export-network');
    action(1751,'go','analysis');
    const controls = form(1496,'network-filters');
    field(1498,'transactionId','Search Transaction ID',{value:tid,overlay:false});
    const suggestionList = document.createElement('datalist');
    suggestionList.id = 'fg-suggestions';
    for (const suggestion of suggestions.items) {
      const opt = document.createElement('option');
      opt.value = suggestion.transactionId;
      suggestionList.append(opt);
    }
    controls.append(suggestionList);
    controls.elements.transactionId.setAttribute('list',suggestionList.id);
    field(1502,'timeStep','Time step',{value:filter.timeStep,items:[['','All time steps'],...overview.filterOptions.timeSteps.map(v=>[v,v])],overlay:false});
    field(1506,'nodeSize','Node size',{value:filter.nodeSize || 'pagerank',items:[['pagerank','PageRank'],['degree','Degree'],['score','Risk Score'],['fixed','Fixed']],overlay:false});
    field(1510,'nodeColor','Node color',{value:filter.nodeColor || 'prediction',items:[['prediction','Model prediction'],['riskLevel','Risk level'],['community','Community'],['knownLabel','Known label']],overlay:false});
    const hops = document.createElement('input');
    hops.type = 'hidden'; hops.name = 'hops'; hops.value = filter.hops || 1;
    controls.append(hops);
    action(1513,'figma-submit-network');
    for (const [id,value] of [[1522,'in'],[1524,'out'],[1527,'fit']]) action(id,'zoom-network',value);
    action(1529,'reset-network');
    action(1531,'network-node',tid,!tid);
    action(1533,'figma-toggle-hops',tid,!tid);
    html(1536,graphView(graph));
    if (selected) {
      const n = selected.network;
      const score = Number(selected.riskScore ?? selected.score);
      labels({1675:tid,1678:selected.modelPrediction || cap(selected.prediction),1680:selected.timeStep,
        1683:decimal(score) + ' / 1.00',1686:'Risk score reported by the trained model.',
        1689:decimal(n.pagerank),1692:count(n.inDegree),1695:count(n.outDegree),1698:count(n.totalDegree),
        1701:n.communityId || '—',1704:count(n.communitySize) + ' transactions'});
      find(1676).dataset.tone = selected.prediction === 'illicit' ? 'high' : 'low';
      find(1685).style.width = Math.max(0,Math.min(1,score)) * 299 + 'px';
      action(1709,'transaction-inspect',tid);
      action(1711,'figma-toggle-hops',tid);
      action(1713,'figma-community',n.communityId || '',!n.communityId);
    } else {
      remove(1675,1676,1681,1709,1711,1713);
      labels({1680:'—',1689:'—',1692:'—',1695:'—',1698:'—',1701:'—',1704:'—'});
    }
    const rows = neighbors?.items.slice(0,3) ?? [];
    labels({1718:tid ? 'Direct relationships around ' + tid + ' · Showing ' + rows.length + ' of ' + count(neighbors?.total ?? rows.length) + ' connected transactions' : 'Select a transaction to see its connections'});
    action(1719,'figma-neighbors',tid,!neighbors?.items.length);
    for (let i=0;i<3;i++) {
      const start=1727+i*7;
      const row=rows[i];
      if (!row) { remove(start,start+1,start+2,start+3,start+4,start+5); continue; }
      labels({[start]:row.transactionId,[start+1]:row.timeStep,[start+2]:row.prediction === 'illicit' ? 'Model flagged' : 'Model not flagged',
        [start+3]:row.direction === 'incoming' ? 'Incoming → selected' : 'Selected → outgoing',[start+4]:row.communityId || '—'});
      find(start+2).style.color = row.prediction === 'illicit' ? '#ef4444' : '#0f766e';
      action(start+5,'network-node',row.transactionId);
    }
  });
}

function figmaPerformance(data, configForm) {
  const { selected, models, comparison, diagnostics } = data;
  return figmaView('performance', ({ find, labels, label, action, html, field, remove }) => {
    labels({2205:data.state === 'configured' ? 'Evaluation configured' : 'Evaluation not configured',
      2206:selected.warning || (data.state === 'configured' ? selected.note : 'Configure a held-out split and run an evaluation to see the model metrics.'),
      2263:selected.modelName,2270:selected.variantLabel,2365:selected.modelName + ' · ' + (selected.available ? 'Held-out evaluation' : 'Awaiting evaluation'),
      2227:cap(models[0]?.evaluationStatus.replaceAll('_',' ')),2243:cap(models[1]?.evaluationStatus.replaceAll('_',' ')),
      2259:cap(models[2]?.evaluationStatus.replaceAll('_',' '))});
    if (data.activeEvaluation) label(2206, errorText(data.activeEvaluation.error) || 'Evaluation ' + data.activeEvaluation.status);
    action(2192,'figma-config');
    action(2197,'go','performance');
    action(2199,'go','compare');
    field(2269,'variant','Model variant',{items:[['baseline','Baseline'],['graph','Graph-Enhanced']],value:state.variant});
    const metricKeys=['precision','recall','f1','prAuc','accuracy'];
    for (const [i,id] of [2277,2282,2287,2292,2298].entries()) labels({[id]:decimal(selected.metrics?.[metricKeys[i]]),[id+1]:selected.available ? 'Held-out evaluation' : 'Awaiting evaluation'});
    for (const [i,id] of [2212,2228,2244].entries()) {
      const model=models[i];
      if (!model) continue;
      action(id,'performance-model',model.key);
      const card=find(id);
      const current=model.key === selected.model;
      card.classList.toggle('fg-model-selected',current);
      card.querySelector('[data-layer="1:' + (id+5) + '"]')?.classList.add('fg-model-radio');
      card.setAttribute('aria-pressed',String(current));
    }
    remove(2339);
    for (const [i,id] of [2340,2347,2354].entries()) {
      for (const [j,key] of metricKeys.slice(0,4).entries()) label(id+j,decimal(comparison[i]?.[key]));
    }
    const matrix=diagnostics.confusionMatrix;
    if (matrix) labels({...counts([matrix.tn,matrix.fp,matrix.fn,matrix.tp],[2389,2392,2396,2399]),2400:'Confusion matrix for the selected held-out split.'});
    if (diagnostics.prCurve?.points?.length) html(2407,curve(diagnostics.prCurve.points,'recall','precision'));
    if (diagnostics.rocCurve?.points?.length) html(2434,curve(diagnostics.rocCurve.points,'fpr','tpr'));
    if (diagnostics.comparisonChart?.length) {
      remove(2478,2479);
      const plot=document.createElement('div');
      plot.className='fg-model-bars';
      for(const key of metricKeys.slice(0,4)) {
        const group=document.createElement('div');
        for(const [index,row] of diagnostics.comparisonChart.entries()) {
          const bar=document.createElement('i');
          bar.style.height=100*Math.max(0,Math.min(1,row[key] || 0)) + '%';
          bar.style.background=['#0f766e','#647b86','#18b2a0'][index];
          bar.title=row.name + ': ' + decimal(row[key]);
          group.append(bar);
        }
        plot.append(group);
      }
      find(2460).append(plot);
    }
    if (state.showEvaluation) {
      const dialog=document.createElement('dialog');
      dialog.className='fg-dialog';
      dialog.innerHTML='<form method="dialog"><button class="btn secondary">Close</button></form><h2>Configure evaluation</h2>' + configForm
        + (selected.evaluationId ? button('Export evaluation','export-evaluation',selected.evaluationId) : '');
      find(2186).after(dialog);
    }
  });
}

function figmaComparison(data, options) {
  return figmaView('compare', ({ labels, label, action, field }) => {
    const { baseline, graphEnhanced, configuration, impact } = data;
    labels({1919:data.model.name,1928:data.evaluationId ? 'Evaluated' : 'Not configured',1943:cap(baseline.status),1970:cap(graphEnhanced.status),
      1956:baseline.featureSetLabel || 'Not configured',1983:graphEnhanced.featureSetLabel || 'Not configured',
      2028:'Baseline: ' + cap(baseline.status) + ' · Graph-Enhanced: ' + cap(graphEnhanced.status),2033:impact.title,2034:impact.text});
    for (const [index,row] of data.featureSetPerformance.rows.slice(0,4).entries()) {
      const id = 1998 + 7*index;
      labels({[id]:row.label,[id+1]:decimal(row.baseline),[id+2]:decimal(row.graph),[id+4]:decimal(row.delta),[id+5]:row.delta == null ? 'Not yet evaluated' : 'Graph minus baseline'});
    }
    if(configuration) labels({2041:'Recorded settings for this held-out evaluation.',2047:configuration.trainingSteps,2054:configuration.testingSteps,
      2062:cap(configuration.dataSplitMethod),2069:configuration.evaluationTarget,2077:configuration.selectedFeaturesBaseline || '—',
      2084:configuration.selectedFeaturesGraphEnhanced || '—',2092:configuration.threshold,2097:date(configuration.evaluationDate),
      2100:'Completed evaluation',2104:data.evaluationId ? 'Export evaluation' : 'Configure evaluation'});
    field(1914,'performanceModel','Model view',{value:data.model.key,items:options.models.map(row=>[row.key,row.name])});
    action(1904,'figma-config');
    action(1909,'go','performance');
    action(1911,'go','compare');
    action(2101,data.evaluationId ? 'export-evaluation' : 'figma-config',data.evaluationId || '');
  });
}

function figmaMembers(id, details, members) {
  return figmaView('members', ({ labels, find, action }) => {
    const rows=members.items.slice(0,12);
    labels({1753:'Member transactions',1754:'Transactions in ' + id + ' · Configured transaction risk',
      1755:count(members.total) + ' transactions',1846:'Showing ' + rows.length + ' of ' + count(members.total) + ' community members'});
    for (let i=0;i<12;i++) {
      const start=1762+i*7;
      const row=rows[i];
      if (!row) { find(start).style.visibility='hidden'; continue; }
      labels({[start+1]:row.transactionId,[start+3]:cap(row.riskLevel),[start+4]:id,[start+5]:'Member transaction',[start+6]:'Inspect transaction →'});
      find(start+3).style.color={high:'#ef4444',medium:'#b97713',low:'#0f766e'}[row.riskLevel] || '#647b86';
      const dot=find(start+2);
      if (dot) { dot.dataset.tone=row.riskLevel; dot.classList.add('fg-risk-dot'); }
      action(start+6,'trace',row.transactionId);
    }
  });
}
