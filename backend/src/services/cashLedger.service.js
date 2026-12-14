// ক্যাশ লেজারে লেখা ও পড়ার একমাত্র জায়গা।
// নতুন কোনো নগদ লেনদেন যেখানেই হোক, postCash() দিয়ে লিখতে হবে — কোনো কন্ট্রোলার
// নিজে cash_ledger-এ INSERT করবে না। মূল লেনদেনের transaction-এর client-ই পাস করতে হবে,
// যাতে মূল রেকর্ড আর লেজার এন্ট্রি একসাথে সফল হয় বা একসাথে ফেরত যায়।
//
// ভুল হলে সারি বদলানো/মোছা হয় না (DB trigger আটকায়):
//   reverseCash()  → উল্টো এন্ট্রি
//   postCash()     → উল্টানোর পর একই উৎসের নতুন সঠিক এন্ট্রি (revision + 1)
const { query } = require('../config/db');
const logger = require('../config/logger');
const glAutoPost = require('./glAutoPost.service');   // ✅ Accounting Phase 2 — অটো-পোস্টিং

const DIRECTIONS = ['in', 'out'];
// প্রতিটা অ্যাকাউন্টের ব্যালেন্স আলাদা। (SR-এর হাতের নগদের জন্য 'sr_holding' ধাপ ৬-এর পরে যোগ হবে।)
// sr_holding = SR-এর (worker) হাতে থাকা নগদ — সেটেলমেন্ট অনুমোদনের আগ পর্যন্ত কোম্পানির নগদে ধরা হয় না
const ACCOUNTS = ['cash', 'bkash', 'nagad', 'rocket', 'bank', 'sr_holding'];
const CATEGORIES = [
    'cash_sale', 'collection', 'credit_payment', 'shortage_payment',
    'expense', 'supplier_payment', 'salary', 'salary_advance',
    'opening', 'adjustment', 'sr_settlement',
    'person_lend', 'person_repay',   // ✅ Accounting Phase 3 — ব্যক্তির পাওনা
    'sales_refund',   // ✅ Accounting Phase 3b — বিক্রয় ফেরতের নগদ
    'person_borrow', 'person_payback',   // ✅ Accounting Phase 4g — ব্যক্তির কাছ থেকে নেওয়া ধার ও ফেরত
];

// SR-এর হাতে আসা নগদ যে ক্যাটাগরিগুলো থেকে হয়
const SR_HOLDABLE = ['cash_sale', 'collection', 'credit_payment'];
// কাজটা SR (worker) করলে তার id, নইলে null — ম্যানেজার/অ্যাডমিন/অ্যাকাউন্ট্যান্টের নেওয়া নগদ সরাসরি কোম্পানির নগদ
const srWorkerOf = (user) => (user && user.role === 'worker' && user.id ? user.id : null);

// পেমেন্ট পদ্ধতি → অ্যাকাউন্ট (SQL ফাংশন cash_ledger_account_of()-এর সাথে হুবহু এক)।
// cheque → ব্যাংক, other → নগদ (মালিকের সিদ্ধান্ত)। এর বাইরের অচেনা পদ্ধতি (যেমন card) null —
// যে কোড null পায় তাকে লেনদেন আটকাতে হবে, আন্দাজে ধরা যাবে না।
const ACCOUNT_BY_METHOD = {
    cash: 'cash', bkash: 'bkash', nagad: 'nagad', rocket: 'rocket',
    bank: 'bank', bank_transfer: 'bank', cheque: 'bank', other: 'cash',
};
const accountOf = (method) => ACCOUNT_BY_METHOD[String(method ?? '').trim().toLowerCase()] || null;

const todayBD = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
const round2  = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const isYmd   = (s) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const fail = (message, code) => Object.assign(new Error(message), { code });

// একই উৎসের সর্বশেষ মূল (উল্টো নয়) এন্ট্রি এবং সেটা উল্টানো কিনা
const LATEST_SQL = `
    SELECT o.id, o.revision, o.direction, o.amount, o.category, o.account, o.worker_id,
           EXISTS (SELECT 1 FROM cash_ledger r WHERE r.reverses_id = o.id) AS reversed
      FROM cash_ledger o
     WHERE o.tenant_id = $1 AND o.source_table = $2 AND o.source_id = $3
       AND o.reverses_id IS NULL
     ORDER BY o.revision DESC
     LIMIT 1`;

const INSERT_SQL = `
    INSERT INTO cash_ledger
        (tenant_id, entry_date, account, direction, amount, category,
         source_table, source_id, revision, reverses_id, note, created_by, worker_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    RETURNING *`;

/**
 * নতুন নগদ এন্ট্রি লেখে।
 * - একই উৎস (sourceTable + sourceId) আগে একই দিক ও অঙ্কে লেখা থাকলে নতুন সারি না লিখে
 *   আগেরটাই ফেরত দেয় (duplicate: true) — তাই retry করলে দুইবার গোনা হয় না।
 * - একই উৎস আগে ভিন্ন অঙ্কে লেখা থাকলে এবং উল্টানো না হলে ভুল (CASH_LEDGER_CONFLICT):
 *   আগে reverseCash() করে তারপর postCash() করতে হবে।
 * - amount ০ বা তার কম হলে কিছু লেখে না, null ফেরত দেয়।
 *
 * @param {object} client - withTransaction()-এর client (বা { query })
 * @returns {{ entry: object, duplicate: boolean } | null}
 */
const postCash = async (client, {
    tenantId, entryDate, direction, amount, category,
    sourceTable = null, sourceId = null, account = 'cash',
    note = null, createdBy = null, workerId = null,
}) => {
    if (!tenantId) throw fail('tenantId দরকার', 'CASH_LEDGER_INVALID');
    if (!DIRECTIONS.includes(direction)) throw fail('direction শুধু in বা out', 'CASH_LEDGER_INVALID');
    if (!CATEGORIES.includes(category)) throw fail(`অজানা category: ${category}`, 'CASH_LEDGER_INVALID');
    if (!ACCOUNTS.includes(account)) throw fail(`অজানা account: ${account}`, 'CASH_LEDGER_INVALID');
    const date = entryDate || todayBD();
    if (!isYmd(date)) throw fail('সঠিক তারিখ দিন (YYYY-MM-DD)', 'CASH_LEDGER_INVALID');
    if ((sourceTable === null) !== (sourceId === null || sourceId === undefined)) {
        throw fail('sourceTable ও sourceId একসাথে দিতে হবে', 'CASH_LEDGER_INVALID');
    }
    const amt = round2(amount);
    if (amt <= 0) return null;

    let revision = 1;
    if (sourceTable) {
        const latest = (await client.query(LATEST_SQL, [tenantId, sourceTable, String(sourceId)])).rows[0];
        if (latest) {
            if (!latest.reversed) {
                if (latest.direction === direction && round2(latest.amount) === amt) {
                    return { entry: latest, duplicate: true };
                }
                throw fail(
                    `এই উৎস (${sourceTable}/${sourceId}) আগেই লেজারে আছে — আগে reverseCash() করুন`,
                    'CASH_LEDGER_CONFLICT'
                );
            }
            revision = latest.revision + 1;
        }
    }

    const inserted = await client.query(INSERT_SQL, [
        tenantId, date, account, direction, amt, category,
        sourceTable, sourceId === null || sourceId === undefined ? null : String(sourceId),
        revision, null, note, createdBy, workerId,
    ]);
    // ✅ Accounting Phase 2 — GL-HOOK:postCash — একই transaction-এ জেনারেল লেজারে প্রতিফলন
    // (সুইচ বন্ধ বা ব্যর্থ হলেও মূল লেনদেন অক্ষত থাকে; ব্যর্থতা gl_posting_failures-এ জমে)
    await glAutoPost.mirrorCashEntry(client, inserted.rows[0], { userId: createdBy });
    return { entry: inserted.rows[0], duplicate: false };
};

/**
 * উৎসের সর্বশেষ এন্ট্রি উল্টায় (উল্টো দিকে একই অঙ্ক)। উল্টো এন্ট্রির তারিখ ডিফল্টে আজ —
 * যাতে বন্ধ হয়ে যাওয়া পুরনো দিনের হিসাব না বদলায়।
 * লেজারে এন্ট্রি না থাকলে বা আগেই উল্টানো থাকলে null ফেরত দেয় (বারবার ডাকলেও নিরাপদ)।
 */
const reverseCash = async (client, {
    tenantId, sourceTable, sourceId, reason = null, createdBy = null, entryDate = null,
    // SR-এর আদায় বাতিলের সময় টাকা কোথায় আছে তার ওপর উল্টো এন্ট্রির অ্যাকাউন্ট নির্ভর করে:
    //   settlementPending=true  → সেটেলমেন্ট এখনো অনুমোদন হয়নি, টাকা SR-এর হাতের অ্যাকাউন্টে → সেখান থেকে উল্টানো
    //   settlementPending=false → অনুমোদনে টাকা কোম্পানির নগদে ঢুকে গেছে → নগদ থেকে উল্টানো
    srSettlement = null,   // { workerId, settlementPending }
}) => {
    if (!tenantId || !sourceTable || sourceId === null || sourceId === undefined) {
        throw fail('tenantId, sourceTable, sourceId দরকার', 'CASH_LEDGER_INVALID');
    }
    const date = entryDate || todayBD();
    if (!isYmd(date)) throw fail('সঠিক তারিখ দিন (YYYY-MM-DD)', 'CASH_LEDGER_INVALID');

    const latest = (await client.query(LATEST_SQL, [tenantId, sourceTable, String(sourceId)])).rows[0];
    if (!latest || latest.reversed) return null;

    let revAccount = latest.account;
    let revWorker  = latest.worker_id || null;
    if (srSettlement && ['cash', 'sr_holding'].includes(latest.account) && SR_HOLDABLE.includes(latest.category)) {
        if (!srSettlement.settlementPending) {
            revAccount = 'cash';
        } else if (latest.account === 'sr_holding') {
            revAccount = 'sr_holding';
        } else {
            // মাইগ্রেশনের আগের নগদ-অ্যাকাউন্টে লেখা SR-আদায়: আসল SR হলে তার হাতের অ্যাকাউন্টে
            const isSr = await client.query("SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2 AND role = 'worker'", [srSettlement.workerId, tenantId]);
            if (isSr.rows.length) { revAccount = 'sr_holding'; revWorker = srSettlement.workerId; }
        }
    }

    const inserted = await client.query(INSERT_SQL, [
        tenantId, date, revAccount, latest.direction === 'in' ? 'out' : 'in',
        round2(latest.amount), latest.category,
        sourceTable, String(sourceId), latest.revision, latest.id,
        reason ? `উল্টো এন্ট্রি: ${reason}` : 'উল্টো এন্ট্রি', createdBy, revWorker,
    ]);
    // ✅ Accounting Phase 2 — GL-HOOK:reverseCash
    await glAutoPost.mirrorCashEntry(client, inserted.rows[0], { userId: createdBy });
    return inserted.rows[0];
};

/**
 * ব্যালেন্স = Σ in − Σ out।
 * @param {object} opts
 * @param {string} [opts.upTo]  - এই তারিখ পর্যন্ত (সহ)
 * @param {string} [opts.from]  - এই তারিখ থেকে (সহ)
 */
const getBalance = async (tenantId, { account = 'cash', from = null, upTo = null } = {}, runner = { query }) => {
    if (!tenantId) throw fail('tenantId দরকার', 'CASH_LEDGER_INVALID');
    if (from && !isYmd(from)) throw fail('from তারিখ সঠিক নয়', 'CASH_LEDGER_INVALID');
    if (upTo && !isYmd(upTo)) throw fail('upTo তারিখ সঠিক নয়', 'CASH_LEDGER_INVALID');

    const r = await runner.query(
        `SELECT COALESCE(SUM(amount) FILTER (WHERE direction = 'in'),  0) AS total_in,
                COALESCE(SUM(amount) FILTER (WHERE direction = 'out'), 0) AS total_out
           FROM cash_ledger
          WHERE tenant_id = $1 AND account = $2
            AND ($3::date IS NULL OR entry_date >= $3::date)
            AND ($4::date IS NULL OR entry_date <= $4::date)`,
        [tenantId, account, from, upTo]
    );
    const totalIn  = round2(r.rows[0]?.total_in);
    const totalOut = round2(r.rows[0]?.total_out);
    return { balance: round2(totalIn - totalOut), total_in: totalIn, total_out: totalOut };
};

/** সব অ্যাকাউন্টের ব্যালেন্স একসাথে (লেনদেন না থাকলেও প্রতিটা অ্যাকাউন্ট ০ দিয়ে আসে) */
const getBalancesByAccount = async (tenantId, { from = null, upTo = null } = {}, runner = { query }) => {
    if (!tenantId) throw fail('tenantId দরকার', 'CASH_LEDGER_INVALID');
    if (from && !isYmd(from)) throw fail('from তারিখ সঠিক নয়', 'CASH_LEDGER_INVALID');
    if (upTo && !isYmd(upTo)) throw fail('upTo তারিখ সঠিক নয়', 'CASH_LEDGER_INVALID');
    const r = await runner.query(
        `SELECT account,
                COALESCE(SUM(amount) FILTER (WHERE direction = 'in'),  0) AS total_in,
                COALESCE(SUM(amount) FILTER (WHERE direction = 'out'), 0) AS total_out
           FROM cash_ledger
          WHERE tenant_id = $1
            AND ($2::date IS NULL OR entry_date >= $2::date)
            AND ($3::date IS NULL OR entry_date <= $3::date)
          GROUP BY account`,
        [tenantId, from, upTo]
    );
    const byAcc = Object.fromEntries(r.rows.map(x => [x.account, x]));
    const out = {};
    for (const a of ACCOUNTS) {
        const totalIn  = round2(byAcc[a]?.total_in);
        const totalOut = round2(byAcc[a]?.total_out);
        out[a] = { balance: round2(totalIn - totalOut), total_in: totalIn, total_out: totalOut };
    }
    return out;
};

/** ক্যাটাগরি অনুযায়ী ঢোকা/বেরোনোর যোগফল (উল্টো এন্ট্রি নিজ নিজ দিকে ধরা হয়, তাই নেট ঠিক থাকে) */
const getBalanceByCategory = async (tenantId, { account = 'cash', from = null, upTo = null } = {}, runner = { query }) => {
    if (!tenantId) throw fail('tenantId দরকার', 'CASH_LEDGER_INVALID');
    const r = await runner.query(
        `SELECT category,
                COALESCE(SUM(amount) FILTER (WHERE direction = 'in'),  0) AS total_in,
                COALESCE(SUM(amount) FILTER (WHERE direction = 'out'), 0) AS total_out
           FROM cash_ledger
          WHERE tenant_id = $1 AND account = $2
            AND ($3::date IS NULL OR entry_date >= $3::date)
            AND ($4::date IS NULL OR entry_date <= $4::date)
          GROUP BY category`,
        [tenantId, account, from, upTo]
    );
    return r.rows.map(row => ({
        category: row.category,
        total_in: round2(row.total_in),
        total_out: round2(row.total_out),
        net: round2(round2(row.total_in) - round2(row.total_out)),
    }));
};

// ── পদ্ধতি অনুযায়ী অ্যাকাউন্ট ঠিক করে লেখে ─────────────────────────────
// হিসাব শুরুর তারিখ (CASH_BALANCE_START) — এর আগের তারিখের লেনদেন লেজারে ওঠে না
// (শুরুর ব্যালেন্স ০ ধরা, তাই আগের মাসের পিছনের তারিখের এন্ট্রি ব্যালেন্স নষ্ট করত)।
const ledgerStart = () => process.env.CASH_BALANCE_START || '2026-12-01';
const pad2 = (n) => String(n).padStart(2, '0');
// টাইমস্ট্যাম্প (created_at) → ঢাকার তারিখ। ব্যাকফিলের (created_at AT TIME ZONE 'Asia/Dhaka')::date-এর সমান
const dhakaYmd = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }) : null);
const toYmd = (v) => {
    if (!v) return null;
    if (v instanceof Date) return `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`;
    return String(v).slice(0, 10);
};

/**
 * postCash-এর মতোই, কিন্তু account-এর বদলে payment method নেয়।
 * - method ফাঁকা হলে নগদ ধরে (যেমন পুরনো খরচ)
 * - অচেনা method (cheque/other/card) হলে লেখে না, লগে সতর্কতা দেয়, null ফেরত দেয়
 * - entryDate হিসাব শুরুর আগের হলে লেখে না
 */
const postCashByMethod = async (client, { method, entryDate, srWorkerId = null, ...rest }) => {
    // গ্রাহকের কাছ থেকে পাওয়া চেক ব্যাংকে জমা/ক্লিয়ার না হওয়া পর্যন্ত টাকা নয় — লেজারে ওঠে না।
    // (আমরা চেক দিলে সেটা ব্যাংক থেকে বেরোনো ধরা হয়, তাই শুধু 'in' দিকে এই নিয়ম।)
    if (rest.direction === 'in' && String(method ?? '').trim().toLowerCase() === 'cheque') return null;
    const account = accountOf(method || 'cash');
    if (!account) {
        logger.warn(`⚠️ ক্যাশ লেজারে ওঠেনি (${rest.sourceTable}/${rest.sourceId}) — অচেনা পদ্ধতি: ${method}`);
        return null;
    }
    const date = toYmd(entryDate) || todayBD();
    if (date < ledgerStart()) return null;
    // SR নিজে নগদ নিলে সেটা সেটেলমেন্ট না হওয়া পর্যন্ত তার হাতেই (কোম্পানির নগদে নয়)
    if (account === 'cash' && srWorkerId && rest.direction === 'in' && SR_HOLDABLE.includes(rest.category)) {
        return postCash(client, { ...rest, entryDate: date, account: 'sr_holding', workerId: srWorkerId });
    }
    return postCash(client, { ...rest, entryDate: date, account });
};

module.exports = { postCash, reverseCash, getBalance, getBalancesByAccount, getBalanceByCategory, CATEGORIES, DIRECTIONS, ACCOUNTS, accountOf, todayBD, postCashByMethod, toYmd, dhakaYmd, ledgerStart, srWorkerOf, SR_HOLDABLE };
