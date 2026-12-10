const router = require('express').Router();
router.get('/', require('../controllers/dashboard.controller').get);
module.exports = router;
