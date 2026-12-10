const router = require('express').Router();
const c = require('../controllers/performance.controller');

router.get('/', c.overview);
router.get('/comparison', c.comparison);

module.exports = router;
