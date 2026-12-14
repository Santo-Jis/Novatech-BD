/**
 * product.replaceRate.test.js — products.expected_replace_pct (আনুমানিক রিপ্লেসমেন্ট %)
 * ─────────────────────────────────────────────────────────────
 *  ১. 🔒 ব্যবসার ক্ষতির অনুমান: শুধু admin/manager দেখে (cost_price-এর মতোই) — SR/অন্য রোল নয়
 *  ২. 0 ("০%") আর null ("সেট নেই") আলাদা; update-এ না পাঠালে মান অপরিবর্তিত
 *  ৩. অবৈধ মান (<০, >১০০, অক্ষর, বস্তু) → ৪০০, কিছু সেভ হয় না
 * ─────────────────────────────────────────────────────────────
 */
jest.mock('../config/db', () => ({ query: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../services/warehouseStock.utils', () => ({ adjustDefaultWarehouseStock: jest.fn() }));
jest.mock('../services/employee.service', () => ({ uploadToCloudinary: jest.fn() }));
jest.mock('../config/tenantScopedDb', () => ({ withTenantScope: jest.fn() }));
jest.mock('../services/commissionLedger.service', () => ({ recordDailyEarnDelta: jest.fn() }));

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
const { getProducts, getProduct, createProduct, updateProduct } = require('../controllers/product.controller');

const P1 = '11111111-1111-4111-8111-111111111111';
const ROW = { id: P1, name: 'X 200', price: 180, cost_price: 80, warranty_months: 6, expected_replace_pct: '5.00' };

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const body = (res) => res.json.mock.calls[0][0];

beforeEach(() => { query.mockReset(); mockStore.clear(); });

describe('🔒 ফাঁস-সুরক্ষা: expected_replace_pct শুধু admin/manager', () => {
    const setList = () => query.mockImplementation(async (sql) =>
        sql.includes('FROM products p') ? { rows: [{ ...ROW }] } : { rows: [] });

    test.each(['admin', 'manager'])('তালিকা: %s দেখে (cost_price সহ)', async (role) => {
        setList(); const res = mkRes();
        await getProducts({ query: {}, tenantId: 't1', user: { id: 'u1', role } }, res);
        expect(body(res).data[0]).toMatchObject({ cost_price: 80, expected_replace_pct: '5.00' });
    });
    test.each(['worker', 'accountant', 'supervisor', undefined])('তালিকা: %s দেখে না (cost_price-এর মতোই)', async (role) => {
        setList(); const res = mkRes();
        await getProducts({ query: {}, tenantId: 't1', user: role ? { id: 'u1', role } : undefined }, res);
        const row = body(res).data[0];
        expect(row).not.toHaveProperty('expected_replace_pct');
        expect(row).not.toHaveProperty('cost_price');
        expect(row.warranty_months).toBe(6);                      // গ্যারান্টির মেয়াদ SR দেখে (ফর্মে লাগে)
    });
    test('🔒 শেয়ার্ড ক্যাশে থাকলেও worker পায় না, তারপর admin-এর অনুরোধে ঠিকই আসে (role-blind ক্যাশ)', async () => {
        setList();
        const r1 = mkRes(); await getProducts({ query: {}, tenantId: 't1', user: { id: 'w', role: 'worker' } }, r1);
        const r2 = mkRes(); await getProducts({ query: {}, tenantId: 't1', user: { id: 'a', role: 'admin' } }, r2);
        expect(body(r1).data[0]).not.toHaveProperty('expected_replace_pct');
        expect(body(r2).data[0].expected_replace_pct).toBe('5.00');
    });
    test('একক পণ্য: worker পায় না, admin পায়', async () => {
        query.mockImplementation(async () => ({ rows: [{ ...ROW, available_stock: 5 }] }));
        const rw = mkRes(); await getProduct({ params: { id: P1 }, tenantId: 't1', user: { id: 'w', role: 'worker' } }, rw);
        const ra = mkRes(); await getProduct({ params: { id: P1 }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, ra);
        expect(JSON.stringify(body(rw))).not.toContain('expected_replace_pct');
        expect(JSON.stringify(body(rw))).not.toContain('cost_price');
        expect(body(ra).data.expected_replace_pct).toBe('5.00');
    });
});

describe('createProduct — expected_replace_pct', () => {
    const base = { name: 'X 200', sku: 'X200', price: 180, stock: 0 };
    const mk = () => query.mockImplementation(async (sql) =>
        sql.includes('INSERT INTO products') ? { rows: [{ id: P1, stock: 0, ...ROW }] } : { rows: [] });
    const run = async (extra) => {
        const res = mkRes(); mk();
        await createProduct({ body: { ...base, ...extra }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, res);
        const ins = query.mock.calls.find(([s]) => s.includes('INSERT INTO products'));
        return { res, params: ins?.[1], sql: ins?.[0] };
    };

    test('বৈধ মান সেভ হয় (প্যারামিটার $18), কলামও INSERT-এ আছে', async () => {
        const { res, params, sql } = await run({ expected_replace_pct: 5 });
        expect(res.status).toHaveBeenCalledWith(201);
        expect(sql).toContain('expected_replace_pct');
        expect(params).toHaveLength(19);   // $19 = supplier_refund_pct (সাপ্লায়ার ফেরত%)
        expect(params[17]).toBe(5);
    });
    test('"৫.২৫৭" → ২ দশমিকে গোল: ৫.২৬', async () => {
        expect((await run({ expected_replace_pct: '5.257' })).params[17]).toBe(5.26);
    });
    test('সংখ্যা-স্ট্রিং গৃহীত ("12.5" → 12.5)', async () => {
        expect((await run({ expected_replace_pct: '12.5' })).params[17]).toBe(12.5);
    });
    test('0 ≠ সেট-নেই: 0 → 0 (null নয়)', async () => {
        const { params } = await run({ expected_replace_pct: 0 });
        expect(params[17]).toBe(0);
        expect(params[17]).not.toBeNull();
    });
    test('না দিলে / ফাঁকা / null → null (সেট নেই)', async () => {
        for (const v of [undefined, null, '']) {
            expect((await run({ expected_replace_pct: v })).params[17]).toBeNull();
        }
    });
    test.each([[-1], [100.01], [101], ['abc'], [NaN], [Infinity], [{}], [[5]], [true]])(
        'অবৈধ মান %p → ৪০০, কিছু সেভ হয় না', async (bad) => {
            const { res, params } = await run({ expected_replace_pct: bad });
            expect(res.status).toHaveBeenCalledWith(400);
            expect(params).toBeUndefined();
        });
    test('সীমা অন্তর্ভুক্ত: ১০০ বৈধ', async () => {
        expect((await run({ expected_replace_pct: 100 })).params[17]).toBe(100);
    });
});

describe('updateProduct — "পাঠানো হয়েছে কিনা" ফ্ল্যাগ ($21)', () => {
    const run = async (extra) => {
        const res = mkRes();
        query.mockImplementation(async (sql) => sql.includes('UPDATE products SET') ? { rows: [{ id: P1, ...ROW }] } : { rows: [] });
        await updateProduct({ params: { id: P1 }, body: { name: 'X 200', ...extra }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, res);
        const upd = query.mock.calls.find(([s]) => s.includes('UPDATE products SET'));
        return { res, params: upd?.[1], sql: upd?.[0] };
    };

    test('ফিল্ড না পাঠালে → provided=false (বিদ্যমান মান অক্ষত থাকে; পুরনো ফর্ম/ক্লায়েন্ট নিরাপদ)', async () => {
        const { params, sql } = await run({});
        expect(sql).toContain('CASE WHEN $21::boolean THEN $20::numeric ELSE expected_replace_pct END');
        expect(params[19]).toBeNull(); expect(params[20]).toBe(false);
    });
    test('null পাঠালে → provided=true, মান null (পরিষ্কার করা)', async () => {
        const { params } = await run({ expected_replace_pct: null });
        expect([params[19], params[20]]).toEqual([null, true]);
    });
    test('"" পাঠালে → null (পরিষ্কার করা)', async () => {
        const { params } = await run({ expected_replace_pct: '' });
        expect([params[19], params[20]]).toEqual([null, true]);
    });
    test('0 পাঠালে → মান 0, provided=true (null-এ বদলে যায় না)', async () => {
        const { params } = await run({ expected_replace_pct: 0 });
        expect([params[19], params[20]]).toEqual([0, true]);
    });
    test('বৈধ মান → সেভ', async () => {
        const { params, res } = await run({ expected_replace_pct: '7.5' });
        expect([params[19], params[20]]).toEqual([7.5, true]);
        expect(res.status).toHaveBeenCalledWith(200);
    });
    test.each([[-0.5], [101], ['xyz'], [{}]])('অবৈধ %p → ৪০০, UPDATE চলে না', async (bad) => {
        const { res, params } = await run({ expected_replace_pct: bad });
        expect(res.status).toHaveBeenCalledWith(400);
        expect(params).toBeUndefined();
    });
    test('warranty_months-এর আগের আচরণ অক্ষত ($18/$19)', async () => {
        const { params } = await run({ warranty_months: 0 });
        expect([params[17], params[18]]).toEqual([0, true]);
    });
});
