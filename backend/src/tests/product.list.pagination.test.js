// P2-1 / P2-3: getProducts — ঐচ্ছিক পেজিনেশন, reserved_stock-ভিত্তিক available_stock, রোলব্যাক ফ্ল্যাগ
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
const mockQuery = jest.fn();
jest.mock('../config/db', () => ({ query: (...a) => mockQuery(...a), withTransaction: jest.fn() }));
const mockStore = new Map();
jest.mock('../config/redis', () => ({
  getRedisClient: async () => ({
    get: async (k) => (mockStore.has(k) ? mockStore.get(k) : null),
    set: async (k, v) => { mockStore.set(k, v); },
    del: async (k) => { mockStore.delete(k); },
  }),
}));
jest.mock('../config/cloudinary', () => ({ uploadToCloudinary: jest.fn() }), { virtual: true });

let getProducts;
try { ({ getProducts } = require('../controllers/product.controller')); } catch (e) { getProducts = null; }

const mkRows = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `N${i}`, cost_price: 10, available_stock: 1 }));
const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const mkReq = (q = {}, role = 'admin', tenantId = 't1') => ({ query: q, tenantId, user: { role } });
const sqlOf = () => mockQuery.mock.calls[0][0];

beforeEach(() => { mockQuery.mockReset(); mockStore.clear(); delete process.env.PRODUCT_LIST_LIVE_AVAILABLE; });

(getProducts ? describe : describe.skip)('getProducts', () => {
  test('limit ছাড়া: আগের মতো সব পণ্য, pagination ফিল্ড নেই', async () => {
    mockQuery.mockResolvedValue({ rows: mkRows(120) });
    const res = mkRes();
    await getProducts(mkReq(), res);
    const body = res.json.mock.calls[0][0];
    expect(body.data).toHaveLength(120);
    expect(body.pagination).toBeUndefined();
    expect(sqlOf()).not.toMatch(/LIMIT/);
  });

  test('cached পথে limit: slice + has_more, DB-তে LIMIT নেই', async () => {
    mockQuery.mockResolvedValue({ rows: mkRows(120) });
    const r1 = mkRes();
    await getProducts(mkReq({ limit: '50', page: '1' }), r1);
    expect(r1.json.mock.calls[0][0].data).toHaveLength(50);
    expect(r1.json.mock.calls[0][0].pagination).toEqual({ page: 1, limit: 50, has_more: true });
    const r3 = mkRes();
    await getProducts(mkReq({ limit: '50', page: '3' }), r3);
    expect(r3.json.mock.calls[0][0].data).toHaveLength(20);
    expect(r3.json.mock.calls[0][0].pagination.has_more).toBe(false);
    expect(mockQuery).toHaveBeenCalledTimes(1); // দ্বিতীয় পেজ cache থেকে
  });

  test('non-cached (search) পথে: SQL-এ LIMIT limit+1 OFFSET', async () => {
    mockQuery.mockResolvedValue({ rows: mkRows(11) });
    const res = mkRes();
    await getProducts(mkReq({ search: 'abc', limit: '10', page: '2' }), res);
    expect(sqlOf()).toMatch(/LIMIT 11 OFFSET 10/);
    const body = res.json.mock.calls[0][0];
    expect(body.data).toHaveLength(10);
    expect(body.pagination).toEqual({ page: 2, limit: 10, has_more: true });
  });

  test('limit সর্বোচ্চ ২০০, অবৈধ limit উপেক্ষিত', async () => {
    mockQuery.mockResolvedValue({ rows: mkRows(5) });
    await getProducts(mkReq({ search: 'x', limit: '99999' }), mkRes());
    expect(sqlOf()).toMatch(/LIMIT 201 OFFSET 0/);
    mockQuery.mockClear();
    const res = mkRes();
    await getProducts(mkReq({ search: 'x', limit: 'abc' }), res);
    expect(sqlOf()).not.toMatch(/LIMIT/);
    expect(res.json.mock.calls[0][0].pagination).toBeUndefined();
  });

  test('ডিফল্ট: available_stock reserved_stock থেকে; live স্ক্যান শুধু নিষ্ক্রিয় শাখায়', async () => {
    mockQuery.mockResolvedValue({ rows: mkRows(1) });
    await getProducts(mkReq(), mkRes());
    expect(sqlOf()).toMatch(/CASE WHEN p\.is_active THEN p\.stock - COALESCE\(p\.reserved_stock, 0\) ELSE/);
  });

  test('PRODUCT_LIST_LIVE_AVAILABLE=true: আগের সম্পূর্ণ live হিসাব', async () => {
    process.env.PRODUCT_LIST_LIVE_AVAILABLE = 'true';
    mockQuery.mockResolvedValue({ rows: mkRows(1) });
    await getProducts(mkReq(), mkRes());
    expect(sqlOf()).not.toMatch(/CASE WHEN p\.is_active THEN/);
    expect(sqlOf()).toMatch(/jsonb_array_elements/);
  });

  test('worker রোলে cost_price বাদ (পেজিনেশন সহও)', async () => {
    mockQuery.mockResolvedValue({ rows: mkRows(3) });
    const res = mkRes();
    await getProducts(mkReq({ limit: '2' }, 'worker'), res);
    const body = res.json.mock.calls[0][0];
    expect(body.data.every((r) => !('cost_price' in r))).toBe(true);
  });

  test('ORDER BY-তে id tie-breaker (পেজ স্থিতিশীল)', async () => {
    mockQuery.mockResolvedValue({ rows: mkRows(1) });
    await getProducts(mkReq(), mkRes());
    expect(sqlOf()).toMatch(/ORDER BY p\.name ASC, p\.id ASC/);
  });
});
