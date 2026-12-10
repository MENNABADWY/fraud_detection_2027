const router = require('express').Router();
const c = require('../controllers/datasets.controller');
const upload = require('../middleware/upload');

router.route('/').post(c.create).get(c.list);
router.route('/:id').get(c.get).delete(c.remove);
router.post('/:id/files', upload, c.uploadFile);
router.delete('/:id/files/:kind', c.removeFile);
router.post('/:id/validate', c.validate);
router.get('/:id/validation', c.getValidation);

module.exports = router;
