const express = require('express');
const router  = express.Router();
const { auth }       = require('../middlewares/auth');
const { allowRoles } = require('../middlewares/roleCheck');
const c = require('../controllers/accounting.controller');

// Accounting Phase 1 — শুধু admin ও accountant।
// (Phase 3-এ maker-checker: তৈরিকারক ≠ অনুমোদনকারী — এখানে শুধু created_by/posted_by রেকর্ড হয়।)
const fin = [auth, allowRoles('admin', 'accountant')];

// Chart of Accounts — '/accounts/balances' অবশ্যই '/accounts/:id'-এর আগে
router.get('/accounts',          ...fin, c.listAccounts);
router.get('/accounts/balances', ...fin, c.accountBalances);
router.post('/accounts',         ...fin, c.createAccount);
router.put('/accounts/:id',      ...fin, c.updateAccount);
router.delete('/accounts/:id',   ...fin, c.deleteAccount);

// পিরিয়ড
router.get('/periods',           ...fin, c.listPeriods);
router.post('/periods/generate', ...fin, c.generatePeriods);
router.get('/payables',            ...fin, c.payablesOverview);
router.get('/collections/review', ...fin, c.collectionsReview);
router.get('/periods/overview',  ...fin, c.periodsOverview);
router.post('/periods/:id/close',  ...fin, c.periodClose);
router.post('/periods/:id/reopen', ...fin, c.periodReopen);

// জার্নাল ভাউচার
router.get('/journals',               ...fin, c.listJournals);
router.post('/journals',              ...fin, c.createJournal);
router.get('/journals/:id',           ...fin, c.getJournal);
router.put('/journals/:id',           ...fin, c.updateJournal);
router.delete('/journals/:id',        ...fin, c.deleteJournal);
router.post('/journals/:id/post',     ...fin, c.postJournal);
router.post('/journals/:id/reverse',  ...fin, c.reverseJournal);

// General Ledger
router.get('/ledger/:accountId', ...fin, c.getLedger);

// অটো-পোস্টিং (Phase 2) — সুইচ বদলাতে পারবেন শুধু admin
router.get('/autopost/settings',               ...fin, c.getAutoPostSettings);
router.put('/autopost/settings',               auth, allowRoles('admin'), c.updateAutoPostSettings);
router.get('/autopost/failures',               ...fin, c.listPostingFailures);
router.post('/autopost/failures/:id/retry',    ...fin, c.retryPostingFailure);
router.get('/autopost/reconciliation',         ...fin, c.autoPostReconciliation);

// ব্যক্তির পাওনা (Phase 3) — ব্যক্তি/SR/Ex-SR-কে ধার ও ফেরত
router.get('/persons',                         ...fin, c.personsList);
router.post('/persons',                        ...fin, c.personsCreate);
router.get('/persons/:id',                     ...fin, c.personsGet);
router.put('/persons/:id',                     ...fin, c.personsUpdate);
router.post('/persons/:id/entries',            ...fin, c.personsAddEntry);
router.post('/person-entries/:entryId/void',   ...fin, c.personsVoidEntry);

// বিক্রয় ফেরতের নিষ্পত্তি (Phase 3b)
router.get('/returns',                         ...fin, c.returnsList);
router.post('/returns/:id/settle',             ...fin, c.returnsSettle);

// আর্থিক রিপোর্ট (Phase 4a)
router.get('/reports/trial-balance',           ...fin, c.reportTrialBalance);
router.get('/reports/profit-loss',             ...fin, c.reportProfitLoss);
router.get('/reports/balance-sheet',           ...fin, c.reportBalanceSheet);

// উপ-খাতা মিলানো (Phase 4c)
router.get('/reconcile/subledgers',            ...fin, c.reconcileSubledgers);
router.post('/reconcile/inventory-adjust',     ...fin, c.reconcileInventoryAdjust);

// ব্যক্তির কাছ থেকে নেওয়া ধার — আমাদের দেনা (Phase 4g)
router.get('/loans',                           ...fin, c.loansList);
router.post('/loans',                          ...fin, c.loansCreate);
router.put('/loans/:id/due-date',              ...fin, async (req, res) => {
    const due = req.body.due_date || null;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return res.status(400).json({ success: false, message: 'তারিখ সঠিক নয়।' });
    try {
        const r = await require('../config/db').query(
            'UPDATE gl_persons SET loan_due_date = $1 WHERE id = $2 AND tenant_id = $3 RETURNING id', [due, req.params.id, req.tenantId]);
        return res.status(r.rows.length ? 200 : 404).json({ success: r.rows.length > 0 });
    } catch (e) {
        return res.status(500).json({ success: false, message: 'তারিখ সংরক্ষণ করা যায়নি।' });
    }
});
router.post('/loans/:id/entries',              ...fin, c.loansAddEntry);
router.post('/loan-entries/:entryId/void',     ...fin, c.loansVoidEntry);

module.exports = router;
