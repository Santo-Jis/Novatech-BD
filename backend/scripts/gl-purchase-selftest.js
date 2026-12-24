/**
 * gl-purchase-selftest.js — Accounting Phase 4b (সাপ্লায়ারের মাল গ্রহণ/ফেরত → লেজার) আসল PostgreSQL-এ যাচাই
 *   cd backend && npm i --no-save embedded-postgres && node scripts/gl-purchase-selftest.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const EmbeddedPostgres = require('embedded-postgres').default;

process.env.GL_AUTOPOST_IN_TEST = '1';
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub('../src/config/db', { query: async () => { throw new Error('pool নয়'); }, withTransaction: async () => { throw new Error('নয়'); } });
stub('../src/config/logger', { info() {}, debug() {}, warn() {}, error() {} });
const accounting = require('../src/services/accounting.service.js');
const auto = require('../src/services/glAutoPost.service.js');
const root = path.join(__dirname, '../..');
const T = '00000000-0000-0000-0000-0000000000aa';
const U = '00000000-0000-0000-0000-0000000000bb';
const PO = '00000000-0000-0000-0000-0000000000c1';
const PR = '00000000-0000-0000-0000-0000000000d1';
let passed = 0;
const ok = (n) => { passed++; console.log('  ✓', n); };

(async () => {
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-purchase-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54335, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glpurchase');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54335, user: 'postgres', password: 'pw', database: 'glpurchase' });
    await c.connect();
    // guarded() SAVEPOINT ব্যবহার করে — আসল কোডের মতোই transaction-এর ভেতরে চালাতে হয়
    const inTx = async (fn) => { await c.query('BEGIN'); try { const r = await fn(); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };
    const bal = async (code) => Number((await c.query(
        `SELECT COALESCE(SUM(l.debit - l.credit),0) n FROM gl_journal_lines l JOIN gl_accounts a ON a.id=l.account_id JOIN gl_journals j ON j.id=l.journal_id
          WHERE a.tenant_id=$1 AND a.code=$2 AND j.status='posted'`, [T, code])).rows[0].n);
    const count = async (src) => Number((await c.query(`SELECT COUNT(*) n FROM gl_journals WHERE tenant_id=$1 AND source_table=$2`, [T, src])).rows[0].n);
    try {
        await c.query(`CREATE TABLE tenants (id UUID PRIMARY KEY); CREATE TABLE users (id UUID PRIMARY KEY, name_bn TEXT, name_en TEXT);
            INSERT INTO tenants VALUES ('${T}'); INSERT INTO users VALUES ('${U}','হিসাবরক্ষক',NULL);
            CREATE TABLE purchase_orders (id UUID PRIMARY KEY, tenant_id UUID, po_number TEXT);
            CREATE TABLE purchase_returns (id UUID PRIMARY KEY, tenant_id UUID, return_number TEXT, total_amount NUMERIC(14,2), created_at TIMESTAMPTZ DEFAULT NOW());
            INSERT INTO purchase_orders VALUES ('${PO}','${T}','PO-001');`);
        for (const f of ['database/history/migration_gl_core.sql', 'database/history/migration_gl_autopost.sql']) await c.query(fs.readFileSync(path.join(root, f), 'utf8'));
        await accounting.ensureChartOfAccounts(c, T);
        const po = { id: PO, tenant_id: T, po_number: 'PO-001' };

        // সুইচ বন্ধ
        await inTx(() => auto.postPurchaseReceipt(c, po, { value: 1000, receivedQty: 10, userId: U, date: '2026-12-13' }));
        assert.strictEqual(await count('po_receipts'), 0); ok('সুইচ বন্ধ থাকলে জার্নাল হয় না');

        await inTx(() => auto.updateSettings(c, T, { auto_post_enabled: true, go_live_date: '2026-12-12' }, U));
        await inTx(() => auto.postPurchaseReceipt(c, po, { value: 5000, receivedQty: 10, userId: U, date: '2026-12-13' }));
        assert.strictEqual(await bal('1300'), 5000); assert.strictEqual(await bal('2100'), -5000); ok('মাল গ্রহণ: Dr মজুত ৫,০০০ / Cr সাপ্লায়ারের পাওনা ৫,০০০');

        await inTx(() => auto.postPurchaseReceipt(c, po, { value: 5000, receivedQty: 10, userId: U, date: '2026-12-13' }));
        assert.strictEqual(await count('po_receipts'), 1); ok('একই গ্রহণ দুইবার ডাকলে ডুপ্লিকেট হয় না');

        await inTx(() => auto.postPurchaseReceipt(c, po, { value: 2500, receivedQty: 15, userId: U, date: '2026-12-13' }));
        assert.strictEqual(await count('po_receipts'), 2); assert.strictEqual(await bal('1300'), 7500); ok('আংশিক দ্বিতীয় গ্রহণ আলাদা জার্নাল পায় (মোট ৭,৫০০)');

        await inTx(() => auto.postPurchaseReceipt(c, po, { value: 900, receivedQty: 20, userId: U, date: '2026-12-01' }));
        assert.strictEqual(await count('po_receipts'), 2); ok('go-live-এর আগের তারিখের গ্রহণ জার্নালে যায় না');

        await inTx(() => auto.postPurchaseReceipt(c, po, { value: 0, receivedQty: 21, userId: U, date: '2026-12-13' }));
        assert.strictEqual(await count('po_receipts'), 2); ok('শূন্য মূল্যে জার্নাল হয় না');

        await inTx(() => auto.postPurchaseReturn(c, { id: PR, tenant_id: T, total_amount: 1000, return_number: 'PR-1' }, { userId: U, date: '2026-12-13' }));
        assert.strictEqual(await bal('1300'), 6500); assert.strictEqual(await bal('2100'), -6500); ok('সাপ্লায়ারকে ফেরত: Dr পাওনা ১,০০০ / Cr মজুত ১,০০০');

        const tb = Number((await c.query(`SELECT COALESCE(SUM(l.debit-l.credit),0) n FROM gl_journal_lines l JOIN gl_journals j ON j.id=l.journal_id WHERE j.tenant_id=$1 AND j.status='posted'`, [T])).rows[0].n);
        assert.strictEqual(tb, 0); ok('ট্রায়াল ব্যালেন্স শূন্য');

        // ব্যর্থতা + পুনরায় চেষ্টা: 1300 নিষ্ক্রিয় করলে ব্যর্থ, পরে সচল করে retry
        await c.query(`UPDATE gl_accounts SET is_active=false WHERE tenant_id=$1 AND code='1300'`, [T]);
        await inTx(() => auto.postPurchaseReceipt(c, po, { value: 300, receivedQty: 25, userId: U, date: '2026-12-13' }));
        const fl = (await c.query(`SELECT id, event, source_id FROM gl_posting_failures WHERE tenant_id=$1 AND resolved_at IS NULL`, [T])).rows;
        assert.strictEqual(fl.length, 1); assert.strictEqual(fl[0].event, 'purchase_receipt'); ok('ব্যর্থ হলে ব্যর্থ-তালিকায় ওঠে');
        await c.query(`UPDATE gl_accounts SET is_active=true WHERE tenant_id=$1 AND code='1300'`, [T]);
        await inTx(() => auto.retryFailure(c, T, fl[0].id, U));
        assert.strictEqual(await bal('1300'), 6800); ok('পুনরায় চেষ্টায় (retry) মাল গ্রহণের জার্নাল তৈরি হয়');

        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); console.error(e.stack.split('\n').slice(0, 5).join('\n')); process.exit(1); });
