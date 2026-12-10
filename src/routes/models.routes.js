const router = require('express').Router();
router.get('/', require('../controllers/analyses.controller').models);
module.exports = router;
