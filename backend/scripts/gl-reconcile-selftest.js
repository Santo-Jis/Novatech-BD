/**
 * gl-reconcile-selftest.js — Accounting Phase 4c (উপ-খাতা মিলানো) আসল PostgreSQL-এ যাচাই
 *   cd backend && npm i --no-save embedded-postgres && node scripts/gl-reconcile-selftest.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const EmbeddedPostgres = require('embedded-postgres').default;

const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub('../src/config/db', { query: async () => { throw new Error('pool নয়'); }, withTransaction: async () => { throw new Error('নয়'); } });
stub('../src/config/logger', { info() {}, debug() {}, warn() {}, error() {} });
const accounting = require('../src/services/accounting.service.js');
const rec = require('../src/services/glReconcile.service.js');
const root = path.join(__dirname, '../..');
const T = '00000000-0000-0000-0000-0000000000ee';
const U = '00000000-0000-0000-0000-0000000000ff';
let passed = 0;
const ok = (n) => { passed++; console.log('  ✓', n); };

(async () => {
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-rec-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54335, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glrec');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54335, user: 'postgres', password: 'pw', database: 'glrec' });
    await c.connect();
    const ids = {};
    try {
        await c.query(`CREATE TABLE tenants (id UUID PRIMARY KEY); CREATE TABLE users (id UUID PRIMARY KEY, name_bn TEXT, name_en TEXT);
            INSERT INTO tenants VALUES ('${T}'); INSERT INTO users VALUES ('${U}','হিসাবরক্ষক',NULL);
            CREATE TABLE customers (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID, current_credit NUMERIC DEFAULT 0, credit_balance NUMERIC DEFAULT 0);
            CREATE TABLE products (id SERIAL PRIMARY KEY, tenant_id UUID, stock NUMERIC DEFAULT 0, cost_price NUMERIC DEFAULT 0);
            CREATE TABLE cash_ledger (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID, account TEXT, direction TEXT, amount NUMERIC, category TEXT DEFAULT NULL);
            CREATE TABLE suppliers (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID, name TEXT);
            CREATE TABLE purchase_orders (id SERIAL PRIMARY KEY, tenant_id UUID, po_number TEXT, supplier_id UUID, status TEXT, order_date DATE DEFAULT CURRENT_DATE, total_amount NUMERIC DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now());
            CREATE TABLE purchase_order_items (id SERIAL PRIMARY KEY, purchase_order_id INT, quantity_received NUMERIC, unit_cost NUMERIC);
            CREATE TABLE purchase_returns (id SERIAL PRIMARY KEY, purchase_order_id INT, total_amount NUMERIC);
            CREATE TABLE supplier_payments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID, supplier_id UUID, amount NUMERIC, voided_at TIMESTAMPTZ);
            CREATE TABLE supplier_payment_allocations (id SERIAL PRIMARY KEY, payment_id UUID, purchase_order_id INT, amount NUMERIC);`);
        await c.query(fs.readFileSync(path.join(root, 'database/history/migration_gl_core.sql'), 'utf8'));
        await c.query(fs.readFileSync(path.join(root, 'database/history/migration_gl_persons.sql'), 'utf8').replace(/ALTER TABLE[^;]*ENABLE ROW LEVEL SECURITY;/g, ''));
        await accounting.ensureChartOfAccounts(c, T);
        (await c.query('SELECT id, code FROM gl_accounts WHERE tenant_id = $1', [T])).rows.forEach(r => { ids[r.code] = r.id; });
        const post = async (lines) => {
            const j = await accounting.createJournal(c, T, { voucher_type: 'opening', entry_date: '2026-12-11', description: 'ob',
                lines: lines.map(l => ({ account_id: ids[l.c], debit: l.d || 0, credit: l.cr || 0 })) }, U);
            await accounting.postJournal(c, T, j.id, U);
        };
        // GL: নগদ 7400, বাকি 1000, মজুত 5000 = মূলধন 13400
        await post([{ c: '1110', d: 7400 }, { c: '1200', d: 1000 }, { c: '1300', d: 5000 }, { c: '3100', cr: 13400 }]);
        await c.query(`INSERT INTO customers (tenant_id, current_credit) VALUES ('${T}', 1000);
            INSERT INTO products (tenant_id, stock, cost_price) VALUES ('${T}', 10, 500);
            INSERT INTO cash_ledger (tenant_id, account, direction, amount) VALUES ('${T}','cash','in',7400);`);

        let r = await rec.subledgerCheck(c, T);
        const by = (code) => r.rows.find(x => x.code === code);
        assert.strictEqual(by('1200').ok, true); assert.strictEqual(by('1110').ok, true); assert.strictEqual(by('1300').ok, true);
        assert.strictEqual(r.all_ok, true); ok('মিলে থাকা খাত "ok" দেখায়');
        assert.strictEqual(by('2100').info, true); ok('সাপ্লায়ার খাত আনুমানিক চিহ্নিত');

        await assert.rejects(rec.postInventoryAdjustment(c, T, {}, U), /মিলে আছে/); ok('মিলে থাকলে সমন্বয় আটকায়');

        // হাতে স্টক যোগ: মজুত 5000 → 6200 (লেজারের বাইরে)
        await c.query(`UPDATE products SET stock = 12.4 WHERE tenant_id = '${T}'`);
        r = await rec.subledgerCheck(c, T);
        assert.strictEqual(by('1300').difference, -1200); assert.strictEqual(by('1300').ok, false); assert.strictEqual(r.all_ok, false); ok('লেজারের বাইরের স্টক যোগ ধরা পড়ে (ফারাক −১২০০)');

        await assert.rejects(rec.postInventoryAdjustment(c, T, { expectedDiff: -999 }, U), /বদলে গেছে/); ok('পুরনো ফারাক পাঠালে আটকায়');
        const out = await rec.postInventoryAdjustment(c, T, { expectedDiff: -1200, note: 'test' }, U);
        assert.strictEqual(out.adjusted, 1200); assert.strictEqual(out.journal.status, 'posted');
        assert.strictEqual(out.journal.voucher_type, 'adjustment'); ok('সমন্বয় জার্নাল পোস্ট হলো (Dr 1300 / Cr 6910)');
        r = await rec.subledgerCheck(c, T);
        assert.strictEqual(by('1300').ok, true); assert.strictEqual(by('1300').gl_balance, 6200);
        const tb = await c.query(`SELECT COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) cr FROM gl_journal_lines`);
        assert.strictEqual(Number(tb.rows[0].d), Number(tb.rows[0].cr)); ok('সমন্বয়ের পর মজুত মেলে; ডেবিট = ক্রেডিট');

        // ঘাটতি: স্টক কমলো
        await c.query(`UPDATE products SET stock = 10 WHERE tenant_id = '${T}'`);
        const out2 = await rec.postInventoryAdjustment(c, T, {}, U);
        assert.strictEqual(out2.adjusted, -1200); r = await rec.subledgerCheck(c, T); assert.strictEqual(by('1300').gl_balance, 5000);
        const exp = await c.query(`SELECT SUM(l.debit) d FROM gl_journal_lines l JOIN gl_accounts a ON a.id=l.account_id WHERE a.code='6910'`);
        assert.strictEqual(Number(exp.rows[0].d), 1200); ok('ঘাটতি হলে Dr 6910 (ক্ষতি) / Cr 1300');

        // ক্যাশ বুক ফারাক
        await c.query(`INSERT INTO cash_ledger (tenant_id, account, direction, amount) VALUES ('${T}','cash','out',100)`);
        r = await rec.subledgerCheck(c, T); assert.strictEqual(by('1110').difference, 100); ok('ক্যাশ বুক ফারাক ধরা পড়ে');
        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); console.error(e.stack.split('\n').slice(0, 5).join('\n')); process.exit(1); });
