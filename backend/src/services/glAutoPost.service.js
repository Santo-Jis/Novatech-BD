// ============================================================
// Accounting Phase 2 — অটো-পোস্টিং: বিক্রয়, কালেকশন, খরচ → জেনারেল লেজার
//
// মূল নীতি: হিসাবের জার্নাল কখনোই মূল লেনদেন (বিক্রয়/আদায়/খরচ) আটকাতে পারবে না।
//   • প্রতিটি পোস্টিং আলাদা SAVEPOINT-এ চলে। ব্যর্থ হলে শুধু জার্নালটুকু ফেরত যায়,
//     মূল লেনদেন অক্ষত থাকে, আর ব্যর্থতা gl_posting_failures-এ জমা হয় (accountant দেখে retry করবেন)।
//   • tenant-এর সুইচ (gl_settings.auto_post_enabled) বন্ধ থাকলে কিছুই হয় না — শুরুতে সব বন্ধ।
//   • go-live তারিখের আগের লেনদেন জার্নালে যায় না (সেগুলো Opening Balance জার্নালে ধরা হয়)।
//
// দুটি হুক:
//   1) cash_ledger-এর প্রতিটি সারি (postCash/reverseCash — একমাত্র প্রবেশপথ) → mirrorCashEntry()
//      নগদ/ব্যাংক/বিকাশ ইত্যাদির দিকটা। উল্টো সারিও সাধারণ সারির মতোই নিজস্ব জার্নাল পায়
//      (SR-সেটেলমেন্টে উল্টো সারির অ্যাকাউন্ট আলাদা হতে পারে, তাই জার্নাল-reversal নয়)।
//   2) বিক্রয় (sales_transactions) → postSale()
//      আয়, ছাড়, VAT, গ্রাহকের অগ্রিম, রিপ্লেসমেন্ট, পণ্যের খরচ (COGS)। বাকি (AR) = বিক্রয় − পাওয়া নগদ,
//      কারণ নগদটা আলাদাভাবে cash_ledger হুক দিয়ে Dr নগদ / Cr AR হয়।
// ============================================================
const accounting = require('./accounting.service');

let logger;
try { logger = require('../config/logger'); } catch (e) { logger = console; }

const round2 = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const fail = (message, code = 'AUTOPOST_ERROR', status = 400) =>
    Object.assign(new Error(message), { code, status });
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const pad2 = (n) => String(n).padStart(2, '0');
// DATE কলাম pg-তে JS Date (স্থানীয় মধ্যরাত) হয়ে আসতে পারে — cashLedger.service-এর toYmd-এর মতোই
const toYmd = (v) => {
    if (!v) return null;
    if (v instanceof Date) return `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`;
    return String(v).slice(0, 10);
};
const asArray = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch (e) { return []; } }
    return [];
};

// ── ম্যাপিং ──────────────────────────────────────────────────

// cash_ledger.category → বিপরীত দিকের GL অ্যাকাউন্ট কোড। null = জার্নালে যায় না।
//   opening/adjustment: হাতে-লেখা (ম্যানুয়াল) এন্ট্রি; accountant নিজে জার্নাল ভাউচার দেন।
//   supplier_payment → 2100 (ক্রয় এখনো অটো-পোস্ট হয় না, তাই সাপ্লায়ারের হিসাবে ডেবিট জমে = অগ্রিম)
//   salary → 6100 (পরিশোধের ভিত্তিতে খরচ), salary_advance → 1410 (কর্মচারী অগ্রিম)
//   shortage_payment / sr_settlement → 6920 (নগদ ঘাটতি): সেটেলমেন্টে SR-এর হাতের নগদ খালাস ও জমার ফারাক
//   ঘাটতি হিসেবে ডেবিট থাকে; পরে SR ঘাটতি শোধ করলে ক্রেডিটে মিলে যায়।
const COUNTER_BY_CATEGORY = {
    cash_sale: '1200', collection: '1200', credit_payment: '1200',
    shortage_payment: '6920', sr_settlement: '6920',
    supplier_payment: '2100', salary: '6100', salary_advance: '1410',
    expense: 'EXPENSE',           // খরচের ধরন দেখে ঠিক হয়
    person_lend: '1440', person_repay: '1440',   // ব্যক্তির পাওনা (Phase 3)
    person_borrow: '2510', person_payback: '2510',   // ব্যক্তির কাছ থেকে নেওয়া ধার (Phase 4g)
    sales_refund: '1200',                        // ফেরতের নগদ: Dr AR / Cr নগদ (বিক্রয় ফেরতের জার্নাল AR আগেই কমিয়েছে)
    opening: null, adjustment: null,
};

// খরচের নাম/ধরন → অ্যাকাউন্ট (ক্রম গুরুত্বপূর্ণ)। না মিললে 6900 (অন্যান্য ব্যয়); accountant পরে জার্নালে সমন্বয় করতে পারেন।
const EXPENSE_RULES = [
    [/ভাড়া|rent/i, '6200'],
    [/বিদ্যুৎ|পানি|গ্যাস|electric|water|gas|utilit/i, '6210'],
    [/ইন্টারনেট|ফোন|রিচার্জ|recharge|internet|phone|mobile/i, '6220'],
    [/গাড়ি|জ্বালানি|যাতায়াত|ভ্রমণ|পরিবহন|fuel|vehicle|transport|travel/i, '6300'],
    [/মার্কেটিং|বিজ্ঞাপন|আপ্যায়ন|marketing|advert|promotion/i, '6400'],
    [/মেরামত|রক্ষণাবেক্ষণ|repair|maint/i, '6500'],
    [/অফিস সামগ্রী|স্টেশনারি|stationery|supplies/i, '6600'],
    [/আইনি|ট্যাক্স|লাইসেন্স|legal|tax|licen/i, '6700'],
    [/বেতন|salary|wage/i, '6100'],
    [/কমিশন|commission/i, '6110'],
];
const expenseAccountCode = (label) => {
    const s = String(label || '');
    for (const [re, code] of EXPENSE_RULES) if (re.test(s)) return code;
    return '6900';
};

// ── বিক্রয়ের জার্নাল-লাইন বানানো (বিশুদ্ধ ফাংশন — DB লাগে না) ──────────────
//
// sales_transactions-এর হিসাব: total = Σ(পণ্যের চূড়ান্ত দাম × পরিমাণ) — VAT/Tax সহ;
// discount_amount = প্রমোশন ছাড় + গ্রাহকের অগ্রিম ব্যবহার; net = total − discount − replacement (০-র নিচে নামে না,
// বাড়তি অংশ credit_balance_added = গ্রাহকের নতুন অগ্রিম)।
//
//   Dr 1200 AR                      net
//   Dr 4110 বিক্রয় ছাড়              discount − credit_balance_used
//   Dr 2400 গ্রাহকের অগ্রিম          credit_balance_used            (আগের অগ্রিম খরচ হলো)
//   Dr 4120 বিক্রয় ফেরত             রিপ্লেসমেন্ট (VAT বাদে)
//   Dr 2200 আউটপুট VAT              রিপ্লেসমেন্টের VAT/Tax
//     Cr 4100 বিক্রয় আয়             total − VAT/Tax
//     Cr 2200 আউটপুট VAT            বিক্রয়ের VAT/Tax
//     Cr 2400 গ্রাহকের অগ্রিম        credit_balance_added
//   Dr 5100 COGS / Cr 1300 মজুত     Σ পরিমাণ × unit_cost   (রিপ্লেসমেন্টের ফেরত পণ্য উল্টো দিকে)
//
// ডেবিট = net + discount + replacement; ক্রেডিট = total + credit_balance_added — সূত্র অনুযায়ী সমান।
// আমরা তবু ≤ ০.০৫ গোলমাল ঠিক করি, তার বেশি ফারাক হলে জার্নাল বানাই না (ভুল হিসাব ঢোকানোর চেয়ে ব্যর্থতা ভালো)।
const buildSaleLines = (sale, replacementCostById = {}) => {
    const items = asArray(sale.items);
    const repl  = asArray(sale.replacement_items);

    const total  = round2(sale.total_amount);
    const disc   = round2(sale.discount_amount);
    const net    = round2(sale.net_amount);
    const replV  = round2(sale.replacement_value);
    const cbUsed = round2(sale.credit_balance_used);
    const cbAdd  = round2(sale.credit_balance_added);

    const vatTaxOf = (arr) => round2(arr.reduce((s, i) =>
        s + (parseFloat(i.qty) || 0) * ((parseFloat(i.vat_amount) || 0) + (parseFloat(i.tax_amount) || 0)), 0));
    const saleVat = vatTaxOf(items);
    const replVat = vatTaxOf(repl);

    const cogs = round2(items.reduce((s, i) => s + (parseFloat(i.qty) || 0) * (parseFloat(i.unit_cost) || 0), 0));
    const replCost = round2(repl.reduce((s, i) =>
        s + (parseFloat(i.qty) || 0) * (parseFloat(replacementCostById[i.product_id]) || 0), 0));

    // অ্যাকাউন্ট কোড → নেট (ডেবিট ধনাত্মক)
    const net_ = {};
    const add = (code, dr, cr) => { net_[code] = round2((net_[code] || 0) + round2(dr) - round2(cr)); };

    add('1200', net, 0);
    add('4110', Math.max(0, round2(disc - cbUsed)), 0);
    add('2400', cbUsed, cbAdd);
    add('4120', Math.max(0, round2(replV - replVat)), 0);
    add('2200', replVat, saleVat);
    add('4100', 0, round2(total - saleVat));
    add('5100', Math.max(0, round2(cogs - replCost)), Math.max(0, round2(replCost - cogs)));
    add('1300', Math.max(0, round2(replCost - cogs)), Math.max(0, round2(cogs - replCost)));

    let debit = 0; let credit = 0;
    for (const v of Object.values(net_)) { if (v > 0) debit += v; else credit += -v; }
    debit = round2(debit); credit = round2(credit);
    const diff = round2(debit - credit);
    if (Math.abs(diff) > 0.05) {
        throw fail(`বিক্রয়ের জার্নাল সমতুল হচ্ছে না (Debit ${debit} ≠ Credit ${credit}) — অস্বাভাবিক বিক্রয়, হাতে দেখুন।`, 'SALE_UNBALANCED', 422);
    }
    if (diff !== 0) add('4100', diff > 0 ? 0 : -diff, diff > 0 ? diff : 0); // ছোট গোলমাল বিক্রয় আয়ে

    const lines = Object.entries(net_)
        .filter(([, v]) => Math.abs(v) >= 0.005)
        .map(([code, v]) => ({ code, debit: v > 0 ? round2(v) : 0, credit: v < 0 ? round2(-v) : 0 }));
    return { lines, totals: { debit, credit, vat: saleVat, cogs, replCost } };
};

// ── DB সহায়ক ────────────────────────────────────────────────

const SETTINGS_SQL = `SELECT auto_post_enabled, go_live_date::text AS go_live_date FROM gl_settings WHERE tenant_id = $1`;
let spSeq = 0;
const nextSp = (p) => `${p}_${++spSeq % 1000000}`;

const makeResolver = (client, tenantId) => {
    const cache = new Map();
    return async (spec) => {
        const key = spec.cash ? `cash:${spec.cash}` : `code:${spec.code}`;
        if (cache.has(key)) return cache.get(key);
        const r = spec.cash
            ? await client.query(`SELECT id, code FROM gl_accounts
                                   WHERE tenant_id = $1 AND cash_account = $2 AND is_active AND NOT is_group LIMIT 1`, [tenantId, spec.cash])
            : await client.query(`SELECT id, code FROM gl_accounts
                                   WHERE tenant_id = $1 AND code = $2 AND is_active AND NOT is_group LIMIT 1`, [tenantId, spec.code]);
        if (!r.rows.length) {
            throw fail(`GL অ্যাকাউন্ট পাওয়া যায়নি বা নিষ্ক্রিয়: ${spec.cash ? `নগদ/ব্যাংক (${spec.cash})` : spec.code}`, 'GL_ACCOUNT_MISSING', 422);
        }
        cache.set(key, r.rows[0].id);
        return r.rows[0].id;
    };
};

const alreadyPosted = async (client, tenantId, sourceTable, sourceId) => {
    const r = await client.query(
        `SELECT 1 FROM gl_journals
          WHERE tenant_id = $1 AND source_table = $2 AND source_id = $3 AND reverses_id IS NULL AND revision = 1 LIMIT 1`,
        [tenantId, sourceTable, String(sourceId)]);
    return r.rows.length > 0;
};

const postAuto = (client, tenantId, { entryDate, description, sourceTable, sourceId, lines }, userId) =>
    accounting.createJournal(client, tenantId, {
        entry_date: entryDate, voucher_type: 'auto', description,
        source_table: sourceTable, source_id: sourceId, revision: 1, lines, post: true,
    }, userId, { allowedTypes: ['auto'] });

// ── কোর (ব্যর্থ হলে throw করে; retry এগুলোই ডাকে) ───────────────────

/**
 * বিক্রয় ফেরতের জার্নাল (নিষ্পত্তির সময়)। ভাগ: due (বাকি কমানো) + cash (নগদ ফেরত) + credit (ক্রেডিট ব্যালেন্স) = ফেরতের মোট মূল্য।
 *   Dr 4120 বিক্রয় ফেরত (ভ্যাট-বাদে) · Dr 2200 ভ্যাট (ফেরত)
 *   Cr 1200 (due + cash) · Cr 2400 (credit)
 *   Dr 1300 / Cr 5100 — শুধু ভালো মালের কেনা দামে (নষ্ট মালের খরচ বিক্রয়ের সময়ই COGS-এ ধরা আছে, তাই সেটাই লোকসান)
 * নগদ ফেরতের Dr AR / Cr নগদ আলাদাভাবে cash_ledger (sales_refund) হুক থেকে আসে।
 */
const buildReturnLines = (ret, split, goodCost) => {
    const items = asArray(ret.items);
    const total = round2(ret.total_value);
    const due = round2(split.due); const cash = round2(split.cash); const credit = round2(split.credit);
    if (Math.abs(round2(due + cash + credit) - total) > 0.01) {
        throw fail(`ভাগের যোগফল (${round2(due + cash + credit)}) ফেরতের মূল্যের (${total}) সমান নয়।`, 'RETURN_UNBALANCED', 422);
    }
    const exVat = Math.min(total, round2(items.reduce((a, i) => a + (parseFloat(i.subtotal_ex_vat) || 0), 0)));
    const vat = round2(total - exVat);
    const cost = round2(goodCost);
    const net_ = {};
    const add = (code, d, c) => { if (d || c) net_[code] = round2((net_[code] || 0) + d - c); };
    add('4120', exVat, 0); add('2200', vat, 0);
    add('1200', 0, round2(due + cash)); add('2400', 0, credit);
    add('1300', cost, 0); add('5100', 0, cost);
    const lines = Object.entries(net_).filter(([, v]) => Math.abs(v) >= 0.005)
        .map(([code, v]) => ({ code, debit: v > 0 ? round2(v) : 0, credit: v < 0 ? round2(-v) : 0 }));
    return { lines, totals: { total, exVat, vat, cost } };
};

const postSaleReturnCore = async (client, tenantId, ret, split, goodCost, userId, entryDate) => {
    await accounting.ensureChartOfAccounts(client, tenantId);
    if (await alreadyPosted(client, tenantId, 'return_requests', ret.id)) return { duplicate: true };
    const { lines } = buildReturnLines(ret, split, goodCost);
    if (lines.length < 2) return { skipped: 'empty' };
    const resolve = makeResolver(client, tenantId);
    const glLines = [];
    for (const l of lines) glLines.push({ account_id: await resolve({ code: l.code }), debit: l.debit, credit: l.credit });
    const j = await postAuto(client, tenantId, {
        entryDate: toYmd(entryDate), sourceTable: 'return_requests', sourceId: ret.id,
        description: 'বিক্রয় ফেরত', lines: glLines,
    }, userId);
    return { journal: j };
};

const postSaleCore = async (client, tenantId, sale, userId) => {
    await accounting.ensureChartOfAccounts(client, tenantId);
    if (await alreadyPosted(client, tenantId, 'sales_transactions', sale.id)) return { duplicate: true };

    const repl = asArray(sale.replacement_items);
    let costs = {};
    if (repl.length) {
        const ids = [...new Set(repl.map(i => i.product_id).filter(Boolean))];
        if (ids.length) {
            const pr = await client.query('SELECT id, cost_price FROM products WHERE id = ANY($1::uuid[]) AND tenant_id = $2', [ids, tenantId]);
            costs = Object.fromEntries(pr.rows.map(r => [r.id, r.cost_price]));
        }
    }
    const { lines } = buildSaleLines(sale, costs);
    if (lines.length < 2) return { skipped: 'empty' };

    const resolve = makeResolver(client, tenantId);
    const glLines = [];
    for (const l of lines) glLines.push({ account_id: await resolve({ code: l.code }), debit: l.debit, credit: l.credit });

    const j = await postAuto(client, tenantId, {
        entryDate: toYmd(sale.date), sourceTable: 'sales_transactions', sourceId: sale.id,
        description: `বিক্রয় ${sale.invoice_number || ''}`.trim(), lines: glLines,
    }, userId);
    return { journal: j };
};

const counterSpecFor = async (client, tenantId, entry) => {
    const rule = COUNTER_BY_CATEGORY[entry.category];
    if (rule === undefined || rule === null) return null;
    if (rule !== 'EXPENSE') return { code: rule };
    if (entry.source_table === 'prepaid_expenses') return { code: '1400' };
    let label = null;
    if (['expenses', 'expense_payments'].includes(entry.source_table) && entry.source_id) {
        const match = entry.source_table === 'expenses' ? 'e.id::text = $1'
            : 'e.id = (SELECT p.expense_id FROM expense_payments p WHERE p.id::text = $1)';
        const r = await client.query(
            `SELECT COALESCE(ec.name, e.expense_type) AS label
               FROM expenses e LEFT JOIN expense_categories ec ON ec.id = e.category_id
              WHERE ${match} AND e.tenant_id = $2`, [String(entry.source_id), tenantId]);
        label = r.rows[0]?.label || null;
    }
    return { code: expenseAccountCode(label) };
};

const mirrorCashCore = async (client, tenantId, entry, userId) => {
    const counter = await counterSpecFor(client, tenantId, entry);
    if (counter === null) return { skipped: 'category' };
    await accounting.ensureChartOfAccounts(client, tenantId);
    if (await alreadyPosted(client, tenantId, 'cash_ledger', entry.id)) return { duplicate: true };

    const amt = round2(entry.amount);
    if (amt <= 0) return { skipped: 'zero' };
    const resolve = makeResolver(client, tenantId);
    const cashId = await resolve({ cash: entry.account });
    const counterId = await resolve(counter);
    const inbound = entry.direction === 'in';
    const lines = [
        { account_id: cashId,    debit: inbound ? amt : 0, credit: inbound ? 0 : amt },
        { account_id: counterId, debit: inbound ? 0 : amt, credit: inbound ? amt : 0 },
    ];
    const j = await postAuto(client, tenantId, {
        entryDate: toYmd(entry.entry_date), sourceTable: 'cash_ledger', sourceId: entry.id,
        description: `${entry.reverses_id ? 'উল্টো: ' : ''}${entry.category}${entry.note ? ` — ${String(entry.note).slice(0, 200)}` : ''}`,
        lines,
    }, userId);
    return { journal: j };
};

// ── সুরক্ষিত মোড়ক (হুক এটাই ডাকে) ────────────────────────────

const recordFailure = async (client, tenantId, { event, sourceTable, sourceId, err }) => {
    const sp = nextSp('gl_fail');
    try {
        await client.query(`SAVEPOINT ${sp}`);
        await client.query(
            `INSERT INTO gl_posting_failures (tenant_id, event, source_table, source_id, error_code, error_message)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (tenant_id, event, source_table, source_id) WHERE resolved_at IS NULL
             DO UPDATE SET attempts = gl_posting_failures.attempts + 1, last_attempt_at = NOW(),
                           error_code = EXCLUDED.error_code, error_message = EXCLUDED.error_message`,
            [tenantId, event, sourceTable, String(sourceId), (err && err.code ? String(err.code) : null),
             String((err && err.message) || err).slice(0, 1000)]);
        await client.query(`RELEASE SAVEPOINT ${sp}`);
    } catch (e) {
        try { await client.query(`ROLLBACK TO SAVEPOINT ${sp}`); await client.query(`RELEASE SAVEPOINT ${sp}`); } catch (e2) { /* transaction নিজেই ভাঙা — কিছু করার নেই */ }
        logger.warn && logger.warn(`⚠️ GL failure queue-তে লেখা যায়নি: ${e.message}`);
    }
};

/**
 * @returns {Promise<object|null>} কখনো throw করে না। সুইচ বন্ধ/ব্যর্থ হলে null।
 */
const guarded = async (client, meta, fn) => {
    if (!client || typeof client.query !== 'function' || !meta.tenantId) return null;
    // বিদ্যমান jest suite-গুলো নকল client-এ কোয়েরির ক্রম ধরে mock সাজায়; বাড়তি SAVEPOINT/সেটিংস কোয়েরি সেগুলো ভাঙত।
    // তাই jest (NODE_ENV=test)-এ হুক নিষ্ক্রিয়; GL_AUTOPOST_IN_TEST=1 দিলে চালু (আমাদের নিজস্ব টেস্ট এটা দেয়)।
    if (process.env.NODE_ENV === 'test' && !process.env.GL_AUTOPOST_IN_TEST) return null;
    const sp = nextSp('gl_auto');
    try {
        await client.query(`SAVEPOINT ${sp}`);
    } catch (e) {
        return null; // transaction-এর বাইরে ডাকা হয়েছে — নিরাপদে বাদ
    }
    try {
        const st = (await client.query(SETTINGS_SQL, [meta.tenantId])).rows[0];
        const date = toYmd(meta.entryDate);
        if (!st || !st.auto_post_enabled || !st.go_live_date || (date && date < st.go_live_date)) {
            await client.query(`RELEASE SAVEPOINT ${sp}`);
            return null;
        }
        const out = await fn();
        await client.query(`RELEASE SAVEPOINT ${sp}`);
        return out;
    } catch (err) {
        try {
            await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
            await client.query(`RELEASE SAVEPOINT ${sp}`);
        } catch (e2) {
            logger.error && logger.error(`❌ GL auto-post: savepoint ফেরানো যায়নি: ${e2.message}`);
            return null;
        }
        if (err && err.code === 'DUPLICATE_SOURCE') return null;
        logger.error && logger.error(`❌ GL auto-post ব্যর্থ (${meta.event} ${meta.sourceTable}/${meta.sourceId}): ${err && err.message}`);
        await recordFailure(client, meta.tenantId, { event: meta.event, sourceTable: meta.sourceTable, sourceId: meta.sourceId, err });
        return null;
    }
};


// ── Phase 4b: সাপ্লায়ারের কেনা (মাল গ্রহণ) ও ফেরত ──────────────────────────
// মাল গ্রহণ:   Dr 1300 মজুত পণ্য / Cr 2100 সাপ্লায়ারের পাওনা
// মাল ফেরত:   Dr 2100 সাপ্লায়ারের পাওনা / Cr 1300 মজুত পণ্য
// সাপ্লায়ারকে পেমেন্ট আগে থেকেই ক্যাশ-এন্ট্রি হিসেবে (Dr 2100 / Cr নগদ) লেজারে যায়।
const buildPurchaseLines = (value, kind) => {
    const v = round2(value);
    if (!(v > 0)) return { lines: [] };
    return { lines: kind === 'return'
        ? [{ code: '2100', debit: v, credit: 0 }, { code: '1300', debit: 0, credit: v }]
        : [{ code: '1300', debit: v, credit: 0 }, { code: '2100', debit: 0, credit: v }] };
};

const postPurchaseCore = async (client, tenantId, { sourceTable, sourceId, value, kind, date, description }, userId) => {
    await accounting.ensureChartOfAccounts(client, tenantId);
    if (await alreadyPosted(client, tenantId, sourceTable, sourceId)) return { duplicate: true };
    const { lines } = buildPurchaseLines(value, kind);
    if (lines.length < 2) return { skipped: 'zero' };
    const resolve = makeResolver(client, tenantId);
    const glLines = [];
    for (const l of lines) glLines.push({ account_id: await resolve({ code: l.code }), debit: l.debit, credit: l.credit });
    const j = await postAuto(client, tenantId, { entryDate: toYmd(date), sourceTable, sourceId, description, lines: glLines }, userId);
    return { journal: j };
};

const bdToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());

/**
 * মাল গ্রহণের পর (একই transaction-এ) ডাকুন। value = এই গ্রহণের মোট মূল্য (পরিমাণ × একক দাম)।
 * receivedQty = গ্রহণের পরে এই PO-র মোট গৃহীত পরিমাণ (প্রতিটি আংশিক গ্রহণ আলাদা চিহ্ন পায়)।
 */
const postPurchaseReceipt = (client, po, { value, receivedQty, userId = null, date = null }) => {
    const d = date || bdToday();
    const sourceId = `${po.id}|${d}|${receivedQty}|${Math.round(round2(value) * 100)}`;
    return guarded(client, { tenantId: po && po.tenant_id, event: 'purchase_receipt', sourceTable: 'po_receipts', sourceId, entryDate: d },
        () => postPurchaseCore(client, po.tenant_id, { sourceTable: 'po_receipts', sourceId, value, kind: 'receipt', date: d,
            description: `মাল গ্রহণ ${po.po_number || ''}`.trim() }, userId));
};

/** সাপ্লায়ারকে মাল ফেরতের পর (একই transaction-এ) ডাকুন। */
const postPurchaseReturn = (client, ret, { userId = null, date = null } = {}) => {
    const d = date || bdToday();
    return guarded(client, { tenantId: ret && ret.tenant_id, event: 'purchase_return', sourceTable: 'purchase_returns', sourceId: ret && ret.id, entryDate: d },
        () => postPurchaseCore(client, ret.tenant_id, { sourceTable: 'purchase_returns', sourceId: ret.id, value: ret.total_amount, kind: 'return', date: d,
            description: `সাপ্লায়ারকে মাল ফেরত ${ret.return_number || ''}`.trim() }, userId));
};

/** বিক্রয় সেভের পর (একই transaction-এ) ডাকুন। */
const postSale = (client, sale, { userId = null } = {}) =>
    guarded(client, { tenantId: sale && sale.tenant_id, event: 'sale', sourceTable: 'sales_transactions', sourceId: sale && sale.id, entryDate: sale && sale.date },
        () => postSaleCore(client, sale.tenant_id, sale, userId));

/** বিক্রয় ফেরতের নিষ্পত্তির পর (একই transaction-এ) ডাকুন। */
const postSaleReturn = (client, ret, split, goodCost, { userId = null, date = null } = {}) =>
    guarded(client, { tenantId: ret && ret.tenant_id, event: 'sale_return', sourceTable: 'return_requests', sourceId: ret && ret.id, entryDate: date },
        () => postSaleReturnCore(client, ret.tenant_id, ret, split, goodCost, userId, date));

/** cash_ledger সারি লেখার পর (postCash/reverseCash-এর ভেতর থেকে) ডাকুন। */
const mirrorCashEntry = (client, entry, { userId = null } = {}) =>
    guarded(client, { tenantId: entry && entry.tenant_id, event: 'cash_entry', sourceTable: 'cash_ledger', sourceId: entry && entry.id, entryDate: entry && entry.entry_date },
        () => mirrorCashCore(client, entry.tenant_id, entry, userId));

// ── সেটিংস / ব্যর্থতা / মিলানো ────────────────────────────────

const getSettings = async (client, tenantId) => {
    const s = (await client.query(SETTINGS_SQL, [tenantId])).rows[0] || { auto_post_enabled: false, go_live_date: null };
    const stats = (await client.query(
        `SELECT (SELECT COUNT(*) FROM gl_journals WHERE tenant_id = $1 AND voucher_type = 'auto')::int AS auto_journals,
                (SELECT COUNT(*) FROM gl_posting_failures WHERE tenant_id = $1 AND resolved_at IS NULL)::int AS open_failures`,
        [tenantId])).rows[0];
    return { ...s, ...stats };
};

const updateSettings = async (client, tenantId, input, userId) => {
    const enable = !!input.auto_post_enabled;
    const date = input.go_live_date ? String(input.go_live_date).slice(0, 10) : null;
    if (enable && !isYmd(date)) throw fail('চালু করতে Go-live তারিখ (YYYY-MM-DD) দিতে হবে।', 'BAD_GO_LIVE');
    if (date && !isYmd(date)) throw fail('তারিখ ঠিক নয়।', 'BAD_GO_LIVE');

    const cur = (await client.query(SETTINGS_SQL, [tenantId])).rows[0];
    if (cur && cur.go_live_date && date && date !== cur.go_live_date) {
        const used = await client.query(`SELECT 1 FROM gl_journals WHERE tenant_id = $1 AND voucher_type = 'auto' LIMIT 1`, [tenantId]);
        if (used.rows.length) throw fail('অটো-পোস্টিং শুরু হয়ে যাওয়ার পর Go-live তারিখ বদলানো যায় না।', 'GO_LIVE_LOCKED', 409);
    }
    if (enable) await accounting.ensureChartOfAccounts(client, tenantId);
    await client.query(
        `INSERT INTO gl_settings (tenant_id, auto_post_enabled, go_live_date, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,NOW())
         ON CONFLICT (tenant_id) DO UPDATE
            SET auto_post_enabled = EXCLUDED.auto_post_enabled, go_live_date = EXCLUDED.go_live_date,
                updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [tenantId, enable, date, userId || null]);
    return getSettings(client, tenantId);
};

const listFailures = async (client, tenantId, { resolved = false } = {}) => {
    const r = await client.query(
        `SELECT id, event, source_table, source_id, error_code, error_message, attempts,
                created_at, last_attempt_at, resolved_at
           FROM gl_posting_failures
          WHERE tenant_id = $1 AND (resolved_at IS NOT NULL) = $2
          ORDER BY last_attempt_at DESC LIMIT 200`, [tenantId, !!resolved]);
    return r.rows;
};

/** ব্যর্থ পোস্টিং আবার চেষ্টা (সমস্যা — যেমন বন্ধ পিরিয়ড বা নিষ্ক্রিয় অ্যাকাউন্ট — ঠিক করার পর)। সফল হলে ব্যর্থতা মীমাংসিত। */
const retryFailure = async (client, tenantId, id, userId) => {
    const f = (await client.query(
        `SELECT * FROM gl_posting_failures WHERE id = $1 AND tenant_id = $2 AND resolved_at IS NULL FOR UPDATE`, [id, tenantId])).rows[0];
    if (!f) throw fail('ব্যর্থতার রেকর্ড পাওয়া যায়নি বা আগেই মীমাংসিত।', 'NOT_FOUND', 404);

    let result;
    if (f.event === 'sale') {
        const s = (await client.query('SELECT * FROM sales_transactions WHERE id = $1 AND tenant_id = $2', [f.source_id, tenantId])).rows[0];
        if (!s) throw fail('মূল বিক্রয় পাওয়া যায়নি।', 'NOT_FOUND', 404);
        result = await postSaleCore(client, tenantId, s, userId);
    } else if (f.event === 'sale_return') {
        const r = (await client.query('SELECT * FROM return_requests WHERE id = $1 AND tenant_id = $2', [f.source_id, tenantId])).rows[0];
        if (!r || !r.settled_at) throw fail('নিষ্পত্তি-করা ফেরত পাওয়া যায়নি।', 'NOT_FOUND', 404);
        result = await postSaleReturnCore(client, tenantId, r,
            { due: r.settle_due, cash: r.settle_cash, credit: r.settle_credit }, r.settle_good_cost, userId,
            new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date(r.settled_at)));
    } else if (f.event === 'purchase_receipt') {
        const [poId, d, , cents] = String(f.source_id).split('|');
        const po = (await client.query('SELECT * FROM purchase_orders WHERE id = $1 AND tenant_id = $2', [poId, tenantId])).rows[0];
        if (!po) throw fail('মূল PO পাওয়া যায়নি।', 'NOT_FOUND', 404);
        result = await postPurchaseCore(client, tenantId, { sourceTable: 'po_receipts', sourceId: f.source_id, value: Number(cents) / 100, kind: 'receipt', date: d,
            description: `মাল গ্রহণ ${po.po_number || ''}`.trim() }, userId);
    } else if (f.event === 'purchase_return') {
        const r = (await client.query('SELECT * FROM purchase_returns WHERE id = $1 AND tenant_id = $2', [f.source_id, tenantId])).rows[0];
        if (!r) throw fail('মূল ফেরত পাওয়া যায়নি।', 'NOT_FOUND', 404);
        result = await postPurchaseCore(client, tenantId, { sourceTable: 'purchase_returns', sourceId: r.id, value: r.total_amount, kind: 'return',
            date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date(r.created_at)),
            description: `সাপ্লায়ারকে মাল ফেরত ${r.return_number || ''}`.trim() }, userId);
    } else {
        const e = (await client.query('SELECT * FROM cash_ledger WHERE id::text = $1 AND tenant_id = $2', [f.source_id, tenantId])).rows[0];
        if (!e) throw fail('মূল ক্যাশ এন্ট্রি পাওয়া যায়নি।', 'NOT_FOUND', 404);
        result = await mirrorCashCore(client, tenantId, e, userId);
    }
    await client.query(`UPDATE gl_posting_failures SET resolved_at = NOW(), resolved_by = $3 WHERE id = $1 AND tenant_id = $2`, [id, tenantId, userId || null]);
    return result;
};

/**
 * স্ব-যাচাই: অটো-জার্নালে প্রতিটি নগদ/ব্যাংক অ্যাকাউন্টের নেট চলাচল, ক্যাশ বুকের একই সময়ের (go-live থেকে)
 * চলাচলের সাথে মিলছে কিনা। opening/adjustment ক্যাশ এন্ট্রি জার্নালে যায় না, তাই বাদ।
 * মিললে difference = 0।
 */
const getCashReconciliation = async (client, tenantId) => {
    const st = (await client.query(SETTINGS_SQL, [tenantId])).rows[0];
    if (!st || !st.go_live_date) return { go_live_date: null, rows: [] };
    const gl = await client.query(
        `SELECT a.cash_account AS account, COALESCE(SUM(l.debit - l.credit), 0) AS net
           FROM gl_accounts a
           LEFT JOIN gl_journal_lines l ON l.account_id = a.id
           LEFT JOIN gl_journals j ON j.id = l.journal_id AND j.status = 'posted' AND j.voucher_type = 'auto'
          WHERE a.tenant_id = $1 AND a.cash_account IS NOT NULL AND (j.id IS NOT NULL OR l.id IS NULL)
          GROUP BY a.cash_account`, [tenantId]);
    const cb = await client.query(
        `SELECT account, COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS net
           FROM cash_ledger
          WHERE tenant_id = $1 AND entry_date >= $2::date AND category NOT IN ('opening','adjustment')
          GROUP BY account`, [tenantId, st.go_live_date]);
    const g = Object.fromEntries(gl.rows.map(r => [r.account, round2(r.net)]));
    const c = Object.fromEntries(cb.rows.map(r => [r.account, round2(r.net)]));
    const accounts = [...new Set([...Object.keys(g), ...Object.keys(c)])].sort();
    return {
        go_live_date: st.go_live_date,
        rows: accounts.map(a => ({ account: a, gl_net: g[a] || 0, cash_book_net: c[a] || 0, difference: round2((g[a] || 0) - (c[a] || 0)) })),
    };
};

module.exports = {
    COUNTER_BY_CATEGORY, EXPENSE_RULES, expenseAccountCode, buildSaleLines,
    postSale, mirrorCashEntry, postSaleCore, mirrorCashCore, postSaleReturn, postSaleReturnCore, buildReturnLines,
    postPurchaseReceipt, postPurchaseReturn, buildPurchaseLines,
    getSettings, updateSettings, listFailures, retryFailure, getCashReconciliation,
};
