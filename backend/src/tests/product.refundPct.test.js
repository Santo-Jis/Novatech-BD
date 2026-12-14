/**
 * product.refundPct.test.js — products.supplier_refund_pct (সাপ্লায়ার নষ্ট মালের কত % ফেরত/বদলে দেয়)
 *  ১. 🔒 শুধু admin/manager দেখে (expected_replace_pct-এর মতোই)
 *  ২. 0 ≠ সেট-নেই; update-এ না পাঠালে অপরিবর্তিত; অবৈধ মান → ৪০০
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
    bumpVersion: jest.fn(), cacheDel: jest.fn(),
}));

const { query } = require('../config/db');
const { getProducts, getProduct, createProduct, updateProduct } = require('../controllers/product.controller');

const P1 = '11111111-1111-4111-8111-111111111111';
const ROW = { id: P1, name: 'X 200', price: 180, cost_price: 80, warranty_months: 6, expected_replace_pct: '5.00', supplier_refund_pct: '60.00' };
const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const body = (res) => res.json.mock.calls[0][0];
beforeEach(() => { query.mockReset(); mockStore.clear(); });

describe('🔒 supplier_refund_pct শুধু admin/manager', () => {
    const setList = () => query.mockImplementation(async (sql) => sql.includes('FROM products p') ? { rows: [{ ...ROW }] } : { rows: [] });
    test.each(['admin', 'manager'])('তালিকা: %s পায়', async (role) => {
        setList(); const res = mkRes();
        await getProducts({ query: {}, tenantId: 't1', user: { id: 'u1', role } }, res);
        expect(body(res).data[0].supplier_refund_pct).toBe('60.00');
    });
    test.each(['worker', 'accountant', undefined])('তালিকা: %s পায় না', async (role) => {
        setList(); const res = mkRes();
        await getProducts({ query: {}, tenantId: 't1', user: role ? { id: 'u1', role } : undefined }, res);
        expect(body(res).data[0]).not.toHaveProperty('supplier_refund_pct');
    });
    test('একক পণ্য: worker পায় না, admin পায়', async () => {
        query.mockImplementation(async () => ({ rows: [{ ...ROW, available_stock: 5 }] }));
        const rw = mkRes(); await getProduct({ params: { id: P1 }, tenantId: 't1', user: { id: 'w', role: 'worker' } }, rw);
        const ra = mkRes(); await getProduct({ params: { id: P1 }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, ra);
        expect(JSON.stringify(body(rw))).not.toContain('supplier_refund_pct');
        expect(body(ra).data.supplier_refund_pct).toBe('60.00');
    });
});

describe('createProduct — supplier_refund_pct ($19)', () => {
    const base = { name: 'X 200', sku: 'X200', price: 180, stock: 0 };
    const run = async (extra) => {
        const res = mkRes();
        query.mockReset();   // একই টেস্টে একাধিকবার চালালে পুরনো কল যেন না ধরে
        query.mockImplementation(async (sql) => sql.includes('INSERT INTO products') ? { rows: [{ id: P1, stock: 0, ...ROW }] } : { rows: [] });
        await createProduct({ body: { ...base, ...extra }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, res);
        const ins = query.mock.calls.find(([s]) => s.includes('INSERT INTO products'));
        return { res, params: ins?.[1], sql: ins?.[0] };
    };
    test('বৈধ মান সেভ; কলাম INSERT-এ আছে', async () => {
        const { res, params, sql } = await run({ supplier_refund_pct: 60 });
        expect(res.status).toHaveBeenCalledWith(201);
        expect(sql).toContain('supplier_refund_pct');
        expect(params[18]).toBe(60);
    });
    test('0 → 0 (null নয়); না দিলে/ফাঁকা → null', async () => {
        expect((await run({ supplier_refund_pct: 0 })).params[18]).toBe(0);
        for (const v of [undefined, null, '']) expect((await run({ supplier_refund_pct: v })).params[18]).toBeNull();
    });
    test.each([[-1], [100.5], ['abc'], [{}], [true]])('অবৈধ %p → ৪০০', async (bad) => {
        const { res, params } = await run({ supplier_refund_pct: bad });
        expect(res.status).toHaveBeenCalledWith(400);
        expect(params).toBeUndefined();
    });
});

describe('updateProduct — supplier_refund_pct ($22/$23) ও আগের $20/$21 অক্ষত', () => {
    const run = async (extra) => {
        const res = mkRes();
        query.mockReset();
        query.mockImplementation(async (sql) => sql.includes('UPDATE products SET') ? { rows: [{ id: P1, ...ROW }] } : { rows: [] });
        await updateProduct({ params: { id: P1 }, body: { name: 'X 200', ...extra }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, res);
        const upd = query.mock.calls.find(([s]) => s.includes('UPDATE products SET'));
        return { res, params: upd?.[1], sql: upd?.[0] };
    };
    test('না পাঠালে provided=false (অপরিবর্তিত)', async () => {
        const { params, sql } = await run({});
        expect(sql).toContain('CASE WHEN $23::boolean THEN $22::numeric ELSE supplier_refund_pct END');
        expect([params[21], params[22]]).toEqual([null, false]);
    });
    test('null/"" → পরিষ্কার; 0 → 0; বৈধ → সেভ', async () => {
        expect((await run({ supplier_refund_pct: null })).params.slice(21, 23)).toEqual([null, true]);
        expect((await run({ supplier_refund_pct: '' })).params.slice(21, 23)).toEqual([null, true]);
        expect((await run({ supplier_refund_pct: 0 })).params.slice(21, 23)).toEqual([0, true]);
        expect((await run({ supplier_refund_pct: '60' })).params.slice(21, 23)).toEqual([60, true]);
    });
    test('অবৈধ → ৪০০, UPDATE চলে না', async () => {
        const { res, params } = await run({ supplier_refund_pct: 101 });
        expect(res.status).toHaveBeenCalledWith(400);
        expect(params).toBeUndefined();
    });
    test('expected_replace_pct-এর $20/$21 অপরিবর্তিত', async () => {
        const { params } = await run({ expected_replace_pct: 7.5 });
        expect([params[19], params[20]]).toEqual([7.5, true]);
    });
});
