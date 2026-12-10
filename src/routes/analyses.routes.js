const router = require('express').Router();
const c = require('../controllers/analyses.controller');
const alerts = require('../controllers/alerts.controller');

router.route('/').post(c.create).get(c.list);
router.route('/:id').get(c.get).delete(c.remove);
router.post('/:id/retry', c.retry);

// Risk alerts (results) - export route must come before /:transactionId
router.get('/:id/alerts/summary', alerts.summary);
router.get('/:id/alerts/filters', alerts.filters);
router.get('/:id/transactions', alerts.list);
router.get('/:id/transactions/export', alerts.exportCsv);
router.get('/:id/transactions/:transactionId', alerts.detail);

// Network explorer (increment 4)
router.use('/:id/network', require('./network.routes'));

module.exports = router;
