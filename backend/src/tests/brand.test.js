/**
 * brand.test.js — ব্র্যান্ড তালিকা: "Cico Tech" = "cico tech" = " CiCo  Tech "
 *  ১. service: নাম এক বানানে, না থাকলে বানানো, race-safe
 *  ২. controller: তালিকা (কোম্পানি শুধু admin/manager), তৈরি/নাম বদল/মার্জ, tenant-সীমা
 *  ৩. product create/update/import-এ সার্ভার-সাইড নরমালাইজ
 */
jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../config/cache', () => ({
    withCache: jest.fn(), withVersionedCache: jest.fn(), bumpVersion: jest.fn(), cacheDel: jest.fn(),
}));
jest.mock('../services/warehouseStock.utils', () => ({ adjustDefaultWarehouseStock: jest.fn() }));
jest.mock('../services/employee.service', () => ({ uploadToCloudinary: jest.fn() }));
jest.mock('../config/tenantScopedDb', () => ({ withTenantScope: jest.fn() }));
jest.mock('../services/commissionLedger.service', () => ({ recordDailyEarnDelta: jest.fn() }));

const { query } = require('../config/db');
const { bumpVersion } = require('../config/cache');
const { resolveBrand, cleanBrandName, brandKey, BrandNameError } = require('../services/brand.service');
const { getBrands, createBrand, updateBrand, mergeBrand } = require('../controllers/brand.controller');
const { createProduct, updateProduct } = require('../controllers/product.controller');

const B1 = '11111111-1111-4111-8111-111111111111';
const B2 = '22222222-2222-4222-8222-222222222222';
const S1 = '33333333-3333-4333-8333-333333333333';
const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const body = (res) => res.json.mock.calls[0][0];
beforeEach(() => { query.mockReset(); bumpVersion.mockReset(); });

describe('নাম নরমালাইজ', () => {
    test('বাড়তি স্পেস/বড়-ছোট হাত একই চাবি', () => {
        expect(cleanBrandName('  CiCo   Tech ')).toBe('CiCo Tech');
        expect(brandKey('Cico Tech')).toBe(brandKey(' cico  tech '));
        expect(brandKey('Cico Tech')).not.toBe(brandKey('Cico'));
    });
    test('ফাঁকা/null → ""', () => { expect(cleanBrandName(null)).toBe(''); expect(cleanBrandName('   ')).toBe(''); });
});

describe('resolveBrand', () => {
    test('বিদ্যমান ব্র্যান্ড (ভিন্ন বানানে) → সেটাই, নতুন বানায় না', async () => {
        const run = jest.fn(async () => ({ rows: [{ id: B1, name: 'Cico Tech', supplier_id: null }] }));
        const r = await resolveBrand(run, 't1', 'cico  TECH ');
        expect(r).toEqual({ id: B1, name: 'Cico Tech', supplier_id: null });
        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.calls[0][1]).toEqual(['t1', 'cico tech']);   // tenant + ভাঁজ করা চাবি
    });
    test('না থাকলে পরিষ্কার নামে বানায়', async () => {
        const run = jest.fn()
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [{ id: B2, name: 'Oraimo', supplier_id: null }] });
        const r = await resolveBrand(run, 't1', ' Oraimo ');
        expect(r.id).toBe(B2);
        expect(run.mock.calls[1][1]).toEqual(['t1', 'Oraimo']);
        expect(run.mock.calls[1][0]).toMatch(/ON CONFLICT/);
    });
    test('race: INSERT কিছু ফেরত না দিলে আবার খুঁজে জেতা সারিটা নেয়', async () => {
        const run = jest.fn()
            .mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [{ id: B1, name: 'X', supplier_id: null }] });
        expect((await resolveBrand(run, 't1', 'x')).id).toBe(B1);
    });
    test('ফাঁকা → null, DB ছোঁয় না', async () => {
        const run = jest.fn();
        expect(await resolveBrand(run, 't1', '  ')).toBeNull();
        expect(await resolveBrand(run, 't1', undefined)).toBeNull();
        expect(run).not.toHaveBeenCalled();
    });
    test('১২০ অক্ষরের বেশি → BrandNameError', async () => {
        await expect(resolveBrand(jest.fn(), 't1', 'a'.repeat(121))).rejects.toBeInstanceOf(BrandNameError);
    });
});

describe('GET /brands — কোম্পানি শুধু admin/manager', () => {
    const row = { id: B1, name: 'Cico Tech', is_active: true, supplier_id: S1, supplier_name: 'Cico Ltd', product_count: 10 };
    test.each(['admin', 'manager'])('%s কোম্পানি দেখে', async (role) => {
        query.mockResolvedValue({ rows: [{ ...row }] }); const res = mkRes();
        await getBrands({ query: {}, tenantId: 't1', user: { role } }, res);
        expect(body(res).data[0]).toMatchObject({ supplier_id: S1, supplier_name: 'Cico Ltd', product_count: 10 });
    });
    test.each(['worker', 'accountant', undefined])('%s কোম্পানি দেখে না', async (role) => {
        query.mockResolvedValue({ rows: [{ ...row }] }); const res = mkRes();
        await getBrands({ query: {}, tenantId: 't1', user: role ? { role } : undefined }, res);
        expect(body(res).data[0]).toEqual({ id: B1, name: 'Cico Tech', is_active: true, product_count: 10 });
    });
    test('tenant দিয়ে ফিল্টার; ?all=1 ছাড়া নিষ্ক্রিয় বাদ', async () => {
        query.mockResolvedValue({ rows: [] });
        await getBrands({ query: {}, tenantId: 't1', user: { role: 'admin' } }, mkRes());
        expect(query.mock.calls[0][1]).toEqual(['t1']);
        expect(query.mock.calls[0][0]).toContain('b.is_active = true');
        await getBrands({ query: { all: '1' }, tenantId: 't1', user: { role: 'admin' } }, mkRes());
        expect(query.mock.calls[1][0]).not.toContain('b.is_active = true');
    });
});

describe('POST /brands', () => {
    test('নতুন ব্র্যান্ড → ২০১', async () => {
        query.mockImplementation(async (sql) => sql.includes('INSERT INTO brands') ? { rows: [{ id: B1, name: 'Oraimo' }] } : { rows: [] });
        const res = mkRes(); await createBrand({ body: { name: ' Oraimo ' }, tenantId: 't1' }, res);
        expect(res.status).toHaveBeenCalledWith(201);
    });
    test('ভিন্ন বানানের ডুপ্লিকেট → ৪০৯ (নতুন বানায় না)', async () => {
        query.mockImplementation(async (sql) => sql.includes('FROM brands WHERE') ? { rows: [{ id: B1, name: 'Cico Tech' }] } : { rows: [] });
        const res = mkRes(); await createBrand({ body: { name: 'cico tech' }, tenantId: 't1' }, res);
        expect(res.status).toHaveBeenCalledWith(409);
        expect(query.mock.calls.some(([s]) => s.includes('INSERT INTO brands'))).toBe(false);
    });
    test.each([[''], ['   '], [undefined]])('ফাঁকা নাম %p → ৪০০', async (n) => {
        const res = mkRes(); await createBrand({ body: { name: n }, tenantId: 't1' }, res);
        expect(res.status).toHaveBeenCalledWith(400);
    });
    test('অন্য tenant-এর/ভুয়া সাপ্লায়ার → ৪০০', async () => {
        query.mockResolvedValue({ rows: [] });
        const res = mkRes(); await createBrand({ body: { name: 'A', supplier_id: S1 }, tenantId: 't1' }, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(query.mock.calls[0][1]).toEqual([S1, 't1']);       // সাপ্লায়ার tenant দিয়ে যাচাই
    });
});

describe('PUT /brands/:id', () => {
    const run = async (b, extra = {}) => {
        const res = mkRes();
        await updateBrand({ params: { id: B1 }, body: b, tenantId: 't1', ...extra }, res);
        return res;
    };
    test('নাম বদলালে পণ্যের টেক্সট brand-ও বদলায় + ক্যাশ বাম্প', async () => {
        query.mockImplementation(async (sql) => {
            if (sql.startsWith('SELECT id, name FROM brands WHERE id')) return { rows: [{ id: B1, name: 'Cico' }] };
            if (sql.includes('UPDATE brands')) return { rows: [{ id: B1, name: 'Cico Tech' }] };
            return { rows: [] };
        });
        const res = await run({ name: ' Cico  Tech ' });
        expect(res.status).toHaveBeenCalledWith(200);
        const pu = query.mock.calls.find(([s]) => s.includes('UPDATE products SET brand'));
        expect(pu[1]).toEqual([B1, 't1', 'Cico Tech']);
        expect(bumpVersion).toHaveBeenCalledWith('products:t1');
    });
    test('অন্য ব্র্যান্ডের নামের সাথে ঠোকাঠুকি → ৪০৯', async () => {
        query.mockImplementation(async (sql) => {
            if (sql.startsWith('SELECT id, name FROM brands WHERE id')) return { rows: [{ id: B1, name: 'A' }] };
            if (sql.includes('id <> $3')) return { rows: [{ id: B2, name: 'Cico Tech' }] };
            return { rows: [] };
        });
        expect((await run({ name: 'cico tech' })).status).toHaveBeenCalledWith(409);
    });
    test('supplier_id: null পাঠালে সংযোগ মুছে ($4=true,$5=null); না পাঠালে অপরিবর্তিত ($4=false)', async () => {
        query.mockImplementation(async (sql) => sql.startsWith('SELECT id, name FROM brands WHERE id') ? { rows: [{ id: B1, name: 'A' }] } : { rows: [{ id: B1, name: 'A' }] });
        await run({ supplier_id: null });
        let u = query.mock.calls.find(([s]) => s.includes('UPDATE brands'))[1];
        expect([u[3], u[4]]).toEqual([true, null]);
        query.mockClear();
        await run({ is_active: false });
        u = query.mock.calls.find(([s]) => s.includes('UPDATE brands'))[1];
        expect(u[3]).toBe(false);
    });
    test('অন্য tenant/অজানা → ৪০৪; অবৈধ id → ৪০০', async () => {
        query.mockResolvedValue({ rows: [] });
        expect((await run({ name: 'X' })).status).toHaveBeenCalledWith(404);
        const res = mkRes(); await updateBrand({ params: { id: 'zzz' }, body: {}, tenantId: 't1' }, res);
        expect(res.status).toHaveBeenCalledWith(400);
    });
});

describe('POST /brands/:id/merge', () => {
    const run = async (id, into) => {
        const res = mkRes(); await mergeBrand({ params: { id }, body: { into_id: into }, tenantId: 't1' }, res); return res;
    };
    test('পণ্য আগে সরে, তারপর পুরনো ব্র্যান্ড মোছে', async () => {
        query.mockImplementation(async (sql) => {
            if (sql.includes('id = ANY')) return { rows: [{ id: B1, name: 'Cico' }, { id: B2, name: 'Cico Tech' }] };
            if (sql.includes('UPDATE products')) return { rows: [], rowCount: 3 };
            return { rows: [] };
        });
        const res = await run(B1, B2);
        expect(body(res).data.moved_products).toBe(3);
        const order = query.mock.calls.map(([s]) => (s.includes('UPDATE products') ? 'move' : s.includes('DELETE FROM brands') ? 'delete' : 'other'));
        expect(order.indexOf('move')).toBeLessThan(order.indexOf('delete'));
        expect(query.mock.calls.find(([s]) => s.includes('UPDATE products'))[1]).toEqual([B1, 't1', B2, 'Cico Tech']);
    });
    test('নিজের সাথে মার্জ/অবৈধ আইডি → ৪০০; অন্য tenant-এর → ৪০৪', async () => {
        expect((await run(B1, B1)).status).toHaveBeenCalledWith(400);
        expect((await run('x', B2)).status).toHaveBeenCalledWith(400);
        query.mockResolvedValue({ rows: [{ id: B1, name: 'A' }] });          // into পাওয়া গেল না
        expect((await run(B1, B2)).status).toHaveBeenCalledWith(404);
    });
});

describe('পণ্য তৈরি/আপডেটে সার্ভার-সাইড নরমালাইজ', () => {
    test('create: "cico tech" লিখলে বিদ্যমান "Cico Tech" ও তার id সেভ হয়', async () => {
        query.mockImplementation(async (sql) => {
            if (sql.includes('FROM brands WHERE')) return { rows: [{ id: B1, name: 'Cico Tech', supplier_id: null }] };
            if (sql.includes('INSERT INTO products')) return { rows: [{ id: 'p1', stock: 0 }] };
            return { rows: [] };
        });
        const res = mkRes();
        await createProduct({ body: { name: 'X', sku: 'X1', price: 10, stock: 0, brand: 'cico tech ' }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, res);
        expect(res.status).toHaveBeenCalledWith(201);
        const params = query.mock.calls.find(([s]) => s.includes('INSERT INTO products'))[1];
        expect(params[14]).toBe('Cico Tech'); expect(params[19]).toBe(B1);
    });
    test('create: ব্র্যান্ড না দিলে brand/brand_id দুটোই null', async () => {
        query.mockImplementation(async (sql) => sql.includes('INSERT INTO products') ? { rows: [{ id: 'p1', stock: 0 }] } : { rows: [] });
        await createProduct({ body: { name: 'X', sku: 'X1', price: 10, stock: 0 }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, mkRes());
        const params = query.mock.calls.find(([s]) => s.includes('INSERT INTO products'))[1];
        expect([params[14], params[19]]).toEqual([null, null]);
    });
    test('create: ১২১ অক্ষরের ব্র্যান্ড → ৪০০', async () => {
        const res = mkRes();
        await createProduct({ body: { name: 'X', sku: 'X1', price: 10, stock: 0, brand: 'b'.repeat(121) }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(query.mock.calls.some(([s]) => s.includes('INSERT INTO products'))).toBe(false);
    });
    const upd = async (b) => {
        query.mockReset();
        query.mockImplementation(async (sql) => {
            if (sql.includes('FROM brands WHERE')) return { rows: [{ id: B1, name: 'Cico Tech', supplier_id: null }] };
            if (sql.includes('UPDATE products SET')) return { rows: [{ id: 'p1' }] };
            return { rows: [] };
        });
        const res = mkRes();
        await updateProduct({ params: { id: 'p1' }, body: { name: 'X', ...b }, tenantId: 't1', user: { id: 'a', role: 'admin' } }, res);
        return { res, p: query.mock.calls.find(([s]) => s.includes('UPDATE products SET'))?.[1] };
    };
    test('update: নতুন বানানে ব্র্যান্ড → সঠিক নাম+id ($16,$24), মোছার ফ্ল্যাগ false', async () => {
        const { p } = await upd({ brand: 'CICO TECH' });
        expect([p[15], p[23], p[24]]).toEqual(['Cico Tech', B1, false]);
    });
    test('update: ব্র্যান্ড না পাঠালে অপরিবর্তিত ($16,$24 null, $25 false)', async () => {
        const { p } = await upd({});
        expect([p[15], p[23], p[24]]).toEqual([null, null, false]);
    });
    test('update: ফাঁকা স্ট্রিং → ব্র্যান্ড মুছে ($25 true)', async () => {
        const { p } = await upd({ brand: '  ' });
        expect([p[15], p[23], p[24]]).toEqual([null, null, true]);
    });
});
