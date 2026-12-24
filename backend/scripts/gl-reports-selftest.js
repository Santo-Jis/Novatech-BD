/**
 * gl-reports-selftest.js — Accounting Phase 4a (আর্থিক রিপোর্ট) আসল PostgreSQL-এ যাচাই
 *   cd backend && npm i --no-save embedded-postgres && node scripts/gl-reports-selftest.js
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
const reports = require('../src/services/glReports.service.js');
const root = path.join(__dirname, '../..');
const T = '00000000-0000-0000-0000-0000000000ee';
const U = '00000000-0000-0000-0000-0000000000ff';
let passed = 0;
const ok = (n) => { passed++; console.log('  ✓', n); };

(async () => {
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-reports-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54334, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glreports');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54334, user: 'postgres', password: 'pw', database: 'glreports' });
    await c.connect();
    const ids = {};
    const withIds = (lines) => lines.map(l => ({ account_id: ids[l.account_code], debit: l.debit || 0, credit: l.credit || 0 }));
    const post = async (type, date, lines, desc) => {
        const j = await accounting.createJournal(c, T, { voucher_type: type, entry_date: date, description: desc, lines: withIds(lines) }, U, { allowedTypes: ['journal', 'opening'] });
        await accounting.postJournal(c, T, j.id, U);
    };
    try {
        await c.query(`CREATE TABLE tenants (id UUID PRIMARY KEY); CREATE TABLE users (id UUID PRIMARY KEY, name_bn TEXT, name_en TEXT);
            INSERT INTO tenants VALUES ('${T}'); INSERT INTO users VALUES ('${U}','হিসাবরক্ষক',NULL);`);
        await c.query(fs.readFileSync(path.join(root, 'database/history/migration_gl_core.sql'), 'utf8'));
        await accounting.ensureChartOfAccounts(c, T);
        (await c.query('SELECT id, code FROM gl_accounts WHERE tenant_id = $1', [T])).rows.forEach(r => { ids[r.code] = r.id; });

        // Opening: নগদ 10000 + স্টক 20000 = মূলধন 30000
        await post('opening', '2026-12-11', [
            { account_code: '1110', debit: 10000 }, { account_code: '1300', debit: 20000 }, { account_code: '3100', credit: 30000 }], 'opening');
        // বিক্রি 1000 (নগদ) ; ছাড় 50 ; ফেরত 100 ; COGS 600 ; ভাড়া 200
        await post('journal', '2026-12-12', [
            { account_code: '1110', debit: 850 }, { account_code: '4110', debit: 50 }, { account_code: '4120', debit: 100 }, { account_code: '4100', credit: 1000 }], 'sale');
        await post('journal', '2026-12-12', [{ account_code: '5100', debit: 600 }, { account_code: '1300', credit: 600 }], 'cogs');
        await post('journal', '2026-12-13', [{ account_code: '6200', debit: 200 }, { account_code: '1110', credit: 200 }], 'rent');
        // ড্রাফট জার্নাল রিপোর্টে আসবে না
        await accounting.createJournal(c, T, { voucher_type: 'journal', entry_date: '2026-12-13', lines: withIds([{ account_code: '6900', debit: 999 }, { account_code: '1110', credit: 999 }]) }, U);

        const tb = await reports.trialBalance(c, T, '2026-12-13');
        assert.strictEqual(tb.balanced, true); assert.strictEqual(tb.totals.debit, tb.totals.credit);
        assert.ok(!tb.rows.find(r => r.code === '6900')); ok('ট্রায়াল ব্যালেন্স মেলে; ড্রাফট ধরে না');
        const cash = tb.rows.find(r => r.code === '1110');
        assert.strictEqual(cash.closing_debit, 10650); ok('নগদের ক্লোজিং ১০,৬৫০ (১০,০০০+৮৫০−২০০)');

        const pl = await reports.profitLoss(c, T, '2026-12-12', '2026-12-13');
        assert.strictEqual(pl.totals.revenue, 850); ok('নিট আয় = ১০০০ − ছাড় ৫০ − ফেরত ১০০ = ৮৫০');
        assert.strictEqual(pl.totals.cogs, 600); assert.strictEqual(pl.totals.gross_profit, 250);
        assert.strictEqual(pl.totals.opex, 200); assert.strictEqual(pl.totals.net_profit, 50); ok('গ্রস মুনাফা ২৫০, নিট মুনাফা ৫০');
        const plNarrow = await reports.profitLoss(c, T, '2026-12-13', '2026-12-13');
        assert.strictEqual(plNarrow.totals.revenue, 0); assert.strictEqual(plNarrow.totals.net_profit, -200); ok('তারিখ-সীমা কাজ করে (শুধু ১৩ তারিখ: ভাড়া −২০০)');

        const bs = await reports.balanceSheet(c, T, '2026-12-13');
        assert.strictEqual(bs.balanced, true);
        assert.strictEqual(bs.totals.assets, 10650 + 19400); assert.strictEqual(bs.current_earnings, 50);
        assert.strictEqual(bs.totals.equity, 30050);  ok('ব্যালেন্স শিট মেলে: সম্পদ ৩০,০৫০ (নগদ ১০,৬৫০ + স্টক ১৯,৪০০)');
        const bsOld = await reports.balanceSheet(c, T, '2026-12-11');
        assert.strictEqual(bsOld.totals.assets, 30000); assert.strictEqual(bsOld.current_earnings, 0); ok('পুরনো তারিখের ব্যালেন্স শিট (শুধু Opening)');

        await assert.rejects(reports.trialBalance(c, T, '2026-13-40'), /তারিখ/); ok('ভুল তারিখ আটকায়');
        await assert.rejects(reports.profitLoss(c, T, '2026-12-20', '2026-12-10'), /পরে/); ok('উল্টো তারিখ-সীমা আটকায়');
        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); console.error(e.stack.split('\n').slice(0, 5).join('\n')); process.exit(1); });
