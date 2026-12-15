const express  = require('express');
const router   = express.Router();
const { auth } = require('../middlewares/auth');
const { allowRoles } = require('../middlewares/roleCheck');
const { getBrands, createBrand, updateBrand, mergeBrand } = require('../controllers/brand.controller');

// Base: /api/brands
router.get('/',               auth, getBrands);                                          // সব রোল (কোম্পানি শুধু admin/manager)
router.post('/',              auth, allowRoles('admin', 'manager'), createBrand);
router.put('/:id',            auth, allowRoles('admin', 'manager'), updateBrand);
router.post('/:id/merge',     auth, allowRoles('admin', 'manager'), mergeBrand);

module.exports = router;
