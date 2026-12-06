const express = require('express');
const router  = express.Router();
const { auth } = require('../middlewares/auth');
const { allowRoles } = require('../middlewares/roleCheck');
const {
    REVIEWER_ROLES, listShortDiscounts, myShortDiscounts, getLimit,
    approveShortDiscount, rejectShortDiscount,
} = require('../controllers/shortDiscount.controller');

// Base: /api/short-discounts
router.get('/limit', auth, allowRoles('worker'), getLimit);
router.get('/mine', auth, allowRoles('worker'), myShortDiscounts);
router.get('/',     auth, allowRoles(...REVIEWER_ROLES), listShortDiscounts);
router.put('/:saleId/approve', auth, allowRoles(...REVIEWER_ROLES), approveShortDiscount);
router.put('/:saleId/reject',  auth, allowRoles(...REVIEWER_ROLES), rejectShortDiscount);

module.exports = router;
