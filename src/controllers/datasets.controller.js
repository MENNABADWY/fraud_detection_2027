const fs = require('fs');
const path = require('path');
const Dataset = require('../models/Dataset');
const Analysis = require('../models/Analysis');
const config = require('../config');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { KINDS, SCHEMAS } = require('../utils/constants');
const { readHead } = require('../services/csv');
const { ellipticFormat, normalizeElliptic } = require('../services/elliptic-upload');
const { runValidation, pendingChecks } = require('../services/validation.service');
const { deleteAnalysis } = require('../services/analysis.service');

function detectKind(h) {
  const s = new Set(h);
  if (s.has('source_id') && s.has('target_id')) return 'edges';
  if (s.has('transaction_id') && s.has('class')) return 'classes';
  if (s.has('transaction_id') && s.has('time_step')) return 'transactions';
  return null;
}

// Shapes the document for the UI: hides disk paths and adds wizard / readiness state.
function serialize(ds) {
  const o = ds.toObject({ versionKey: false });
  const missing = KINDS.filter((k) => !o.files?.[k]?.originalName);
  for (const k of KINDS) if (o.files?.[k]) delete o.files[k].storedPath;
  const validated = !!o.validation?.ranAt;
  const ready = !missing.length && validated && o.validation.passed;
  o.readiness = {
    missingFiles: missing,
    badge: missing.length ? 'missing' : !validated ? 'not_validated' : ready ? 'ready' : 'needs_attention',
    canStartAnalysis: ready,
    steps: [
      { key: 'upload', label: 'Upload file', state: missing.length ? 'current' : 'complete' },
      { key: 'validate', label: 'Validate dataset', state: missing.length ? 'upcoming' : ready ? 'complete' : 'current' },
      { key: 'ready', label: 'Ready for analysis', state: ready ? 'complete' : 'upcoming' },
    ],
  };
  return o;
}

const findOr404 = async (id) => {
  const ds = await Dataset.findById(id);
  if (!ds) throw new ApiError(404, 'Dataset not found', 'NOT_FOUND');
  return ds;
};

const busy = (ds) => {
  if (ds.status === 'analyzing') throw new ApiError(409, 'An analysis is running on this dataset', 'ANALYSIS_IN_PROGRESS');
  if (ds.status === 'validating') throw new ApiError(409, 'Validation is running on this dataset', 'VALIDATION_IN_PROGRESS');
};

exports.create = asyncHandler(async (req, res) => {
  const ds = await Dataset.create({ name: req.body?.name || 'Untitled dataset' });
  res.status(201).json(serialize(ds));
});

exports.list = asyncHandler(async (req, res) => {
  const items = await Dataset.find().sort({ createdAt: -1 }).limit(100);
  res.json({ items: items.map(serialize) });
});

exports.get = asyncHandler(async (req, res) => res.json(serialize(await findOr404(req.params.id))));

exports.getValidation = asyncHandler(async (req, res) => {
  const ds = await findOr404(req.params.id);
  const o = serialize(ds);
  res.json({
    status: o.status,
    validation: o.validation?.checks?.length ? o.validation : { ...o.validation, checks: pendingChecks() },
    readiness: o.readiness,
    summary: o.summary,
  });
});

// POST /api/datasets/:id/files[?kind=transactions|edges|classes]  (multipart field "file")
exports.uploadFile = asyncHandler(async (req, res) => {
  const tmp = req.file?.path;
  try {
    const ds = await findOr404(req.params.id);
    busy(ds);
    if (!req.file) throw new ApiError(400, 'No file received. Send a multipart field named "file".', 'NO_FILE');
    if (req.file.size === 0) throw new ApiError(422, 'File rejected: file is empty', 'EMPTY_FILE');

    let head = await readHead(tmp, 4);
    if (!head.length) throw new ApiError(422, 'File rejected: file is empty', 'EMPTY_FILE');
    let headers = head[0].map((h) => h.trim());

    const requested = req.query.kind;
    if (requested && !KINDS.includes(requested)) throw new ApiError(400, `kind must be one of ${KINDS.join(', ')}`);
    const format = ellipticFormat(head[0], requested);
    const detected = detectKind(headers) || format?.kind;
    const kind = requested || detected;
    if (!kind || (requested && detected && requested !== detected)) {
      throw new ApiError(422, 'File rejected: columns do not match transactions, edges or classes', 'UNRECOGNIZED_FILE', { expected: SCHEMAS });
    }

    if (format) {
      try { await normalizeElliptic(tmp, format); }
      catch (error) {
        if (['ENOSPC', 'EDQUOT', 'EIO', 'EACCES'].includes(error.code)) throw error;
        throw new ApiError(422, error.message, 'INVALID_ELLIPTIC_CSV');
      }
      head = await readHead(tmp, 4);
      headers = format.header;
    }

    const dir = path.join(config.uploadDir, String(ds._id));
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `${kind}.csv`); // replacing a file overwrites the old one
    fs.renameSync(tmp, dest);

    const previewCols = kind === 'transactions' ? headers.slice(0, 3) : headers;
    ds.files[kind] = {
      originalName: req.file.originalname,
      storedPath: dest,
      size: req.file.size,
      columnCount: headers.length,
      headers,
      preview: {
        columns: previewCols,
        totalColumns: headers.length,
        rows: head.slice(1).map((r) => Object.fromEntries(previewCols.map((c, i) => [c, r[i] ?? '']))),
      },
      uploadedAt: new Date(),
    };
    // any change invalidates the previous validation run
    ds.validation = { ranAt: null, passed: false, blockingIssues: 0, checks: pendingChecks() };
    ds.summary = undefined;
    ds.status = KINDS.every((k) => ds.files[k]) ? 'uploaded' : 'incomplete';
    await ds.save();
    res.status(201).json({ kind, dataset: serialize(ds) });
  } catch (e) {
    if (tmp) fs.rmSync(tmp, { force: true });
    throw e;
  }
});

exports.removeFile = asyncHandler(async (req, res) => {
  const { kind } = req.params;
  if (!KINDS.includes(kind)) throw new ApiError(400, `kind must be one of ${KINDS.join(', ')}`);
  const ds = await findOr404(req.params.id);
  busy(ds);
  if (ds.files[kind]?.storedPath) fs.rmSync(ds.files[kind].storedPath, { force: true });
  ds.files[kind] = undefined;
  ds.summary = undefined;
  ds.validation = { ranAt: null, passed: false, blockingIssues: 0, checks: pendingChecks() };
  ds.status = KINDS.some((k) => ds.files[k]) ? 'incomplete' : 'empty';
  await ds.save();
  res.json(serialize(ds));
});

// Starts validation in the background; the UI polls GET /:id/validation.
exports.validate = asyncHandler(async (req, res) => {
  const ds = await findOr404(req.params.id);
  if (ds.status !== 'validating') busy(ds);
  const missing = KINDS.filter((k) => !ds.files[k]?.storedPath);
  if (missing.length) {
    throw new ApiError(409, `${missing.length} required file(s) missing: upload ${missing.map((k) => k + '.csv').join(', ')} then run validation`, 'MISSING_FILES', { missingFiles: missing });
  }
  if (ds.status !== 'validating') {
    ds.status = 'validating';
    ds.validation = { ranAt: null, passed: false, blockingIssues: 0, checks: pendingChecks() };
    await ds.save();
    setImmediate(() => runValidation(ds._id).catch((e) => console.error('validation crashed', e)));
  }
  res.status(202).json(serialize(ds));
});

exports.remove = asyncHandler(async (req, res) => {
  const ds = await findOr404(req.params.id);
  busy(ds);
  const analyses = await Analysis.find({ datasetId: ds._id }).select('_id');
  for (const a of analyses) await deleteAnalysis(a._id);
  fs.rmSync(path.join(config.uploadDir, String(ds._id)), { recursive: true, force: true });
  await ds.deleteOne();
  res.status(204).end();
});
