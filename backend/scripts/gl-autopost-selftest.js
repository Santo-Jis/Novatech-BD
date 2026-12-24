/**
 * gl-autopost-selftest.js — Accounting Phase 2 (অটো-পোস্টিং)-এর আসল PostgreSQL-এ যাচাই
 *
 * চালানোর নিয়ম (প্রজেক্টে embedded-postgres থাকে না — অস্থায়ীভাবে নিন, root ছাড়া):
 *   cd backend && npm i --no-save embedded-postgres && node scripts/gl-autopost-selftest.js
 *
 * আসল cash_ledger migration + আসল postCash/reverseCash কোড চালায়; শুধু DB pool ও logger নকল।
 * প্রতিটি দৃশ্য controller-এর মতোই BEGIN … COMMIT-এর ভেতরে চলে।
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const EmbeddedPostgres = require('embedded-postgres').default;

process.env.GL_AUTOPOST_IN_TEST = '1';
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
const logs = { warn: [], error: [] };
stub('../src/config/db', { query: async () => { throw new Error('pool ব্যবহার হওয়ার কথা নয়'); }, withTransaction: async () => { throw new Error('নয়'); } });
stub('../src/config/logger', { info() {}, debug() {}, warn: (m) => logs.warn.push(m), error: (m) => logs.error.push(m) });

const accounting = require('../src/services/accounting.service.js');
const auto = require('../src/services/glAutoPost.service.js');
const cashLedger = require('../src/services/cashLedger.service.js');
const root = path.join(__dirname, '../..');

const T = '00000000-0000-0000-0000-0000000000aa';
const U = '00000000-0000-0000-0000-0000000000cc';
let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };
const rejects = async (p, re, name) => {
    try { await p; } catch (e) { assert.ok(re.test(e.message + ' ' + (e.code || '')), `${name}: অপ্রত্যাশিত error: ${e.message}`); ok(name); return e; }
    assert.fail(`${name}: error আশা করা হয়েছিল`);
};
let seq = 0;
const uuid = () => `10000000-0000-0000-0000-${String(++seq).padStart(12, '0')}`;

(async () => {
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-auto-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54331, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glauto');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54331, user: 'postgres', password: 'pw', database: 'glauto' });
    await c.connect();
    const tx = async (fn) => { await c.query('BEGIN'); try { const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };
    const bal = async (code) => {
        const r = await c.query(
            `SELECT COALESCE(SUM(l.debit - l.credit),0) AS n FROM gl_journal_lines l
               JOIN gl_accounts a ON a.id = l.account_id JOIN gl_journals j ON j.id = l.journal_id
              WHERE a.tenant_id = $1 AND a.code = $2 AND j.status = 'posted'`, [T, code]);
        return Number(r.rows[0].n);
    };
    const journals = async (type = 'auto') => Number((await c.query(`SELECT COUNT(*) n FROM gl_journals WHERE tenant_id=$1 AND voucher_type=$2`, [T, type])).rows[0].n);
    const failures = async () => (await c.query(`SELECT * FROM gl_posting_failures WHERE tenant_id=$1 AND resolved_at IS NULL`, [T])).rows;

    try {
        // ── স্কিমা: আসল migration-গুলো ──
        await c.query(`CREATE TABLE tenants (id UUID PRIMARY KEY); CREATE TABLE users (id UUID PRIMARY KEY, name_bn TEXT, name_en TEXT);
            INSERT INTO tenants VALUES ('${T}'); INSERT INTO users VALUES ('${U}','হিসাবরক্ষক',NULL);
            CREATE TABLE expense_categories (id UUID PRIMARY KEY, tenant_id UUID, name TEXT);
            CREATE TABLE expenses (id UUID PRIMARY KEY, tenant_id UUID, expense_type TEXT, category_id UUID);
            CREATE TABLE products (id UUID PRIMARY KEY, tenant_id UUID, cost_price NUMERIC);`);
        for (const f of ['database/history/migration_cash_ledger.sql', 'database/history/migration_cash_day_close.sql', 'database/history/migration_sr_holding.sql', 'database/history/migration_gl_core.sql']) {
            await c.query(fs.readFileSync(path.join(root, f), 'utf8'));
        }
        const sql2 = fs.readFileSync(path.join(root, 'database/history/migration_gl_autopost.sql'), 'utf8');
        await c.query(sql2); ok('Phase 2 migration প্রথমবার চলে');
        await c.query(sql2); ok('Phase 2 migration দ্বিতীয়বার চলে (idempotent)');

        await tx(async (cl) => { await accounting.ensureChartOfAccounts(cl, T); });
        const cash = (over) => ({ tenantId: T, entryDate: '2026-12-10', createdBy: U, ...over });

        // ── ১. সুইচ বন্ধ থাকলে কিছুই হয় না ──
        await tx((cl) => cashLedger.postCash(cl, cash({ direction: 'in', amount: 500, category: 'cash_sale', sourceTable: 'sales_transactions', sourceId: 'OFF1' })));
        assert.strictEqual(await journals(), 0); assert.strictEqual((await failures()).length, 0);
        ok('সুইচ বন্ধ থাকলে ক্যাশ এন্ট্রি জার্নালে যায় না, ব্যর্থতাও জমে না');

        // ── ২. সেটিংস ──
        await rejects(tx((cl) => auto.updateSettings(cl, T, { auto_post_enabled: true }, U)), /Go-live তারিখ/, 'তারিখ ছাড়া চালু করা যায় না');
        const st = await tx((cl) => auto.updateSettings(cl, T, { auto_post_enabled: true, go_live_date: '2026-12-01' }, U));
        assert.strictEqual(st.auto_post_enabled, true); assert.strictEqual(st.go_live_date, '2026-12-01'); ok('Go-live তারিখসহ চালু হয়');

        // ── ৩. নগদ বিক্রয়: বিক্রয়ের জার্নাল + নগদ-প্রতিফলন ──
        const sale1 = { id: uuid(), tenant_id: T, date: '2026-12-10', invoice_number: 'INV-1',
            items: [{ product_id: 'p1', qty: 2, price: 450, vat_amount: 50, tax_amount: 0, unit_cost: 300 }],
            replacement_items: [], total_amount: 1000, discount_amount: 0, net_amount: 1000, replacement_value: 0, credit_balance_used: 0, credit_balance_added: 0 };
        await tx(async (cl) => {
            await auto.postSale(cl, sale1, { userId: U });
            await cashLedger.postCash(cl, cash({ direction: 'in', amount: 1000, category: 'cash_sale', sourceTable: 'sales_transactions', sourceId: sale1.id }));
        });
        assert.strictEqual(await bal('1200'), 0, 'AR শূন্য'); assert.strictEqual(await bal('1110'), 1000);
        assert.strictEqual(await bal('4100'), -900); assert.strictEqual(await bal('2200'), -100);
        assert.strictEqual(await bal('5100'), 600); assert.strictEqual(await bal('1300'), -600);
        ok('নগদ বিক্রয়: নগদ ১০০০, আয় ৯০০, VAT ১০০, COGS ৬০০, AR শূন্য');

        // ── ৪. একই বিক্রয় আবার পোস্ট = কিছু বদলায় না (idempotent) ──
        const before = await journals();
        await tx((cl) => auto.postSale(cl, sale1, { userId: U }));
        assert.strictEqual(await journals(), before); ok('একই বিক্রয় দুইবার জার্নালে যায় না');

        // ── ৫. আংশিক বাকি বিক্রয় ──
        const sale2 = { ...sale1, id: uuid(), invoice_number: 'INV-2', items: [{ product_id: 'p1', qty: 1, price: 500, vat_amount: 0, tax_amount: 0, unit_cost: 350 }], total_amount: 500, net_amount: 500 };
        await tx(async (cl) => {
            await auto.postSale(cl, sale2, { userId: U });
            await cashLedger.postCash(cl, cash({ direction: 'in', amount: 200, category: 'cash_sale', sourceTable: 'sales_transactions', sourceId: sale2.id }));
        });
        assert.strictEqual(await bal('1200'), 300); ok('আংশিক বাকি: AR = বিক্রয় − পাওয়া নগদ = ৩০০');

        // ── ৬. পুরনো বাকি আদায় (collection) AR কমায় ──
        await tx((cl) => cashLedger.postCash(cl, cash({ direction: 'in', amount: 300, category: 'collection', sourceTable: 'collections', sourceId: uuid() })));
        assert.strictEqual(await bal('1200'), 0); ok('বাকি আদায়ে AR শূন্য');

        // ── ৭. ছাড় + গ্রাহকের অগ্রিম ব্যবহার ──
        const sale3 = { ...sale1, id: uuid(), invoice_number: 'INV-3', items: [{ product_id: 'p1', qty: 1, price: 1000, vat_amount: 0, tax_amount: 0, unit_cost: 700 }],
            total_amount: 1000, discount_amount: 150, credit_balance_used: 50, net_amount: 850 };
        await tx((cl) => auto.postSale(cl, sale3, { userId: U }));
        assert.strictEqual(await bal('4110'), 100); assert.strictEqual(await bal('2400'), 50); assert.strictEqual(await bal('1200'), 850);
        ok('ছাড় ১০০ (প্রমো) + অগ্রিম ব্যবহার ৫০ আলাদা অ্যাকাউন্টে');

        // ── ৮. রিপ্লেসমেন্ট বেশি → গ্রাহকের নতুন অগ্রিম ──
        const pid = uuid();
        await c.query(`INSERT INTO products VALUES ($1,$2,$3)`, [pid, T, 120]);
        const sale4 = { ...sale1, id: uuid(), invoice_number: 'INV-4', items: [{ product_id: 'p1', qty: 1, price: 300, vat_amount: 0, tax_amount: 0, unit_cost: 200 }],
            replacement_items: [{ product_id: pid, qty: 2, vat_amount: 0, tax_amount: 0 }], total_amount: 300, replacement_value: 500, net_amount: 0, credit_balance_added: 200 };
        const a2400 = await bal('2400'); const a1200 = await bal('1200');
        await tx((cl) => auto.postSale(cl, sale4, { userId: U }));
        assert.strictEqual(await bal('2400'), a2400 - 200); assert.strictEqual(await bal('1200'), a1200);
        assert.strictEqual(await bal('4120'), 500); ok('রিপ্লেসমেন্ট > কেনা: বিক্রয় ফেরত ৫০০, নতুন অগ্রিম ২০০, AR অপরিবর্তিত');
        const cogsRow = Number((await c.query(`SELECT COALESCE(SUM(l.debit-l.credit),0) n FROM gl_journal_lines l JOIN gl_journals j ON j.id=l.journal_id
            JOIN gl_accounts a ON a.id=l.account_id WHERE j.source_id=$1 AND a.code='5100'`, [sale4.id])).rows[0].n);
        assert.strictEqual(cogsRow, 200 - 240); ok('ফেরত পণ্যের খরচ (২×১২০) COGS থেকে কমে: ২০০ − ২৪০ = −৪০');

        // ── ৯. অসম বিক্রয়: জার্নাল হয় না, ব্যর্থতা জমে, মূল transaction টিকে থাকে ──
        const bad = { ...sale1, id: uuid(), invoice_number: 'BAD', net_amount: 400 };
        const r = await tx(async (cl) => { await auto.postSale(cl, bad, { userId: U }); return (await cl.query('SELECT 1 AS alive')).rows[0].alive; });
        assert.strictEqual(r, 1); const f1 = await failures();
        assert.ok(f1.some(x => x.source_id === bad.id && x.error_code === 'SALE_UNBALANCED')); ok('অসম বিক্রয় ব্যর্থতা-তালিকায় যায়, transaction অক্ষত');

        // ── ১০. খরচ: ধরন অনুযায়ী অ্যাকাউন্ট, আর উল্টানো ──
        const catId = uuid(); const expId = uuid();
        await c.query(`INSERT INTO expense_categories VALUES ($1,$2,'অফিস ভাড়া')`, [catId, T]);
        await c.query(`INSERT INTO expenses VALUES ($1,$2,'অফিস ভাড়া',$3)`, [expId, T, catId]);
        const cash0 = await bal('1110');
        await tx((cl) => cashLedger.postCash(cl, cash({ direction: 'out', amount: 2000, category: 'expense', sourceTable: 'expenses', sourceId: expId })));
        assert.strictEqual(await bal('6200'), 2000); assert.strictEqual(await bal('1110'), cash0 - 2000); ok('অফিস ভাড়ার খরচ → ৬২০০ ডেবিট, নগদ ক্রেডিট');
        await tx((cl) => cashLedger.reverseCash(cl, { tenantId: T, sourceTable: 'expenses', sourceId: expId, reason: 'ভুল এন্ট্রি', createdBy: U, entryDate: '2026-12-10' }));
        assert.strictEqual(await bal('6200'), 0); assert.strictEqual(await bal('1110'), cash0); ok('খরচ বাতিল (reverseCash) জার্নালেও উল্টে যায়');

        // ── ১১. বেতন অগ্রিম ও সাপ্লায়ার পেমেন্ট নগদ মেলায় ──
        await tx(async (cl) => {
            await cashLedger.postCash(cl, cash({ direction: 'out', amount: 100, category: 'salary_advance', sourceTable: 'salary_advances', sourceId: uuid() }));
            await cashLedger.postCash(cl, cash({ direction: 'out', amount: 400, category: 'supplier_payment', sourceTable: 'supplier_payments', sourceId: uuid() }));
        });
        assert.strictEqual(await bal('1410'), 100); assert.strictEqual(await bal('2100'), 400); ok('বেতন-অগ্রিম → ১৪১০, সাপ্লায়ার পেমেন্ট → ২১০০');

        // ── ১২. SR সেটেলমেন্ট: খালাস ১০০ বনাম জমা ৯০ → ঘাটতি ১০ ──
        await tx(async (cl) => {
            await cashLedger.postCash(cl, cash({ direction: 'in', amount: 100, category: 'cash_sale', account: 'sr_holding', workerId: U, sourceTable: 'sales_transactions', sourceId: 'SRSALE' }));
            await cashLedger.postCash(cl, cash({ direction: 'out', amount: 100, category: 'sr_settlement', account: 'sr_holding', workerId: U, sourceTable: 'settlement_holding', sourceId: 'S1' }));
            await cashLedger.postCash(cl, cash({ direction: 'in', amount: 90, category: 'sr_settlement', account: 'cash', workerId: U, sourceTable: 'settlement_cash', sourceId: 'S1' }));
        });
        assert.strictEqual(await bal('1140'), 0); assert.strictEqual(await bal('6920'), 10); ok('SR সেটেলমেন্ট: SR-এর হাতের ১১৪০ শূন্য, ঘাটতি ১০ → ৬৯২০');
        await tx((cl) => cashLedger.postCash(cl, cash({ direction: 'in', amount: 10, category: 'shortage_payment', sourceTable: 'shortage_payments', sourceId: uuid() })));
        assert.strictEqual(await bal('6920'), 0); ok('SR ঘাটতি শোধ করলে ৬৯২০ শূন্য');

        // ── ১৩. go-live-এর আগের তারিখ জার্নালে যায় না ──
        const n0 = await journals();
        await tx((cl) => cashLedger.postCash(cl, cash({ entryDate: '2026-11-30', direction: 'in', amount: 77, category: 'collection', sourceTable: 'collections', sourceId: uuid() })));
        assert.strictEqual(await journals(), n0); ok('go-live-এর আগের লেনদেন জার্নালে যায় না');

        // ── ১৪. opening/adjustment ক্যাশ এন্ট্রি জার্নালে যায় না ──
        await tx((cl) => cashLedger.postCash(cl, cash({ direction: 'in', amount: 5000, category: 'opening', sourceTable: 'manual_adjustments', sourceId: uuid() })));
        assert.strictEqual(await journals(), n0); ok('ম্যানুয়াল opening/adjustment ক্যাশ এন্ট্রি জার্নালে যায় না');
        // (এই সারিটা ক্যাশ বুকে আছে বলে মিলানোর আগে বাদ — মিলানোর কোয়েরিও এগুলো বাদ দেয়)

        // ── ১৫. বন্ধ পিরিয়ড: মূল লেনদেন টিকে, জার্নাল না হয়ে ব্যর্থতা জমে; পরে retry ──
        await c.query(`UPDATE gl_periods SET status='closed' WHERE tenant_id=$1 AND start_date='2026-12-01'`, [T]);
        const stuck = uuid();
        const mainOk = await tx(async (cl) => {
            const res = await cashLedger.postCash(cl, cash({ direction: 'in', amount: 250, category: 'collection', sourceTable: 'collections', sourceId: stuck }));
            return res.entry.id;
        });
        const row = await c.query(`SELECT 1 FROM cash_ledger WHERE id=$1`, [mainOk]); assert.strictEqual(row.rows.length, 1);
        const f2 = (await failures()).find(x => x.source_id === mainOk);
        assert.ok(f2 && f2.error_code === 'PERIOD_CLOSED'); ok('বন্ধ পিরিয়ডেও মূল আদায় সফল; জার্নালের ব্যর্থতা তালিকায় (PERIOD_CLOSED)');
        await c.query(`UPDATE gl_periods SET status='open' WHERE tenant_id=$1 AND start_date='2026-12-01'`, [T]);
        await tx((cl) => auto.retryFailure(cl, T, f2.id, U));
        assert.ok(!(await failures()).some(x => x.id === f2.id)); ok('পিরিয়ড খুলে retry করলে জার্নাল পোস্ট হয়, ব্যর্থতা মীমাংসিত');
        await rejects(tx((cl) => auto.retryFailure(cl, T, f2.id, U)), /মীমাংসিত|পাওয়া যায়নি/, 'মীমাংসিত ব্যর্থতা আবার retry হয় না');

        // ── ১৬. মিলানো: অটো-জার্নাল = ক্যাশ বুক ──
        await c.query(`DELETE FROM gl_posting_failures WHERE tenant_id=$1`, [T]);
        const rec = await auto.getCashReconciliation(c, T);
        assert.ok(rec.rows.length >= 2);
        // বিক্রয়ে 'BAD' বিক্রয়ের নগদ নেই বলে নগদ-সারিগুলো মিলবে; তবে 'OFF1' (সুইচ বন্ধ থাকাকালীন, ২০২৬-১২-১০) ক্যাশ বুকে আছে অথচ জার্নালে নেই
        const offGap = rec.rows.find(x => x.account === 'cash');
        assert.strictEqual(offGap.difference, -500, 'বন্ধ থাকাকালীন ৫০০ ধরা পড়ে (ফারাক = −৫০০)');
        ok('মিলানোর রিপোর্ট সুইচ-বন্ধ থাকাকালীন ফাঁক (৫০০) ঠিক ধরে');
        const others = rec.rows.filter(x => x.account !== 'cash');
        assert.ok(others.every(x => x.difference === 0)); ok('বাকি অ্যাকাউন্ট (SR-হাত) ক্যাশ বুকের সাথে হুবহু মেলে');

        // ── ১৭. go-live তারিখ লক ──
        await rejects(tx((cl) => auto.updateSettings(cl, T, { auto_post_enabled: true, go_live_date: '2026-12-05' }, U)), /বদলানো যায় না/, 'অটো-পোস্টিং শুরুর পর go-live তারিখ বদলানো যায় না');
        const off = await tx((cl) => auto.updateSettings(cl, T, { auto_post_enabled: false, go_live_date: '2026-12-01' }, U));
        assert.strictEqual(off.auto_post_enabled, false); ok('বন্ধ করা যায় (তারিখ একই রেখে)');

        // ── ১৮. কাঁচা error: জার্নাল ব্যর্থ হলেও পরের কোয়েরি চলে (transaction ভাঙে না) ──
        await tx((cl) => auto.updateSettings(cl, T, { auto_post_enabled: true, go_live_date: '2026-12-01' }, U));
        await c.query(`UPDATE gl_accounts SET is_active=false WHERE tenant_id=$1 AND code='1200'`, [T]);
        const alive = await tx(async (cl) => {
            await cashLedger.postCash(cl, cash({ direction: 'in', amount: 12, category: 'collection', sourceTable: 'collections', sourceId: uuid() }));
            return (await cl.query('SELECT 42 AS x')).rows[0].x;
        });
        assert.strictEqual(alive, 42); ok('নিষ্ক্রিয় অ্যাকাউন্টে জার্নাল ব্যর্থ হলেও মূল transaction টিকে থাকে');
        assert.ok((await failures()).some(x => x.error_code === 'GL_ACCOUNT_MISSING')); ok('কারণ (GL_ACCOUNT_MISSING) ব্যর্থতা-তালিকায়');

        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); console.error(e.stack.split('\n').slice(0, 5).join('\n')); process.exit(1); });
