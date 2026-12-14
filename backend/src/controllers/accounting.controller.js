const logger = require('../config/logger');
const { query, withTransaction } = require('../config/db');
const svc = require('../services/accounting.service');
const glAuto = require('../services/glAutoPost.service');
const persons = require('../services/glPersons.service');
const salesReturn = require('../services/salesReturn.service');
const glReports = require('../services/glReports.service');
const glPeriods = require('../services/glPeriods.service');
const glCollections = require('../services/glCollections.service');
const glPayables = require('../services/glPayables.service');
const glReconcile = require('../services/glReconcile.service');
const glLoans = require('../services/glLoans.service');

// ============================================================
// Accounting Phase 1 — Core General Ledger API (/api/accounting)
// শুধু admin ও accountant (routes-এ allowRoles)।
//
//   GET    /accounts                 CoA (প্রথমবারে ডিফল্ট বসে)
//   GET    /accounts/balances        ব্যালেন্সসহ CoA (?as_of=YYYY-MM-DD)
//   POST   /accounts                 নতুন অ্যাকাউন্ট
//   PUT    /accounts/:id             সম্পাদনা / নিষ্ক্রিয়
//   DELETE /accounts/:id             মোছা (লেনদেন ও সিস্টেম অ্যাকাউন্ট ছাড়া)
//   GET    /periods                  পিরিয়ড তালিকা
//   POST   /periods/generate         আর্থিক বছরের ১২ মাস তৈরি
//   GET    /journals                 তালিকা
//   POST   /journals                 নতুন (ড্রাফট; post:true হলে পোস্টসহ)
//   GET    /journals/:id             বিস্তারিত
//   PUT    /journals/:id             ড্রাফট সম্পাদনা
//   DELETE /journals/:id             ড্রাফট মোছা
//   POST   /journals/:id/post        পোস্ট
//   POST   /journals/:id/reverse     উল্টো জার্নাল
//   GET    /ledger/:accountId        General Ledger
// ============================================================

// Postgres trigger-এর RAISE EXCEPTION (P0001) বার্তা বাংলায় লেখা — সরাসরি দেখানো নিরাপদ।
const send = (res, err, label) => {
    if (err && err.status && err.code) {
        return res.status(err.status).json({ success: false, code: err.code, message: err.message });
    }
    if (err && err.code === 'P0001') {
        return res.status(400).json({ success: false, code: 'DB_RULE', message: err.message });
    }
    if (err && err.code === '22P02') { // অবৈধ UUID ইত্যাদি
        return res.status(400).json({ success: false, code: 'BAD_INPUT', message: 'ইনপুট ঠিক নয়।' });
    }
    logger.error(`❌ Accounting ${label} Error:`, err && err.message);
    return res.status(500).json({ success: false, message: 'হিসাবের কাজটি সম্পন্ন করা যায়নি।' });
};

const audit = (client, req, action, table, value) =>
    client.query(
        `INSERT INTO audit_logs (user_id, action, table_name, new_value, tenant_id) VALUES ($1,$2,$3,$4,$5)`,
        [req.user.id, action, table, JSON.stringify(value), req.tenantId]);

// ── Chart of Accounts ────────────────────────────────────────

const listAccounts = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            await svc.ensureChartOfAccounts(client, req.tenantId);
            return svc.listAccounts(client, req.tenantId);
        });
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, 'listAccounts'); }
};

const accountBalances = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            await svc.ensureChartOfAccounts(client, req.tenantId);
            return svc.getAccountBalances(client, req.tenantId, req.query.as_of);
        });
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, 'accountBalances'); }
};

const createAccount = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            await svc.ensureChartOfAccounts(client, req.tenantId);
            const a = await svc.createAccount(client, req.tenantId, req.body || {}, req.user.id);
            await audit(client, req, 'GL_ACCOUNT_CREATE', 'gl_accounts', { id: a.id, code: a.code, name_bn: a.name_bn });
            return a;
        });
        return res.status(201).json({ success: true, data, message: 'অ্যাকাউন্ট তৈরি হয়েছে।' });
    } catch (e) { return send(res, e, 'createAccount'); }
};

const updateAccount = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const a = await svc.updateAccount(client, req.tenantId, req.params.id, req.body || {});
            await audit(client, req, 'GL_ACCOUNT_UPDATE', 'gl_accounts', { id: a.id, code: a.code, changes: req.body });
            return a;
        });
        return res.json({ success: true, data, message: 'অ্যাকাউন্ট হালনাগাদ হয়েছে।' });
    } catch (e) { return send(res, e, 'updateAccount'); }
};

const deleteAccount = async (req, res) => {
    try {
        await withTransaction(async (client) => {
            const a = await svc.deleteAccount(client, req.tenantId, req.params.id);
            await audit(client, req, 'GL_ACCOUNT_DELETE', 'gl_accounts', { id: a.id, code: a.code, name_bn: a.name_bn });
        });
        return res.json({ success: true, message: 'অ্যাকাউন্ট মোছা হয়েছে।' });
    } catch (e) { return send(res, e, 'deleteAccount'); }
};

// ── পিরিয়ড ──────────────────────────────────────────────────

const listPeriods = async (req, res) => {
    try {
        const data = await svc.listPeriods({ query }, req.tenantId, req.query.fiscal_year);
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, 'listPeriods'); }
};

const generatePeriods = async (req, res) => {
    try {
        const data = await withTransaction((client) =>
            svc.generateFiscalYearPeriods(client, req.tenantId, req.body && req.body.fiscal_year_start));
        return res.json({ success: true, data, message: 'আর্থিক বছরের পিরিয়ড তৈরি হয়েছে।' });
    } catch (e) { return send(res, e, 'generatePeriods'); }
};

// ── জার্নাল ──────────────────────────────────────────────────

const listJournals = async (req, res) => {
    try {
        const { from, to, status, type, q, account_id, page, limit } = req.query;
        const data = await svc.listJournals({ query }, req.tenantId, { from, to, status, type, q, account_id, page, limit });
        return res.json({ success: true, data: data.rows, pagination: data.pagination });
    } catch (e) { return send(res, e, 'listJournals'); }
};

const getJournal = async (req, res) => {
    try {
        const data = await svc.getJournal({ query }, req.tenantId, req.params.id);
        if (!data) return res.status(404).json({ success: false, message: 'জার্নাল পাওয়া যায়নি।' });
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, 'getJournal'); }
};

const createJournal = async (req, res) => {
    try {
        const body = req.body || {};
        const data = await withTransaction(async (client) => {
            await svc.ensureChartOfAccounts(client, req.tenantId);
            const j = await svc.createJournal(client, req.tenantId, body, req.user.id);
            await audit(client, req, body.post ? 'GL_JOURNAL_POST' : 'GL_JOURNAL_CREATE', 'gl_journals',
                { id: j.id, voucher_no: j.voucher_no, total: j.total, status: j.status });
            return j;
        });
        return res.status(201).json({
            success: true, data,
            message: data.status === 'posted' ? `জার্নাল পোস্ট হয়েছে (${data.voucher_no})।` : 'ড্রাফট জার্নাল সংরক্ষিত হয়েছে।',
        });
    } catch (e) { return send(res, e, 'createJournal'); }
};

const updateJournal = async (req, res) => {
    try {
        const data = await withTransaction((client) =>
            svc.updateDraftJournal(client, req.tenantId, req.params.id, req.body || {}));
        return res.json({ success: true, data, message: 'ড্রাফট হালনাগাদ হয়েছে।' });
    } catch (e) { return send(res, e, 'updateJournal'); }
};

const deleteJournal = async (req, res) => {
    try {
        await withTransaction(async (client) => {
            await svc.deleteDraftJournal(client, req.tenantId, req.params.id);
            await audit(client, req, 'GL_JOURNAL_DELETE_DRAFT', 'gl_journals', { id: req.params.id });
        });
        return res.json({ success: true, message: 'ড্রাফট মোছা হয়েছে।' });
    } catch (e) { return send(res, e, 'deleteJournal'); }
};

const postJournal = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const j = await svc.postJournal(client, req.tenantId, req.params.id, req.user.id);
            await audit(client, req, 'GL_JOURNAL_POST', 'gl_journals', { id: j.id, voucher_no: j.voucher_no, total: j.total });
            return j;
        });
        return res.json({ success: true, data, message: `জার্নাল পোস্ট হয়েছে (${data.voucher_no})।` });
    } catch (e) { return send(res, e, 'postJournal'); }
};

const reverseJournal = async (req, res) => {
    try {
        const body = req.body || {};
        const data = await withTransaction(async (client) => {
            const j = await svc.reverseJournal(client, req.tenantId, req.params.id,
                { entryDate: body.entry_date, reason: body.reason }, req.user.id);
            await audit(client, req, 'GL_JOURNAL_REVERSE', 'gl_journals',
                { original_id: req.params.id, reversal_id: j.id, voucher_no: j.voucher_no, reason: body.reason || null });
            return j;
        });
        return res.status(201).json({ success: true, data, message: `উল্টো জার্নাল পোস্ট হয়েছে (${data.voucher_no})।` });
    } catch (e) { return send(res, e, 'reverseJournal'); }
};

// ── General Ledger ───────────────────────────────────────────

const getLedger = async (req, res) => {
    try {
        const { from, to, page, limit } = req.query;
        const data = await svc.getLedger({ query }, req.tenantId, req.params.accountId, { from, to, page, limit });
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, 'getLedger'); }
};

// ── অটো-পোস্টিং (Phase 2) ───────────────────────────────────
//   GET  /autopost/settings            সুইচ, go-live তারিখ, পরিসংখ্যান
//   PUT  /autopost/settings            চালু/বন্ধ (শুধু admin)
//   GET  /autopost/failures            ব্যর্থ পোস্টিং (?resolved=true হলে মীমাংসিত)
//   POST /autopost/failures/:id/retry  আবার চেষ্টা
//   GET  /autopost/reconciliation      অটো-জার্নাল বনাম ক্যাশ বুক

const getAutoPostSettings = async (req, res) => {
    try {
        return res.json({ success: true, data: await glAuto.getSettings({ query }, req.tenantId) });
    } catch (e) { return send(res, e, 'getAutoPostSettings'); }
};

const updateAutoPostSettings = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const s = await glAuto.updateSettings(client, req.tenantId, req.body || {}, req.user.id);
            await audit(client, req, 'GL_AUTOPOST_SETTINGS', 'gl_settings',
                { auto_post_enabled: s.auto_post_enabled, go_live_date: s.go_live_date });
            return s;
        });
        return res.json({ success: true, data, message: data.auto_post_enabled ? 'অটো-পোস্টিং চালু হয়েছে।' : 'অটো-পোস্টিং বন্ধ আছে।' });
    } catch (e) { return send(res, e, 'updateAutoPostSettings'); }
};

const listPostingFailures = async (req, res) => {
    try {
        const data = await glAuto.listFailures({ query }, req.tenantId, { resolved: req.query.resolved === 'true' });
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, 'listPostingFailures'); }
};

const retryPostingFailure = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const r = await glAuto.retryFailure(client, req.tenantId, req.params.id, req.user.id);
            await audit(client, req, 'GL_AUTOPOST_RETRY', 'gl_posting_failures', { id: req.params.id });
            return r;
        });
        return res.json({ success: true, data, message: 'জার্নাল পোস্ট হয়েছে।' });
    } catch (e) { return send(res, e, 'retryPostingFailure'); }
};

const autoPostReconciliation = async (req, res) => {
    try {
        return res.json({ success: true, data: await glAuto.getCashReconciliation({ query }, req.tenantId) });
    } catch (e) { return send(res, e, 'autoPostReconciliation'); }
};

// ── ব্যক্তির পাওনা (Phase 3) ─────────────────────────────────

const personsList = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => persons.listPersons(client, req.tenantId, { includeInactive: req.query.all === '1' }));
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, 'personsList'); }
};

const personsGet = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => persons.getPerson(client, req.tenantId, req.params.id));
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, 'personsGet'); }
};

const personsCreate = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const p = await persons.createPerson(client, req.tenantId, req.body || {}, req.user.id, svc.todayBD());
            await audit(client, req, 'GL_PERSON_CREATE', 'gl_persons', { id: p.id, name: p.name, kind: p.kind, opening_balance: req.body && req.body.opening_balance });
            return p;
        });
        return res.status(201).json({ success: true, data, message: 'যোগ হয়েছে।' });
    } catch (e) { return send(res, e, 'personsCreate'); }
};

const personsUpdate = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const p = await persons.updatePerson(client, req.tenantId, req.params.id, req.body || {});
            await audit(client, req, 'GL_PERSON_UPDATE', 'gl_persons', { id: p.id, changes: req.body });
            return p;
        });
        return res.json({ success: true, data, message: 'হালনাগাদ হয়েছে।' });
    } catch (e) { return send(res, e, 'personsUpdate'); }
};

const personsAddEntry = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const r = await persons.addEntry(client, req.tenantId, req.params.id, req.body || {}, req.user.id, svc.todayBD());
            await audit(client, req, 'GL_PERSON_ENTRY', 'gl_person_entries',
                { id: r.entry.id, person_id: req.params.id, type: r.entry.entry_type, amount: r.entry.amount });
            return r;
        });
        return res.status(201).json({ success: true, data, message: 'এন্ট্রি হয়েছে।' });
    } catch (e) { return send(res, e, 'personsAddEntry'); }
};

const personsVoidEntry = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const r = await persons.voidEntry(client, req.tenantId, req.params.entryId, (req.body || {}).reason, req.user.id, svc.todayBD());
            await audit(client, req, 'GL_PERSON_ENTRY_VOID', 'gl_person_entries', { id: req.params.entryId, reason: (req.body || {}).reason });
            return r;
        });
        return res.json({ success: true, data, message: 'এন্ট্রি বাতিল হয়েছে।' });
    } catch (e) { return send(res, e, 'personsVoidEntry'); }
};

// ── বিক্রয় ফেরতের নিষ্পত্তি (Phase 3b) ─────────────────────

const returnsList = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => salesReturn.listReturns(client, req.tenantId, { settled: req.query.settled === '1' }));
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, 'returnsList'); }
};

const returnsSettle = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const r = await salesReturn.settleReturn(client, req.tenantId, req.params.id, req.body || {}, req.user.id, svc.todayBD());
            await audit(client, req, 'GL_RETURN_SETTLE', 'return_requests',
                { id: req.params.id, due: r.due, cash: r.cash, credit: r.credit, good_cost: r.good_cost });
            return r;
        });
        return res.json({ success: true, data, message: 'ফেরত নিষ্পত্তি হয়েছে।' });
    } catch (e) { return send(res, e, 'returnsSettle'); }
};

// ── রিপোর্ট (Phase 4a) — শুধু পড়ে ──
const reportHandler = (label, fn) => async (req, res) => {
    try {
        const data = await withTransaction((client) => fn(client, req));
        return res.json({ success: true, data });
    } catch (e) { return send(res, e, label); }
};
const reportTrialBalance = reportHandler('reportTrialBalance', (c, req) => glReports.trialBalance(c, req.tenantId, req.query.as_of));
const reportProfitLoss = reportHandler('reportProfitLoss', (c, req) => glReports.profitLoss(c, req.tenantId, req.query.from, req.query.to));
const reportBalanceSheet = reportHandler('reportBalanceSheet', (c, req) => glReports.balanceSheet(c, req.tenantId, req.query.as_of));

// ── উপ-খাতা মিলানো (Phase 4c) ──
const reconcileSubledgers = reportHandler('reconcileSubledgers', (c, req) => glReconcile.subledgerCheck(c, req.tenantId));
const reconcileInventoryAdjust = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const r = await glReconcile.postInventoryAdjustment(client, req.tenantId, req.body || {}, req.user.id);
            await audit(client, req, 'GL_INVENTORY_ADJUST', 'gl_journals', { voucher_no: r.journal.voucher_no, adjusted: r.adjusted });
            return r;
        });
        return res.status(201).json({ success: true, data, message: 'মজুত সমন্বয় জার্নাল পোস্ট হয়েছে।' });
    } catch (e) { return send(res, e, 'reconcileInventoryAdjust'); }
};

// ── Phase 4d — মাস বন্ধ ──
const periodsOverview = reportHandler('periodsOverview', (c, req) => glPeriods.overview(c, req.tenantId));
const periodAction = (name, fn, okMsg, auditAction) => async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const r = await fn(client, req);
            await audit(client, req, auditAction, 'gl_periods', r);
            return r;
        });
        return res.json({ success: true, data, message: okMsg });
    } catch (e) { return send(res, e, name); }
};
const periodClose  = periodAction('periodClose',  (c, req) => glPeriods.closePeriod(c, req.tenantId, req.params.id, req.user.id), 'মাস বন্ধ হয়েছে।', 'GL_PERIOD_CLOSE');
const periodReopen = periodAction('periodReopen', (c, req) => glPeriods.reopenPeriod(c, req.tenantId, req.params.id, req.user.id, req.body && req.body.reason), 'মাস আবার খোলা হয়েছে।', 'GL_PERIOD_REOPEN');

// ── Phase 4e — আদায় যাচাই তালিকা ──
const collectionsReview = reportHandler('collectionsReview', async (c, req) => ({
    counts: await glCollections.counts(c, req.tenantId),
    list: await glCollections.listForReview(c, req.tenantId, req.query.status || 'submitted'),
}));

// ── Phase 4f — আমাদের দেনা (সাপ্লায়ার-ভিত্তিক) ──
const payablesOverview = reportHandler('payablesOverview', async (c, req) => glPayables.payablesOverview(c, req.tenantId, {
    supplier_payable: await glReconcile.glBalance(c, req.tenantId, '2100', 'credit'),
    advance_paid: await glReconcile.glBalance(c, req.tenantId, '1400', 'debit'),
    customer_credit: await glReconcile.glBalance(c, req.tenantId, '2400', 'credit'),
}));

// ── ব্যক্তির কাছ থেকে নেওয়া ধার / আমাদের দেনা (Phase 4g) ──
const loansList = reportHandler('loansList', (c, req) => glLoans.listLenders(c, req.tenantId));
const loansCreate = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const p = await glLoans.createLender(client, req.tenantId, req.body || {}, req.user.id, svc.todayBD());
            await audit(client, req, 'GL_LOAN_PARTY_CREATE', 'gl_persons', { id: p.id, name: p.name, opening_due: (req.body || {}).opening_due });
            return p;
        });
        return res.status(201).json({ success: true, data, message: 'যোগ হয়েছে।' });
    } catch (e) { return send(res, e, 'loansCreate'); }
};
const loansAddEntry = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const r = await glLoans.addLoanEntry(client, req.tenantId, req.params.id, req.body || {}, req.user.id, svc.todayBD());
            await audit(client, req, 'GL_LOAN_ENTRY', 'gl_person_entries', { id: r.entry.id, person_id: req.params.id, type: r.entry.entry_type, amount: r.entry.amount });
            return r;
        });
        return res.status(201).json({ success: true, data, message: 'এন্ট্রি হয়েছে।' });
    } catch (e) { return send(res, e, 'loansAddEntry'); }
};
const loansVoidEntry = async (req, res) => {
    try {
        const data = await withTransaction(async (client) => {
            const r = await glLoans.voidLoanEntry(client, req.tenantId, req.params.entryId, (req.body || {}).reason, req.user.id, svc.todayBD());
            await audit(client, req, 'GL_LOAN_ENTRY_VOID', 'gl_person_entries', { id: req.params.entryId, reason: (req.body || {}).reason });
            return r;
        });
        return res.json({ success: true, data, message: 'এন্ট্রি বাতিল হয়েছে।' });
    } catch (e) { return send(res, e, 'loansVoidEntry'); }
};

module.exports = {
    loansList, loansCreate, loansAddEntry, loansVoidEntry,
    listAccounts, accountBalances, createAccount, updateAccount, deleteAccount,
    listPeriods, generatePeriods,
    listJournals, getJournal, createJournal, updateJournal, deleteJournal, postJournal, reverseJournal,
    getLedger,
    getAutoPostSettings, updateAutoPostSettings, listPostingFailures, retryPostingFailure, autoPostReconciliation,
    personsList, personsGet, personsCreate, personsUpdate, personsAddEntry, personsVoidEntry,
    returnsList, returnsSettle,
    reportTrialBalance, reportProfitLoss, reportBalanceSheet,
    reconcileSubledgers, reconcileInventoryAdjust,
    periodsOverview, periodClose, periodReopen,
    collectionsReview, payablesOverview,
};
