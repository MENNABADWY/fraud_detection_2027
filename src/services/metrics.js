/**
 * Binary classification metrics for "illicit" (positive) vs "licit" (negative).
 * Higher score = more likely illicit. Pure functions, no DB.
 */
const round = (x, d = 6) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

function downsample(points, max) {
  if (points.length <= max) return points;
  const out = [];
  const step = (points.length - 1) / (max - 1);
  let last = -1;
  for (let i = 0; i < max; i++) {
    const idx = Math.round(i * step);
    if (idx !== last) out.push(points[idx]);
    last = idx;
  }
  return out;
}

/**
 * scores: number[] in [0,1]; labels: (0|1)[] with 1 = illicit.
 * Returns counts, confusion at `threshold`, precision/recall/F1/accuracy, ROC-AUC, PR-AUC (average precision) and curves.
 * A metric that is mathematically undefined (e.g. precision with no predicted positives) is null, not 0.
 */
function evaluateScores(scores, labels, threshold, { maxPoints = 200 } = {}) {
  const n = scores.length;
  let P = 0;
  for (let i = 0; i < n; i++) if (labels[i] === 1) P++;
  const N = n - P;

  // confusion at the decision threshold (score >= threshold => predicted illicit)
  let tp = 0, fp = 0;
  for (let i = 0; i < n; i++) if (scores[i] >= threshold) { if (labels[i] === 1) tp++; else fp++; }
  const fn = P - tp, tn = N - fp;
  const predPos = tp + fp;
  const precision = predPos ? tp / predPos : null;
  const recall = P ? tp / P : null;
  const f1 = precision === null || recall === null ? (P ? 0 : null) : precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const accuracy = n ? (tp + tn) / n : null;

  const out = {
    counts: { testRows: n, positives: P, negatives: N, prevalence: n ? round(P / n) : null },
    confusion: { tp, fp, tn, fn },
    metrics: { precision: round(precision), recall: round(recall), f1: round(f1), accuracy: round(accuracy), prAuc: null, rocAuc: null },
    roc: null, pr: null,
  };
  if (!P || !N) {
    out.warning = !n ? 'No labeled transactions in the test range' : !P ? 'No illicit transactions in the test range: ROC and PR curves are undefined' : 'No licit transactions in the test range: ROC curve is undefined';
    if (P && !N) { /* PR is still defined */ } else return out;
  }

  // sweep thresholds from high to low; ties (equal scores) move together
  const idx = new Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  idx.sort((a, b) => scores[b] - scores[a]);
  const roc = [{ fpr: 0, tpr: 0, threshold: null }];
  const pr = [{ recall: 0, precision: 1, threshold: null }];
  let ctp = 0, cfp = 0, ap = 0, prevRecall = 0, auc = 0, prevF = 0, prevT = 0;
  for (let k = 0; k < n; ) {
    const s = scores[idx[k]];
    while (k < n && scores[idx[k]] === s) { if (labels[idx[k]] === 1) ctp++; else cfp++; k++; }
    const rec = ctp / P, prec = ctp / (ctp + cfp);
    ap += (rec - prevRecall) * prec; prevRecall = rec;
    pr.push({ recall: round(rec), precision: round(prec), threshold: round(s) });
    if (N) {
      const f = cfp / N;
      auc += ((f - prevF) * (rec + prevT)) / 2; prevF = f; prevT = rec;
      roc.push({ fpr: round(f), tpr: round(rec), threshold: round(s) });
    }
  }
  out.metrics.prAuc = round(ap);
  out.pr = downsample(pr, maxPoints);
  if (N) { out.metrics.rocAuc = round(auc); out.roc = downsample(roc, maxPoints); }
  return out;
}

module.exports = { evaluateScores, round };
