// Escapes one CSV field. Strings that start with = + - @ are prefixed with ' so Excel/Sheets
// don't execute them as formulas (CSV injection).
function csvField(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csvRow = (fields) => fields.map(csvField).join(',') + '\r\n';
module.exports = { csvField, csvRow };
