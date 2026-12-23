// ============================================================
// getProducts available_stock — আসল PostgreSQL-এ: নতুন (reserved_stock) vs পুরনো (live JSON স্ক্যান)
// চালাতে: LOCAL_PG_URL=postgres://user:pass@localhost:5432/dbname npx jest product.availableStock.realdb
// LOCAL_PG_URL না থাকলে skip। প্রোডাকশন URL দেবেন না (টেস্ট টেবিল DROP করে)।
// ============================================================
const URL = process.env.LOCAL_PG_URL;
const maybe = URL ? describe : describe.skip;

jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
let mockPool;
jest.mock('../config/db', () => ({
  query: (...a) => mockPool.query(...a),
  get pool() { return mockPool; },
  // আসল ট্রানজ্যাকশন — reservedStock.job এটা ব্যবহার করে (ফাঁকা mock হলে জব নিঃশব্দে কিছুই করে না)
  withTransaction: async (fn) => {
    const client = await mockPool.connect();
    try { await client.query('BEGIN'); const r = await fn(client); await client.query('COMMIT'); return r; }
    catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  },
}));
// upstream-এর product.controller এখন কমিশন-রেট/replace-stats/brand সার্ভিস আমদানি করে; commission.service
// শৃঙ্খলে tenantScopedDb লোড হয় এবং DB_SSL_CA ছাড়া মডিউল-লোডেই ছুঁড়ে ফেলে (প্রোডাকশনে এনভ থাকে)।
// এই টেস্ট শুধু available_stock/পেজিনেশন দেখে, তাই ওই সার্ভিসগুলো নিরীহ মক।
jest.mock('../services/commission.service', () => ({ getWorkerCommissionRateInfo: jest.fn(async () => ({})) }));
jest.mock('../services/replaceStats.service', () => ({ getReplaceStats: jest.fn(), getReplaceRisk: jest.fn() }));
jest.mock('../services/brand.service', () => ({ resolveBrand: jest.fn(async () => null), cleanBrandName: (b) => String(b || '').trim() }));
const mockStore = new Map();
jest.mock('../config/redis', () => ({
  getRedisClient: async () => ({
    get: async (k) => (mockStore.has(k) ? mockStore.get(k) : null),
    set: async (k, v) => { mockStore.set(k, v); },
    del: async (k) => { mockStore.delete(k); },
  }),
}));

const SCHEMA = `
DROP TABLE IF EXISTS orders, products, product_categories CASCADE;
DROP TYPE IF EXISTS order_status;
CREATE TYPE order_status AS ENUM ('pending','approved','rejected','cancelled','processing');
CREATE TABLE product_categories (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, name_bn text);
CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, name text NOT NULL, sku text,
  price numeric DEFAULT 0, cost_price numeric DEFAULT 0, stock int NOT NULL DEFAULT 0,
  reserved_stock int NOT NULL DEFAULT 0, return_stock int DEFAULT 0, defective_stock int DEFAULT 0,
  unit text, is_active boolean NOT NULL DEFAULT true, updated_at timestamptz DEFAULT now(),
  category_id uuid REFERENCES product_categories(id), description text, image_url text,
  brand text, brand_id uuid, discount numeric DEFAULT 0, discount_type text, reorder_point int DEFAULT 0, tax numeric DEFAULT 0, vat numeric DEFAULT 0,
  warranty_months int, expected_replace_pct numeric, supplier_refund_pct numeric);
CREATE TABLE orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  status order_status NOT NULL, items jsonb NOT NULL DEFAULT '[]', updated_at timestamptz DEFAULT now());
`;

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };

maybe('getProducts available_stock — আসল PostgreSQL', () => {
  let getProducts, T;
  beforeAll(async () => {
    const { Pool } = require('pg');
    mockPool = new Pool({ connectionString: URL });
    await mockPool.query(SCHEMA);
    ({ getProducts } = require('../controllers/product.controller'));
  });
  afterAll(async () => { await mockPool.end(); });
  beforeEach(async () => {
    mockStore.clear(); delete process.env.PRODUCT_LIST_LIVE_AVAILABLE;
    await mockPool.query('TRUNCATE orders, products CASCADE');
    T = (await mockPool.query('SELECT gen_random_uuid() AS id')).rows[0].id;
  });

  // আসল জবই চালাই — সূত্রের একমাত্র সংজ্ঞা config/reservedStockSql.js
  const job = () => require('../jobs/reservedStock.job');
  const reconcile = async () => { job().__resetForTests(); await job().syncReservedStock({ force: true }); };

  // আইটেমের আসল আকার (createOrder): requested_qty / approved_qty — `quantity` নয়
  const seed = async () => {
    const mk = async (name, stock, active = true) => (await mockPool.query(
      'INSERT INTO products (tenant_id,name,stock,is_active) VALUES ($1,$2,$3,$4) RETURNING id', [T, name, stock, active])).rows[0].id;
    const a = await mk('A', 100), b = await mk('B', 50), c = await mk('C', 10), d = await mk('D-inactive', 40, false);
    const it = (pid, q) => ({ product_id: pid, requested_qty: q, approved_qty: q, price: 10 });
    const order = (status, items) => mockPool.query('INSERT INTO orders (tenant_id,status,items) VALUES ($1,$2,$3)', [T, status, JSON.stringify(items)]);
    await order('pending',   [it(a, 5), it(b, 2)]);   // গোনা হবে
    await order('pending',   [it(a, 10)]);            // গোনা হবে
    await order('pending',   [it(c, 4), it(d, 6)]);   // গোনা হবে (d নিষ্ক্রিয়)
    await order('approved',  [it(a, 99)]);            // ❌ approve-এ stock আগেই কমেছে — গোনা হয় না
    await order('rejected',  [it(b, 99)]);            // ❌
    await order('cancelled', [it(c, 99)]);            // ❌
    return { a, b, c, d };
  };
  const list = async (query = {}) => {
    mockStore.clear();
    const res = mkRes();
    await getProducts({ query, tenantId: T, user: { role: 'admin' } }, res);
    return res.json.mock.calls[0][0];
  };
  const avail = (body) => Object.fromEntries(body.data.map((r) => [r.name, Number(r.available_stock)]));

  test('নতুন হিসাব = পুরনো live হিসাব (reconcile-এর পর), সক্রিয় ও নিষ্ক্রিয় দুটোতেই', async () => {
    await seed(); await reconcile();
    // is_active শুধু true/false নেয়: সক্রিয় (ডিফল্ট) ও নিষ্ক্রিয় (is_active=false) আলাদা তালিকা
    const freshActive = avail(await list());
    const freshInactive = avail(await list({ is_active: 'false' }));
    process.env.PRODUCT_LIST_LIVE_AVAILABLE = 'true';
    const liveActive = avail(await list());
    const liveInactive = avail(await list({ is_active: 'false' }));
    expect(freshActive).toEqual(liveActive);
    expect(freshInactive).toEqual(liveInactive);
    expect(liveActive).toMatchObject({ A: 85, B: 48, C: 6 });   // শুধু pending: A 5+10, B 2, C 4
    expect(liveInactive).toMatchObject({ 'D-inactive': 34 });
  });

  test('নিষ্ক্রিয় পণ্য reserved_stock বাসি থাকলেও সঠিক (live শাখা)', async () => {
    const { d } = await seed(); // reserved_stock কখনো reconcile হয়নি = ০ (বাসি)
    const body = await list({ is_active: 'false' });
    expect(avail(body)['D-inactive']).toBe(34); // 40 − 6 (live হিসাব, বাসি reserved_stock নয়)
    expect(d).toBeTruthy();
  });

  test('ফ্ল্যাগে রোলব্যাক: reserved_stock বাসি হলে live সঠিক মান দেয়', async () => {
    await seed(); // reserved_stock = ০ (বাসি)
    expect(avail(await list()).A).toBe(100); // নতুন পথ বাসি reserved_stock-এ নির্ভর করে — জানা সীমাবদ্ধতা
    process.env.PRODUCT_LIST_LIVE_AVAILABLE = 'true';
    expect(avail(await list()).A).toBe(85);  // ফ্ল্যাগ চালু = সবসময় সঠিক
  });

  test('পেজিনেশন আসল DB-তে: পেজগুলো মিলে সব পণ্য, কোনো ডুপ্লিকেট/বাদ নেই', async () => {
    for (let i = 0; i < 25; i++) await mockPool.query('INSERT INTO products (tenant_id,name,stock) VALUES ($1,$2,1)', [T, 'P' + String(i).padStart(2, '0')]);
    const seen = [];
    for (let page = 1; page <= 5; page++) {
      const body = await list({ limit: '10', page: String(page) });
      seen.push(...body.data.map((r) => r.name));
      if (!body.pagination.has_more) break;
    }
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    expect(seen).toEqual([...seen].sort());
  });

  test('search (non-cached) পথেও পেজিনেশন ঠিক', async () => {
    for (let i = 0; i < 12; i++) await mockPool.query('INSERT INTO products (tenant_id,name,stock) VALUES ($1,$2,1)', [T, 'Rice' + String(i).padStart(2, '0')]);
    const p1 = await list({ search: 'Rice', limit: '5', page: '1' });
    const p3 = await list({ search: 'Rice', limit: '5', page: '3' });
    expect(p1.data).toHaveLength(5); expect(p1.pagination.has_more).toBe(true);
    expect(p3.data).toHaveLength(2); expect(p3.pagination.has_more).toBe(false);
  });
});
