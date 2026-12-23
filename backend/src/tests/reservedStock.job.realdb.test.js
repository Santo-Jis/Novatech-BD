// ============================================================
// reservedStock.job — আসল PostgreSQL-এ (mock নয়)
// চালাতে: LOCAL_PG_URL=postgres://user:pass@localhost:5432/nvtest npx jest realdb
// ⚠️ টেস্ট টেবিল DROP করে — প্রোডাকশন/Supabase URL কখনো নয়। URL না থাকলে skip।
// ============================================================
const URL = process.env.LOCAL_PG_URL;
const maybe = URL ? describe : describe.skip;

const mockWarn = jest.fn();
const mockInfo = jest.fn();
jest.mock('../config/logger', () => ({ info: (...a) => mockInfo(...a), warn: (...a) => mockWarn(...a), error: jest.fn() }));
let mockPool;
jest.mock('../config/db', () => ({
  query: (...a) => mockPool.query(...a),
  get pool() { return mockPool; },
  withTransaction: async (fn) => {
    const client = await mockPool.connect();
    try { await client.query('BEGIN'); const r = await fn(client); await client.query('COMMIT'); return r; }
    catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  },
}));

const SCHEMA = `
DROP TABLE IF EXISTS orders, products CASCADE;
DROP TYPE IF EXISTS order_status;
CREATE TYPE order_status AS ENUM ('pending','approved','rejected','cancelled','processing');
CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, name text NOT NULL,
  stock int NOT NULL DEFAULT 100, reserved_stock int NOT NULL DEFAULT 0, is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz DEFAULT now());
CREATE TABLE orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  status order_status NOT NULL DEFAULT 'pending', items jsonb NOT NULL DEFAULT '[]', updated_at timestamptz DEFAULT now());
`;

maybe('reservedStock.job — আসল PostgreSQL', () => {
  let job, T;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mkProduct = async (name, reserved = 0, active = true, tenant = T) =>
    (await mockPool.query('INSERT INTO products (tenant_id,name,reserved_stock,is_active) VALUES ($1,$2,$3,$4) RETURNING id', [tenant, name, reserved, active])).rows[0].id;
  const mkOrder = (status, items, tenant = T) =>
    mockPool.query('INSERT INTO orders (tenant_id,status,items) VALUES ($1,$2,$3::jsonb)', [tenant, status, JSON.stringify(items)]);
  const reservedOf = async (id) => Number((await mockPool.query('SELECT reserved_stock r FROM products WHERE id=$1', [id])).rows[0].r);
  const sync = () => job.syncReservedStock({ force: true });
  // অর্ডারে আসলে যে আকারে আইটেম লেখা হয় (createOrder দেখুন): requested_qty / approved_qty — `quantity` নয়
  const item = (pid, req, appr = req) => ({ product_id: pid, requested_qty: req, approved_qty: appr, price: 10 });

  beforeAll(async () => {
    const { Pool } = require('pg');
    mockPool = new Pool({ connectionString: URL, max: 8 });
    await mockPool.query(SCHEMA);
    job = require('../jobs/reservedStock.job');
  });
  afterAll(async () => { await mockPool.end(); });
  beforeEach(async () => {
    await mockPool.query('TRUNCATE orders, products CASCADE');
    T = (await mockPool.query('SELECT gen_random_uuid() AS id')).rows[0].id;
    job.__resetForTests(); mockWarn.mockClear(); mockInfo.mockClear();
  });

  test('✅ মূল বাগ: বৈধ রিজার্ভ আর মুছে যায় না, এবং কোনো drift-warn নেই', async () => {
    const a = await mkProduct('A', 7);
    await mkOrder('pending', [item(a, 7)]);
    await sync();
    expect(await reservedOf(a)).toBe(7);
    expect(mockWarn).not.toHaveBeenCalled();
  });

  test('📜 রিগ্রেশন-প্রমাণ: পুরনো সূত্র (item->>quantity) একই ডেটায় রিজার্ভ ০ করে দিত', async () => {
    const a = await mkProduct('A', 7);
    await mkOrder('pending', [item(a, 7)]);
    // পুরনো job-এর হুবহু হিসাব
    await mockPool.query(`
      WITH reserved AS (
        SELECT (item->>'product_id')::uuid AS product_id,
               SUM(CASE WHEN item->>'quantity' ~ '^[0-9]+$' THEN (item->>'quantity')::int ELSE 0 END) AS qty
        FROM orders o CROSS JOIN LATERAL jsonb_array_elements(o.items) AS item
        WHERE o.status IN ('pending','approved','processing') GROUP BY 1),
      target AS (SELECT p.id, COALESCE(r.qty,0) AS qty FROM products p LEFT JOIN reserved r ON r.product_id=p.id WHERE p.is_active)
      UPDATE products p SET reserved_stock = t.qty FROM target t WHERE p.id=t.id AND p.reserved_stock IS DISTINCT FROM t.qty`);
    expect(await reservedOf(a)).toBe(0); // ← বাগটা এই: ৭ থেকে ০
  });

  test('drift থাকলে সংশোধন হয় এবং WARN-এ আগের/পরের মান লগ হয়', async () => {
    const a = await mkProduct('A', 0);            // বাসি
    await mkOrder('pending', [item(a, 5)]);
    await sync();
    expect(await reservedOf(a)).toBe(5);
    expect(mockWarn).toHaveBeenCalledTimes(1);
    const meta = mockWarn.mock.calls[0][1];
    expect(meta.corrected).toBe(1);
    expect(meta.sample[0]).toMatchObject({ product_id: a, name: 'A', before: 0, after: 5 });
  });

  test('শুধু pending গোনা হয়: approved/rejected/cancelled/processing নয়', async () => {
    const a = await mkProduct('A', 0);
    await mkOrder('pending', [item(a, 3)]);
    for (const st of ['approved', 'rejected', 'cancelled', 'processing']) await mkOrder(st, [item(a, 100)]);
    await sync();
    expect(await reservedOf(a)).toBe(3);
  });

  test('একই পণ্য একাধিক pending অর্ডারে যোগ হয়; requested_qty-ই ধরা হয় (approved_qty নয়)', async () => {
    const a = await mkProduct('A', 0);
    await mkOrder('pending', [item(a, 4, 1)]);
    await mkOrder('pending', [item(a, 6, 2)]);
    await sync();
    expect(await reservedOf(a)).toBe(10);
  });

  test('খারাপ ডেটায় ভাঙে না: অ-array items, অবৈধ qty/product_id', async () => {
    const a = await mkProduct('A', 0);
    await mockPool.query(`INSERT INTO orders (tenant_id,status,items) VALUES ($1,'pending','{"x":1}'::jsonb)`, [T]);
    await mkOrder('pending', [{ product_id: 'not-a-uuid', requested_qty: 5 }, { product_id: a, requested_qty: 'abc' }, { requested_qty: 3 }, item(a, 2)]);
    await sync();
    expect(await reservedOf(a)).toBe(2);
  });

  test('🔒 tenant বিচ্ছিন্নতা: অন্য tenant-এর অর্ডার এই tenant-এর পণ্যে গোনা হয় না', async () => {
    const other = (await mockPool.query('SELECT gen_random_uuid() AS id')).rows[0].id;
    const a = await mkProduct('A', 0);
    await mkOrder('pending', [item(a, 9)], other);
    await sync();
    expect(await reservedOf(a)).toBe(0);
  });

  test('নিষ্ক্রিয় পণ্য ছোঁয়া হয় না', async () => {
    const a = await mkProduct('Inactive', 4, false);
    await sync();
    expect(await reservedOf(a)).toBe(4);
  });

  test('🔒 SKIP LOCKED: অর্ডার-লেনদেনের হাতে থাকা পণ্যের জন্য জব অপেক্ষা করে না, বাকিগুলো ঠিক করে', async () => {
    const busy = await mkProduct('Busy', 0);
    const free = await mkProduct('Free', 0);
    await mkOrder('pending', [item(busy, 5), item(free, 8)]);
    const holder = await mockPool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM products WHERE id=$1 FOR UPDATE', [busy]); // চলমান লেনদেন
    const t0 = Date.now();
    await sync();
    expect(Date.now() - t0).toBeLessThan(2000);       // লকের জন্য আটকায়নি
    await holder.query('COMMIT'); holder.release();
    expect(await reservedOf(free)).toBe(8);           // ঠিক হয়েছে
    expect(await reservedOf(busy)).toBe(0);           // বাদ পড়েছে (লেনদেনের মালিকানা)
    await sync();                                     // পরের রানে ধরা পড়ে
    expect(await reservedOf(busy)).toBe(5);
  });

  test('🔒 রেস: আধা-commit createOrder চলাকালীন জব রিজার্ভ মুছতে পারে না', async () => {
    const a = await mkProduct('A', 0);
    // createOrder-এর মতো: অর্ডার INSERT + রিজার্ভ +5, কিন্তু এখনো commit হয়নি
    const tx = await mockPool.connect();
    await tx.query('BEGIN');
    await tx.query(`INSERT INTO orders (tenant_id,status,items) VALUES ($1,'pending',$2::jsonb)`, [T, JSON.stringify([item(a, 5)])]);
    await tx.query('UPDATE products SET reserved_stock = reserved_stock + 5 WHERE id=$1', [a]);
    await sync();                                     // জব এখন চলল — a লকড, তাই বাদ
    await tx.query('COMMIT'); tx.release();
    expect(await reservedOf(a)).toBe(5);              // আগে এখানে ০ হয়ে যেত
    await sync();
    expect(await reservedOf(a)).toBe(5);
    expect(mockWarn).not.toHaveBeenCalled();
  });

  test('সক্রিয় পণ্য না থাকলে বা কিছু না বদলালে ঠিকঠাক চলে', async () => {
    await sync();
    expect(mockWarn).not.toHaveBeenCalled();
    const a = await mkProduct('A', 0);
    await sync(); await sync();
    expect(await reservedOf(a)).toBe(0);
  });
});
