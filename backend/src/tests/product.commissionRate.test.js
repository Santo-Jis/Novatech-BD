/**
 * product.commissionRate.test.js
 * ─────────────────────────────────────────────────────────────
 * GET /products — SR (worker) নিজের প্রডাক্টপ্রতি কমিশন রেট দেখে
 *
 * জরুরি নিরাপত্তা-নিয়ম:
 *  - শেয়ার্ড product cache-এ SR-এর রেট ঢোকে না (এক SR-এর রেট অন্যকে দেখানো যাবে না)
 *  - শুধু worker রোল রেট পায়; admin/manager পায় না
 *  - স্ল্যাবে rate = null (নিখুঁত অঙ্ক বানানো হয় না)
 *  - রেট আনতে ব্যর্থ হলে প্রডাক্ট তালিকা ঠিকই আসে, ভুল রেট দেখানো হয় না
 * ─────────────────────────────────────────────────────────────
 */

jest.mock('../config/db', () => ({ query: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../services/warehouseStock.utils', () => ({ adjustDefaultWarehouseStock: jest.fn() }));
jest.mock('../services/employee.service', () => ({ uploadToCloudinary: jest.fn() }));
jest.mock('../config/tenantScopedDb', () => ({ withTenantScope: jest.fn() }));
jest.mock('../services/commissionLedger.service', () => ({ recordDailyEarnDelta: jest.fn() }));

// cache: আসল ক্যাশের মতোই — একই key-তে একবারই লোডার চলে, ফল শেয়ার্ড (লিক ধরার জন্য)
// প্রোডাক্ট কন্ট্রোলার এখন ভার্সনড ক্যাশ (withVersionedCache) ব্যবহার করে; পুরনো withCache-ও রাখা আছে।
const mockStore = new Map();
const mockWithCache = jest.fn(async (key, ttl, loader) => {
    if (!mockStore.has(key)) mockStore.set(key, await loader());
    return { data: mockStore.get(key) };
});
jest.mock('../config/cache', () => ({
    withCache: (...a) => mockWithCache(...a),
    withVersionedCache: (scope, name, ttl, loader) => mockWithCache(`${scope}:${name}:v0`, ttl, loader),
    bumpVersion: jest.fn(),
    cacheDel: jest.fn(),
}));

const { query } = require('../config/db');
const { getProducts } = require('../controllers/product.controller');

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const P3 = '33333333-3333-4333-8333-333333333333';
const PRODUCTS = [P1, P2, P3].map((id, i) => ({ id, name: 'P' + (i + 1), price: 100, cost_price: 60 }));

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const mkReq = (user) => ({ query: {}, tenantId: 't1', user });
const body = (res) => res.json.mock.calls[0][0].data;

// ratesByWorker: { w1: { override: 3, products: { [P1]: 2 } } }
const setDb = (ratesByWorker = {}, { failRates = false } = {}) => {
    query.mockImplementation(async (sql, params) => {
        if (sql.includes('FROM products p'))
            return { rows: PRODUCTS.map(p => ({ ...p })) };
        if (failRates && (sql.includes('commission_rate_override') || sql.includes('sr_product_commission_rates')))
            throw new Error('db down');
        const w = ratesByWorker[params?.[0]];
        if (sql.includes('commission_rate_override'))
            return { rows: w ? [{ commission_rate_override: w.override ?? null }] : [] };
        if (sql.includes('sr_product_commission_rates'))
            return { rows: Object.entries(w?.products || {}).map(([product_id, rate]) => ({ product_id, rate })) };
        return { rows: [] };
    });
};

beforeEach(() => { query.mockReset(); mockStore.clear(); });

describe('GET /products — SR-এর কমিশন রেট', () => {
    test('worker: প্রডাক্ট-রেট / SR-রেট / স্ল্যাব — তিন রকম সূত্র ঠিকভাবে', async () => {
        setDb({ w1: { override: 3, products: { [P1]: 2 } } });
        const res = mkRes();
        await getProducts(mkReq({ id: 'w1', role: 'worker' }), res);
        const by = Object.fromEntries(body(res).map(p => [p.id, p]));
        expect(by[P1]).toMatchObject({ commission_rate: 2, commission_source: 'product' });
        expect(by[P2]).toMatchObject({ commission_rate: 3, commission_source: 'sr_rate' });
        expect(by[P3]).toMatchObject({ commission_rate: 3, commission_source: 'sr_rate' });
    });

    test('SR-রেট ও প্রডাক্ট-রেট কিছুই না থাকলে: স্ল্যাব, rate = null (নিখুঁত অঙ্ক বানানো হয় না)', async () => {
        setDb({ w1: { override: null, products: {} } });
        const res = mkRes();
        await getProducts(mkReq({ id: 'w1', role: 'worker' }), res);
        for (const p of body(res)) {
            expect(p.commission_rate).toBeNull();
            expect(p.commission_source).toBe('slab');
        }
    });

    test('🔒 লিক নেই: দুই SR একই (শেয়ার্ড) ক্যাশ ব্যবহার করলেও নিজ নিজ রেট পায়', async () => {
        setDb({
            w1: { override: null, products: { [P1]: 2 } },
            w2: { override: null, products: { [P1]: 9 } },
        });
        const r1 = mkRes(); await getProducts(mkReq({ id: 'w1', role: 'worker' }), r1);
        const r2 = mkRes(); await getProducts(mkReq({ id: 'w2', role: 'worker' }), r2);
        expect(body(r1).find(p => p.id === P1).commission_rate).toBe(2);
        expect(body(r2).find(p => p.id === P1).commission_rate).toBe(9);
        // শেয়ার্ড ক্যাশের মূল সারিতে কোনো কমিশন ফিল্ড ঢোকেনি
        const cached = [...mockStore.values()][0];
        expect(cached.every(r => !('commission_rate' in r) && !('commission_source' in r))).toBe(true);
    });

    test('🔒 শুধু নিজের আইডি দিয়ে রেট খোঁজা হয় (অন্য SR-এর নয়)', async () => {
        setDb({ w1: { override: 3, products: {} } });
        await getProducts(mkReq({ id: 'w1', role: 'worker' }), mkRes());
        const rateCalls = query.mock.calls.filter(([sql]) =>
            sql.includes('commission_rate_override') || sql.includes('sr_product_commission_rates'));
        expect(rateCalls.length).toBeGreaterThan(0);
        for (const [, params] of rateCalls) {
            expect(params[0]).toBe('w1');
            expect(params[1]).toBe('t1');   // tenant ফিল্টার সবসময়
        }
    });

    test('admin/manager রেট পায় না (ফিল্ড নেই) এবং রেট-কোয়েরিও চলে না', async () => {
        setDb();
        for (const role of ['admin', 'manager']) {
            query.mockClear();
            const res = mkRes();
            await getProducts(mkReq({ id: 'a1', role }), res);
            expect(body(res).every(p => !('commission_rate' in p))).toBe(true);
            expect(query.mock.calls.some(([sql]) => sql.includes('sr_product_commission_rates'))).toBe(false);
        }
    });

    test('worker-এর রেসপন্সে cost_price নেই (আগের নিয়ম অক্ষত)', async () => {
        setDb({ w1: { override: null, products: {} } });
        const res = mkRes();
        await getProducts(mkReq({ id: 'w1', role: 'worker' }), res);
        expect(body(res).every(p => !('cost_price' in p))).toBe(true);
    });

    test('রেট আনা ব্যর্থ হলে: তালিকা ঠিকই আসে (৩টা), কমিশন ফিল্ড নেই — ভুল "স্ল্যাব" দেখানো হয় না', async () => {
        setDb({}, { failRates: true });
        const res = mkRes();
        await getProducts(mkReq({ id: 'w1', role: 'worker' }), res);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(body(res)).toHaveLength(3);
        expect(body(res).every(p => !('commission_source' in p))).toBe(true);
    });

    test('worker অন্য tenant-এর (users-এ নেই) হলে কমিশন ফিল্ড নেই', async () => {
        setDb({});   // w9 কোথাও নেই
        const res = mkRes();
        await getProducts(mkReq({ id: 'w9', role: 'worker' }), res);
        expect(body(res).every(p => !('commission_source' in p))).toBe(true);
    });
});

// ─────────────────────────────────────────────────────────────
// পেজিনেশনের সাথে একসাথে (upstream-এর `limit`/`page` + আমার কমিশন রেট)
// ─────────────────────────────────────────────────────────────
describe('GET /products — পেজিনেশন + কমিশন রেট একসাথে', () => {
    const mkPagedReq = (user, q) => ({ query: q, tenantId: 't1', user });

    test('শুধু এই পাতার পণ্যের রেট আসে, pagination ফিল্ড অক্ষত থাকে', async () => {
        setDb({ w1: { override: 3, products: { [P1]: 2 } } });
        const res = mkRes();
        await getProducts(mkPagedReq({ id: 'w1', role: 'worker' }, { limit: '2', page: '1' }), res);
        const out = res.json.mock.calls[0][0];
        expect(out.data).toHaveLength(2);
        expect(out.pagination).toEqual({ page: 1, limit: 2, has_more: true });
        expect(out.data.every(p => 'commission_source' in p)).toBe(true);
        expect(out.data.find(p => p.id === P1)).toMatchObject({ commission_rate: 2, commission_source: 'product' });
    });

    test('দ্বিতীয় পাতাতেও রেট ঠিক, has_more = false', async () => {
        setDb({ w1: { override: 3, products: { [P1]: 2 } } });
        const res = mkRes();
        await getProducts(mkPagedReq({ id: 'w1', role: 'worker' }, { limit: '2', page: '2' }), res);
        const out = res.json.mock.calls[0][0];
        expect(out.data).toHaveLength(1);                         // ৩টার মধ্যে বাকি ১টা
        expect(out.pagination.has_more).toBe(false);
        expect(out.data[0]).toMatchObject({ commission_source: 'sr_rate', commission_rate: 3 });
    });

    test('limit না দিলে আগের মতো pagination ফিল্ড ছাড়া (ফ্রন্টএন্ড অপরিবর্তিত)', async () => {
        setDb({ w1: { override: 3, products: {} } });
        const res = mkRes();
        await getProducts(mkReq({ id: 'w1', role: 'worker' }), res);
        expect(res.json.mock.calls[0][0]).not.toHaveProperty('pagination');
        expect(body(res)).toHaveLength(3);
    });

    test('🔒 পেজিনেশনেও শেয়ার্ড ক্যাশে রেট লিক হয় না', async () => {
        setDb({ w1: { override: null, products: { [P1]: 2 } }, w2: { override: null, products: { [P1]: 9 } } });
        const r1 = mkRes(); await getProducts(mkPagedReq({ id: 'w1', role: 'worker' }, { limit: '3' }), r1);
        const r2 = mkRes(); await getProducts(mkPagedReq({ id: 'w2', role: 'worker' }, { limit: '3' }), r2);
        expect(r1.json.mock.calls[0][0].data.find(p => p.id === P1).commission_rate).toBe(2);
        expect(r2.json.mock.calls[0][0].data.find(p => p.id === P1).commission_rate).toBe(9);
        expect([...mockStore.values()][0].every(r => !('commission_rate' in r))).toBe(true);
    });
});
