const { createWriteStream } = require('fs');
const { rename, rm } = require('fs/promises');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { openCsv } = require('./csv');

const ELLIPTIC_FEATURES = ['transaction_id', 'time_step', ...Array.from({ length: 165 }, (_, i) => `feature_${i + 1}`)];
const LABELS = new Map([['1', 'illicit'], ['2', 'licit']]);

function ellipticFormat(firstRecord, expectedKind) {
  const header = firstRecord.map(value => value.trim());
  if (header.length === 2 && header[0] === 'txId' && header[1] === 'class') {
    return { kind: 'classes', header: ['transaction_id', 'class'], hasHeader: true };
  }
  if (header.length === 2 && header[0] === 'txId1' && header[1] === 'txId2') {
    return { kind: 'edges', header: ['source_id', 'target_id'], hasHeader: true };
  }
  if ((!expectedKind || expectedKind === 'transactions') && header.length === ELLIPTIC_FEATURES.length
      && /^\d+$/.test(header[0]) && /^\d+$/.test(header[1]) && header.slice(2).every(value => value !== '' && Number.isFinite(Number(value)))) {
    return { kind: 'transactions', header: ELLIPTIC_FEATURES, hasHeader: false };
  }
  return null;
}

function encodeRecord(record) {
  return record.map(value => /[",\r\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value).join(',') + '\n';
}

async function normalizeElliptic(file, format) {
  const staged = file + '.normalized';
  const encoding = {};
  async function* records() {
    yield encodeRecord(format.header);
    let first = true;
    for await (const row of openCsv(file, encoding)) {
      if (!first || !format.hasHeader) {
        if (format.kind === 'classes' && row.length === 2) row[1] = LABELS.get(row[1].trim()) ?? row[1];
        yield encodeRecord(row);
      }
      first = false;
    }
    if (encoding.badEncoding) throw new Error('Elliptic CSV must use UTF-8 encoding');
  }
  try {
    await pipeline(Readable.from(records()), createWriteStream(staged, { flags: 'wx' }));
    await rename(staged, file);
  } finally {
    await rm(staged, { force: true });
  }
}

module.exports = { ellipticFormat, normalizeElliptic };
