const router = require('express').Router();
const c = require('../controllers/evaluations.controller');

router.get('/config-options', c.configOptions); // before /:id
router.route('/').post(c.create).get(c.list);
router.route('/:id').get(c.get).delete(c.remove);
router.get('/:id/export', c.exportResults);

module.exports = router;
