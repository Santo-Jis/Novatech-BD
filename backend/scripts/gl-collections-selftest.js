/** gl-collections-selftest.js — Phase 4e: আদায় যাচাই তালিকার SQL আসল PostgreSQL-এ যাচাই */
const os = require('os'); const path = require('path'); const assert = require('assert');
const EmbeddedPostgres = require('embedded-postgres').default;
const svc = require('../src/services/glCollections.service.js');
const T = '00000000-0000-0000-0000-0000000000ee';
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };
(async () => {
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-col-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54337, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glcol');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54337, user: 'postgres', password: 'pw', database: 'glcol' });
    await c.connect();
    try {
        await c.query(`CREATE TABLE users (id UUID PRIMARY KEY, name_bn TEXT, name_en TEXT);
          CREATE TABLE customers (id UUID PRIMARY KEY, shop_name TEXT, owner_name TEXT);
          CREATE TABLE collections (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID, sr_id UUID, customer_id UUID, amount NUMERIC, payment_mode TEXT, status TEXT, settlement_id UUID, note TEXT, created_at TIMESTAMPTZ DEFAULT now());
          INSERT INTO users VALUES ('00000000-0000-0000-0000-0000000000a1','নিরব',NULL);
          INSERT INTO customers VALUES ('00000000-0000-0000-0000-0000000000b1','মল্লিক টেলিকম','মালিক');
          INSERT INTO collections (tenant_id, sr_id, customer_id, amount, payment_mode, status, created_at) VALUES
           ('${T}','00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1',500,'cash','submitted', now() - interval '10 days'),
           ('${T}','00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1',250.5,'bkash','submitted', now()),
           ('${T}','00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1',100,'cash','pending', now()),
           ('${T}','00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1',900,'cash','verified', now()),
           ('00000000-0000-0000-0000-0000000000ff','00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1',777,'cash','submitted', now());`);
        const s = await svc.listForReview(c, T, 'submitted');
        assert.strictEqual(s.count, 2); assert.strictEqual(s.total, 750.5); ok('submitted তালিকা ও মোট (অন্য tenant, verified বাদ)');
        assert.ok(s.rows[0].age_days >= 9 && s.rows[0].sr_name === 'নিরব' && s.rows[0].shop_name === 'মল্লিক টেলিকম'); ok('SR, দোকান ও বয়স আসে; সবচেয়ে পুরনো আগে');
        const p = await svc.listForReview(c, T, 'pending'); assert.strictEqual(p.count, 1); ok('pending তালিকা');
        const k = await svc.counts(c, T); assert.deepStrictEqual([k.submitted.n, k.pending.n], [2, 1]); ok('গণনা');
        await assert.rejects(svc.listForReview(c, T, 'verified'), /submitted বা pending/); ok('ভুল status আটকায়');
        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); process.exit(1); });
