const ApiError = require('../utils/ApiError');

const SORT_FIELDS = { score: 'score', timeStep: 'timeStep', transactionId: 'transactionId', pagerank: 'pagerank', degree: 'totalDegree' };
const PREDICTIONS = ['illicit', 'licit'];
const RISK_LEVELS = ['high', 'medium', 'low'];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bad = (m) => new ApiError(400, m, 'INVALID_QUERY');

/**
 * Turns the Risk Alerts filter bar into a Mongo filter + sort + paging.
 * Used by BOTH the table and the CSV export, so "Export Result" always matches the filtered view.
 * Query params: search, timeStep, prediction, riskLevel, communityId ("C-018" or "none"),
 *               sort (score|timeStep|transactionId|pagerank|degree), order (asc|desc), page, pageSize
 */
function buildTransactionQuery(analysisId, q = {}) {
  const filter = { analysisId };

  if (q.search !== undefined && String(q.search).trim() !== '') {
    const s = String(q.search).trim();
    if (s.length > 64) throw bad('search must be at most 64 characters');
    filter.transactionId = { $regex: escapeRegex(s), $options: 'i' };
  }
  if (q.timeStep !== undefined && q.timeStep !== '' && q.timeStep !== 'all') {
    const n = Number(q.timeStep);
    if (!Number.isInteger(n)) throw bad('timeStep must be an integer');
    filter.timeStep = n;
  }
  if (q.prediction && q.prediction !== 'all') {
    if (!PREDICTIONS.includes(q.prediction)) throw bad(`prediction must be one of ${PREDICTIONS.join(', ')}`);
    filter.prediction = q.prediction;
  }
  if (q.riskLevel && q.riskLevel !== 'all') {
    if (!RISK_LEVELS.includes(q.riskLevel)) throw bad(`riskLevel must be one of ${RISK_LEVELS.join(', ')}`);
    filter.riskLevel = q.riskLevel;
  }
  if (q.communityId && q.communityId !== 'all') {
    if (q.communityId === 'none') filter.communityId = null;
    else if (/^C-\d{3,}$/.test(q.communityId)) filter.communityId = q.communityId;
    else throw bad('communityId must look like C-018, or "none"');
  }

  const field = SORT_FIELDS[q.sort || 'score'];
  if (!field) throw bad(`sort must be one of ${Object.keys(SORT_FIELDS).join(', ')}`);
  const order = q.order || (field === 'transactionId' ? 'asc' : 'desc');
  if (!['asc', 'desc'].includes(order)) throw bad('order must be asc or desc');
  const sort = { [field]: order === 'asc' ? 1 : -1 };
  if (field !== 'transactionId') sort.transactionId = 1; // stable pagination on ties

  const page = q.page === undefined ? 1 : Number(q.page);
  const pageSize = q.pageSize === undefined ? 10 : Number(q.pageSize);
  if (!Number.isInteger(page) || page < 1) throw bad('page must be an integer >= 1');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw bad('pageSize must be between 1 and 100');

  return { filter, sort, page, pageSize };
}

module.exports = { buildTransactionQuery, PREDICTIONS, RISK_LEVELS, SORT_FIELDS };
