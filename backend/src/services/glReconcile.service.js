// ============================================================
// Accounting Phase 4c — উপ-খাতা মিলানো (Control-account vs অ্যাপের নিজস্ব হিসাব)
//   লেজারের মোট ব্যালেন্স যদি অ্যাপের আসল তালিকার সাথে না মেলে, কোথায় কত ফারাক — সেটা দেখায়।
//   মজুত (1300)-এর ফারাক accountant এক ক্লিকে "সমন্বয় জার্নাল"-এ মেটাতে পারে।
//   (ম্যানুয়াল স্টক যোগ/সমন্বয়, দাম বদল ইত্যাদি লেজারের বাইরে ঘটে — তাই নিয়মিত মিলানো জরুরি)
// ============================================================
const accounting = require('./accounting.service');

const fail = (message, code = 'RECONCILE_ERROR', status = 400) => Object.assign(new Error(message), { code, status });
const payables = require('./glPayables.service');
const round2 = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const TOL = 0.5;   // ৫০ পয়সার নিচে ফারাক মিল ধরা হয়

const glBalance = async (client, tenantId, code, normal = 'debit') => {
    const r = await client.query(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net
           FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id JOIN gl_accounts a ON a.id = l.account_id
          WHERE a.tenant_id = $1 AND a.code = $2 AND j.status = 'posted'`, [tenantId, code]);
    const net = round2(r.rows[0].net);
    return normal === 'debit' ? net : round2(-net);
};

const scalar = async (client, sql, params) => round2((await client.query(sql, params)).rows[0].v);
const safe = async (fn) => { try { return await fn(); } catch (e) { return null; } };

const subledgerCheck = async (client, tenantId) => {
    await accounting.ensureChartOfAccounts(client, tenantId);
    const defs = [
        { code: '1200', name: 'কাস্টমারের কাছে পাওনা', normal: 'debit', source: 'কাস্টমারদের মোট বাকি (customers.current_credit)',
          app: () => scalar(client, `SELECT COALESCE(SUM(current_credit),0) AS v FROM customers WHERE tenant_id = $1`, [tenantId]) },
        { code: '2400', name: 'কাস্টমারের অগ্রিম/ক্রেডিট', normal: 'credit', source: 'কাস্টমারদের ক্রেডিট ব্যালেন্স (customers.credit_balance)',
          app: () => scalar(client, `SELECT COALESCE(SUM(credit_balance),0) AS v FROM customers WHERE tenant_id = $1`, [tenantId]) },
        { code: '1300', name: 'মজুত পণ্য', normal: 'debit', source: 'গুদাম + SR-এর হাতের পণ্য × কেনা দাম', fixable: true,
          app: () => scalar(client,
            `SELECT COALESCE((SELECT SUM(stock * cost_price) FROM products WHERE tenant_id = $1), 0)
                  + COALESCE((SELECT SUM(b.q * COALESCE(p.cost_price, 0))
                                FROM (SELECT worker_id, product_id::text AS pid, SUM(direction * qty) AS q
                                        FROM sr_stock_ledger WHERE tenant_id = $1
                                       GROUP BY worker_id, product_id::text HAVING SUM(direction * qty) > 0) b
                                JOIN products p ON p.id::text = b.pid AND p.tenant_id = $1), 0) AS v`, [tenantId]) },
        { code: '2100', name: 'সাপ্লায়ারের পাওনা', normal: 'credit', source: 'সাপ্লায়ার-ভিত্তিক হিসাবের মোট ("দেনা" ট্যাব) — PO-তে থেকে যাওয়া ছোট বাকি লেজারে মওকুফ ধরা থাকতে পারে', info: true,
          app: async () => round2((await payables.bySupplier(client, tenantId)).totals.net) },
        { code: '1400', name: 'অগ্রিম দেওয়া (সাপ্লায়ারকে)', normal: 'debit', source: 'মাল আসার আগে সাপ্লায়ারকে দেওয়া টাকা — শুধু আনুমানিক (অন্য অগ্রিম খরচও এখানে থাকতে পারে)', info: true,
          app: async () => round2((await payables.bySupplier(client, tenantId)).totals.advance) },
        { code: '1440', name: 'ব্যক্তি/SR-এর কাছে পাওনা', normal: 'debit', source: '"ব্যক্তির পাওনা" তালিকার মোট',
          app: () => scalar(client,
            `SELECT COALESCE(SUM(CASE WHEN e.voided_at IS NOT NULL THEN 0 WHEN e.entry_type IN ('opening','lend') THEN e.amount
                                     WHEN e.entry_type = 'repay' THEN -e.amount END),0) AS v
               FROM gl_person_entries e WHERE e.tenant_id = $1`, [tenantId]) },
        { code: '2510', name: 'ব্যক্তির কাছ থেকে নেওয়া ধার', normal: 'credit', source: '"ধার (আমাদের দেনা)" তালিকার মোট',
          app: () => scalar(client,
            `SELECT COALESCE(SUM(CASE WHEN e.voided_at IS NOT NULL THEN 0 WHEN e.entry_type IN ('opening_due','borrow') THEN e.amount
                                     WHEN e.entry_type = 'payback' THEN -e.amount END),0) AS v
               FROM gl_person_entries e WHERE e.tenant_id = $1`, [tenantId]) },
        { code: '1110', name: 'হাতে নগদ', normal: 'debit', source: 'ক্যাশ বুক (cash)',
          app: () => scalar(client, `SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END),0) AS v FROM cash_ledger WHERE tenant_id=$1 AND account='cash'`, [tenantId]) },
        { code: '1140', name: 'SR-এর হাতে নগদ', normal: 'debit', source: 'ক্যাশ বুক (sr_holding)',
          app: () => scalar(client, `SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END),0) AS v FROM cash_ledger WHERE tenant_id=$1 AND account='sr_holding'`, [tenantId]) },
    ];
    const rows = [];
    for (const d of defs) {
        const gl = await glBalance(client, tenantId, d.code, d.normal);
        const app = await safe(d.app);
        const diff = app === null ? null : round2(gl - app);
        rows.push({ code: d.code, name: d.name, source: d.source, fixable: !!d.fixable, info: !!d.info,
                    gl_balance: gl, app_balance: app, difference: diff, ok: diff !== null && Math.abs(diff) < TOL });
    }
    return { rows, all_ok: rows.filter(r => !r.info).every(r => r.ok) };
};

/**
 * মজুত সমন্বয়: লেজারের 1300-কে অ্যাপের আসল মজুত-মূল্যে নিয়ে আসে।
 *   লেজার < আসল:  Dr 1300 / Cr 6910 (মজুত সমন্বয় — স্টক বেশি পাওয়া গেছে)
 *   লেজার > আসল:  Dr 6910 / Cr 1300 (ক্ষতি/ঘাটতি)
 * expectedDiff পাঠালে (পেজে যা দেখেছিল) ইতিমধ্যে বদলে গেলে আটকায় — ভুল অঙ্কে পোস্ট ঠেকাতে।
 */
const postInventoryAdjustment = async (client, tenantId, { date, note, expectedDiff } = {}, userId) => {
    const chk = (await subledgerCheck(client, tenantId)).rows.find(r => r.code === '1300');
    const diff = chk.difference;           // gl − app
    if (Math.abs(diff) < 0.005) throw fail('মজুত ইতিমধ্যে মিলে আছে — সমন্বয়ের দরকার নেই।', 'NOTHING_TO_ADJUST', 409);
    if (expectedDiff !== undefined && expectedDiff !== null && Math.abs(round2(expectedDiff) - diff) > 0.005) {
        throw fail(`ফারাক বদলে গেছে (এখন ${diff}) — পেজ রিফ্রেশ করে আবার দেখুন।`, 'STALE_DIFFERENCE', 409);
    }
    const acc = (await client.query(`SELECT code, id FROM gl_accounts WHERE tenant_id = $1 AND code IN ('1300','6910')`, [tenantId])).rows;
    const id = (c) => (acc.find(a => a.code === c) || {}).id;
    if (!id('1300') || !id('6910')) throw fail('মজুত (1300) বা 6910 অ্যাকাউন্ট পাওয়া যায়নি।', 'ACCOUNT_MISSING');
    const amt = Math.abs(diff);
    const lines = diff > 0
        ? [{ account_id: id('6910'), debit: amt, credit: 0, description: 'মজুত ঘাটতি/সমন্বয়' }, { account_id: id('1300'), debit: 0, credit: amt, description: 'মজুত সমন্বয়' }]
        : [{ account_id: id('1300'), debit: amt, credit: 0, description: 'মজুত সমন্বয়' }, { account_id: id('6910'), debit: 0, credit: amt, description: 'মজুত বেশি পাওয়া গেছে' }];
    const j = await accounting.createJournal(client, tenantId, {
        voucher_type: 'adjustment', entry_date: date || accounting.todayBD(), post: true,
        description: `মজুত সমন্বয় (লেজার ${chk.gl_balance} → অ্যাপের মজুত ${chk.app_balance})${note ? ' — ' + String(note).slice(0, 300) : ''}`,
        lines,
    }, userId);
    return { journal: j, adjusted: round2(-diff) };
};

module.exports = { subledgerCheck, postInventoryAdjustment, glBalance };
