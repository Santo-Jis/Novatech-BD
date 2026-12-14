// ============================================================
// Accounting Phase 1 — Core General Ledger সার্ভিস
//
// এই ফাইলই GL-এ লেখা/পড়ার একমাত্র জায়গা। কোনো কন্ট্রোলার নিজে gl_* টেবিলে
// INSERT/UPDATE করবে না (cashLedger.service.js-এর মতোই নীতি)।
//
// লেখার ফাংশনগুলো প্রথম আর্গুমেন্টে `client` (transaction-এর pg client) নেয় — যাতে
// ধাপ ২-এ মূল লেনদেন আর জার্নাল একই transaction-এ সফল বা ব্যর্থ হয়।
// পড়ার ফাংশনগুলো `client` বা `{ query }` যেকোনোটা নিতে পারে।
//
// নিয়ম (DB trigger-ও একই নিয়ম আটকায় — migration_gl_core.sql):
//   • পোস্টেড জার্নাল বদলানো/মোছা যায় না → reverseJournal()
//   • Debit = Credit, কমপক্ষে ২ লাইন, মোট > ০
//   • বন্ধ পিরিয়ডে পোস্ট নয়; হেডার/নিষ্ক্রিয় অ্যাকাউন্টে পোস্ট নয়
// ============================================================

const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'];
const NORMAL_SIDE_BY_TYPE = {
    asset: 'debit', expense: 'debit', liability: 'credit', equity: 'credit', income: 'credit',
};
const CASH_ACCOUNTS = ['cash', 'bkash', 'nagad', 'rocket', 'bank', 'sr_holding'];

// ম্যানুয়ালি তৈরি করা যায় এমন ভাউচার ধরন ('reversal' শুধু reverseJournal দিয়ে, 'auto' শুধু ধাপ ২-এর ইঞ্জিন)
const MANUAL_VOUCHER_TYPES = ['journal', 'adjustment', 'opening'];
const VOUCHER_PREFIX = { journal: 'JV', adjustment: 'AJ', opening: 'OB', reversal: 'RV', auto: 'AU' };

const MAX_LINES = 200;

// ── ছোট সহায়ক ───────────────────────────────────────────────
const fail = (message, code = 'ACCOUNTING_ERROR', status = 400) =>
    Object.assign(new Error(message), { code, status });

const todayBD = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const round2  = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const cents   = (v) => Math.round((parseFloat(v) || 0) * 100);
const isYmd   = (s) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const pad = (n, w = 2) => String(n).padStart(w, '0');

// বাংলাদেশের আর্থিক বছর জুলাই–জুন: 2026-12-08 → "2026-27", 2027-03-01 → "2026-27"
const fiscalYearOf = (ymd) => {
    const y = parseInt(ymd.slice(0, 4), 10);
    const m = parseInt(ymd.slice(5, 7), 10);
    const start = m >= 7 ? y : y - 1;
    return `${start}-${pad((start + 1) % 100)}`;
};

// তারিখের মাসের প্রথম ও শেষ দিন
const monthBounds = (ymd) => {
    const y = parseInt(ymd.slice(0, 4), 10);
    const m = parseInt(ymd.slice(5, 7), 10);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(last)}`, name: `${y}-${pad(m)}` };
};

const q = (c) => (typeof c.query === 'function' ? c.query.bind(c) : null);

// ============================================================
// ১. ডিফল্ট Chart of Accounts (বাংলাদেশি ডিস্ট্রিবিউশন ব্যবসা)
//    parent = পিতার code। cash_account = cash_ledger.account-এর নাম।
//    normal_side না দিলে ধরন থেকে বসে; contra অ্যাকাউন্টে স্পষ্ট দেওয়া আছে।
// ============================================================
const DEFAULT_COA = [
    // ── সম্পদ ──
    { code: '1000', bn: 'সম্পদ',                       en: 'Assets',                    type: 'asset', group: true },
    { code: '1100', bn: 'চলতি সম্পদ',                  en: 'Current Assets',            type: 'asset', group: true, parent: '1000' },
    { code: '1110', bn: 'হাতে নগদ',                    en: 'Cash in Hand',              type: 'asset', parent: '1100', cash: 'cash' },
    { code: '1120', bn: 'ব্যাংক',                      en: 'Bank',                      type: 'asset', parent: '1100', cash: 'bank' },
    { code: '1130', bn: 'bKash',                       en: 'bKash',                     type: 'asset', parent: '1100', cash: 'bkash' },
    { code: '1131', bn: 'Nagad',                       en: 'Nagad',                     type: 'asset', parent: '1100', cash: 'nagad' },
    { code: '1132', bn: 'Rocket',                      en: 'Rocket',                    type: 'asset', parent: '1100', cash: 'rocket' },
    { code: '1140', bn: 'SR-এর হাতে নগদ',              en: 'Cash with Sales Reps',      type: 'asset', parent: '1100', cash: 'sr_holding' },
    { code: '1200', bn: 'কাস্টমারের কাছে পাওনা',        en: 'Accounts Receivable',       type: 'asset', parent: '1100' },
    { code: '1300', bn: 'মজুত পণ্য',                    en: 'Inventory',                 type: 'asset', parent: '1100' },
    { code: '1400', bn: 'অগ্রিম খরচ',                   en: 'Prepaid Expenses',          type: 'asset', parent: '1100' },
    { code: '1410', bn: 'কর্মচারী অগ্রিম',              en: 'Employee Advances',         type: 'asset', parent: '1100' },
    { code: '1440', bn: 'ব্যক্তি/SR-এর কাছে পাওনা',       en: 'Receivable from Persons/SRs', type: 'asset', parent: '1100' },
    { code: '1420', bn: 'ইনপুট ভ্যাট',                  en: 'Input VAT',                 type: 'asset', parent: '1100' },
    { code: '1430', bn: 'অগ্রিম/উৎসে কর (পাওনা)',       en: 'Advance Tax / TDS Receivable', type: 'asset', parent: '1100' },
    { code: '1500', bn: 'স্থায়ী সম্পদ',                 en: 'Fixed Assets',              type: 'asset', group: true, parent: '1000' },
    { code: '1510', bn: 'যন্ত্রপাতি ও আসবাব',           en: 'Equipment & Furniture',     type: 'asset', parent: '1500' },
    { code: '1520', bn: 'যানবাহন',                      en: 'Vehicles',                  type: 'asset', parent: '1500' },
    { code: '1590', bn: 'জমাকৃত অবচয়',                 en: 'Accumulated Depreciation',  type: 'asset', parent: '1500', side: 'credit' },
    // ── দায় ──
    { code: '2000', bn: 'দায়',                         en: 'Liabilities',               type: 'liability', group: true },
    { code: '2100', bn: 'সাপ্লায়ারের পাওনা',            en: 'Accounts Payable',          type: 'liability', parent: '2000' },
    { code: '2200', bn: 'আউটপুট ভ্যাট',                 en: 'Output VAT Payable',        type: 'liability', parent: '2000' },
    { code: '2210', bn: 'উৎসে কর্তিত কর (TDS/VDS) প্রদেয়', en: 'TDS/VDS Payable',      type: 'liability', parent: '2000' },
    { code: '2300', bn: 'বেতন প্রদেয়',                 en: 'Salary Payable',            type: 'liability', parent: '2000' },
    { code: '2310', bn: 'কমিশন প্রদেয়',                en: 'Commission Payable',        type: 'liability', parent: '2000' },
    { code: '2400', bn: 'কাস্টমারের অগ্রিম/ক্রেডিট',     en: 'Customer Advances',         type: 'liability', parent: '2000' },
    { code: '2500', bn: 'অন্যান্য দেনা (Accrued)',       en: 'Accrued Expenses',          type: 'liability', parent: '2000' },
    { code: '2510', bn: 'ব্যক্তির কাছ থেকে নেওয়া ধার',    en: 'Loans from Persons',        type: 'liability', parent: '2000' },
    // ── মালিকানা স্বত্ব ──
    { code: '3000', bn: 'মালিকানা স্বত্ব',               en: 'Equity',                    type: 'equity', group: true },
    { code: '3100', bn: 'মূলধন',                        en: 'Capital',                   type: 'equity', parent: '3000' },
    { code: '3200', bn: 'অবণ্টিত মুনাফা',                en: 'Retained Earnings',         type: 'equity', parent: '3000' },
    { code: '3300', bn: 'মালিকের উত্তোলন',              en: 'Owner Drawings',            type: 'equity', parent: '3000', side: 'debit' },
    // ── আয় ──
    { code: '4000', bn: 'আয়',                          en: 'Income',                    type: 'income', group: true },
    { code: '4100', bn: 'বিক্রয় আয়',                   en: 'Sales Revenue',             type: 'income', parent: '4000' },
    { code: '4110', bn: 'বিক্রয় ছাড়',                  en: 'Sales Discounts',           type: 'income', parent: '4000', side: 'debit' },
    { code: '4120', bn: 'বিক্রয় ফেরত',                 en: 'Sales Returns',             type: 'income', parent: '4000', side: 'debit' },
    { code: '4900', bn: 'অন্যান্য আয়',                  en: 'Other Income',              type: 'income', parent: '4000' },
    // ── পণ্যের ব্যয় ──
    { code: '5000', bn: 'বিক্রীত পণ্যের ব্যয়',           en: 'Cost of Goods Sold',        type: 'expense', group: true },
    { code: '5100', bn: 'বিক্রীত পণ্যের ব্যয় (COGS)',     en: 'COGS',                      type: 'expense', parent: '5000' },
    // ── পরিচালন ব্যয় ──
    { code: '6000', bn: 'পরিচালন ব্যয়',                 en: 'Operating Expenses',        type: 'expense', group: true },
    { code: '6100', bn: 'বেতন ও ভাতা',                  en: 'Salaries & Wages',          type: 'expense', parent: '6000' },
    { code: '6110', bn: 'কমিশন ব্যয়',                   en: 'Commission Expense',        type: 'expense', parent: '6000' },
    { code: '6200', bn: 'অফিস/গুদাম ভাড়া',              en: 'Rent',                      type: 'expense', parent: '6000' },
    { code: '6210', bn: 'বিদ্যুৎ, পানি ও গ্যাস',          en: 'Utilities',                 type: 'expense', parent: '6000' },
    { code: '6220', bn: 'ইন্টারনেট ও ফোন',               en: 'Internet & Phone',          type: 'expense', parent: '6000' },
    { code: '6300', bn: 'গাড়ি ও জ্বালানি',               en: 'Vehicle & Fuel',            type: 'expense', parent: '6000' },
    { code: '6400', bn: 'মার্কেটিং ও বিজ্ঞাপন',           en: 'Marketing & Advertising',   type: 'expense', parent: '6000' },
    { code: '6500', bn: 'মেরামত ও রক্ষণাবেক্ষণ',          en: 'Repairs & Maintenance',     type: 'expense', parent: '6000' },
    { code: '6600', bn: 'অফিস সামগ্রী',                  en: 'Office Supplies',           type: 'expense', parent: '6000' },
    { code: '6700', bn: 'আইনি, ট্যাক্স ও লাইসেন্স ফি',     en: 'Legal, Tax & License Fees', type: 'expense', parent: '6000' },
    { code: '6800', bn: 'অবচয় ব্যয়',                    en: 'Depreciation Expense',      type: 'expense', parent: '6000' },
    { code: '6900', bn: 'অন্যান্য ব্যয়',                 en: 'Other Expenses',            type: 'expense', parent: '6000' },
    { code: '6910', bn: 'মেয়াদোত্তীর্ণ/নষ্ট পণ্যের ক্ষতি', en: 'Inventory Write-off',       type: 'expense', parent: '6000' },
    { code: '6920', bn: 'নগদ ঘাটতি',                    en: 'Cash Shortage',             type: 'expense', parent: '6000' },
];

// ============================================================
// ২. Chart of Accounts
// ============================================================

/**
 * tenant-এর CoA না থাকলে ডিফল্ট তালিকা বসায়। বারবার ডাকলে ক্ষতি নেই।
 * (নতুন tenant তৈরির ফ্লোতে সরাসরি না জুড়ে lazy রাখা হয়েছে — ধাপ ২-এ onboarding থেকে ডাকা হবে।)
 */
const ensureChartOfAccounts = async (client, tenantId) => {
    const run = q(client);
    const has = await run('SELECT 1 FROM gl_accounts WHERE tenant_id = $1 LIMIT 1', [tenantId]);
    if (has.rows.length > 0) return { seeded: false };

    const idByCode = {};
    for (const a of DEFAULT_COA) {
        const ins = await run(
            `INSERT INTO gl_accounts
                (tenant_id, code, name_bn, name_en, type, normal_side, parent_id,
                 is_group, is_system, cash_account)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9)
             ON CONFLICT (tenant_id, code) DO NOTHING
             RETURNING id`,
            [tenantId, a.code, a.bn, a.en, a.type, a.side || NORMAL_SIDE_BY_TYPE[a.type],
             a.parent ? idByCode[a.parent] || null : null, !!a.group, a.cash || null]
        );
        if (ins.rows[0]) {
            idByCode[a.code] = ins.rows[0].id;
        } else {
            // একসাথে দুটো request আগেই বসিয়ে ফেলেছে — আইডি তুলে নাও
            const ex = await run('SELECT id FROM gl_accounts WHERE tenant_id = $1 AND code = $2', [tenantId, a.code]);
            idByCode[a.code] = ex.rows[0].id;
        }
    }
    return { seeded: true, count: DEFAULT_COA.length };
};

const ACCOUNT_COLS = `a.id, a.code, a.name_bn, a.name_en, a.type, a.normal_side, a.parent_id,
                      a.is_group, a.is_system, a.is_active, a.cash_account, a.description`;

const listAccounts = async (client, tenantId, { includeInactive = true } = {}) => {
    const r = await q(client)(
        `SELECT ${ACCOUNT_COLS}
           FROM gl_accounts a
          WHERE a.tenant_id = $1 ${includeInactive ? '' : 'AND a.is_active'}
          ORDER BY a.code`,
        [tenantId]
    );
    return r.rows;
};

const getAccount = async (client, tenantId, id) => {
    const r = await q(client)(
        `SELECT ${ACCOUNT_COLS} FROM gl_accounts a WHERE a.tenant_id = $1 AND a.id = $2`,
        [tenantId, id]
    );
    return r.rows[0] || null;
};

const cleanText = (v, max) => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const CODE_RE = /^[0-9A-Za-z][0-9A-Za-z.\-]{0,19}$/;

const mapDbError = (e) => {
    if (e && e.code === '23505') {
        if (/uq_gl_accounts_code/.test(e.constraint || '')) return fail('এই কোডে আগে থেকেই একটি অ্যাকাউন্ট আছে।', 'DUPLICATE_CODE', 409);
        if (/uq_gl_accounts_cash_account/.test(e.constraint || '')) return fail('এই নগদ/ব্যাংক হিসাবের জন্য আগেই একটি সক্রিয় GL অ্যাকাউন্ট আছে।', 'DUPLICATE_CASH_ACCOUNT', 409);
    }
    if (e && e.code === '23503') return fail('এই অ্যাকাউন্টে লেনদেন বা সাব-অ্যাকাউন্ট আছে — মোছা যাবে না, নিষ্ক্রিয় করুন।', 'ACCOUNT_IN_USE', 409);
    return e;
};

const createAccount = async (client, tenantId, input, userId) => {
    const run = q(client);
    const code = cleanText(input.code, 20);
    const nameBn = cleanText(input.name_bn, 150);
    if (!code || !CODE_RE.test(code)) throw fail('অ্যাকাউন্ট কোড ঠিক নয় (অক্ষর/সংখ্যা/ডট/হাইফেন, সর্বোচ্চ ২০)।', 'BAD_CODE');
    if (!nameBn) throw fail('অ্যাকাউন্টের বাংলা নাম দিন।', 'BAD_NAME');
    if (!ACCOUNT_TYPES.includes(input.type)) throw fail('অ্যাকাউন্টের ধরন ঠিক নয়।', 'BAD_TYPE');

    const isGroup = !!input.is_group;
    const side = input.normal_side || NORMAL_SIDE_BY_TYPE[input.type];
    if (!['debit', 'credit'].includes(side)) throw fail('স্বাভাবিক দিক debit বা credit হতে হবে।', 'BAD_SIDE');

    let cashAccount = input.cash_account || null;
    if (cashAccount) {
        if (!CASH_ACCOUNTS.includes(cashAccount)) throw fail('নগদ/ব্যাংক হিসাবের নাম ঠিক নয়।', 'BAD_CASH_ACCOUNT');
        if (isGroup || input.type !== 'asset') throw fail('শুধু সম্পদ-ধরনের সাধারণ অ্যাকাউন্টে নগদ/ব্যাংক সংযোগ দেওয়া যায়।', 'BAD_CASH_ACCOUNT');
    }

    let parentId = null;
    if (input.parent_id) {
        const p = await getAccount(client, tenantId, input.parent_id);
        if (!p) throw fail('পিতা অ্যাকাউন্ট পাওয়া যায়নি।', 'PARENT_NOT_FOUND', 404);
        if (!p.is_group) throw fail('পিতা অ্যাকাউন্ট অবশ্যই হেডার (group) হতে হবে।', 'PARENT_NOT_GROUP');
        if (p.type !== input.type) throw fail('সাব-অ্যাকাউন্টের ধরন পিতার ধরনের সমান হতে হবে।', 'PARENT_TYPE_MISMATCH');
        parentId = p.id;
    }

    try {
        const r = await run(
            `INSERT INTO gl_accounts
                (tenant_id, code, name_bn, name_en, type, normal_side, parent_id, is_group,
                 is_system, cash_account, description, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9,$10,$11)
             RETURNING id`,
            [tenantId, code, nameBn, cleanText(input.name_en, 150), input.type, side, parentId,
             isGroup, cashAccount, cleanText(input.description, 500), userId || null]
        );
        return getAccount(client, tenantId, r.rows[0].id);
    } catch (e) { throw mapDbError(e); }
};

const updateAccount = async (client, tenantId, id, input) => {
    const run = q(client);
    const cur = await getAccount(client, tenantId, id);
    if (!cur) throw fail('অ্যাকাউন্ট পাওয়া যায়নি।', 'NOT_FOUND', 404);

    const sets = []; const vals = [tenantId, id];
    const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };

    if (input.name_bn !== undefined) {
        const n = cleanText(input.name_bn, 150);
        if (!n) throw fail('অ্যাকাউন্টের বাংলা নাম খালি রাখা যাবে না।', 'BAD_NAME');
        add('name_bn', n);
    }
    if (input.name_en !== undefined)     add('name_en', cleanText(input.name_en, 150));
    if (input.description !== undefined) add('description', cleanText(input.description, 500));

    if (input.code !== undefined && input.code !== cur.code) {
        if (cur.is_system) throw fail('সিস্টেমের ডিফল্ট অ্যাকাউন্টের কোড বদলানো যায় না।', 'SYSTEM_ACCOUNT');
        const c = cleanText(input.code, 20);
        if (!c || !CODE_RE.test(c)) throw fail('অ্যাকাউন্ট কোড ঠিক নয়।', 'BAD_CODE');
        add('code', c);
    }

    if (input.is_active !== undefined && !!input.is_active !== cur.is_active) {
        if (cur.is_system && !input.is_active) throw fail('সিস্টেমের ডিফল্ট অ্যাকাউন্ট নিষ্ক্রিয় করা যায় না।', 'SYSTEM_ACCOUNT');
        if (!input.is_active) {
            const kids = await run('SELECT 1 FROM gl_accounts WHERE parent_id = $1 AND is_active LIMIT 1', [id]);
            if (kids.rows.length) throw fail('আগে সক্রিয় সাব-অ্যাকাউন্টগুলো নিষ্ক্রিয় করুন।', 'HAS_ACTIVE_CHILDREN');
        }
        add('is_active', !!input.is_active);
    }

    if (input.cash_account !== undefined && (input.cash_account || null) !== cur.cash_account) {
        if (cur.is_system) throw fail('সিস্টেমের ডিফল্ট অ্যাকাউন্টের নগদ/ব্যাংক সংযোগ বদলানো যায় না।', 'SYSTEM_ACCOUNT');
        if (input.cash_account && (!CASH_ACCOUNTS.includes(input.cash_account) || cur.is_group || cur.type !== 'asset'))
            throw fail('নগদ/ব্যাংক হিসাবের নাম বা অ্যাকাউন্টের ধরন ঠিক নয়।', 'BAD_CASH_ACCOUNT');
        add('cash_account', input.cash_account || null);
    }

    if (input.parent_id !== undefined && (input.parent_id || null) !== cur.parent_id) {
        if (cur.is_system) throw fail('সিস্টেমের ডিফল্ট অ্যাকাউন্টের পিতা বদলানো যায় না।', 'SYSTEM_ACCOUNT');
        if (input.parent_id) {
            const p = await getAccount(client, tenantId, input.parent_id);
            if (!p) throw fail('পিতা অ্যাকাউন্ট পাওয়া যায়নি।', 'PARENT_NOT_FOUND', 404);
            if (!p.is_group) throw fail('পিতা অ্যাকাউন্ট অবশ্যই হেডার (group) হতে হবে।', 'PARENT_NOT_GROUP');
            if (p.type !== cur.type) throw fail('সাব-অ্যাকাউন্টের ধরন পিতার ধরনের সমান হতে হবে।', 'PARENT_TYPE_MISMATCH');
            // চক্র: নতুন পিতা নিজে বা নিজের বংশধর হতে পারবে না
            const cyc = await run(
                `WITH RECURSIVE d AS (
                    SELECT id FROM gl_accounts WHERE id = $1
                    UNION ALL
                    SELECT c.id FROM gl_accounts c JOIN d ON c.parent_id = d.id)
                 SELECT 1 FROM d WHERE id = $2`, [id, p.id]);
            if (cyc.rows.length) throw fail('এই পিতা বেছে নিলে অ্যাকাউন্ট-গাছে চক্র তৈরি হবে।', 'PARENT_CYCLE');
        }
        add('parent_id', input.parent_id || null);
    }

    // ধরন বা দিক বদল (লেনদেন থাকলে DB trigger আটকাবে; সিস্টেম অ্যাকাউন্টে এখানেই)
    if (input.type !== undefined && input.type !== cur.type) {
        if (cur.is_system) throw fail('সিস্টেমের ডিফল্ট অ্যাকাউন্টের ধরন বদলানো যায় না।', 'SYSTEM_ACCOUNT');
        if (!ACCOUNT_TYPES.includes(input.type)) throw fail('অ্যাকাউন্টের ধরন ঠিক নয়।', 'BAD_TYPE');
        add('type', input.type);
        if (input.normal_side === undefined) add('normal_side', NORMAL_SIDE_BY_TYPE[input.type]);
    }
    if (input.normal_side !== undefined && input.normal_side !== cur.normal_side) {
        if (cur.is_system) throw fail('সিস্টেমের ডিফল্ট অ্যাকাউন্টের দিক বদলানো যায় না।', 'SYSTEM_ACCOUNT');
        if (!['debit', 'credit'].includes(input.normal_side)) throw fail('স্বাভাবিক দিক debit বা credit হতে হবে।', 'BAD_SIDE');
        add('normal_side', input.normal_side);
    }

    if (!sets.length) return cur;
    try {
        await run(`UPDATE gl_accounts SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2`, vals);
    } catch (e) { throw mapDbError(e); }
    return getAccount(client, tenantId, id);
};

const deleteAccount = async (client, tenantId, id) => {
    const cur = await getAccount(client, tenantId, id);
    if (!cur) throw fail('অ্যাকাউন্ট পাওয়া যায়নি।', 'NOT_FOUND', 404);
    if (cur.is_system) throw fail('সিস্টেমের ডিফল্ট অ্যাকাউন্ট মোছা যায় না।', 'SYSTEM_ACCOUNT');
    const kids = await q(client)('SELECT 1 FROM gl_accounts WHERE parent_id = $1 LIMIT 1', [id]);
    if (kids.rows.length) throw fail('সাব-অ্যাকাউন্ট আছে — মোছা যাবে না।', 'ACCOUNT_IN_USE', 409);
    try {
        await q(client)('DELETE FROM gl_accounts WHERE tenant_id = $1 AND id = $2', [tenantId, id]);
    } catch (e) { throw mapDbError(e); }
    return cur;
};

/**
 * প্রতিটি অ্যাকাউন্টের ব্যালেন্স (শুধু পোস্টেড জার্নাল, asOf পর্যন্ত)।
 * হেডার অ্যাকাউন্টের ব্যালেন্স = সব বংশধরের net (debit − credit) যোগফল, হেডারের নিজের দিকে দেখানো।
 */
const getAccountBalances = async (client, tenantId, asOf) => {
    const date = asOf || todayBD();
    if (!isYmd(date)) throw fail('তারিখ ঠিক নয় (YYYY-MM-DD)।', 'BAD_DATE');
    const accounts = await listAccounts(client, tenantId);
    const sums = await q(client)(
        `SELECT l.account_id, COALESCE(SUM(l.debit),0) AS debit, COALESCE(SUM(l.credit),0) AS credit
           FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id
          WHERE l.tenant_id = $1 AND j.status = 'posted' AND j.entry_date <= $2
          GROUP BY l.account_id`, [tenantId, date]);
    const own = new Map(sums.rows.map(r => [r.account_id, { d: cents(r.debit), c: cents(r.credit) }]));

    const byId = new Map(accounts.map(a => [a.id, a]));
    const total = new Map(); // id → { d, c } (নিজ + বংশধর)
    for (const a of accounts) {
        const o = own.get(a.id);
        if (!o) continue;
        let cur = a;
        const seen = new Set();
        while (cur && !seen.has(cur.id)) {
            seen.add(cur.id);
            const t = total.get(cur.id) || { d: 0, c: 0 };
            t.d += o.d; t.c += o.c; total.set(cur.id, t);
            cur = cur.parent_id ? byId.get(cur.parent_id) : null;
        }
    }
    return accounts.map(a => {
        const t = total.get(a.id) || { d: 0, c: 0 };
        const net = t.d - t.c;
        return {
            ...a,
            debit:   t.d / 100,
            credit:  t.c / 100,
            balance: (a.normal_side === 'debit' ? net : -net) / 100,
        };
    });
};

// ============================================================
// ৩. পিরিয়ড
// ============================================================

const ensurePeriod = async (client, tenantId, ymd) => {
    const run = q(client);
    const b = monthBounds(ymd);
    await run(
        `INSERT INTO gl_periods (tenant_id, name, fiscal_year, start_date, end_date)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id, start_date) DO NOTHING`,
        [tenantId, b.name, fiscalYearOf(ymd), b.start, b.end]);
    const r = await run('SELECT * FROM gl_periods WHERE tenant_id = $1 AND start_date = $2', [tenantId, b.start]);
    return r.rows[0];
};

const listPeriods = async (client, tenantId, fiscalYear) => {
    const r = await q(client)(
        `SELECT id, name, fiscal_year, to_char(start_date,'YYYY-MM-DD') AS start_date,
                to_char(end_date,'YYYY-MM-DD') AS end_date, status, closed_at
           FROM gl_periods
          WHERE tenant_id = $1 ${fiscalYear ? 'AND fiscal_year = $2' : ''}
          ORDER BY start_date DESC`,
        fiscalYear ? [tenantId, fiscalYear] : [tenantId]);
    return r.rows;
};

/** একটি আর্থিক বছরের (জুলাই–জুন) ১২টি মাস তৈরি করে। startYear = জুলাইয়ের বছর। */
const generateFiscalYearPeriods = async (client, tenantId, startYear) => {
    const y = parseInt(startYear, 10);
    if (!Number.isInteger(y) || y < 2000 || y > 2100) throw fail('বছর ঠিক নয়।', 'BAD_YEAR');
    for (let i = 0; i < 12; i++) {
        const month = ((6 + i) % 12) + 1;             // জুলাই=7 … জুন=6
        const year  = month >= 7 ? y : y + 1;
        await ensurePeriod(client, tenantId, `${year}-${pad(month)}-01`);
    }
    return listPeriods(client, tenantId, `${y}-${pad((y + 1) % 100)}`);
};

// ============================================================
// ৪. জার্নাল
// ============================================================

/**
 * লাইন যাচাই ও স্বাভাবিকীকরণ। প্রতিটি লাইনে ঠিক এক পাশে (debit অথবা credit) অঙ্ক > ০ থাকতে হবে।
 * ফেরত: { lines, total } — total টাকায় (দশমিকসহ)।
 */
const normalizeLines = (rawLines, { allowSameAccountBothSides = false } = {}) => {
    if (!Array.isArray(rawLines) || rawLines.length < 2) throw fail('জার্নালে কমপক্ষে ২টি লাইন লাগবে।', 'TOO_FEW_LINES');
    if (rawLines.length > MAX_LINES) throw fail(`একটি জার্নালে সর্বোচ্চ ${MAX_LINES}টি লাইন দেওয়া যায়।`, 'TOO_MANY_LINES');

    let dSum = 0; let cSum = 0;
    const lines = rawLines.map((l, i) => {
        const debit  = cents(l.debit);
        const credit = cents(l.credit);
        const n = i + 1;
        if (!l.account_id) throw fail(`লাইন ${n}: অ্যাকাউন্ট বেছে নিন।`, 'NO_ACCOUNT');
        if (debit < 0 || credit < 0) throw fail(`লাইন ${n}: অঙ্ক ঋণাত্মক হতে পারে না।`, 'NEGATIVE_AMOUNT');
        if ((debit > 0) === (credit > 0)) throw fail(`লাইন ${n}: Debit অথবা Credit — ঠিক একটিতে অঙ্ক দিন।`, 'BAD_LINE_SIDE');
        dSum += debit; cSum += credit;
        return { account_id: l.account_id, debit: debit / 100, credit: credit / 100,
                 description: cleanText(l.description, 300), line_no: n };
    });
    if (!allowSameAccountBothSides) {
        const dr = new Set(lines.filter(l => l.debit > 0).map(l => l.account_id));
        if (lines.some(l => l.credit > 0 && dr.has(l.account_id))) {
            throw fail('একই অ্যাকাউন্ট একই জার্নালে Debit ও Credit দুই পাশে দেওয়া যাবে না।', 'SAME_ACCOUNT_BOTH_SIDES');
        }
    }
    if (dSum !== cSum) throw fail(`জার্নাল সমতুল নয়: Debit ${dSum / 100} ≠ Credit ${cSum / 100}`, 'UNBALANCED');
    if (dSum <= 0) throw fail('জার্নালের মোট অঙ্ক শূন্য হতে পারবে না।', 'ZERO_TOTAL');
    return { lines, total: dSum / 100 };
};

const assertPostableAccounts = async (client, tenantId, lines) => {
    const ids = [...new Set(lines.map(l => l.account_id))];
    const r = await q(client)(
        'SELECT id, code, name_bn, is_group, is_active FROM gl_accounts WHERE tenant_id = $1 AND id = ANY($2::uuid[])',
        [tenantId, ids]);
    const map = new Map(r.rows.map(a => [a.id, a]));
    for (const l of lines) {
        const a = map.get(l.account_id);
        if (!a) throw fail(`লাইন ${l.line_no}: অ্যাকাউন্ট পাওয়া যায়নি।`, 'ACCOUNT_NOT_FOUND', 404);
        if (a.is_group)   throw fail(`${a.code} ${a.name_bn} একটি হেডার — এতে সরাসরি পোস্ট করা যায় না।`, 'ACCOUNT_IS_GROUP');
        if (!a.is_active) throw fail(`${a.code} ${a.name_bn} নিষ্ক্রিয় — এতে পোস্ট করা যায় না।`, 'ACCOUNT_INACTIVE');
    }
};

const insertLines = async (client, tenantId, journalId, lines) => {
    const run = q(client);
    const params = [tenantId, journalId]; const rows = [];
    for (const l of lines) {
        params.push(l.line_no, l.account_id, l.debit, l.credit, l.description);
        const b = params.length - 4;
        rows.push(`($1,$2,$${b},$${b + 1},$${b + 2},$${b + 3},$${b + 4})`);
    }
    await run(
        `INSERT INTO gl_journal_lines (tenant_id, journal_id, line_no, account_id, debit, credit, description)
         VALUES ${rows.join(',')}`, params);
};

const getJournal = async (client, tenantId, id) => {
    const run = q(client);
    const h = await run(
        `SELECT j.id, j.voucher_no, j.voucher_type, to_char(j.entry_date,'YYYY-MM-DD') AS entry_date,
                j.description, j.status, j.source_table, j.source_id, j.reverses_id,
                j.created_by, j.posted_by, j.posted_at, j.created_at, j.period_id,
                p.name AS period_name, p.status AS period_status,
                COALESCE(cu.name_bn, cu.name_en) AS created_by_name, COALESCE(pu.name_bn, pu.name_en) AS posted_by_name,
                rv.voucher_no AS reverses_voucher_no,
                rb.id AS reversed_by_id, rb.voucher_no AS reversed_by_voucher_no
           FROM gl_journals j
           LEFT JOIN gl_periods p  ON p.id  = j.period_id
           LEFT JOIN users cu      ON cu.id = j.created_by
           LEFT JOIN users pu      ON pu.id = j.posted_by
           LEFT JOIN gl_journals rv ON rv.id = j.reverses_id
           LEFT JOIN gl_journals rb ON rb.reverses_id = j.id
          WHERE j.tenant_id = $1 AND j.id = $2`, [tenantId, id]);
    if (!h.rows[0]) return null;
    const l = await run(
        `SELECT l.id, l.line_no, l.account_id, a.code AS account_code, a.name_bn AS account_name,
                l.debit, l.credit, l.description
           FROM gl_journal_lines l JOIN gl_accounts a ON a.id = l.account_id
          WHERE l.journal_id = $1 ORDER BY l.line_no`, [id]);
    const lines = l.rows.map(r => ({ ...r, debit: round2(r.debit), credit: round2(r.credit) }));
    const total = lines.reduce((s, x) => s + cents(x.debit), 0) / 100;
    return { ...h.rows[0], lines, total };
};

/**
 * নতুন জার্নাল (ড্রাফট) তৈরি; post: true হলে সাথে সাথে পোস্ট।
 * source* দেওয়া থাকলে (ধাপ ২-এর অটো-পোস্টিং) একই উৎস + revision দ্বিতীয়বার লেখা যাবে না।
 */
const createJournal = async (client, tenantId, input, userId, { allowedTypes = MANUAL_VOUCHER_TYPES } = {}) => {
    const entryDate = input.entry_date || todayBD();
    if (!isYmd(entryDate)) throw fail('তারিখ ঠিক নয় (YYYY-MM-DD)।', 'BAD_DATE');
    const voucherType = input.voucher_type || 'journal';
    if (!allowedTypes.includes(voucherType)) throw fail('এই ভাউচার ধরন এখানে তৈরি করা যায় না।', 'BAD_VOUCHER_TYPE');

    const { lines } = normalizeLines(input.lines, { allowSameAccountBothSides: ['auto', 'reversal'].includes(voucherType) });
    await assertPostableAccounts(client, tenantId, lines);
    const period = await ensurePeriod(client, tenantId, entryDate);

    let ins;
    try {
        ins = await q(client)(
            `INSERT INTO gl_journals
                (tenant_id, voucher_type, entry_date, period_id, description, status,
                 source_table, source_id, revision, reverses_id, created_by)
             VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10)
             RETURNING id`,
            [tenantId, voucherType, entryDate, period.id, cleanText(input.description, 1000),
             input.source_table || null, input.source_id == null ? null : String(input.source_id),
             input.revision || 1, input.reverses_id || null, userId || null]);
    } catch (e) {
        if (e.code === '23505') {
            if (/uq_gl_journals_opening/.test(e.constraint || '')) throw fail('এই tenant-এর Opening জার্নাল আগেই আছে।', 'OPENING_EXISTS', 409);
            if (/uq_gl_journals_source_revision/.test(e.constraint || '')) throw fail('এই উৎসের জার্নাল আগেই লেখা হয়েছে।', 'DUPLICATE_SOURCE', 409);
            if (/uq_gl_journals_reverses/.test(e.constraint || '')) throw fail('এই জার্নাল আগেই উল্টানো হয়েছে।', 'ALREADY_REVERSED', 409);
        }
        throw e;
    }
    const id = ins.rows[0].id;
    await insertLines(client, tenantId, id, lines);

    if (input.post) await postJournal(client, tenantId, id, userId);
    return getJournal(client, tenantId, id);
};

const lockJournal = async (client, tenantId, id) => {
    const r = await q(client)(
        'SELECT id, status, voucher_type, entry_date, period_id FROM gl_journals WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
        [tenantId, id]);
    if (!r.rows[0]) throw fail('জার্নাল পাওয়া যায়নি।', 'NOT_FOUND', 404);
    return r.rows[0];
};

const updateDraftJournal = async (client, tenantId, id, input) => {
    const cur = await lockJournal(client, tenantId, id);
    if (cur.status !== 'draft') throw fail('শুধু ড্রাফট জার্নাল সম্পাদনা করা যায়।', 'NOT_DRAFT', 409);

    const sets = []; const vals = [tenantId, id];
    const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };

    if (input.entry_date !== undefined) {
        if (!isYmd(input.entry_date)) throw fail('তারিখ ঠিক নয় (YYYY-MM-DD)।', 'BAD_DATE');
        const period = await ensurePeriod(client, tenantId, input.entry_date);
        add('entry_date', input.entry_date); add('period_id', period.id);
    }
    if (input.description !== undefined) add('description', cleanText(input.description, 1000));
    if (input.voucher_type !== undefined) {
        if (!MANUAL_VOUCHER_TYPES.includes(input.voucher_type)) throw fail('ভাউচার ধরন ঠিক নয়।', 'BAD_VOUCHER_TYPE');
        add('voucher_type', input.voucher_type);
    }

    if (input.lines !== undefined) {
        const { lines } = normalizeLines(input.lines);
        await assertPostableAccounts(client, tenantId, lines);
        await q(client)('DELETE FROM gl_journal_lines WHERE journal_id = $1', [id]);
        await insertLines(client, tenantId, id, lines);
    }
    if (sets.length) await q(client)(`UPDATE gl_journals SET ${sets.join(', ')} WHERE tenant_id = $1 AND id = $2`, vals);
    return getJournal(client, tenantId, id);
};

const deleteDraftJournal = async (client, tenantId, id) => {
    const cur = await lockJournal(client, tenantId, id);
    if (cur.status !== 'draft') throw fail('পোস্টেড জার্নাল মোছা যায় না — উল্টো জার্নাল (reversal) দিন।', 'NOT_DRAFT', 409);
    await q(client)('DELETE FROM gl_journals WHERE tenant_id = $1 AND id = $2', [tenantId, id]);
    return { id };
};

const nextVoucherNo = async (client, tenantId, type, fiscalYear) => {
    const prefix = VOUCHER_PREFIX[type] || 'JV';
    const r = await q(client)(
        `INSERT INTO gl_voucher_counters (tenant_id, prefix, fiscal_year, last_no)
         VALUES ($1,$2,$3,1)
         ON CONFLICT (tenant_id, prefix, fiscal_year)
         DO UPDATE SET last_no = gl_voucher_counters.last_no + 1
         RETURNING last_no`, [tenantId, prefix, fiscalYear]);
    return `${prefix}-${fiscalYear}-${String(r.rows[0].last_no).padStart(6, '0')}`;
};

/** ড্রাফট → পোস্টেড। ভাউচার নম্বর বসে; Debit=Credit ও পিরিয়ড খোলা কিনা DB trigger-ও যাচাই করে। */
const postJournal = async (client, tenantId, id, userId) => {
    const cur = await lockJournal(client, tenantId, id);
    if (cur.status !== 'draft') throw fail('জার্নাল আগেই পোস্ট করা হয়েছে।', 'ALREADY_POSTED', 409);

    const entryDate = typeof cur.entry_date === 'string'
        ? cur.entry_date.slice(0, 10)
        : new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(cur.entry_date);
    const period = await ensurePeriod(client, tenantId, entryDate);
    if (period.status !== 'open') throw fail(`পিরিয়ড ${period.name} বন্ধ — এই তারিখে পোস্ট করা যাবে না।`, 'PERIOD_CLOSED', 409);

    // লাইনের অ্যাকাউন্ট এখনো পোস্টযোগ্য কিনা (ড্রাফট তৈরির পরে নিষ্ক্রিয় হতে পারে)
    const ls = await q(client)(
        'SELECT line_no, account_id FROM gl_journal_lines WHERE journal_id = $1 ORDER BY line_no', [id]);
    await assertPostableAccounts(client, tenantId, ls.rows);

    const voucherNo = await nextVoucherNo(client, tenantId, cur.voucher_type, period.fiscal_year);
    try {
        await q(client)(
            `UPDATE gl_journals
                SET status = 'posted', voucher_no = $3, period_id = $4, posted_by = $5, posted_at = NOW()
              WHERE tenant_id = $1 AND id = $2`,
            [tenantId, id, voucherNo, period.id, userId || null]);
    } catch (e) {
        // Opening/source-revision ইউনিক ইনডেক্স পোস্টের মুহূর্তে (status = 'posted') কার্যকর হয়
        if (e.code === '23505') {
            if (/uq_gl_journals_opening/.test(e.constraint || '')) throw fail('এই tenant-এর Opening জার্নাল আগেই পোস্ট করা আছে।', 'OPENING_EXISTS', 409);
            if (/uq_gl_journals_reverses/.test(e.constraint || '')) throw fail('এই জার্নাল আগেই উল্টানো হয়েছে।', 'ALREADY_REVERSED', 409);
        }
        throw e;
    }
    return getJournal(client, tenantId, id);
};

/**
 * পোস্টেড জার্নাল উল্টানো: Debit/Credit অদলবদল করে নতুন 'reversal' জার্নাল পোস্ট হয়।
 * মূল জার্নাল অক্ষত থাকে। একটি জার্নাল একবারই উল্টানো যায়; উল্টো জার্নালকে আবার উল্টানো যায় না।
 */
const reverseJournal = async (client, tenantId, id, { entryDate, reason } = {}, userId) => {
    const cur = await lockJournal(client, tenantId, id);
    if (cur.status !== 'posted') throw fail('শুধু পোস্টেড জার্নাল উল্টানো যায়।', 'NOT_POSTED', 409);
    if (cur.voucher_type === 'reversal') throw fail('উল্টো জার্নালকে আবার উল্টানো যায় না — নতুন জার্নাল দিন।', 'REVERSAL_OF_REVERSAL', 409);

    const orig = await getJournal(client, tenantId, id);
    if (orig.reversed_by_id) throw fail(`এই জার্নাল আগেই উল্টানো হয়েছে (${orig.reversed_by_voucher_no})।`, 'ALREADY_REVERSED', 409);

    const date = entryDate || todayBD();
    const note = cleanText(reason, 500);
    const created = await createJournal(client, tenantId, {
        entry_date: date,
        voucher_type: 'reversal',
        description: `উল্টো এন্ট্রি: ${orig.voucher_no}${note ? ` — ${note}` : ''}`,
        reverses_id: id,
        lines: orig.lines.map(l => ({
            account_id: l.account_id, debit: l.credit, credit: l.debit, description: l.description,
        })),
        post: true,
    }, userId, { allowedTypes: ['reversal'] });
    return created;
};

const listJournals = async (client, tenantId, f = {}) => {
    const where = ['j.tenant_id = $1']; const params = [tenantId];
    const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
    if (f.from)   { if (!isYmd(f.from)) throw fail('শুরুর তারিখ ঠিক নয়।', 'BAD_DATE'); add('j.entry_date >= ?', f.from); }
    if (f.to)     { if (!isYmd(f.to))   throw fail('শেষ তারিখ ঠিক নয়।', 'BAD_DATE');   add('j.entry_date <= ?', f.to); }
    if (f.status) add('j.status = ?', f.status);
    if (f.type)   add('j.voucher_type = ?', f.type);
    if (f.account_id) add('EXISTS (SELECT 1 FROM gl_journal_lines x WHERE x.journal_id = j.id AND x.account_id = ?)', f.account_id);
    if (f.q) {
        params.push(`%${String(f.q).trim().slice(0, 100)}%`);
        where.push(`(j.voucher_no ILIKE $${params.length} OR j.description ILIKE $${params.length})`);
    }
    const limit  = Math.min(Math.max(parseInt(f.limit, 10) || 30, 1), 200);
    const page   = Math.max(parseInt(f.page, 10) || 1, 1);
    const offset = (page - 1) * limit;

    const cnt = await q(client)(`SELECT COUNT(*)::int AS n FROM gl_journals j WHERE ${where.join(' AND ')}`, params);
    const rows = await q(client)(
        `SELECT j.id, j.voucher_no, j.voucher_type, to_char(j.entry_date,'YYYY-MM-DD') AS entry_date,
                j.description, j.status, j.source_table, j.reverses_id, j.created_at, j.posted_at,
                (SELECT COALESCE(SUM(debit),0) FROM gl_journal_lines WHERE journal_id = j.id) AS total,
                (SELECT COUNT(*)::int FROM gl_journal_lines WHERE journal_id = j.id) AS line_count,
                EXISTS (SELECT 1 FROM gl_journals r WHERE r.reverses_id = j.id) AS is_reversed
           FROM gl_journals j
          WHERE ${where.join(' AND ')}
          ORDER BY j.entry_date DESC, j.created_at DESC
          LIMIT ${limit} OFFSET ${offset}`, params);
    return {
        rows: rows.rows.map(r => ({ ...r, total: round2(r.total) })),
        pagination: { page, limit, total: cnt.rows[0].n, totalPages: Math.max(1, Math.ceil(cnt.rows[0].n / limit)) },
    };
};

// ============================================================
// ৫. General Ledger রিপোর্ট
// ============================================================

/**
 * একটি অ্যাকাউন্টের লেজার (শুধু পোস্টেড)। হেডার অ্যাকাউন্ট হলে সব বংশধর মিলিয়ে।
 * opening = from-এর আগের ব্যালেন্স; প্রতি সারিতে চলমান ব্যালেন্স অ্যাকাউন্টের স্বাভাবিক দিকে।
 */
const getLedger = async (client, tenantId, accountId, { from, to, page, limit } = {}) => {
    const account = await getAccount(client, tenantId, accountId);
    if (!account) throw fail('অ্যাকাউন্ট পাওয়া যায়নি।', 'NOT_FOUND', 404);

    const end = to || todayBD();
    const fiscalStart = `${fiscalYearOf(end).slice(0, 4)}-07-01`;
    const start = from || fiscalStart;
    if (!isYmd(start) || !isYmd(end)) throw fail('তারিখ ঠিক নয় (YYYY-MM-DD)।', 'BAD_DATE');
    if (start > end) throw fail('শুরুর তারিখ শেষ তারিখের পরে হতে পারে না।', 'BAD_DATE');

    const sign = account.normal_side === 'debit' ? 1 : -1;
    const lim  = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
    const pg   = Math.max(parseInt(page, 10) || 1, 1);

    const TREE = `WITH RECURSIVE tree AS (
                    SELECT id FROM gl_accounts WHERE tenant_id = $1 AND id = $2
                    UNION ALL
                    SELECT c.id FROM gl_accounts c JOIN tree t ON c.parent_id = t.id
                  )`;

    const open = await q(client)(
        `${TREE}
         SELECT COALESCE(SUM(l.debit),0) AS d, COALESCE(SUM(l.credit),0) AS c
           FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id
          WHERE l.tenant_id = $1 AND j.status = 'posted' AND j.entry_date < $3
            AND l.account_id IN (SELECT id FROM tree)`, [tenantId, accountId, start]);
    const openingNet   = cents(open.rows[0].d) - cents(open.rows[0].c);
    const openingBal   = (sign * openingNet) / 100;

    const tot = await q(client)(
        `${TREE}
         SELECT COALESCE(SUM(l.debit),0) AS d, COALESCE(SUM(l.credit),0) AS c, COUNT(*)::int AS n
           FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id
          WHERE l.tenant_id = $1 AND j.status = 'posted' AND j.entry_date BETWEEN $3 AND $4
            AND l.account_id IN (SELECT id FROM tree)`, [tenantId, accountId, start, end]);
    const totalDebit  = cents(tot.rows[0].d);
    const totalCredit = cents(tot.rows[0].c);

    const rows = await q(client)(
        `${TREE},
         ledger AS (
            SELECT j.id AS journal_id, j.voucher_no, j.voucher_type,
                   to_char(j.entry_date,'YYYY-MM-DD') AS entry_date,
                   j.description AS journal_description, l.description AS line_description,
                   a.code AS account_code, a.name_bn AS account_name, l.debit, l.credit,
                   SUM(l.debit - l.credit) OVER (
                       ORDER BY j.entry_date, j.posted_at, j.voucher_no, l.line_no
                       ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_net,
                   j.entry_date AS d0, j.posted_at AS p0, l.line_no AS ln
              FROM gl_journal_lines l
              JOIN gl_journals j ON j.id = l.journal_id
              JOIN gl_accounts a ON a.id = l.account_id
             WHERE l.tenant_id = $1 AND j.status = 'posted' AND j.entry_date BETWEEN $3 AND $4
               AND l.account_id IN (SELECT id FROM tree)
         )
         SELECT * FROM ledger ORDER BY d0, p0, voucher_no, ln
          LIMIT ${lim} OFFSET ${(pg - 1) * lim}`, [tenantId, accountId, start, end]);

    const openingCents = openingNet;
    const mapped = rows.rows.map(r => ({
        journal_id: r.journal_id, voucher_no: r.voucher_no, voucher_type: r.voucher_type,
        entry_date: r.entry_date, description: r.line_description || r.journal_description,
        account_code: r.account_code, account_name: r.account_name,
        debit: round2(r.debit), credit: round2(r.credit),
        balance: (sign * (openingCents + cents(r.running_net))) / 100,
    }));

    return {
        account,
        from: start, to: end,
        opening_balance: openingBal,
        total_debit:  totalDebit / 100,
        total_credit: totalCredit / 100,
        closing_balance: (sign * (openingCents + totalDebit - totalCredit)) / 100,
        rows: mapped,
        pagination: { page: pg, limit: lim, total: tot.rows[0].n, totalPages: Math.max(1, Math.ceil(tot.rows[0].n / lim)) },
    };
};

module.exports = {
    ACCOUNT_TYPES, NORMAL_SIDE_BY_TYPE, CASH_ACCOUNTS, MANUAL_VOUCHER_TYPES, VOUCHER_PREFIX, DEFAULT_COA,
    fiscalYearOf, monthBounds, normalizeLines, todayBD,
    ensureChartOfAccounts, listAccounts, getAccount, createAccount, updateAccount, deleteAccount, getAccountBalances,
    ensurePeriod, listPeriods, generateFiscalYearPeriods,
    createJournal, getJournal, listJournals, updateDraftJournal, deleteDraftJournal, postJournal, reverseJournal,
    getLedger,
};
