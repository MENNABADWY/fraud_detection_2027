const router = require('express').Router({ mergeParams: true });
const c = require('../controllers/network.controller');

router.get('/overview', c.overview);
router.get('/suggestions', c.suggestions);
router.get('/graph', c.graph);
router.get('/export', c.exportNetwork);
router.get('/transactions/:transactionId', c.selected);
router.get('/transactions/:transactionId/neighbors', c.neighbors);
router.get('/communities', c.communities);
router.get('/communities/:communityId', c.community);
router.get('/communities/:communityId/members', c.members);

module.exports = router;
