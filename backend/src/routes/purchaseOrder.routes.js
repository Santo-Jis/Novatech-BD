const express  = require('express');
const router   = express.Router();
const { auth } = require('../middlewares/auth');
const { allowRoles } = require('../middlewares/roleCheck');

const {
    getPurchaseOrders,
    getPurchaseOrderSummary,
    getPurchaseOrderPdf,
    getPurchaseOrder,
    createPurchaseOrder,
    updatePurchaseOrder,
    placeOrder,
    receivePurchaseOrder,
    cancelPurchaseOrder,
    deletePurchaseOrder
} = require('../controllers/purchaseOrder.controller');

const {
    getLandedCost,
    addCost,
    deleteCost,
    updateAllocationMethod,
    applyLandedCost
} = require('../controllers/purchaseOrderCost.controller');

const { createPurchaseReturn, getPurchaseOrderReturns } = require('../controllers/purchaseReturn.controller');
const { getPurchaseOrderPayments, payPurchaseOrder } = require('../controllers/supplierPayment.controller');

// ============================================================
// PURCHASE ORDER ROUTES
// Base: /api/purchase-orders
// ============================================================

// তালিকা / বিস্তারিত (admin, manager, accountant দেখতে পারবে)
router.get('/',    auth, allowRoles('admin', 'manager', 'accountant'), getPurchaseOrders);
router.get('/summary', auth, allowRoles('admin', 'manager', 'accountant'), getPurchaseOrderSummary); // ⚠️ '/:id'-এর আগে থাকতে হবে
router.get('/:id', auth, allowRoles('admin', 'manager', 'accountant'), getPurchaseOrder);
router.get('/:id/pdf', auth, allowRoles('admin', 'manager', 'accountant'), getPurchaseOrderPdf);

// তৈরি / সম্পাদনা / লাইফসাইকেল অ্যাকশন (procurement সিদ্ধান্ত — admin, manager)
router.post('/',                auth, allowRoles('admin', 'manager'), createPurchaseOrder);
router.put('/:id',              auth, allowRoles('admin', 'manager'), updatePurchaseOrder);
router.post('/:id/place-order', auth, allowRoles('admin', 'manager'), placeOrder);
router.post('/:id/receive',     auth, allowRoles('admin', 'manager'), receivePurchaseOrder);
router.post('/:id/cancel',      auth, allowRoles('admin', 'manager'), cancelPurchaseOrder);
router.delete('/:id',           auth, allowRoles('admin', 'manager'), deletePurchaseOrder);

// Landed Cost — অতিরিক্ত খরচ ও প্রকৃত ইউনিট কস্ট (accountant দেখতে পারবে, admin/manager লিখতে পারবে)
router.get('/:id/landed-cost',        auth, allowRoles('admin', 'manager', 'accountant'), getLandedCost);
router.post('/:id/costs',             auth, allowRoles('admin', 'manager'), addCost);
router.delete('/:id/costs/:costId',   auth, allowRoles('admin', 'manager'), deleteCost);
router.put('/:id/allocation-method',  auth, allowRoles('admin', 'manager'), updateAllocationMethod);
router.post('/:id/apply-landed-cost', auth, allowRoles('admin', 'manager'), applyLandedCost);

// PO-ভিত্তিক পেমেন্ট — মোট/পেইড/বাকি ও হিস্ট্রি, এবং সরাসরি পেমেন্ট
router.get('/:id/payments', auth, allowRoles('admin', 'manager', 'accountant'), getPurchaseOrderPayments);
router.post('/:id/pay',     auth, allowRoles('admin', 'manager', 'accountant'), payPurchaseOrder);

// মাল ফেরত (সাপ্লায়ারকে) — স্টক ও বকেয়া দুটোই কমে
router.get('/:id/returns', auth, allowRoles('admin', 'manager', 'accountant'), getPurchaseOrderReturns);
router.post('/:id/return', auth, allowRoles('admin', 'manager'), createPurchaseReturn);

module.exports = router;
