const { DirectedGraph } = require('graphology');
const pagerank = require('graphology-metrics/centrality/pagerank');
const louvain = require('graphology-communities-louvain');

/**
 * ids   : array of transaction ids (every node, including isolated ones)
 * edges : array of [source, target]
 * Returns per-node PageRank, in/out/total degree and Louvain community.
 * Communities smaller than minCommunitySize get communityId = null.
 * Community ids are "C-001", "C-002"... numbered by size, largest first.
 */
function computeGraphMetrics(ids, edges, { minCommunitySize = 2 } = {}) {
  const g = new DirectedGraph();
  for (const id of ids) g.mergeNode(id);
  for (const [s, t] of edges) if (s !== t) g.mergeEdge(s, t);

  const pr = g.order ? pagerank(g, { alpha: 0.85, tolerance: 1e-6, maxIterations: 100 }) : {};
  const raw = g.order ? louvain(g) : {};

  const sizes = new Map();
  for (const id of Object.keys(raw)) sizes.set(raw[id], (sizes.get(raw[id]) || 0) + 1);
  const ranked = [...sizes.entries()]
    .filter(([, size]) => size >= minCommunitySize)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const labelOf = new Map();
  const communities = ranked.map(([rawId, size], i) => {
    const communityId = `C-${String(i + 1).padStart(3, '0')}`;
    labelOf.set(rawId, communityId);
    return { communityId, size };
  });

  const nodes = new Map();
  g.forEachNode((id) => {
    const communityId = labelOf.get(raw[id]) ?? null;
    nodes.set(id, {
      pagerank: pr[id],
      inDegree: g.inDegree(id),
      outDegree: g.outDegree(id),
      totalDegree: g.degree(id),
      communityId,
      communitySize: communityId ? sizes.get(raw[id]) : 1,
    });
  });
  return { nodes, communities, edgeCount: g.size };
}

module.exports = { computeGraphMetrics };
