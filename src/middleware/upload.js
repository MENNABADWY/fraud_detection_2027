const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const config = require('../config');
const ApiError = require('../utils/ApiError');

const tmpDir = path.join(config.uploadDir, '_tmp');

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdirSync(tmpDir, { recursive: true });
    cb(null, tmpDir);
  },
  filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.csv`),
});

module.exports = multer({
  storage,
  limits: { fileSize: config.maxUploadBytes, files: 1 },
  fileFilter: (req, file, cb) => {
    if (path.extname(file.originalname).toLowerCase() !== '.csv') {
      return cb(new ApiError(415, 'File rejected: only .csv files are supported', 'WRONG_TYPE'));
    }
    cb(null, true);
  },
}).single('file');
