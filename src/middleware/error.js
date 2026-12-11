const multer = require('multer');
const config = require('../config');

exports.notFound = (req, res) => {
  res.status(404).json({ error: { message: `Route not found: ${req.method} ${req.originalUrl}` } });
};

exports.errorHandler = (err, req, res, _next) => {
  let status = err.status || 500;
  let message = err.message;
  let code = err.code;

  if (err instanceof multer.MulterError) {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    message = err.code === 'LIMIT_FILE_SIZE' ? `File rejected: over ${config.maxUploadBytes / 1024 / 1024} MB` : err.message;
    code = err.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_LARGE' : 'UPLOAD_ERROR';
  } else if (['ENOSPC', 'EDQUOT'].includes(err.code)) {
    status = 507;
    code = 'STORAGE_FULL';
    message = 'Server storage is full. Free space on the server before uploading again.';
  } else if (err.name === 'CastError') {
    status = 400;
    message = 'Invalid id';
  } else if (err.name === 'ValidationError') {
    status = 400;
  }

  if (status >= 500) console.error(err);
  res.status(status).json({
    error: {
      message: status >= 500 && status !== 507 && config.env === 'production' ? 'Internal server error' : message,
      code,
      details: err.details,
    },
  });
};
