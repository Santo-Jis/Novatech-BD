// ============================================================
// migration_drop_duplicate_indexes.sql — আসল PostgreSQL-এ, প্রোডাকশনের ডুপ্লিকেটের প্রতিলিপিতে
// চালাতে: LOCAL_PG_URL=postgres://user:pass@localhost:5432/nvtest npx jest realdb
// ⚠️ টেস্ট টেবিল DROP করে — প্রোডাকশন/Supabase URL কখনো নয়। URL না থাকলে skip।
// ============================================================
const fs = require('fs');
const path = require('path');
const URL = process.env.LOCAL_PG_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION = fs.readFileSync(path.join(__dirname, '../../../database/history/migration_drop_duplicate_indexes.sql'), 'utf8');

// প্রোডাকশন ক্যাটালগের হুবহু প্রতিলিপি (নাম/কলাম/ক্রম/UNIQUE) — information_schema থেকে মেলানো
const SCHEMA = `
DROP TABLE IF EXISTS commission, credit_reminder_logs, customer_edit_requests, customer_order_requests,
  customer_portal_devices, customer_portal_tokens, customer_return_requests, customers,
  sales_transactions, sr_stock_ledger, tenant_seats, fk_child CASCADE;
CREATE TABLE commission (id serial PRIMARY KEY, user_id uuid, date date, type text, amt numeric);
ALTER TABLE commission ADD CONSTRAINT commission_user_date_type_unique UNIQUE (user_id, date, type);
ALTER TABLE commission ADD CONSTRAINT commission_user_id_date_type_key UNIQUE (user_id, date, type);
CREATE TABLE credit_reminder_logs (id serial PRIMARY KEY, customer_id uuid, sent_at timestamptz);
CREATE INDEX idx_credit_reminder_customer ON credit_reminder_logs (customer_id, sent_at DESC);
CREATE INDEX idx_credit_reminder_logs_cust_sent ON credit_reminder_logs (customer_id, sent_at DESC);
CREATE TABLE customer_edit_requests (id serial PRIMARY KEY, customer_id uuid);
CREATE INDEX idx_customer_edit_req_customer ON customer_edit_requests (customer_id);
CREATE INDEX idx_customer_edit_requests_customer ON customer_edit_requests (customer_id);
CREATE TABLE customer_order_requests (id serial PRIMARY KEY, assigned_to uuid, customer_id uuid, status text, created_at timestamptz);
CREATE INDEX idx_cor_assigned ON customer_order_requests (assigned_to);
CREATE INDEX idx_order_requests_assigned ON customer_order_requests (assigned_to);
CREATE INDEX idx_cor_customer_status_created ON customer_order_requests (customer_id, status, created_at DESC);
CREATE INDEX idx_order_requests_customer_status ON customer_order_requests (customer_id, status, created_at DESC);
CREATE INDEX idx_cor_customer ON customer_order_requests (customer_id, created_at DESC);
CREATE INDEX idx_order_requests_customer ON customer_order_requests (customer_id, created_at DESC);
CREATE INDEX idx_cor_status ON customer_order_requests (status, created_at DESC);
CREATE INDEX idx_cor_status_created ON customer_order_requests (status, created_at DESC);
CREATE INDEX idx_order_requests_status ON customer_order_requests (status, created_at DESC);
CREATE TABLE customer_portal_devices (id serial PRIMARY KEY, customer_id uuid, is_active boolean);
CREATE INDEX idx_cpd_active ON customer_portal_devices (customer_id, is_active);
CREATE INDEX idx_cpd_customer_active ON customer_portal_devices (customer_id, is_active);
CREATE TABLE customer_portal_tokens (id serial PRIMARY KEY, token text);
CREATE INDEX idx_cpt_token ON customer_portal_tokens (token);
CREATE INDEX idx_portal_tokens_token ON customer_portal_tokens (token);
CREATE TABLE customer_return_requests (id serial PRIMARY KEY, created_at timestamptz, customer_id uuid, status text, type text);
CREATE INDEX idx_crr_created ON customer_return_requests (created_at DESC);
CREATE INDEX idx_crr_created_at ON customer_return_requests (created_at DESC);
CREATE INDEX idx_crr_customer ON customer_return_requests (customer_id);
CREATE INDEX idx_crr_customer_id ON customer_return_requests (customer_id);
CREATE INDEX idx_crr_status ON customer_return_requests (status);
CREATE INDEX idx_return_requests_status ON customer_return_requests (status);
CREATE INDEX idx_crr_type ON customer_return_requests (type);
CREATE INDEX idx_return_requests_type ON customer_return_requests (type);
CREATE TABLE customers (id serial PRIMARY KEY, route_id uuid);
CREATE INDEX idx_customers_route ON customers (route_id);
CREATE INDEX idx_customers_route_id ON customers (route_id);
CREATE TABLE sales_transactions (id serial PRIMARY KEY, tenant_id uuid, date date);
CREATE INDEX idx_sales_tenant_date ON sales_transactions (tenant_id, date);
CREATE INDEX idx_sales_transactions_tenant_date ON sales_transactions (tenant_id, date);
CREATE TABLE sr_stock_ledger (id serial PRIMARY KEY, worker_id uuid, product_id uuid);
CREATE INDEX idx_ledger_worker_product ON sr_stock_ledger (worker_id, product_id);
CREATE INDEX idx_sr_stock_ledger_worker ON sr_stock_ledger (worker_id, product_id);
CREATE TABLE tenant_seats (id serial PRIMARY KEY, tenant_id uuid, role text, n int,
  CONSTRAINT tenant_seats_tenant_id_role_key UNIQUE (tenant_id, role));
CREATE UNIQUE INDEX uq_tenant_seats_tenant_role ON tenant_seats (tenant_id, role);
CREATE INDEX idx_tenant_seats_tenant ON tenant_seats (tenant_id);
CREATE INDEX idx_tenant_seats_tenant_id ON tenant_seats (tenant_id);
`;

const DROPPED = ['commission_user_date_type_unique','idx_credit_reminder_customer','idx_customer_edit_requests_customer',
  'idx_cor_assigned','idx_cor_customer_status_created','idx_cor_customer','idx_cor_status','idx_order_requests_status',
  'idx_cpd_customer_active','idx_cpt_token','idx_crr_created','idx_crr_customer_id','idx_return_requests_status',
  'idx_crr_type','idx_customers_route_id','idx_sales_tenant_date','idx_ledger_worker_product','idx_tenant_seats_tenant',
  'uq_tenant_seats_tenant_role'];
const KEPT = ['commission_user_id_date_type_key','idx_credit_reminder_logs_cust_sent','idx_customer_edit_req_customer',
  'idx_order_requests_assigned','idx_order_requests_customer_status','idx_order_requests_customer','idx_cor_status_created',
  'idx_cpd_active','idx_portal_tokens_token','idx_crr_created_at','idx_crr_customer','idx_crr_status','idx_return_requests_type',
  'idx_customers_route','idx_sales_transactions_tenant_date','idx_sr_stock_ledger_worker','idx_tenant_seats_tenant_id',
  'tenant_seats_tenant_id_role_key'];

maybe('migration_drop_duplicate_indexes.sql — আসল PostgreSQL', () => {
  let pool;
  const exists = async (n) => (await pool.query(`SELECT to_regclass('public.' || quote_ident($1)) AS o`, [n])).rows[0].o !== null;

  beforeAll(async () => { const { Pool } = require('pg'); pool = new Pool({ connectionString: URL, max: 2 }); });
  afterAll(async () => { await pool.end(); });
  beforeEach(async () => { await pool.query(SCHEMA); });

  test('১৯টা ডুপ্লিকেট মোছে, ১৮টা রাখে (প্রতি গ্রুপে ঠিক একটা)', async () => {
    for (const n of [...DROPPED, ...KEPT]) expect(await exists(n)).toBe(true);   // আগে সবই আছে
    await pool.query(MIGRATION);
    for (const n of DROPPED) expect([n, await exists(n)]).toEqual([n, false]);
    for (const n of KEPT) expect([n, await exists(n)]).toEqual([n, true]);
  });

  test('idempotent: দুবার চালালেও এরর নেই, কিছু বদলায় না', async () => {
    await pool.query(MIGRATION);
    await expect(pool.query(MIGRATION)).resolves.toBeDefined();
    for (const n of KEPT) expect(await exists(n)).toBe(true);
  });

  test('UNIQUE সুরক্ষা অক্ষত: commission ও tenant_seats-এ ডুপ্লিকেট সারি এখনো ঠেকায়', async () => {
    await pool.query(MIGRATION);
    const u = '11111111-1111-1111-1111-111111111111';
    await pool.query(`INSERT INTO commission (user_id,date,type) VALUES ($1,'2026-01-01','a')`, [u]);
    await expect(pool.query(`INSERT INTO commission (user_id,date,type) VALUES ($1,'2026-01-01','a')`, [u])).rejects.toThrow(/duplicate key/);
    await pool.query(`INSERT INTO tenant_seats (tenant_id,role) VALUES ($1,'admin')`, [u]);
    await expect(pool.query(`INSERT INTO tenant_seats (tenant_id,role) VALUES ($1,'admin')`, [u])).rejects.toThrow(/duplicate key/);
  });

  test('ON CONFLICT (কলাম) এখনো কাজ করে (কোডে যেভাবে লেখা)', async () => {
    await pool.query(MIGRATION);
    const u = '22222222-2222-2222-2222-222222222222';
    await pool.query(`INSERT INTO commission (user_id,date,type,amt) VALUES ($1,'2026-01-01','a',1)
                      ON CONFLICT (user_id,date,type) DO UPDATE SET amt = EXCLUDED.amt`, [u]);
    await pool.query(`INSERT INTO commission (user_id,date,type,amt) VALUES ($1,'2026-01-01','a',9)
                      ON CONFLICT (user_id,date,type) DO UPDATE SET amt = EXCLUDED.amt`, [u]);
    expect(Number((await pool.query('SELECT amt FROM commission WHERE user_id=$1', [u])).rows[0].amt)).toBe(9);
    await pool.query(`INSERT INTO tenant_seats (tenant_id,role,n) VALUES ($1,'x',1) ON CONFLICT (tenant_id,role) DO UPDATE SET n = 2`, [u]);
    await pool.query(`INSERT INTO tenant_seats (tenant_id,role,n) VALUES ($1,'x',1) ON CONFLICT (tenant_id,role) DO UPDATE SET n = 2`, [u]);
    expect((await pool.query('SELECT n FROM tenant_seats WHERE tenant_id=$1', [u])).rows[0].n).toBe(2);
  });

  test('প্রতিটি টেবিলে ইনডেক্স এখনো সব কলাম-সমন্বয় কভার করে (কোনো কভারেজ হারায়নি)', async () => {
    const defs = async () => (await pool.query(`SELECT tablename, regexp_replace(indexdef,'INDEX \\S+ ON','INDEX ON') d
        FROM pg_indexes WHERE schemaname='public' AND indexname NOT LIKE '%pkey'`)).rows.map((r) => r.tablename + '|' + r.d);
    const before = new Set(await defs());
    await pool.query(MIGRATION);
    const after = new Set(await defs());
    for (const d of before) if (!after.has(d)) {
      // constraint-এর ইনডেক্স indexdef-এ আলাদা দেখায় না — সব সংজ্ঞাই অন্তত একটা প্রতিলিপি হিসেবে থাকতে হবে
      throw new Error('কভারেজ হারিয়েছে: ' + d);
    }
    expect(after.size).toBe(before.size);   // সংজ্ঞার সংখ্যা সমান: শুধু নকল গেছে
  });

  describe('🔒 নিজে-নিজে-থামা (safety abort) — কিছুই মোছে না', () => {
    test('রাখার কথা যেটা সেটা না থাকলে ABORT, অন্য কিছু মোছে না', async () => {
      await pool.query('DROP INDEX idx_order_requests_customer');         // keep নেই
      await expect(pool.query(MIGRATION)).rejects.toThrow(/ABORT: রাখার কথা idx_order_requests_customer/);
      expect(await exists('idx_cor_customer')).toBe(true);                 // drop-করার-কথা-ছিল সেটাও অক্ষত
      expect(await exists('idx_cor_assigned')).toBe(true);                 // অন্য গ্রুপও অক্ষত (পুরোটা rollback)
    });

    test('সংজ্ঞা আলাদা হলে ABORT (ভুলে অন্য কলামের ইনডেক্স মোছা ঠেকায়)', async () => {
      await pool.query('DROP INDEX idx_crr_status');
      await pool.query('CREATE INDEX idx_crr_status ON customer_return_requests (type)');   // নামে এক, কাজে আলাদা
      await expect(pool.query(MIGRATION)).rejects.toThrow(/ABORT: .* সংজ্ঞা আলাদা/);
      expect(await exists('idx_return_requests_status')).toBe(true);
    });

    test('FOREIGN KEY নির্ভর ইনডেক্স মোছে না', async () => {
      await pool.query(`CREATE TABLE fk_child (id serial PRIMARY KEY, tid uuid, role text,
        FOREIGN KEY (tid, role) REFERENCES tenant_seats (tenant_id, role))`);
      // FK এখন ধরে নেয় একটা unique ইনডেক্স; প্ল্যানার যেটা বেছেছে তার উপর নির্ভরতা চেক হবে
      const dep = (await pool.query(`SELECT i.relname FROM pg_constraint c JOIN pg_class i ON i.oid=c.conindid WHERE c.contype='f' AND c.conrelid='fk_child'::regclass`)).rows[0].relname;
      if (dep === 'uq_tenant_seats_tenant_role') {
        await expect(pool.query(MIGRATION)).rejects.toThrow(/FOREIGN KEY নির্ভরশীল/);
      } else {
        // FK constraint-এর ইনডেক্সে বসেছে — তাহলে মাইগ্রেশন সেই ইনডেক্স রাখে (keep), সফল হয় এবং FK ভাঙে না
        await pool.query(MIGRATION);
        expect(await exists('tenant_seats_tenant_id_role_key')).toBe(true);
      }
      expect((await pool.query(`SELECT count(*)::int n FROM pg_constraint WHERE contype='f' AND conrelid='fk_child'::regclass`)).rows[0].n).toBe(1);
    });
  });
});
