/**
 * commission.snapshot.test.js
 * ─────────────────────────────────────────────────────────────
 * বিক্রির সময়ের রেট স্ন্যাপশট (sales_transactions.commission_snapshot)
 *
 * মূল নিয়ম: অ্যাডমিন রেট বদলালে শুধু এর পরের বিক্রিতে লাগবে।
 *  - স্ন্যাপশট থাকলে: স্ন্যাপশটের (SR+প্রডাক্ট) রেট → স্ন্যাপশটের SR রেট → স্ল্যাব (লাইভ)
 *  - স্ন্যাপশট না থাকলে (পুরনো বিক্রি): আগের মতো বর্তমান রেট
 *  - স্ল্যাব স্ন্যাপশট হয় না (দিনের মোটের উপর নির্ভর করে)
 * ─────────────────────────────────────────────────────────────
 */

jest.mock('../config/db', () => ({ query: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../config/tenantScopedDb', () => {
    const clientQuery = jest.fn();
    const withTenantScope = jest.fn(async (tenantId, cb) => cb({ query: clientQuery }));
    return { withTenantScope, __clientQuery: clientQuery };
});
jest.mock('../services/commissionLedger.service', () => ({ recordDailyEarnDelta: jest.fn() }));

const { query } = require('../config/db');
const { __clientQuery: rlsQuery } = require('../config/tenantScopedDb');
const {
    calculateDailyCommission,
    getDailyCommissionBreakdown,
    getCommissionSnapshot,
} = require('../services/commission.service');

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const items = (...pairs) => JSON.stringify(pairs.map(([id, subtotal]) => ({
    product_id: id, qty: 1, price: subtotal, subtotal,
})));
const cashSale = (id, its, snap) => ({
    id, items: its, payment_method: 'cash', total_amount: 10000, net_amount: 10000,
    cash_received: null, commission_snapshot: snap, invoice_number: 'INV-' + id,
    at: '2026-12-10T04:00:00Z', shop_name: 'S',
});

// liveRates: এখনকার (বদলে যাওয়া) প্রডাক্ট-রেট; liveOverride: এখনকার SR-রেট; slab: লাইভ স্ল্যাব
const mockDb = ({ sales = [], liveRates = {}, liveOverride = null, slab = 1, allocs = [], colls = [] }) => {
    query.mockImplementation(async (sql) => {
        if (sql.includes('sr_product_commission_rates'))
            return { rows: Object.entries(liveRates).map(([product_id, rate]) => ({ product_id, rate })) };
        if (sql.includes('payment_allocations')) return { rows: allocs };
        if (sql.includes('FROM sales_transactions st')) return { rows: sales };      // breakdown
        if (sql.includes('FROM sales_transactions'))    return { rows: sales };      // loadDayLines
        if (sql.includes('FROM collections co'))        return { rows: [] };
        if (sql.includes('FROM collections'))           return { rows: colls };
        if (sql.includes('FROM credit_payments'))       return { rows: [] };
        if (sql.includes('FROM commission'))            return { rows: [] };
        if (sql.includes('commission_rate_override'))   return { rows: [{ commission_rate_override: liveOverride }] };
        return { rows: [] };
    });
    rlsQuery.mockResolvedValue({ rows: [{ rate: slab }] });
};

beforeEach(() => { query.mockReset(); rlsQuery.mockReset(); });

describe('স্ন্যাপশট থাকলে রেট বদলালেও পুরনো বিক্রি একই থাকে', () => {
    test('প্রডাক্ট-রেট ২% → ৫% করা হলো; আগের বিক্রি ২%-ই থাকে', async () => {
        const snap = { v: 1, sr_rate: null, product_rates: { [P1]: 2 } };
        mockDb({ sales: [cashSale('s1', items([P1, 10000]), snap)], liveRates: { [P1]: 5 } });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.amount).toBe(200);      // ৫% = ৫০০ হলে ভুল
    });

    test('একই দিনে: পুরনো বিক্রি ২%, নতুন বিক্রি (নতুন স্ন্যাপশট) ৫%', async () => {
        const oldSnap = { v: 1, sr_rate: null, product_rates: { [P1]: 2 } };
        const newSnap = { v: 1, sr_rate: null, product_rates: { [P1]: 5 } };
        mockDb({
            sales: [cashSale('s1', items([P1, 10000]), oldSnap), cashSale('s2', items([P1, 10000]), newSnap)],
            liveRates: { [P1]: 5 },
        });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.totalSales).toBe(20000);
        expect(r.amount).toBe(200 + 500);
    });

    test('অ্যাডমিন প্রডাক্ট-রেট পরে যোগ করলে, রেট-ছাড়া অবস্থায় নেওয়া বিক্রিতে লাগে না', async () => {
        const snap = { v: 1, sr_rate: null, product_rates: {} };       // তখন কোনো রেট ছিল না → স্ল্যাব
        mockDb({ sales: [cashSale('s1', items([P1, 10000]), snap)], liveRates: { [P1]: 9 }, slab: 1 });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.amount).toBe(100);      // স্ল্যাব ১% — ৯% নয়
    });

    test('SR-এর নির্দিষ্ট রেটও স্ন্যাপশট: ৩% থাকা অবস্থার বিক্রি, পরে ৮% করলেও ৩%', async () => {
        const snap = { v: 1, sr_rate: 3, product_rates: {} };
        mockDb({ sales: [cashSale('s1', items([P1, 10000]), snap)], liveOverride: 8, slab: 1 });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.amount).toBe(300);
    });

    test('SR-রেট তুলে দিলেও (লাইভ null) স্ন্যাপশটের ৩% থাকে', async () => {
        const snap = { v: 1, sr_rate: 3, product_rates: {} };
        mockDb({ sales: [cashSale('s1', items([P1, 10000]), snap)], liveOverride: null, slab: 1 });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.amount).toBe(300);
    });

    test('স্ন্যাপশটে SR-রেট না থাকলে স্ল্যাব; লাইভ SR-রেট (পরে বসানো) এখানে লাগে না', async () => {
        const snap = { v: 1, sr_rate: null, product_rates: {} };
        mockDb({ sales: [cashSale('s1', items([P1, 10000]), snap)], liveOverride: 8, slab: 1 });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.amount).toBe(100);
    });

    test('এক বিক্রিতে দুই প্রডাক্ট: স্ন্যাপশটের নিজ নিজ রেট, রেট-ছাড়াটা SR-রেট/স্ল্যাবে', async () => {
        const snap = { v: 1, sr_rate: null, product_rates: { [P1]: 2 } };   // P2-র রেট নেই → স্ল্যাব
        mockDb({ sales: [cashSale('s1', items([P1, 6000], [P2, 4000]), snap)], slab: 1 });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.amount).toBe(120 + 40);
    });
});

describe('স্ন্যাপশট না থাকলে (পুরনো বিক্রি) আগের আচরণ — বর্তমান রেট', () => {
    test('পুরনো বিক্রিতে বর্তমান প্রডাক্ট-রেটই লাগে', async () => {
        mockDb({ sales: [cashSale('s1', items([P1, 10000]), null)], liveRates: { [P1]: 5 } });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.amount).toBe(500);
    });

    test('পুরনো বিক্রি, কোনো রেট নেই → স্ল্যাব, একই রেটে', async () => {
        mockDb({ sales: [cashSale('s1', items([P1, 10000]), null)], slab: 1.5 });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r).toEqual({ totalSales: 10000, rate: 1.5, amount: 150, productMode: false });
    });

    test('পুরনো ও নতুন মেশানো দিনে: পুরনোটা বর্তমান রেটে, নতুনটা স্ন্যাপশটে', async () => {
        const snap = { v: 1, sr_rate: null, product_rates: { [P1]: 2 } };
        mockDb({
            sales: [cashSale('old', items([P1, 10000]), null), cashSale('new', items([P1, 10000]), snap)],
            liveRates: { [P1]: 5 },
        });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.amount).toBe(500 + 200);
    });
});

describe('বাকি আদায় — যে বিক্রির টাকা, সেই বিক্রির স্ন্যাপশটে', () => {
    test('পুরনো ইনভয়েসের আদায় আজ হলে ওই ইনভয়েসের স্ন্যাপশট-রেট (বর্তমান ৫% নয়)', async () => {
        const snap = { v: 1, sr_rate: null, product_rates: { [P1]: 2 } };
        mockDb({
            sales: [],
            liveRates: { [P1]: 5 },
            colls: [{ id: 'c1', amount: 4000 }],
            allocs: [{ payment_source: 'collection', payment_id: 'c1', amount: 4000,
                       items: items([P1, 8000]), commission_snapshot: snap }],
        });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(r.totalSales).toBe(4000);
        expect(r.amount).toBe(80);       // ৪০০০ × ২%
    });

    test('বরাদ্দহীন অংশ (কোনো বিক্রির সাথে যুক্ত নয়) বর্তমান নিয়মে', async () => {
        mockDb({
            sales: [], liveRates: { [P1]: 5 }, slab: 1,
            colls: [{ id: 'c1', amount: 1000 }],
            allocs: [],   // বরাদ্দ নেই → অবণ্টিত অংশ → স্ন্যাপশট নেই → baseRate(স্ল্যাব)
        });
        const r = await calculateDailyCommission('w1', '2026-12-10', 't1');
        // স্ন্যাপশট নেই, প্রডাক্ট-রেট আছে (live) → লাইন-মোড; অবণ্টিত অংশ baseRate ১%
        expect(r.amount).toBe(10);
    });
});

describe('breakdown — calculateDailyCommission-এর সাথে একই সংখ্যা', () => {
    test('স্ন্যাপশটওয়ালা দিনে (প্রডাক্ট-রেট না থাকলেও) লাইন-মোড, মোট মেলে', async () => {
        const oldSnap = { v: 1, sr_rate: null, product_rates: { [P1]: 2 } };
        const newSnap = { v: 1, sr_rate: null, product_rates: { [P1]: 5 } };
        mockDb({
            sales: [cashSale('s1', items([P1, 10000]), oldSnap), cashSale('s2', items([P1, 10000]), newSnap)],
            liveRates: {},          // লাইভে এখন কোনো প্রডাক্ট-রেট নেই, তবু স্ন্যাপশট মানতে হবে
        });
        const day  = await getDailyCommissionBreakdown('w1', '2026-12-10', 't1');
        const calc = await calculateDailyCommission('w1', '2026-12-10', 't1');
        expect(day.total_commission).toBe(calc.amount);
        expect(day.total_commission).toBe(200 + 500);
        const bySale = Object.fromEntries(day.entries.map(e => [e.id, e.commission]));
        expect(bySale).toEqual({ s1: 200, s2: 500 });
        expect(day.rate_mode).toBe('product');
    });

    test('স্ন্যাপশটে শুধু SR-রেট থাকলে rate_mode = custom', async () => {
        const snap = { v: 1, sr_rate: 3, product_rates: {} };
        mockDb({ sales: [cashSale('s1', items([P1, 10000]), snap)] });
        const day = await getDailyCommissionBreakdown('w1', '2026-12-10', 't1');
        expect(day.total_commission).toBe(300);
        expect(day.rate_mode).toBe('custom');
    });
});

describe('getCommissionSnapshot — বিক্রির সময় স্ন্যাপশট তৈরি', () => {
    test('SR-রেট ও শুধু এই বিক্রির প্রডাক্টের রেট নেয়', async () => {
        query.mockImplementation(async (sql, params) => {
            if (sql.includes('commission_rate_override')) return { rows: [{ commission_rate_override: '3.50' }] };
            if (sql.includes('sr_product_commission_rates')) {
                expect(params[2]).toEqual([P1]);     // শুধু বিক্রির প্রডাক্ট, সব নয়
                return { rows: [{ product_id: P1, rate: '2.00' }] };
            }
            return { rows: [] };
        });
        const s = await getCommissionSnapshot('w1', 't1', [P1, null, 'not-a-uuid', P1]);
        expect(s).toEqual({ v: 1, sr_rate: 3.5, product_rates: { [P1]: 2 } });
    });

    test('কোনো রেট না থাকলে খালি স্ন্যাপশট (null নয়) — "তখন রেট ছিল না" মনে রাখতে', async () => {
        query.mockImplementation(async (sql) =>
            sql.includes('commission_rate_override') ? { rows: [{ commission_rate_override: null }] } : { rows: [] });
        expect(await getCommissionSnapshot('w1', 't1', [P1])).toEqual({ v: 1, sr_rate: null, product_rates: {} });
    });

    test('DB ব্যর্থ হলে null — ভুল/অর্ধেক স্ন্যাপশট রাখা হয় না, বিক্রি আটকায় না', async () => {
        query.mockRejectedValue(new Error('db down'));
        expect(await getCommissionSnapshot('w1', 't1', [P1])).toBeNull();
    });

    test('worker এই tenant-এর না হলে null', async () => {
        query.mockResolvedValue({ rows: [] });
        expect(await getCommissionSnapshot('w1', 'other-tenant', [P1])).toBeNull();
    });

    test('tenantId/workerId ছাড়া null', async () => {
        expect(await getCommissionSnapshot(null, 't1', [])).toBeNull();
        expect(await getCommissionSnapshot('w1', null, [])).toBeNull();
    });
});
