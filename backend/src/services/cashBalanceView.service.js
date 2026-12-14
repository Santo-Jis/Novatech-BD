// ড্যাশবোর্ডের ক্যাশ কার্ডের সংখ্যা — লেজার থেকে বানানো, পুরনো হিসাবের JSON-এর একই আকারে।
// কোন উৎস দেখানো হবে ঠিক হয় Render env CASH_SOURCE=legacy|ledger দিয়ে (ডিফল্ট legacy)।
// দুই সংখ্যাই সবসময় হিসাব হয়, তাই কার্ডে `compare` দিয়ে ফারাক দেখা যায় — লেজারে ওঠা নিশ্চিত হওয়ার পর ledger-এ যাওয়া নিরাপদ।
const { getBalanceByCategory, getBalancesByAccount, ACCOUNTS } = require('./cashLedger.service');

const round2 = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const todayBD = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });

const cashSource = () => (String(process.env.CASH_SOURCE || 'legacy').trim().toLowerCase() === 'ledger' ? 'ledger' : 'legacy');

/**
 * নগদ অ্যাকাউন্টের ব্যালেন্স ও ক্যাটাগরিভিত্তিক ভাগ, পুরনো কার্ডের JSON আকারে।
 * উল্টো এন্ট্রি নিজ নিজ ক্যাটাগরিতে নেট হয়ে যায়, তাই বাতিল/সংশোধনে অংক ঠিক থাকে।
 */
const buildLedgerCashData = async (tenantId, since, runner) => {
    const today = todayBD();
    // কার্ডের মোট = নগদ + SR-এর হাতের নগদ (পুরনো কার্ডের মতো সব নগদ একসাথে); আলাদা ভাগ sr_holding/company_cash-এ
    const merge = (a, b) => {
        const m = new Map();
        [...a, ...b].forEach(r => m.set(r.category, round2((m.get(r.category) || 0) + r.net)));
        return [...m].map(([category, net]) => ({ category, net }));
    };
    const [cashCat, srCat, cashToday, srToday, accounts] = await Promise.all([
        getBalanceByCategory(tenantId, { account: 'cash' }, runner),
        getBalanceByCategory(tenantId, { account: 'sr_holding' }, runner),
        getBalanceByCategory(tenantId, { account: 'cash', from: today, upTo: today }, runner),
        getBalanceByCategory(tenantId, { account: 'sr_holding', from: today, upTo: today }, runner),
        getBalancesByAccount(tenantId, {}, runner),
    ]);
    const byCat = merge(cashCat, srCat);
    const todayCat = merge(cashToday, srToday);
    const net = (rows, c) => rows.find(r => r.category === c)?.net || 0;

    const inParts = {
        cash_sales:        net(byCat, 'cash_sale'),
        collections:       round2(net(byCat, 'collection') + net(byCat, 'credit_payment')),
        shortage_payments: net(byCat, 'shortage_payment'),
    };
    // বেরোনোর ক্যাটাগরির নেট ঋণাত্মক — দেখানোর জন্য ধনাত্মক
    const outParts = {
        expenses:          round2(-net(byCat, 'expense')),
        supplier_payments: round2(-net(byCat, 'supplier_payment')),
        salaries:          round2(-net(byCat, 'salary')),
        salary_advances:   round2(-net(byCat, 'salary_advance')),
    };
    // শুরুর ব্যালেন্স ও ম্যানুয়াল অ্যাডজাস্টমেন্ট আলাদা, যাতে লুকিয়ে না থাকে
    const other = round2(net(byCat, 'opening') + net(byCat, 'adjustment') + net(byCat, 'person_lend') + net(byCat, 'person_repay') + net(byCat, 'sales_refund') + net(byCat, 'person_borrow') + net(byCat, 'person_payback'));   // ✅ Phase 3 — ব্যক্তির ধার/ফেরতও ধরা
    // সেটেলমেন্টে SR-এর খাতার নগদের চেয়ে কম জমা পড়লে ঘাটতি (ঋণাত্মক), বেশি হলে উদ্বৃত্ত — যোগ/বিয়োগে আলাদা দেখানো
    const srSettle = net(byCat, 'sr_settlement');

    const totalIn  = round2(Object.values(inParts).reduce((a, b) => a + b, 0)  + Math.max(other, 0) + Math.max(srSettle, 0));
    const totalOut = round2(Object.values(outParts).reduce((a, b) => a + b, 0) + Math.max(-other, 0) + Math.max(-srSettle, 0));
    const todayIn  = round2(net(todayCat, 'cash_sale') + net(todayCat, 'collection') + net(todayCat, 'credit_payment'));
    const todayExp = round2(-net(todayCat, 'expense'));

    return {
        since,
        balance:   round2(totalIn - totalOut),
        total_in:  totalIn,
        total_out: totalOut,
        in_parts:  inParts,
        out_parts: outParts,
        opening_and_adjustments: other,
        sr_settlement_net: srSettle,
        sr_holding:   accounts.sr_holding.balance,   // এখনো SR-এর হাতে (সেটেলমেন্ট হয়নি)
        company_cash: accounts.cash.balance,         // কোম্পানির নগদ (SR-এর হাতেরটা বাদে)
        today:     { cash_in: todayIn, expense: todayExp },
        accounts:  Object.fromEntries(ACCOUNTS.map(a => [a, accounts[a].balance])),
    };
};

/**
 * @param {object} legacyData - পুরনো হিসাবের data (admin.controller-এর getCashBalance-এর)
 * @returns {object} কার্ডে যাবে এমন data + source + compare
 */
const resolveCashBalance = async ({ tenantId, since, legacyData, source = cashSource(), runner }) => {
    let ledgerData = null;
    let ledgerError = null;
    try {
        ledgerData = await buildLedgerCashData(tenantId, since, runner);
    } catch (e) {
        ledgerError = e;
    }

    // লেজার উৎস চাওয়া হলেও লেজার ব্যর্থ হলে কার্ড ফাঁকা না করে পুরনো সংখ্যা দেখায় (এবং জানায়)
    const useLedger = source === 'ledger' && ledgerData;
    const base = useLedger ? { ...legacyData, ...ledgerData } : legacyData;

    return {
        ...base,
        source: useLedger ? 'ledger' : 'legacy',
        ...(source === 'ledger' && !ledgerData ? { source_fallback: true } : {}),
        compare: ledgerData && legacyData ? {
            legacy_balance: round2(legacyData.balance),
            ledger_balance: ledgerData.balance,
            diff:           round2(ledgerData.balance - legacyData.balance),
            // পুরনো হিসাবের জানা সীমাবদ্ধতা: ব্যাচ রাইট-অফ ও অগ্রিম খরচের কিস্তি নগদ থেকে কাটত — লেজারে কাটে না
        } : null,
        ...(ledgerError ? { ledger_error: true } : {}),
    };
};

module.exports = { buildLedgerCashData, resolveCashBalance, cashSource };
