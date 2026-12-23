// ============================================================
// order approve / reject / cancel — আসল PostgreSQL-এ, *একসাথে দুবার* চাপার রেস সহ
// চালাতে: LOCAL_PG_URL=postgres://user:pass@localhost:5432/nvtest npx jest realdb
// ⚠️ টেস্ট টেবিল DROP করে — প্রোডাকশন/Supabase URL কখনো নয়। URL না থাকলে skip।
// ============================================================
const URL = process.env.LOCAL_PG_URL;
const maybe = URL ? describe : describe.skip;

jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
let mockPool;
jest.mock('../config/db', () => ({
  query: (...a) => mockPool.query(...a),
  withTransaction: async (fn) => {
    const client = await mockPool.connect();
    try { await client.query('BEGIN'); const r = await fn(client); await client.query('COMMIT'); return r; }
    catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  },
}));
const mockNotify = jest.fn(async () => {});
const mockPush = jest.fn(() => Promise.resolve());
const mockLedger = jest.fn(async () => {});
const mockFefo = jest.fn(async () => {});
jest.mock('../services/firebase.notify', () => ({ firebaseNotify: (...a) => mockNotify(...a) }));
jest.mock('../services/fcm.service', () => ({ sendPushNotification: (...a) => mockPush(...a) }));
jest.mock('../services/email.service', () => ({ sendOrderNotificationEmail: jest.fn() }));
jest.mock('../config/firebase', () => ({ getDB: jest.fn() }));
jest.mock('../controllers/ledger.controller', () => ({ addLedgerEntry: (...a) => mockLedger(...a) }));
jest.mock('../services/batchFefo.utils', () => ({ consumeBatchesFEFO: (...a) => mockFefo(...a) }));

const SCHEMA = `
DROP TABLE IF EXISTS orders, products, users CASCADE;
DROP TYPE IF EXISTS order_status;
CREATE TYPE order_status AS ENUM ('pending','approved','rejected','cancelled','processing');
CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, manager_id uuid);
CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, name text NOT NULL,
  stock int NOT NULL DEFAULT 100, reserved_stock int NOT NULL DEFAULT 0, is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz DEFAULT now());
CREATE TABLE orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, worker_id uuid,
  manager_id uuid, status order_status NOT NULL DEFAULT 'pending', items jsonb NOT NULL DEFAULT '[]',
  total_amount numeric DEFAULT 0, note text, warehouse_id uuid, reject_reason text, approved_at timestamptz,
  updated_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now());
`;
const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const code = (res) => res.status.mock.calls[0][0];

maybe('order transitions — আসল PostgreSQL', () => {
  let ctl, T, worker, admin;
  const q = (sql, p) => mockPool.query(sql, p);
  const mkProduct = async (name, stock = 100, reserved = 0, tenant = T) =>
    (await q('INSERT INTO products (tenant_id,name,stock,reserved_stock) VALUES ($1,$2,$3,$4) RETURNING id', [tenant, name, stock, reserved])).rows[0].id;
  const mkOrder = async (items, status = 'pending', tenant = T) =>
    (await q('INSERT INTO orders (tenant_id,worker_id,status,items) VALUES ($1,$2,$3,$4::jsonb) RETURNING id', [tenant, worker, status, JSON.stringify(items)])).rows[0].id;
  const item = (pid, req, appr = req) => ({ product_id: pid, product_name: 'P', requested_qty: req, approved_qty: appr, price: 10 });
  const prod = async (id) => (await q('SELECT stock, reserved_stock FROM products WHERE id=$1', [id])).rows[0];
  const statusOf = async (id) => (await q('SELECT status FROM orders WHERE id=$1', [id])).rows[0].status;
  const asAdmin = (extra = {}) => ({ tenantId: T, user: { id: admin, role: 'admin', tenantId: T }, ...extra });
  const asWorker = (extra = {}) => ({ tenantId: T, user: { id: worker, role: 'worker', tenantId: T }, ...extra });

  beforeAll(async () => {
    const { Pool } = require('pg');
    mockPool = new Pool({ connectionString: URL, max: 10 });
    await q(SCHEMA);
    ctl = require('../controllers/order.controller');
  });
  afterAll(async () => { await mockPool.end(); });
  beforeEach(async () => {
    await q('TRUNCATE orders, products, users CASCADE');
    T = (await q('SELECT gen_random_uuid() AS id')).rows[0].id;
    worker = (await q('INSERT INTO users (tenant_id) VALUES ($1) RETURNING id', [T])).rows[0].id;
    admin = (await q('INSERT INTO users (tenant_id) VALUES ($1) RETURNING id', [T])).rows[0].id;
    [mockNotify, mockPush, mockLedger, mockFefo].forEach((m) => m.mockClear());
  });

  describe('rejectOrder', () => {
    test('সফল: রিজার্ভ মুক্ত, status = rejected', async () => {
      const p = await mkProduct('A', 100, 10);
      const o = await mkOrder([item(p, 4)]);
      const res = mkRes();
      await ctl.rejectOrder({ ...asAdmin(), params: { id: o }, body: { reason: 'x' } }, res);
      expect(code(res)).toBe(200);
      expect(await statusOf(o)).toBe('rejected');
      expect((await prod(p)).reserved_stock).toBe(6);
    });

    test('🔒 একসাথে দুইবার reject: একটা 200, একটা 409; রিজার্ভ কমে মাত্র একবার', async () => {
      const p = await mkProduct('A', 100, 10);
      const o = await mkOrder([item(p, 4)]);
      const [r1, r2] = [mkRes(), mkRes()];
      await Promise.all([
        ctl.rejectOrder({ ...asAdmin(), params: { id: o }, body: {} }, r1),
        ctl.rejectOrder({ ...asAdmin(), params: { id: o }, body: {} }, r2),
      ]);
      // একটা সফল (200); অন্যটা ব্যর্থ — 409 (লকে অপেক্ষার পর দেখল pending নেই) অথবা 404 (লকের আগেই
      // প্রথম SELECT-এ দেখল pending নেই)। কোনটা আসবে timing-নির্ভর; দুটোই নিরাপদ, ডেটা একই।
      const codes = [code(r1), code(r2)].sort();
      expect(codes[0]).toBe(200);
      expect([404, 409]).toContain(codes[1]);
      expect((await prod(p)).reserved_stock).toBe(6);   // আগে: ২ (দুবার কমত)
    });

    test('🔒 পরমাণুতা: মাঝপথে ব্যর্থ হলে কোনো রিজার্ভ বদলায় না, অর্ডার pending থাকে', async () => {
      const p = await mkProduct('A', 100, 10);
      const o = await mkOrder([item(p, 4), { product_id: 'not-a-uuid', requested_qty: 1 }]);
      const res = mkRes();
      await ctl.rejectOrder({ ...asAdmin(), params: { id: o }, body: {} }, res);
      expect(code(res)).toBe(500);
      expect(await statusOf(o)).toBe('pending');
      expect((await prod(p)).reserved_stock).toBe(10);  // আগে: ৬ (প্রথম আইটেম কমে যেত)
    });

    test('🔒 অন্য tenant-এর অর্ডার reject করা যায় না; কোনো নোটিফিকেশনও যায় না', async () => {
      const other = (await q('SELECT gen_random_uuid() AS id')).rows[0].id;
      const p = await mkProduct('A', 100, 10, other);
      const o = await mkOrder([item(p, 4)], 'pending', other);
      const res = mkRes();
      await ctl.rejectOrder({ ...asAdmin(), params: { id: o }, body: {} }, res);   // T-এর admin
      expect(code(res)).toBe(404);
      expect(await statusOf(o)).toBe('pending');
      expect(mockNotify).not.toHaveBeenCalled();
    });

    test('ইতিমধ্যে approved অর্ডার reject হয় না', async () => {
      const p = await mkProduct('A', 100, 0);
      const o = await mkOrder([item(p, 4)], 'approved');
      const res = mkRes();
      await ctl.rejectOrder({ ...asAdmin(), params: { id: o }, body: {} }, res);
      expect(code(res)).toBe(404);
    });
  });

  describe('cancelOrder', () => {
    test('সফল: রিজার্ভ মুক্ত', async () => {
      const p = await mkProduct('A', 100, 10);
      const o = await mkOrder([item(p, 4)]);
      const res = mkRes();
      await ctl.cancelOrder({ ...asWorker(), params: { id: o } }, res);
      expect(code(res)).toBe(200);
      expect(await statusOf(o)).toBe('cancelled');
      expect((await prod(p)).reserved_stock).toBe(6);
    });

    test('🔒 ডাবল-ক্লিক (একসাথে দুইবার cancel): রিজার্ভ কমে মাত্র একবার', async () => {
      const p = await mkProduct('A', 100, 10);
      const o = await mkOrder([item(p, 4)]);
      const [r1, r2] = [mkRes(), mkRes()];
      await Promise.all([
        ctl.cancelOrder({ ...asWorker(), params: { id: o } }, r1),
        ctl.cancelOrder({ ...asWorker(), params: { id: o } }, r2),
      ]);
      expect([code(r1), code(r2)].sort()).toEqual([200, 409]);
      expect((await prod(p)).reserved_stock).toBe(6);
    });

    test('reject আর cancel একসাথে এলে রিজার্ভ একবারই কমে', async () => {
      const p = await mkProduct('A', 100, 10);
      const o = await mkOrder([item(p, 4)]);
      const [r1, r2] = [mkRes(), mkRes()];
      await Promise.all([
        ctl.rejectOrder({ ...asAdmin(), params: { id: o }, body: {} }, r1),
        ctl.cancelOrder({ ...asWorker(), params: { id: o } }, r2),
      ]);
      expect((await prod(p)).reserved_stock).toBe(6);
      expect(['rejected', 'cancelled']).toContain(await statusOf(o));
    });
  });

  describe('approveOrder', () => {
    test('সফল: stock কমে, রিজার্ভ মুক্ত, status = approved, ledger একবার', async () => {
      const p = await mkProduct('A', 100, 10);
      const o = await mkOrder([item(p, 4)]);
      const res = mkRes();
      await ctl.approveOrder({ ...asAdmin(), params: { id: o }, body: {} }, res);
      expect(code(res)).toBe(200);
      expect(await statusOf(o)).toBe('approved');
      expect(await prod(p)).toEqual({ stock: 96, reserved_stock: 6 });
      expect(mockLedger).toHaveBeenCalledTimes(1);
    });

    test('🔒 একসাথে দুইবার approve: stock কমে মাত্র একবার (আগে দুবার), ledger একবার', async () => {
      const p = await mkProduct('A', 100, 10);
      const o = await mkOrder([item(p, 4)]);
      const [r1, r2] = [mkRes(), mkRes()];
      await Promise.all([
        ctl.approveOrder({ ...asAdmin(), params: { id: o }, body: {} }, r1),
        ctl.approveOrder({ ...asAdmin(), params: { id: o }, body: {} }, r2),
      ]);
      expect([code(r1), code(r2)].sort()).toEqual([200, 409]);
      expect(await prod(p)).toEqual({ stock: 96, reserved_stock: 6 });   // আগে: stock 92, reserved 2
      expect(mockLedger).toHaveBeenCalledTimes(1);
      expect(mockFefo).toHaveBeenCalledTimes(1);
    });

    test('🔒 approve আর reject একসাথে: যেকোনো একটা জেতে, স্টক-রিজার্ভ সামঞ্জস্যপূর্ণ থাকে', async () => {
      const p = await mkProduct('A', 100, 10);
      const o = await mkOrder([item(p, 4)]);
      await Promise.all([
        ctl.approveOrder({ ...asAdmin(), params: { id: o }, body: {} }, mkRes()),
        ctl.rejectOrder({ ...asAdmin(), params: { id: o }, body: {} }, mkRes()),
      ]);
      const st = await statusOf(o); const pr = await prod(p);
      if (st === 'approved') expect(pr).toEqual({ stock: 96, reserved_stock: 6 });
      else expect(pr).toEqual({ stock: 100, reserved_stock: 6 });    // rejected: stock অক্ষত
      expect(['approved', 'rejected']).toContain(st);
    });

    test('অনুমোদিত অর্ডার আবার approve করলে 404 (আগের মতো, ডেটা অপরিবর্তিত)', async () => {
      const p = await mkProduct('A', 100, 0);
      const o = await mkOrder([item(p, 4)], 'approved');
      const res = mkRes();
      await ctl.approveOrder({ ...asAdmin(), params: { id: o }, body: {} }, res);
      expect(code(res)).toBe(404);
      expect((await prod(p)).stock).toBe(100);
    });
  });
});
