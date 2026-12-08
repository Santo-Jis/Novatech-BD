/** srHolding.test.js — SR-এর হাতের নগদ: পোস্টিং রাউটিং, উল্টানো, সেটেলমেন্টে খালাস */
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../config/db', () => ({ query: jest.fn() }));
const { postCashByMethod, reverseCash, srWorkerOf } = require('../services/cashLedger.service');
const { releaseSettlementCash, getHeldCash } = require('../services/srHolding.service');

const T = 'T1';
const mkClient = (...results) => {
    const q = jest.fn();
    results.forEach(r => q.mockResolvedValueOnce(r));
    q.mockResolvedValue({ rows: [{ id: 'X' }] });
    return { query: q };
};
const insertArgs = (c) => c.query.mock.calls.filter(x => /INSERT INTO cash_ledger/.test(x[0])).map(x => x[1]);
// INSERT: [tenant, date, account, direction, amount, category, srcTable, srcId, rev, reverses, note, by, worker]

describe('srWorkerOf', () => {
    test('শুধু worker ভূমিকা', () => {
        expect(srWorkerOf({ id: 'U', role: 'worker' })).toBe('U');
        ['admin', 'manager', 'accountant'].forEach(role => expect(srWorkerOf({ id: 'U', role })).toBeNull());
        expect(srWorkerOf(null)).toBeNull();
    });
});

describe('postCashByMethod — SR হলে sr_holding', () => {
    const base = { tenantId: T, entryDate: '2026-12-08', direction: 'in', amount: 500, category: 'cash_sale', sourceTable: 'sales_transactions', sourceId: 's1' };
    test('SR-এর নগদ বিক্রি → sr_holding + worker_id', async () => {
        const c = mkClient({ rows: [] });
        await postCashByMethod(c, { ...base, method: 'cash', srWorkerId: 'W1' });
        const a = insertArgs(c)[0];
        expect(a[2]).toBe('sr_holding'); expect(a[12]).toBe('W1');
    });
    test('SR না হলে নগদ অ্যাকাউন্টে', async () => {
        const c = mkClient({ rows: [] });
        await postCashByMethod(c, { ...base, method: 'cash', srWorkerId: null });
        expect(insertArgs(c)[0][2]).toBe('cash'); expect(insertArgs(c)[0][12]).toBeNull();
    });
    test('SR-এর বিকাশ আদায় সরাসরি bkash-এ (নগদ নয়)', async () => {
        const c = mkClient({ rows: [] });
        await postCashByMethod(c, { ...base, category: 'collection', method: 'bkash', srWorkerId: 'W1' });
        expect(insertArgs(c)[0][2]).toBe('bkash');
    });
    test('খরচ (out) কখনো sr_holding-এ যায় না', async () => {
        const c = mkClient({ rows: [] });
        await postCashByMethod(c, { ...base, direction: 'out', category: 'expense', method: 'cash', srWorkerId: 'W1' });
        expect(insertArgs(c)[0][2]).toBe('cash');
    });
});

describe('reverseCash — SR আদায় বাতিল', () => {
    const latest = (o) => ({ rows: [{ id: 'L1', revision: 1, direction: 'in', amount: '800', category: 'collection', account: 'sr_holding', worker_id: 'W1', reversed: false, ...o }] });
    test('সেটেলমেন্ট পেন্ডিং, টাকা sr_holding-এ → sr_holding থেকে উল্টায়', async () => {
        const c = mkClient(latest());
        await reverseCash(c, { tenantId: T, sourceTable: 'collections', sourceId: 'c1', srSettlement: { workerId: 'W1', settlementPending: true } });
        const a = insertArgs(c)[0]; expect(a[2]).toBe('sr_holding'); expect(a[3]).toBe('out'); expect(a[12]).toBe('W1');
    });
    test('সেটেলমেন্ট অনুমোদিত → টাকা নগদে ঢুকে গেছে, নগদ থেকে উল্টায়', async () => {
        const c = mkClient(latest());
        await reverseCash(c, { tenantId: T, sourceTable: 'collections', sourceId: 'c1', srSettlement: { workerId: 'W1', settlementPending: false } });
        expect(insertArgs(c)[0][2]).toBe('cash');
    });
    test('মাইগ্রেশনের আগের নগদ-সারি, পেন্ডিং, আসল SR → sr_holding', async () => {
        const c = mkClient(latest({ account: 'cash', worker_id: null }), { rows: [{ '?column?': 1 }] });
        await reverseCash(c, { tenantId: T, sourceTable: 'collections', sourceId: 'c1', srSettlement: { workerId: 'W1', settlementPending: true } });
        expect(insertArgs(c)[0][2]).toBe('sr_holding'); expect(insertArgs(c)[0][12]).toBe('W1');
    });
    test('bkash আদায় বাতিল → bkash-ই থাকে', async () => {
        const c = mkClient(latest({ account: 'bkash', worker_id: null }));
        await reverseCash(c, { tenantId: T, sourceTable: 'collections', sourceId: 'c1', srSettlement: { workerId: 'W1', settlementPending: true } });
        expect(insertArgs(c)[0][2]).toBe('bkash');
    });
    test('srSettlement ছাড়া আগের আচরণ — একই অ্যাকাউন্ট', async () => {
        const c = mkClient(latest({ account: 'cash', worker_id: null }));
        await reverseCash(c, { tenantId: T, sourceTable: 'collections', sourceId: 'c1' });
        expect(insertArgs(c)[0][2]).toBe('cash');
    });
});

describe('releaseSettlementCash', () => {
    const st = (o) => ({ id: 'S1', worker_id: 'W1', cash_collected: '9000', cash_difference: '-1000', ...o });   // সিস্টেম ১০০০০, জমা ৯০০০
    // ক্রম: held query, তারপর প্রতিটি postCash (LATEST + INSERT)
    const run = async (held, settlement) => {
        const c = { query: jest.fn() };
        c.query.mockResolvedValueOnce({ rows: [{ held: String(held) }] });
        c.query.mockResolvedValue({ rows: [] });
        c.query.mockImplementation(async (sql) => (/INSERT INTO cash_ledger/.test(sql) ? { rows: [{ id: 'N' }] } : /SUM\(CASE/.test(sql) ? { rows: [{ held: String(held) }] } : { rows: [] }));
        await releaseSettlementCash(c, { tenantId: T, settlement, userId: 'M' });
        return insertArgs(c);
    };
    test('হাতে ১০০০০, সিস্টেম ১০০০০, জমা ৯০০০ → বেরোয় ১০০০০, নগদে ঢোকে ৯০০০ (ঘাটতি ১০০০ লেজারে নেই)', async () => {
        const rows = await run(10000, st());
        const out = rows.find(r => r[2] === 'sr_holding'); const inn = rows.find(r => r[2] === 'cash');
        expect(out[3]).toBe('out'); expect(out[4]).toBe(10000); expect(out[6]).toBe('settlement_holding');
        expect(inn[3]).toBe('in');  expect(inn[4]).toBe(9000);  expect(inn[6]).toBe('settlement_cash');
        expect(out[12]).toBe('W1'); expect(inn[12]).toBe('W1');
    });
    test('জমা দেওয়ার পরে আরও আদায় (হাতে ১২০০০) → শুধু সেটেলমেন্টের সিস্টেম অংক (১০০০০) খালাস', async () => {
        const rows = await run(12000, st());
        expect(rows.find(r => r[2] === 'sr_holding')[4]).toBe(10000);
    });
    test('হাতে লেজারে কম থাকলে (৬০০০) যা আছে তাই খালাস', async () => {
        const rows = await run(6000, st());
        expect(rows.find(r => r[2] === 'sr_holding')[4]).toBe(6000);
    });
    test('হাতে কিছু নেই → শুধু নগদ ঢোকে', async () => {
        const rows = await run(0, st());
        expect(rows.filter(r => r[2] === 'sr_holding')).toHaveLength(0);
        expect(rows.find(r => r[2] === 'cash')[4]).toBe(9000);
    });
    test('জমা ০ → নগদে কিছু ঢোকে না, হাতের অংক তবুও খালাস', async () => {
        const rows = await run(10000, st({ cash_collected: '0', cash_difference: '-10000' }));
        expect(rows.filter(r => r[2] === 'cash')).toHaveLength(0);
        expect(rows.find(r => r[2] === 'sr_holding')[4]).toBe(10000);
    });
});

describe('getHeldCash', () => {
    test('worker ও tenant দিয়ে ফিল্টার', async () => {
        const c = { query: jest.fn().mockResolvedValue({ rows: [{ held: '123.456' }] }) };
        expect(await getHeldCash(c, T, 'W1')).toBe(123.46);
        expect(c.query.mock.calls[0][1]).toEqual([T, 'W1']);
        expect(c.query.mock.calls[0][0]).toMatch(/account = 'sr_holding'/);
    });
});
