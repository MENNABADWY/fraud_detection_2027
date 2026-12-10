const fs = require('fs');
const { pipeline, Transform } = require('stream');
const { parse } = require('csv-parse');

// Passes bytes through untouched; flags the shared state if the file is not valid UTF-8.
function utf8Guard(state) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return new Transform({
    transform(chunk, _enc, cb) {
      if (!state.badEncoding) {
        try { decoder.decode(chunk, { stream: true }); } catch { state.badEncoding = true; }
      }
      cb(null, chunk);
    },
  });
}

function openCsv(filePath, state = {}) {
  return pipeline(
    fs.createReadStream(filePath),
    utf8Guard(state),
    parse({ bom: true, skip_empty_lines: true, relax_column_count: true, relax_quotes: true }),
    () => {}
  );
}

// First n records (header included).
async function readHead(filePath, n) {
  const out = [];
  for await (const rec of openCsv(filePath)) {
    out.push(rec);
    if (out.length >= n) break;
  }
  return out;
}

module.exports = { openCsv, readHead };
