// ============================================================
// priceList — আসল PostgreSQL-এর বিরুদ্ধে চলা টেস্ট (mock নয়)
//
// চালাতে: LOCAL_PG_URL=postgres://user:pass@localhost:5432/dbname npx jest priceList.realdb
// (খালি/নতুন ডেটাবেস; নিচের schema নিজেই বানায়।) LOCAL_PG_URL না থাকলে skip — CI ভাঙে না।
// কখনো প্রোডাকশন/Supabase URL দেবেন না: টেস্ট টেবিল DROP করে।
// ============================================================
const URL = process.env.LOCAL_PG_URL;
const maybe = URL ? describe : describe.skip;

jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

let mockPool;
jest.mock('../config/db', () => ({
  query: (...a) => mockPool.query(...a),
  withTransaction: async (fn) => {
    const client = await mockPool.connect();
    try {
      await client.query('BEGIN');
      const r = await fn(client);
      await client.query('COMMIT');
      return r;
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  },
}));

const SCHEMA = `
DROP TABLE IF EXISTS price_list_customers, price_list_areas, price_list_items, price_lists, customers, routes, products CASCADE;
CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL);
CREATE TABLE routes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL);
CREATE TABLE customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL);
CREATE TABLE price_lists (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, name text, channel text NOT NULL DEFAULT 'retail');
CREATE TABLE price_list_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  price_list_id uuid NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  price numeric NOT NULL CHECK (price >= 0), updated_at timestamptz DEFAULT now(), UNIQUE (price_list_id, product_id));
CREATE TABLE price_list_areas (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  price_list_id uuid NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
  route_id uuid NOT NULL REFERENCES routes(id) ON DELETE CASCADE, UNIQUE (price_list_id, route_id));
CREATE TABLE price_list_customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  price_list_id uuid NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE, UNIQUE (customer_id, price_list_id));
`;

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const code = (res) => res.status.mock.calls[0][0];

maybe('priceList — আসল PostgreSQL', () => {
  let ctl, A, B, plA, plB;
  const ins = async (table, tenant, n = 1) =>
    (await mockPool.query(`INSERT INTO ${table} (tenant_id) SELECT $1 FROM generate_series(1,$2) RETURNING id`, [tenant, n])).rows.map((r) => r.id);
  const newList = async (tenant, channel = 'retail') =>
    (await mockPool.query(`INSERT INTO price_lists (tenant_id, name, channel) VALUES ($1,'x',$2) RETURNING id`, [tenant, channel])).rows[0].id;
  const count = async (sql, p = []) => Number((await mockPool.query(sql, p)).rows[0].n);

  beforeAll(async () => {
    const { Pool } = require('pg');
    mockPool = new Pool({ connectionString: URL });
    await mockPool.query(SCHEMA);
    ctl = require('../controllers/priceList.controller');
  });
  afterAll(async () => { await mockPool.end(); });
  beforeEach(async () => {
    await mockPool.query('TRUNCATE price_list_customers, price_list_areas, price_list_items, price_lists, customers, routes, products CASCADE');
    A = (await mockPool.query('SELECT gen_random_uuid() AS id')).rows[0].id;
    B = (await mockPool.query('SELECT gen_random_uuid() AS id')).rows[0].id;
    plA = await newList(A); plB = await newList(B);
  });

  describe('setPriceListItems — পুরনো লুপের সাথে ফলাফল সমান', () => {
    test('২০০ আইটেম + ডুপ্লিকেট + খারাপ সারি: শেষ মান জেতে, খারাপ সারি বাদ', async () => {
      const prods = await ins('products', A, 200);
      const items = prods.map((id, i) => ({ product_id: id, price: i + 1 }));
      items.push({ product_id: prods[0], price: 999 });      // ডুপ্লিকেট — শেষটা জেতে
      items.push({ product_id: prods[1], price: -5 });       // ঋণাত্মক — বাদ
      items.push({ product_id: prods[2], price: 'abc' });    // NaN — বাদ
      const res = mkRes();
      await ctl.setPriceListItems({ params: { id: plA }, tenantId: A, body: { items } }, res);
      expect(code(res)).toBe(200);
      expect(await count('SELECT count(*) n FROM price_list_items WHERE price_list_id=$1', [plA])).toBe(200);
      const p0 = (await mockPool.query('SELECT price FROM price_list_items WHERE product_id=$1', [prods[0]])).rows[0].price;
      expect(Number(p0)).toBe(999);
      const p1 = (await mockPool.query('SELECT price FROM price_list_items WHERE product_id=$1', [prods[1]])).rows[0].price;
      expect(Number(p1)).toBe(2); // -5 উপেক্ষিত, মূল দাম থাকে
    });

    test('আবার চালালে upsert: সারি বাড়ে না, দাম বদলায়', async () => {
      const prods = await ins('products', A, 5);
      const mk = (m) => prods.map((id) => ({ product_id: id, price: m }));
      await ctl.setPriceListItems({ params: { id: plA }, tenantId: A, body: { items: mk(10) } }, mkRes());
      await ctl.setPriceListItems({ params: { id: plA }, tenantId: A, body: { items: mk(20) } }, mkRes());
      expect(await count('SELECT count(*) n FROM price_list_items')).toBe(5);
      expect(await count('SELECT count(*) n FROM price_list_items WHERE price = 20')).toBe(5);
    });

    test('একটা product_id অবৈধ UUID হলে পুরোটা rollback (আংশিক লেখা নয়)', async () => {
      const prods = await ins('products', A, 3);
      const items = [{ product_id: prods[0], price: 1 }, { product_id: 'not-a-uuid', price: 2 }, { product_id: prods[1], price: 3 }];
      const res = mkRes();
      await ctl.setPriceListItems({ params: { id: plA }, tenantId: A, body: { items } }, res);
      expect(code(res)).toBe(500);
      expect(await count('SELECT count(*) n FROM price_list_items')).toBe(0);
    });

    test('🔒 tenant B-র তালিকায় tenant A লিখতে পারে না', async () => {
      const prods = await ins('products', A, 1);
      const res = mkRes();
      await ctl.setPriceListItems({ params: { id: plB }, tenantId: A, body: { items: [{ product_id: prods[0], price: 5 }] } }, res);
      expect(code(res)).toBe(404);
      expect(await count('SELECT count(*) n FROM price_list_items')).toBe(0);
    });
  });

  describe('addPriceListAreas', () => {
    test('নিজের রুট যোগ হয়, ডুপ্লিকেট নিরীহ', async () => {
      const routes = await ins('routes', A, 3);
      const body = { route_ids: [...routes, routes[0]] };
      const res = mkRes();
      await ctl.addPriceListAreas({ params: { id: plA }, tenantId: A, body }, res);
      expect(code(res)).toBe(200);
      await ctl.addPriceListAreas({ params: { id: plA }, tenantId: A, body }, mkRes());
      expect(await count('SELECT count(*) n FROM price_list_areas WHERE price_list_id=$1', [plA])).toBe(3);
    });

    test('🔒 অন্য tenant-এর route_id নিঃশব্দে বাদ যায়', async () => {
      const mine = await ins('routes', A, 1);
      const theirs = await ins('routes', B, 1);
      await ctl.addPriceListAreas({ params: { id: plA }, tenantId: A, body: { route_ids: [mine[0], theirs[0]] } }, mkRes());
      const rows = (await mockPool.query('SELECT route_id FROM price_list_areas')).rows.map((r) => r.route_id);
      expect(rows).toEqual([mine[0]]);
    });

    test('🔒 tenant B-র তালিকায় যোগ করা যায় না', async () => {
      const mine = await ins('routes', A, 1);
      const res = mkRes();
      await ctl.addPriceListAreas({ params: { id: plB }, tenantId: A, body: { route_ids: mine } }, res);
      expect(code(res)).toBe(404);
      expect(await count('SELECT count(*) n FROM price_list_areas')).toBe(0);
    });
  });

  describe('addPriceListCustomers', () => {
    test('একই channel-এর পুরনো তালিকা থেকে কাস্টমার সরে নতুনে আসে', async () => {
      const plA2 = await newList(A, 'retail');
      const cs = await ins('customers', A, 3);
      await ctl.addPriceListCustomers({ params: { id: plA }, tenantId: A, body: { customer_ids: cs } }, mkRes());
      await ctl.addPriceListCustomers({ params: { id: plA2 }, tenantId: A, body: { customer_ids: [cs[0], cs[1]] } }, mkRes());
      expect(await count('SELECT count(*) n FROM price_list_customers WHERE price_list_id=$1', [plA])).toBe(1);   // শুধু cs[2]
      expect(await count('SELECT count(*) n FROM price_list_customers WHERE price_list_id=$1', [plA2])).toBe(2);
    });

    test('ভিন্ন channel-এর তালিকার অ্যাসাইনমেন্ট অক্ষত', async () => {
      const wholesale = await newList(A, 'wholesale');
      const cs = await ins('customers', A, 1);
      await ctl.addPriceListCustomers({ params: { id: wholesale }, tenantId: A, body: { customer_ids: cs } }, mkRes());
      await ctl.addPriceListCustomers({ params: { id: plA }, tenantId: A, body: { customer_ids: cs } }, mkRes());
      expect(await count('SELECT count(*) n FROM price_list_customers WHERE customer_id=$1', [cs[0]])).toBe(2);
    });

    test('🔒 অন্য tenant-এর customer_id বাদ; তাদের অ্যাসাইনমেন্টও ছোঁয়া হয় না', async () => {
      const mine = await ins('customers', A, 1);
      const theirs = await ins('customers', B, 1);
      await mockPool.query('INSERT INTO price_list_customers (price_list_id, customer_id) VALUES ($1,$2)', [plB, theirs[0]]);
      await ctl.addPriceListCustomers({ params: { id: plA }, tenantId: A, body: { customer_ids: [mine[0], theirs[0]] } }, mkRes());
      expect(await count('SELECT count(*) n FROM price_list_customers WHERE price_list_id=$1', [plA])).toBe(1);
      expect(await count('SELECT count(*) n FROM price_list_customers WHERE price_list_id=$1', [plB])).toBe(1); // B-র অক্ষত
    });
  });

  describe('🔒 remove* — অন্য tenant-এর ডেটা মোছা যায় না', () => {
    test('removePriceListItem / Area / Customer', async () => {
      const [prod] = await ins('products', B, 1);
      const [route] = await ins('routes', B, 1);
      const [cust] = await ins('customers', B, 1);
      await mockPool.query('INSERT INTO price_list_items (price_list_id, product_id, price) VALUES ($1,$2,5)', [plB, prod]);
      await mockPool.query('INSERT INTO price_list_areas (price_list_id, route_id) VALUES ($1,$2)', [plB, route]);
      await mockPool.query('INSERT INTO price_list_customers (price_list_id, customer_id) VALUES ($1,$2)', [plB, cust]);
      const r1 = mkRes(), r2 = mkRes(), r3 = mkRes();
      await ctl.removePriceListItem({ params: { id: plB, productId: prod }, tenantId: A }, r1);
      await ctl.removePriceListArea({ params: { id: plB, routeId: route }, tenantId: A }, r2);
      await ctl.removePriceListCustomer({ params: { id: plB, customerId: cust }, tenantId: A }, r3);
      expect([code(r1), code(r2), code(r3)]).toEqual([404, 404, 404]);
      expect(await count('SELECT count(*) n FROM price_list_items')).toBe(1);
      expect(await count('SELECT count(*) n FROM price_list_areas')).toBe(1);
      expect(await count('SELECT count(*) n FROM price_list_customers')).toBe(1);
    });

    test('নিজের তালিকায় মোছা কাজ করে', async () => {
      const [prod] = await ins('products', A, 1);
      await mockPool.query('INSERT INTO price_list_items (price_list_id, product_id, price) VALUES ($1,$2,5)', [plA, prod]);
      const res = mkRes();
      await ctl.removePriceListItem({ params: { id: plA, productId: prod }, tenantId: A }, res);
      expect(code(res)).toBe(200);
      expect(await count('SELECT count(*) n FROM price_list_items')).toBe(0);
    });
  });
});
