// Run with MODEL_SERVICE_MODE=http against a live Python service.
const assert = require('assert');
const client = require('../src/services/model.client');
(async () => {
  const m = await client.listModels();
  assert.ok(m.serviceReachable, 'service reachable: ' + m.error);
  assert.ok(m.models.length >= 3);
  const r = await client.predict({
    model: 'random_forest', featureSet: 'graph_enhanced',
    instances: [{ id: 'T1', timeStep: 1, features: [0.1, 0.2], graph: { pagerank: 0.01, inDegree: 1, outDegree: 2, totalDegree: 3, communityId: 'C-001', communitySize: 5 } }, { id: 'T2', timeStep: 2, features: [0.3, 0.4] }],
  });
  assert.strictEqual(r.scores.length, 2);
  assert.ok(r.scores.every((s) => s.score >= 0 && s.score <= 1));
  await assert.rejects(client.predict({ model: 'nope', featureSet: 'local', instances: [] }), /400/);
  console.log('HTTP model client: ok ->', r.model, r.modelVersion, r.scores);
})().catch((e) => { console.error(e); process.exit(1); });
