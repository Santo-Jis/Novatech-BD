/**
 * gl-returns-selftest.js — Accounting Phase 3b (বিক্রয় ফেরতের নিষ্পত্তি)-এর আসল PostgreSQL-এ যাচাই
 *   cd backend && npm i --no-save embedded-postgres && node scripts/gl-returns-selftest.js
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
const salesReturn = require('../src/services/salesReturn.service.js');
const root = path.join(__dirname, '../..');

const T = '00000000-0000-0000-0000-0000000000bb';
const U = '00000000-0000-0000-0000-0000000000cc';
const C = '00000000-0000-0000-0000-0000000000c1';
const P = '00000000-0000-0000-0000-0000000000a1';
const TODAY = '2026-12-12';
let passed = 0;
const ok = (n) => { passed++; console.log('  ✓', n); };
const rejects = async (p, re, name) => {
    try { await p; } catch (e) { assert.ok(re.test(e.message + ' ' + (e.code || '')), `${name}: অপ্রত্যাশিত error: ${e.message}`); ok(name); return; }
    assert.fail(`${name}: error আশা করা হয়েছিল`);
};

(async () => {
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-returns-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54333, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glreturns');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54333, user: 'postgres', password: 'pw', database: 'glreturns' });
    await c.connect();
    const tx = async (fn) => { await c.query('BEGIN'); try { const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };
    const bal = async (code) => Number((await c.query(
        `SELECT COALESCE(SUM(l.debit - l.credit),0) AS n FROM gl_journal_lines l
           JOIN gl_accounts a ON a.id = l.account_id JOIN gl_journals j ON j.id = l.journal_id
          WHERE a.tenant_id = $1 AND a.code = $2 AND j.status = 'posted'`, [T, code])).rows[0].n);
    const journals = async () => Number((await c.query(`SELECT COUNT(*) n FROM gl_journals WHERE tenant_id=$1 AND source_table='return_requests'`, [T])).rows[0].n);
    const cust = async () => (await c.query('SELECT current_credit, credit_balance FROM customers WHERE id=$1', [C])).rows[0];
    const mkReturn = async (id, { type = 'return', status = 'completed', qty = 4, total = 400, exVat = 380 } = {}) =>
        c.query(`INSERT INTO return_requests (id, tenant_id, customer_id, type, status, total_value, items, completed_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7, NOW())`,
            [id, T, C, type, status, total, JSON.stringify([{ product_id: P, product_name: 'চার্জার', qty, unit_price: total / qty, subtotal: total, subtotal_ex_vat: exVat }])]);

    try {
        await c.query(`CREATE TABLE tenants (id UUID PRIMARY KEY); CREATE TABLE users (id UUID PRIMARY KEY, name_bn TEXT, name_en TEXT);
            INSERT INTO tenants VALUES ('${T}'); INSERT INTO users VALUES ('${U}','হিসাবরক্ষক',NULL);
            CREATE TABLE customers (id UUID PRIMARY KEY, tenant_id UUID, shop_name TEXT, current_credit NUMERIC(12,2) DEFAULT 0, credit_balance NUMERIC(12,2) DEFAULT 0, updated_at TIMESTAMPTZ DEFAULT NOW());
            CREATE TABLE products (id UUID PRIMARY KEY, tenant_id UUID, cost_price NUMERIC(12,2));
            CREATE TABLE return_requests (id UUID PRIMARY KEY, tenant_id UUID, sr_id UUID, customer_id UUID, sale_id UUID, type VARCHAR(20), items JSONB,
                reason VARCHAR(100), note TEXT, total_value NUMERIC(12,2), status VARCHAR(20), completed_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW());
            INSERT INTO customers VALUES ('${C}','${T}','রাকিব টেলিকম',300,0); INSERT INTO products VALUES ('${P}','${T}',50);`);
        for (const f of ['database/history/migration_cash_ledger.sql', 'database/history/migration_cash_day_close.sql', 'database/history/migration_sr_holding.sql', 'database/history/migration_gl_core.sql', 'database/history/migration_gl_autopost.sql', 'database/history/migration_gl_persons.sql']) {
            await c.query(fs.readFileSync(path.join(root, f), 'utf8'));
        }
        const mig = fs.readFileSync(path.join(root, 'database/history/migration_sales_return_settlement.sql'), 'utf8');
        await c.query(mig); ok('Phase 3b migration প্রথমবার চলে');
        await c.query(mig); ok('Phase 3b migration দ্বিতীয়বার চলে (idempotent)');
        const mig2 = fs.readFileSync(path.join(root, 'database/history/migration_return_split.sql'), 'utf8');
        await c.query(mig2); await c.query(mig2); ok('প্রস্তাবিত-ভাগ migration দুইবার চলে (idempotent)');
        await tx(async (cl) => { await accounting.ensureChartOfAccounts(cl, T); await auto.updateSettings(cl, T, { auto_post_enabled: true, go_live_date: '2026-12-01' }, U); });

        // ── বাকি + নগদ + ক্রেডিট ব্যালেন্স তিনটাই একসাথে; ৩ ভালো ১ নষ্ট ──
        await mkReturn('00000000-0000-0000-0000-0000000000d1');
        const pending = await tx((cl) => salesReturn.listReturns(cl, T));
        assert.strictEqual(pending.length, 1); assert.strictEqual(pending[0].current_credit, 300); ok('অপেক্ষমাণ তালিকায় ফেরত ও কাস্টমারের বাকি আসে');
        const r = await tx((cl) => salesReturn.settleReturn(cl, T, '00000000-0000-0000-0000-0000000000d1',
            { due: 300, cash: 60, credit: 40, method: 'bkash', conditions: [{ good_qty: 3, defective_qty: 1 }] }, U, TODAY));
        assert.strictEqual(r.good_cost, 150);
        const cu = await cust();
        assert.strictEqual(Number(cu.current_credit), 0); assert.strictEqual(Number(cu.credit_balance), 40); ok('কাস্টমারের বাকি ৩০০ → ০, ক্রেডিট ব্যালেন্স ০ → ৪০');
        const cl = (await c.query(`SELECT account, direction, amount, category FROM cash_ledger WHERE tenant_id=$1 AND category='sales_refund'`, [T])).rows;
        assert.strictEqual(cl.length, 1); assert.strictEqual(cl[0].account, 'bkash'); assert.strictEqual(cl[0].direction, 'out'); assert.strictEqual(Number(cl[0].amount), 60);
        ok('নগদ ফেরত bKash থেকে ৬০ বেরোনো (ক্যাশ বুক)');
        assert.strictEqual(await bal('4120'), 380); assert.strictEqual(await bal('2200'), 20);
        assert.strictEqual(await bal('1200'), -300); assert.strictEqual(await bal('2400'), -40);
        assert.strictEqual(await bal('1300'), 150); assert.strictEqual(await bal('5100'), -150); assert.strictEqual(await bal('1130'), -60);
        ok('জেনারেল লেজার: Dr বিক্রয় ফেরত ৩৮০ + ভ্যাট ২০; AR নেট −৩০০ (বাকি কমা); ক্রেডিট ব্যালেন্স ৪০; ভালো মাল ১৫০ স্টকে, bKash −৬০');
        assert.strictEqual(await journals(), 1);
        const tb = Number((await c.query(`SELECT COALESCE(SUM(l.debit - l.credit),0) n FROM gl_journal_lines l JOIN gl_journals j ON j.id=l.journal_id WHERE j.tenant_id=$1 AND j.status='posted'`, [T])).rows[0].n);
        assert.strictEqual(tb, 0); ok('ট্রায়াল ব্যালেন্স শূন্য (Debit = Credit)');
        const rec = await auto.getCashReconciliation(c, T);
        const bk = rec.rows.find(x => x.account === 'bkash'); assert.ok(!bk || bk.difference === 0); ok('bKash: ক্যাশ বুক ও লেজার মেলে');

        // ── প্রস্তাবিত ভাগ: SR দেয়, ম্যানেজার বদলায়, হিসাব বিভাগের পাতায় আগে থেকে বসে ──
        const R5 = '00000000-0000-0000-0000-0000000000d5';
        const sr = salesReturn.resolveSplit(400, { mode: 'custom', due: 100, cash: 100, method: 'nagad' }, 'sr');
        await c.query(`INSERT INTO return_requests (id, tenant_id, customer_id, type, status, total_value, items, completed_at, proposed_split)
                       VALUES ($1,$2,$3,'return','pending',400,$4,NULL,$5)`,
            [R5, T, C, JSON.stringify([{ product_id: P, product_name: 'চার্জার', qty: 4, subtotal: 400, subtotal_ex_vat: 380 }]), JSON.stringify(sr)]);
        const mgr = salesReturn.resolveSplit(400, { mode: 'cash', method: 'bank' }, 'manager');
        await c.query(`UPDATE return_requests SET status='approved', proposed_split = COALESCE($2::jsonb, proposed_split) WHERE id=$1`, [R5, JSON.stringify(mgr)]);
        let ps = (await c.query('SELECT proposed_split FROM return_requests WHERE id=$1', [R5])).rows[0].proposed_split;
        assert.strictEqual(ps.by, 'manager'); assert.strictEqual(ps.cash, 400); ok('ম্যানেজার অনুমোদনে SR-এর প্রস্তাব বদলাতে পারে');
        await c.query(`UPDATE return_requests SET proposed_split = COALESCE($2::jsonb, proposed_split) WHERE id=$1`, [R5, null]);
        ps = (await c.query('SELECT proposed_split FROM return_requests WHERE id=$1', [R5])).rows[0].proposed_split;
        assert.strictEqual(ps.by, 'manager'); ok('ভাগ না পাঠালে আগের প্রস্তাব অপরিবর্তিত থাকে');
        await c.query(`UPDATE return_requests SET status='completed', completed_at=NOW() WHERE id=$1`, [R5]);
        const listed = (await tx((cl) => salesReturn.listReturns(cl, T))).find(x => x.id === R5);
        assert.strictEqual(listed.proposed_split.method, 'bank'); ok('নিষ্পত্তির তালিকায় প্রস্তাবিত ভাগ আসে (আগে থেকে বসানোর জন্য)');
        await c.query(`DELETE FROM return_requests WHERE id=$1`, [R5]);

        // ── নিয়ম ──
        await rejects(tx((x) => salesReturn.settleReturn(x, T, '00000000-0000-0000-0000-0000000000d1', { due: 400 }, U, TODAY)), /আগেই নিষ্পত্তি/, 'একই ফেরত দুইবার নিষ্পত্তি হয় না');
        await mkReturn('00000000-0000-0000-0000-0000000000d2', { status: 'approved' });
        await rejects(tx((x) => salesReturn.settleReturn(x, T, '00000000-0000-0000-0000-0000000000d2', { cash: 400 }, U, TODAY)), /সম্পন্ন/, 'মাল হাতে আসার (সম্পন্ন) আগে নিষ্পত্তি হয় না');
        await mkReturn('00000000-0000-0000-0000-0000000000d3', { type: 'replacement' });
        await rejects(tx((x) => salesReturn.settleReturn(x, T, '00000000-0000-0000-0000-0000000000d3', { cash: 400 }, U, TODAY)), /রিপ্লেসমেন্ট/, 'রিপ্লেসমেন্টে টাকার নিষ্পত্তি নেই');
        await mkReturn('00000000-0000-0000-0000-0000000000d4');
        const R4 = '00000000-0000-0000-0000-0000000000d4';
        await rejects(tx((x) => salesReturn.settleReturn(x, T, R4, { due: 0, cash: 100, credit: 100 }, U, TODAY)), /মেলান|SPLIT/, 'ভাগের যোগফল মূল্যের সমান না হলে হয় না');
        await rejects(tx((x) => salesReturn.settleReturn(x, T, R4, { due: 400 }, U, TODAY)), /বাকি মাত্র|DUE_EXCEEDS/, 'কাস্টমারের বাকির বেশি কাটা যায় না');
        await rejects(tx((x) => salesReturn.settleReturn(x, T, R4, { cash: 400, method: 'card' }, U, TODAY)), /পদ্ধতি/, 'অচেনা পদ্ধতিতে নগদ ফেরত হয় না');
        await rejects(tx((x) => salesReturn.settleReturn(x, T, R4, { cash: 400, conditions: [{ good_qty: 2, defective_qty: 1 }] }, U, TODAY)), /ভালো \+ নষ্ট/, 'ভালো+নষ্ট ≠ সংখ্যা হলে হয় না');
        await rejects(tx((x) => salesReturn.settleReturn(x, T, R4, { cash: -5, credit: 405 }, U, TODAY)), /অঙ্ক/, 'ঋণাত্মক অঙ্ক হয় না');
        assert.strictEqual((await c.query(`SELECT settled_at FROM return_requests WHERE id=$1`, [R4])).rows[0].settled_at, null);
        ok('ব্যর্থ চেষ্টায় কিছুই বদলায়নি (ফেরত এখনো অনিষ্পন্ন)');

        // ── সুইচ বন্ধ: কাস্টমার/ক্যাশ ঠিক, জার্নাল নেই ──
        await c.query(`UPDATE gl_settings SET auto_post_enabled = false WHERE tenant_id = $1`, [T]);
        await c.query(`UPDATE customers SET current_credit = 500 WHERE id = $1`, [C]);
        const before = await journals();
        await tx((x) => salesReturn.settleReturn(x, T, R4, { due: 400 }, U, TODAY));
        assert.strictEqual(Number((await cust()).current_credit), 100); assert.strictEqual(await journals(), before);
        ok('সুইচ বন্ধ: কাস্টমারের বাকি ৫০০ → ১০০ ঠিক হয়, জার্নাল হয় না');
        const done = await tx((x) => salesReturn.listReturns(x, T, { settled: true }));
        assert.strictEqual(done.length, 2); ok('নিষ্পত্তি হওয়া ফেরতের ইতিহাস আসে');

        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); console.error(e.stack.split('\n').slice(0, 5).join('\n')); process.exit(1); });
