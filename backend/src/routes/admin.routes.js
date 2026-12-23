// ============================================================
// ADMIN ROUTES
// Base: /api/admin
// ============================================================

const express  = require('express');
const router   = express.Router();
const { auth } = require('../middlewares/auth');
const { isAdmin, allowRoles } = require('../middlewares/roleCheck');

// Admin + Manager উভয়ই portal device routes access করতে পারবে
// Controller-এর ভেতরে role চেক করে data filter হবে:
//   admin   → সব customer
//   manager → শুধু নিজের route-এর customer
const isAdminOrManager = allowRoles('admin', 'manager');

const {
    getSettings,
    updateSettings,
    getAuditLogs,
    getSystemStats,
    getCashBalance,
    getSmsLogs,
    getWalletStatus,
    getBillingSummary,
    getInvoices,
    downloadInvoicePdf,
    getTenantStatus,
} = require('../controllers/admin.controller');
const { getCashBook, exportCashBook, createAdjustment, reverseAdjustment } = require('../controllers/cashBook.controller');
const { getCloseStatus, previewClose, closeDay } = require('../controllers/cashDayClose.controller');
const CAN_VIEW_CASHBOOK = allowRoles('admin', 'accountant');

// ✅ NEW — কাস্টমার সেলফ-রেজিস্ট্রেশন লিংকের জন্য কোম্পানির slug

const {
    getPortalOverview,
    getCustomerDevices,
    revokeDevice,
    revokeAllDevices,
    restoreDevice,
    getPortalStats,
} = require('../controllers/adminDevice.controller');

// ✅ নতুন — Customer Portal Return Request Review
const {
    getPortalReturnRequests,
    getPortalReturnRequestDetail,
    reviewPortalReturnRequest,
    completePortalReturnRequest,
    bulkReviewPortalReturnRequests,
} = require('../controllers/customerPortalReturn.controller');
const { requirePlan } = require('../middlewares/planFeature');

// ── System Settings (Admin only) ─────────────────────────────
router.get('/settings',        auth, isAdmin, getSettings);
router.put('/settings',        auth, isAdmin, updateSettings);

// ── Wallet (Admin only, READ-ONLY — রিচার্জ শুধু Super Admin করতে পারবে) ──
router.get('/wallet',          auth, isAdmin, getWalletStatus);

// ── Billing Summary (Admin only, READ-ONLY) — প্ল্যান/সিট/রিনিউয়াল ──
router.get('/billing/summary', auth, isAdmin, getBillingSummary);

// ── Invoice History (Admin only, READ-ONLY) — jobs/tenantInvoice.job.js এর রেকর্ড ──
router.get('/billing/invoices',        auth, isAdmin, getInvoices);
router.get('/billing/invoices/:id/pdf', auth, isAdmin, downloadInvoicePdf);
router.post('/billing/invoices/:id/pay', auth, isAdmin, async (req, res) => {
    const trx = String(req.body?.trx_id || '').trim();
    if (trx.length < 4 || trx.length > 60) return res.status(400).json({ success: false, message: 'সঠিক TrxID দিন।' });
    try {
        const ok = await require('../services/billing.service').submitInstallmentTrx(req.tenantId, req.params.id, trx);
        return ok
            ? res.json({ success: true, message: 'TrxID জমা হয়েছে, যাচাই করে পরিশোধিত দেখানো হবে।' })
            : res.status(404).json({ success: false, message: 'বকেয়া ইনভয়েস পাওয়া যায়নি।' });
    } catch (err) {
        console.error('[billing.pay]', err);
        return res.status(500).json({ success: false, message: 'সার্ভারে সমস্যা হয়েছে।' });
    }
});

// ── Tenant Status (lightweight, trial-expiry গেটের জন্য) ──
router.get('/tenant-status', auth, isAdmin, getTenantStatus);

// ── Audit & Stats (Admin only) ───────────────────────────────
router.get('/audit-logs',      auth, requirePlan('max'), isAdmin, getAuditLogs);
router.get('/stats',           auth, isAdmin, getSystemStats);
router.get('/cash-balance',    auth, isAdmin, getCashBalance);  // কোম্পানির নগদ ব্যালেন্স (ড্যাশবোর্ড কার্ড)

// ── ক্যাশ-বুক (Admin only): লেজারের তালিকা, CSV, ম্যানুয়াল অ্যাডজাস্টমেন্ট ──
router.get('/cash-book',        auth, CAN_VIEW_CASHBOOK, getCashBook);
router.get('/cash-book/export', auth, CAN_VIEW_CASHBOOK, exportCashBook);
router.post('/cash-book/adjustments',             auth, isAdmin, createAdjustment);
router.post('/cash-book/adjustments/:id/reverse', auth, isAdmin, reverseAdjustment);

// দিন বন্ধ: Admin + Accountant
router.get('/cash-book/closes',          auth, CAN_VIEW_CASHBOOK, getCloseStatus);
router.get('/cash-book/closes/preview',  auth, CAN_VIEW_CASHBOOK, previewClose);
router.post('/cash-book/closes',         auth, CAN_VIEW_CASHBOOK, closeDay);

// ── SMS Logs (Admin only) — গেটওয়ে config/test এখন Super Admin panel-এ ──
router.get('/sms-logs',        auth, isAdmin, getSmsLogs);      // SMS ইতিহাস

// ── Portal Device Management (Admin + Manager) ───────────────
//
// Admin  → সব customer দেখবে ও manage করবে
// Manager → শুধু নিজের route-এর customer দেখবে ও manage করবে
//
// Permissions matrix:
//   Overview list  → admin ✓  manager ✓
//   Stats widget   → admin ✓  manager ✓  (নিজের route-এর data)
//   Device list    → admin ✓  manager ✓  (route check)
//   Revoke device  → admin ✓  manager ✓  (route check)
//   Revoke all     → admin ✓  manager ✓  (route check; also_revoke_link admin only)
//   Restore device → admin ✓  manager ✗  (controller-এ 403)

router.get('/portal-devices',                                   auth, requirePlan('pro'), isAdminOrManager, getPortalOverview);
router.get('/portal-devices/stats',                             auth, requirePlan('pro'), isAdminOrManager, getPortalStats);
router.get('/portal-devices/:customerId',                       auth, requirePlan('pro'), isAdminOrManager, getCustomerDevices);
router.delete('/portal-devices/:customerId',                    auth, isAdminOrManager, revokeAllDevices);
router.delete('/portal-devices/:customerId/:deviceId',          auth, isAdminOrManager, revokeDevice);
router.patch('/portal-devices/:customerId/:deviceId/restore',   auth, isAdminOrManager, restoreDevice);

// ── Customer Portal Return Requests (Admin + Manager + Supervisor) ──
//
// GET    /api/admin/portal-returns                     → লিস্ট (type/status/date filter)
// GET    /api/admin/portal-returns/:id                 → বিবরণ (invoice info সহ)
// PATCH  /api/admin/portal-returns/:id/review          → approve / reject
// PATCH  /api/admin/portal-returns/:id/complete        → পণ্য হাতে পেলে complete
// POST   /api/admin/portal-returns/bulk-review         → একসাথে অনেকগুলো approve/reject

const CAN_VIEW_RETURNS   = allowRoles('admin', 'manager', 'supervisor', 'asm', 'rsm', 'accountant');
const CAN_REVIEW_RETURNS = allowRoles('admin', 'manager', 'supervisor');

// ⚠️ bulk-review আগে — না হলে ':id' এটাকে match করে নেবে
router.post('/portal-returns/bulk-review',       auth, requirePlan('max'), CAN_REVIEW_RETURNS, bulkReviewPortalReturnRequests);
router.get('/portal-returns',                    auth, CAN_VIEW_RETURNS,   getPortalReturnRequests);
router.get('/portal-returns/:id',                auth, CAN_VIEW_RETURNS,   getPortalReturnRequestDetail);
router.patch('/portal-returns/:id/review',       auth, CAN_REVIEW_RETURNS, reviewPortalReturnRequest);
router.patch('/portal-returns/:id/complete',     auth, CAN_REVIEW_RETURNS, completePortalReturnRequest);

module.exports = router;
