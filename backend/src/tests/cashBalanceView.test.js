/** cashBalanceView.test.js — ড্যাশবোর্ড ক্যাশ কার্ড: লেজার উৎস, তুলনা, ফলব্যাক */
jest.mock('../services/cashLedger.service', () => ({
    getBalanceByCategory: jest.fn(),
    getBalancesByAccount: jest.fn(),
    ACCOUNTS: ['cash', 'bkash', 'nagad', 'rocket', 'bank', 'sr_holding'],
}));
const svc = require('../services/cashLedger.service');
const { resolveCashBalance, buildLedgerCashData, cashSource } = require('../services/cashBalanceView.service');

const legacy = {
    since: '2026-12-01', balance: -7764, total_in: 23396, total_out: 31160,
    in_parts: { cash_sales: 11980, collections: 11416, shortage_payments: 0 },
    out_parts: { expenses: 6660, supplier_payments: 24000, salaries: 0, salary_advances: 500 },
    collections_count: 7, today: { cash_in: 0, expense: 0 },
};
const allTime = [
    { category: 'cash_sale', net: 11980 }, { category: 'collection', net: 11416 },
    { category: 'expense', net: -6660 }, { category: 'supplier_payment', net: -24000 },
    { category: 'salary_advance', net: -500 },
];
const accounts = { cash: { balance: -7764 }, bkash: { balance: 0 }, nagad: { balance: 0 }, rocket: { balance: 0 }, bank: { balance: 0 }, sr_holding: { balance: 0 } };

beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.CASH_SOURCE;
    svc.getBalanceByCategory.mockImplementation(async (t, o) => o.account === 'sr_holding' ? [] : (o.from ? [] : allTime));
    svc.getBalancesByAccount.mockResolvedValue(accounts);
});

describe('buildLedgerCashData', () => {
    test('পুরনো কার্ডের একই আকারে, ঠিক অংকে', async () => {
        const d = await buildLedgerCashData('T', '2026-12-01');
        expect(d.balance).toBe(-7764);
        expect(d.total_in).toBe(23396);
        expect(d.total_out).toBe(31160);
        expect(d.in_parts).toEqual({ cash_sales: 11980, collections: 11416, shortage_payments: 0 });
        expect(d.out_parts).toEqual({ expenses: 6660, supplier_payments: 24000, salaries: 0, salary_advances: 500 });
        expect(d.accounts.cash).toBe(-7764);
    });

    test('বাতিল এন্ট্রি নেট হয়ে খরচের অংক কমে (৬৬৬০ − ১০০০ বাতিল)', async () => {
        svc.getBalanceByCategory.mockImplementation(async (t, o) => o.account === 'sr_holding' ? [] : (o.from ? [] : [{ category: 'expense', net: -5660 }]));
        const d = await buildLedgerCashData('T', '2026-12-01');
        expect(d.out_parts.expenses).toBe(5660);
        expect(d.balance).toBe(-5660);
    });

    test('opening ও adjustment আলাদা দেখায় এবং ব্যালেন্সে ধরা হয়', async () => {
        svc.getBalanceByCategory.mockImplementation(async (t, o) => o.account === 'sr_holding' ? [] : (o.from ? [] : [
            { category: 'opening', net: 10000 }, { category: 'adjustment', net: -300 }, { category: 'cash_sale', net: 500 },
        ]));
        const d = await buildLedgerCashData('T', '2026-12-01');
        expect(d.opening_and_adjustments).toBe(9700);
        expect(d.balance).toBe(10200);
        expect(d.total_in).toBe(10200);
        expect(d.total_out).toBe(0);
    });

    test('ঋণাত্মক অ্যাডজাস্টমেন্ট total_out-এ যায়, ব্যালেন্স = in − out', async () => {
        svc.getBalanceByCategory.mockImplementation(async (t, o) => o.account === 'sr_holding' ? [] : (o.from ? [] : [
            { category: 'adjustment', net: -300 }, { category: 'cash_sale', net: 500 },
        ]));
        const d = await buildLedgerCashData('T', '2026-12-01');
        expect(d.total_out).toBe(300);
        expect(d.balance).toBe(200);
    });

    test('আজকের ঢোকা/খরচ আজকের তারিখ ফিল্টারে আসে', async () => {
        svc.getBalanceByCategory.mockImplementation(async (t, o) => o.account === 'sr_holding' ? [] : (o.from
            ? [{ category: 'cash_sale', net: 700 }, { category: 'credit_payment', net: 100 }, { category: 'expense', net: -250 }]
            : allTime));
        const d = await buildLedgerCashData('T', '2026-12-01');
        expect(d.today).toEqual({ cash_in: 800, expense: 250 });
        const todayCall = svc.getBalanceByCategory.mock.calls.find(c => c[1].from);
        expect(todayCall[1].from).toBe(todayCall[1].upTo);
    });
});

describe('SR-এর হাতের নগদ (sr_holding)', () => {
    test('মোট = নগদ + SR-এর হাত; আলাদা ভাগও আসে; সেটেলমেন্ট ঘাটতি বেরোনোয় যায়', async () => {
        svc.getBalanceByCategory.mockImplementation(async (t, o) => {
            if (o.from) return [];
            return o.account === 'sr_holding'
                ? [{ category: 'collection', net: 800 }, { category: 'sr_settlement', net: -1000 }]   // ১০০০ খালাস, ৮০০ আদায় ঢুকেছিল... নেট −২০০
                : [{ category: 'cash_sale', net: 5000 }, { category: 'sr_settlement', net: 900 }];     // জমা ৯০০
        });
        svc.getBalancesByAccount.mockResolvedValue({ ...accounts, cash: { balance: 5900 }, sr_holding: { balance: -200 } });
        const d = await buildLedgerCashData('T', '2026-12-01');
        expect(d.in_parts.cash_sales).toBe(5000);
        expect(d.in_parts.collections).toBe(800);
        expect(d.sr_settlement_net).toBe(-100);          // −১০০০ + ৯০০ = ঘাটতি ১০০
        expect(d.total_out).toBe(100);
        expect(d.balance).toBe(5700);                     // ৫০০০ + ৮০০ − ১০০
        expect(d.sr_holding).toBe(-200);
        expect(d.company_cash).toBe(5900);
    });
});

describe('resolveCashBalance', () => {
    test('ডিফল্ট (legacy): পুরনো সংখ্যা দেখায়, তুলনা সহ', async () => {
        const r = await resolveCashBalance({ tenantId: 'T', since: '2026-12-01', legacyData: legacy });
        expect(r.source).toBe('legacy');
        expect(r.balance).toBe(legacy.balance);
        expect(r.compare).toEqual({ legacy_balance: -7764, ledger_balance: -7764, diff: 0 });
    });

    test('ledger: লেজারের সংখ্যা দেখায়, পুরনো ফিল্ড (collections_count) রেখে', async () => {
        process.env.CASH_SOURCE = 'ledger';
        const r = await resolveCashBalance({ tenantId: 'T', since: '2026-12-01', legacyData: { ...legacy, balance: -7000 } });
        expect(r.source).toBe('ledger');
        expect(r.balance).toBe(-7764);
        expect(r.collections_count).toBe(7);
        expect(r.compare.diff).toBe(-764);   // লেজার − পুরনো
    });

    test('CASH_SOURCE-এ ভুল মান → legacy', () => {
        process.env.CASH_SOURCE = 'banana';
        expect(cashSource()).toBe('legacy');
        process.env.CASH_SOURCE = ' LEDGER ';
        expect(cashSource()).toBe('ledger');
    });

    test('লেজার ব্যর্থ হলে legacy ফেরত, ledger চাইলে source_fallback জানায় — কার্ড ভাঙে না', async () => {
        svc.getBalanceByCategory.mockRejectedValue(new Error('db'));
        process.env.CASH_SOURCE = 'ledger';
        const r = await resolveCashBalance({ tenantId: 'T', since: '2026-12-01', legacyData: legacy });
        expect(r.source).toBe('legacy');
        expect(r.source_fallback).toBe(true);
        expect(r.ledger_error).toBe(true);
        expect(r.balance).toBe(-7764);
        expect(r.compare).toBeNull();
    });
});
