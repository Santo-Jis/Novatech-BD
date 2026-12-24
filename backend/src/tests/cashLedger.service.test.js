/**
 * cashLedger.service.test.js — Layer 1 (DB ছাড়া, সব query mock)
 * postCash / reverseCash / getBalance-এর নিয়ম যাচাই।
 */
jest.mock('../config/db', () => ({ query: jest.fn() }));

const fs   = require('fs');
const path = require('path');
const { query } = require('../config/db');
const {
    postCash, reverseCash, getBalance, getBalancesByAccount, getBalanceByCategory, CATEGORIES, ACCOUNTS,
} = require('../services/cashLedger.service');

const T = 'tenant-1';
const makeClient = (...results) => {
    const q = jest.fn();
    results.forEach(r => q.mockResolvedValueOnce(r));
    return { query: q };
};
const rows = (...r) => ({ rows: r });
const base = { tenantId: T, entryDate: '2026-12-06', direction: 'out', amount: 500,
               category: 'salary_advance', sourceTable: 'salary_advances', sourceId: 'a1' };

beforeEach(() => jest.clearAllMocks());

describe('postCash — নতুন এন্ট্রি', () => {
    test('প্রথমবার revision 1 দিয়ে লেখে', async () => {
        const client = makeClient(rows(), rows({ id: 'L1', revision: 1 }));
        const r = await postCash(client, base);
        expect(r).toEqual({ entry: { id: 'L1', revision: 1 }, duplicate: false });
        const insertArgs = client.query.mock.calls[1][1];
        expect(insertArgs).toEqual([T, '2026-12-06', 'cash', 'out', 500, 'salary_advance',
                                    'salary_advances', 'a1', 1, null, null, null, null]);
    });

    test('অঙ্ক ০ বা ঋণাত্মক হলে কিছু লেখে না, query-ও করে না', async () => {
        const client = makeClient();
        expect(await postCash(client, { ...base, amount: 0 })).toBeNull();
        expect(await postCash(client, { ...base, amount: -5 })).toBeNull();
        expect(client.query).not.toHaveBeenCalled();
    });

    test('অঙ্ক ২ দশমিকে গোল হয়', async () => {
        const client = makeClient(rows(), rows({ id: 'L1' }));
        await postCash(client, { ...base, amount: 10.456 });
        expect(client.query.mock.calls[1][1][4]).toBe(10.46);
    });

    test('একই উৎস, একই দিক ও অঙ্ক আবার এলে আগেরটাই ফেরত (duplicate)', async () => {
        const existing = { id: 'L1', revision: 1, direction: 'out', amount: '500.00', reversed: false };
        const client = makeClient(rows(existing));
        const r = await postCash(client, base);
        expect(r).toEqual({ entry: existing, duplicate: true });
        expect(client.query).toHaveBeenCalledTimes(1); // INSERT হয়নি
    });

    test('একই উৎস ভিন্ন অঙ্কে, উল্টানো ছাড়া → CASH_LEDGER_CONFLICT', async () => {
        const existing = { id: 'L1', revision: 1, direction: 'out', amount: '500.00', reversed: false };
        const client = makeClient(rows(existing));
        await expect(postCash(client, { ...base, amount: 700 }))
            .rejects.toMatchObject({ code: 'CASH_LEDGER_CONFLICT' });
    });

    test('উল্টানোর পর আবার লিখলে revision বাড়ে', async () => {
        const existing = { id: 'L1', revision: 1, direction: 'out', amount: '500.00', reversed: true };
        const client = makeClient(rows(existing), rows({ id: 'L3', revision: 2 }));
        await postCash(client, { ...base, amount: 700 });
        expect(client.query.mock.calls[1][1][8]).toBe(2);
    });

    test('উৎস ছাড়া এন্ট্রি (opening/adjustment) সরাসরি লেখা যায়', async () => {
        const client = makeClient(rows({ id: 'O1' }));
        await postCash(client, { tenantId: T, entryDate: '2026-12-01', direction: 'in',
                                 amount: 25000, category: 'opening' });
        expect(client.query).toHaveBeenCalledTimes(1);
        expect(client.query.mock.calls[0][1].slice(6, 8)).toEqual([null, null]);
    });

    test('ভুল ইনপুট আটকায়', async () => {
        const client = makeClient();
        await expect(postCash(client, { ...base, direction: 'sideways' })).rejects.toMatchObject({ code: 'CASH_LEDGER_INVALID' });
        await expect(postCash(client, { ...base, category: 'lunch' })).rejects.toMatchObject({ code: 'CASH_LEDGER_INVALID' });
        await expect(postCash(client, { ...base, entryDate: '2026-02-30' })).rejects.toMatchObject({ code: 'CASH_LEDGER_INVALID' });
        await expect(postCash(client, { ...base, account: 'paypal' })).rejects.toMatchObject({ code: 'CASH_LEDGER_INVALID' });
        await expect(postCash(client, { ...base, tenantId: null })).rejects.toMatchObject({ code: 'CASH_LEDGER_INVALID' });
        await expect(postCash(client, { ...base, sourceId: null })).rejects.toMatchObject({ code: 'CASH_LEDGER_INVALID' });
        expect(client.query).not.toHaveBeenCalled();
    });
});

describe('reverseCash — উল্টো এন্ট্রি', () => {
    const latest = { id: 'L1', revision: 1, direction: 'out', amount: '500.00',
                     category: 'salary_advance', account: 'cash', reversed: false };

    test('উল্টো দিকে একই অঙ্ক, reverses_id সহ, আজকের তারিখে', async () => {
        const client = makeClient(rows(latest), rows({ id: 'R1' }));
        const r = await reverseCash(client, { tenantId: T, sourceTable: 'salary_advances',
                                              sourceId: 'a1', reason: 'অগ্রিম বাতিল', entryDate: '2026-12-07' });
        expect(r).toEqual({ id: 'R1' });
        const a = client.query.mock.calls[1][1];
        expect(a[1]).toBe('2026-12-07');
        expect(a[3]).toBe('in');        // out → in
        expect(a[4]).toBe(500);
        expect(a[8]).toBe(1);           // একই revision
        expect(a[9]).toBe('L1');        // reverses_id
        expect(a[10]).toContain('অগ্রিম বাতিল');
    });

    test('লেজারে এন্ট্রি না থাকলে null (কিছু লেখে না)', async () => {
        const client = makeClient(rows());
        expect(await reverseCash(client, { tenantId: T, sourceTable: 'x', sourceId: '1' })).toBeNull();
        expect(client.query).toHaveBeenCalledTimes(1);
    });

    test('আগেই উল্টানো থাকলে null — বারবার ডাকলে দুইবার উল্টায় না', async () => {
        const client = makeClient(rows({ ...latest, reversed: true }));
        expect(await reverseCash(client, { tenantId: T, sourceTable: 'x', sourceId: '1' })).toBeNull();
        expect(client.query).toHaveBeenCalledTimes(1);
    });

    test('in-এন্ট্রি উল্টালে out হয়', async () => {
        const client = makeClient(rows({ ...latest, direction: 'in' }), rows({ id: 'R2' }));
        await reverseCash(client, { tenantId: T, sourceTable: 'collections', sourceId: 'c1' });
        expect(client.query.mock.calls[1][1][3]).toBe('out');
    });
});

describe('getBalance', () => {
    test('ব্যালেন্স = in − out', async () => {
        query.mockResolvedValueOnce(rows({ total_in: '1000.50', total_out: '400.25' }));
        expect(await getBalance(T)).toEqual({ balance: 600.25, total_in: 1000.5, total_out: 400.25 });
        expect(query.mock.calls[0][1]).toEqual([T, 'cash', null, null]);
    });

    test('খালি লেজারে ০', async () => {
        query.mockResolvedValueOnce(rows({ total_in: '0', total_out: '0' }));
        expect((await getBalance(T)).balance).toBe(0);
    });

    test('খরচ বেশি হলে ব্যালেন্স ঋণাত্মক দেখায়, লুকায় না', async () => {
        query.mockResolvedValueOnce(rows({ total_in: '100', total_out: '350' }));
        expect((await getBalance(T)).balance).toBe(-250);
    });

    test('তারিখ ফিল্টার পাস হয়; ভুল তারিখ আটকায়', async () => {
        query.mockResolvedValueOnce(rows({ total_in: '0', total_out: '0' }));
        await getBalance(T, { from: '2026-12-01', upTo: '2026-12-06' });
        expect(query.mock.calls[0][1]).toEqual([T, 'cash', '2026-12-01', '2026-12-06']);
        await expect(getBalance(T, { upTo: 'কাল' })).rejects.toMatchObject({ code: 'CASH_LEDGER_INVALID' });
    });

    test('getBalanceByCategory প্রতি ক্যাটাগরির নেট দেয়', async () => {
        query.mockResolvedValueOnce(rows(
            { category: 'salary_advance', total_in: '0',   total_out: '500' },
            { category: 'collection',     total_in: '900', total_out: '0'   },
        ));
        const r = await getBalanceByCategory(T);
        expect(r).toEqual([
            { category: 'salary_advance', total_in: 0,   total_out: 500, net: -500 },
            { category: 'collection',     total_in: 900, total_out: 0,   net: 900 },
        ]);
    });
});

describe('একাধিক অ্যাকাউন্ট', () => {
    test('বিকাশ অ্যাকাউন্টে এন্ট্রি লেখা যায়', async () => {
        const client = makeClient(rows(), rows({ id: 'B1' }));
        await postCash(client, { ...base, account: 'bkash', sourceTable: 'supplier_payments', sourceId: 'p1', category: 'supplier_payment' });
        expect(client.query.mock.calls[1][1][2]).toBe('bkash');
    });

    test('getBalancesByAccount: লেনদেন না থাকা অ্যাকাউন্টও ০ দিয়ে আসে', async () => {
        query.mockResolvedValueOnce(rows(
            { account: 'cash',  total_in: '1000', total_out: '250' },
            { account: 'bank',  total_in: '0',    total_out: '4000' },
        ));
        const r = await getBalancesByAccount(T);
        expect(Object.keys(r)).toEqual(ACCOUNTS);
        expect(r.cash.balance).toBe(750);
        expect(r.bank.balance).toBe(-4000);
        expect(r.bkash).toEqual({ balance: 0, total_in: 0, total_out: 0 });
    });
});

describe('মাইগ্রেশন ফাইলের সুরক্ষা', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../../../database/history/migration_cash_ledger.sql'), 'utf8');
    const srSql = fs.readFileSync(path.join(__dirname, '../../../database/history/migration_sr_holding.sql'), 'utf8');

    test('বারবার চালানো নিরাপদ (IF NOT EXISTS / OR REPLACE)', () => {
        expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS cash_ledger/);
        expect(sql).toMatch(/CREATE OR REPLACE FUNCTION cash_ledger_block_changes/);
        expect(sql).toMatch(/DROP TRIGGER IF EXISTS trg_cash_ledger_immutable/);
    });

    test('বদলানো/মোছা আটকানোর trigger ও RLS আছে', () => {
        expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON cash_ledger/);
        expect(sql).toMatch(/ALTER TABLE cash_ledger ENABLE ROW LEVEL SECURITY/);
    });

    test('সার্ভিসের সব account ধাপ ২-এর CHECK-এ আছে', () => {
        const s2 = fs.readFileSync(path.join(__dirname, '../../../database/history/migration_cash_ledger_backfill.sql'), 'utf8');
        ACCOUNTS.forEach(a => expect(s2 + srSql).toContain(`'${a}'`));
    });

    test('সার্ভিসের সব category মাইগ্রেশনের CHECK-এও আছে', () => {
        CATEGORIES.forEach(c => expect(sql + srSql + fs.readFileSync(path.join(__dirname, '../../../database/history/migration_gl_persons.sql'), 'utf8') + fs.readFileSync(path.join(__dirname, '../../../database/history/migration_sales_return_settlement.sql'), 'utf8') + fs.readFileSync(path.join(__dirname, '../../../database/history/migration_gl_loans.sql'), 'utf8')).toContain(`'${c}'`));
    });
});

describe('accountOf — পদ্ধতি → অ্যাকাউন্ট (SQL ফাংশনের সাথে এক)', () => {
    const { accountOf } = require('../services/cashLedger.service');
    test.each([
        ['cash', 'cash'], ['bkash', 'bkash'], ['nagad', 'nagad'], ['rocket', 'rocket'],
        ['bank', 'bank'], ['bank_transfer', 'bank'], [' BKash ', 'bkash'],
    ])('%s → %s', (m, a) => expect(accountOf(m)).toBe(a));
    test.each([['card'], ['paypal'], [''], [null], [undefined]])('%s → null (আটকাতে হবে)', (m) => expect(accountOf(m)).toBeNull());
    test('SQL ফাংশনে যে পদ্ধতিগুলো আছে সবই এখানেও আছে', () => {
        const sql = require('fs').readFileSync(require('path').join(__dirname, '../../../database/history/migration_cash_ledger_backfill.sql'), 'utf8');
        ['cash', 'bkash', 'nagad', 'rocket', 'bank', 'bank_transfer'].forEach(m => {
            expect(sql).toContain(`WHEN '${m}'`);
            expect(accountOf(m)).not.toBeNull();
        });
    });
});

describe('postCashByMethod — পদ্ধতি থেকে অ্যাকাউন্ট', () => {
    const { postCashByMethod } = require('../services/cashLedger.service');
    const args = { tenantId: T, entryDate: '2026-12-06', direction: 'out', amount: 300,
                   category: 'expense', sourceTable: 'expenses', sourceId: 'x1' };

    test('বিকাশ → bkash অ্যাকাউন্টে লেখে', async () => {
        const client = makeClient(rows(), rows({ id: 'L1' }));
        await postCashByMethod(client, { ...args, method: 'bkash' });
        expect(client.query.mock.calls[1][1][2]).toBe('bkash');
    });

    test('পদ্ধতি ফাঁকা → নগদ', async () => {
        const client = makeClient(rows(), rows({ id: 'L1' }));
        await postCashByMethod(client, { ...args, method: null });
        expect(client.query.mock.calls[1][1][2]).toBe('cash');
    });

    test('অচেনা পদ্ধতি (card) → কিছু লেখে না, null', async () => {
        const client = makeClient();
        expect(await postCashByMethod(client, { ...args, method: 'card' })).toBeNull();
        expect(client.query).not.toHaveBeenCalled();
    });

    test('চেক দিলে (out) → ব্যাংক অ্যাকাউন্ট থেকে বেরোয়', async () => {
        const client = makeClient(rows(), rows({ id: 'L1' }));
        await postCashByMethod(client, { ...args, method: 'cheque' });
        expect(client.query.mock.calls[1][1][2]).toBe('bank');
    });

    test('other → নগদ', async () => {
        const client = makeClient(rows(), rows({ id: 'L1' }));
        await postCashByMethod(client, { ...args, method: 'other' });
        expect(client.query.mock.calls[1][1][2]).toBe('cash');
    });

    test('গ্রাহকের চেক পেলে (in) → ক্লিয়ার না হওয়া পর্যন্ত লেজারে ওঠে না', async () => {
        const client = makeClient();
        expect(await postCashByMethod(client, { ...args, direction: 'in', method: 'cheque' })).toBeNull();
        expect(client.query).not.toHaveBeenCalled();
    });

    test('হিসাব শুরুর (১ ডিসেম্বর) আগের তারিখ → লেখে না', async () => {
        const client = makeClient();
        expect(await postCashByMethod(client, { ...args, method: 'cash', entryDate: '2026-11-30' })).toBeNull();
        expect(client.query).not.toHaveBeenCalled();
    });

    test('pg-র Date অবজেক্ট তারিখ হিসেবে চলে', async () => {
        const client = makeClient(rows(), rows({ id: 'L1' }));
        await postCashByMethod(client, { ...args, method: 'cash', entryDate: new Date(2026, 11, 3) });
        expect(client.query.mock.calls[1][1][1]).toBe('2026-12-03');
    });
});
