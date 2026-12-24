/**
 * gl-periods-selftest.js — Accounting Phase 4d (মাস বন্ধ) আসল PostgreSQL-এ যাচাই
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
const per = require('../src/services/glPeriods.service.js');
const root = path.join(__dirname, '../..');
const T = '00000000-0000-0000-0000-0000000000ee';
const U = '00000000-0000-0000-0000-0000000000ff';
let passed = 0;
const ok = (n) => { passed++; console.log('  ✓', n); };

(async () => {
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-per-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54336, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glper');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54336, user: 'postgres', password: 'pw', database: 'glper' });
    await c.connect();
    const ids = {};
    try {
        await c.query(`CREATE TABLE tenants (id UUID PRIMARY KEY); CREATE TABLE users (id UUID PRIMARY KEY, name_bn TEXT, name_en TEXT);
            INSERT INTO tenants VALUES ('${T}'); INSERT INTO users VALUES ('${U}','হিসাবরক্ষক',NULL);`);
        await c.query(fs.readFileSync(path.join(root, 'database/history/migration_gl_core.sql'), 'utf8'));
        await accounting.ensureChartOfAccounts(c, T);
        (await c.query('SELECT id, code FROM gl_accounts WHERE tenant_id = $1', [T])).rows.forEach(r => { ids[r.code] = r.id; });
        const mk = (date, post = true) => accounting.createJournal(c, T, { voucher_type: 'journal', entry_date: date, post, description: 't',
            lines: [{ account_id: ids['1110'], debit: 100, credit: 0 }, { account_id: ids['3100'], debit: 0, credit: 100 }] }, U);
        const today = accounting.todayBD();
        const prevMonth = (() => { const d = new Date(today + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1, 15); return d.toISOString().slice(0, 10); })();
        const prev2 = (() => { const d = new Date(today + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 2, 15); return d.toISOString().slice(0, 10); })();
        await mk(prev2); await mk(prevMonth); const curJ = await mk(today);
        const draft = await mk(prevMonth, false);

        let ov = await per.overview(c, T);
        assert.strictEqual(ov.length, 3); assert.ok(ov.every(p => p.status === 'open'));
        const byDate = (d) => ov.find(p => p.start_date <= d && p.end_date >= d);
        assert.strictEqual(byDate(prevMonth).draft_count, 1); ok('মাসের তালিকায় জার্নাল ও ড্রাফট গোনা হয়');

        const pCur = byDate(today), pPrev = byDate(prevMonth), pPrev2 = byDate(prev2);
        await assert.rejects(per.closePeriod(c, T, pCur.id, U), /শেষ হয়নি/); ok('চলতি মাস বন্ধ আটকায়');
        await assert.rejects(per.closePeriod(c, T, pPrev.id, U), /আগের মাস/); ok('আগের মাস খোলা থাকলে পরেরটা বন্ধ আটকায়');
        await per.closePeriod(c, T, pPrev2.id, U); ok('সবচেয়ে পুরনো মাস বন্ধ হলো');
        await assert.rejects(per.closePeriod(c, T, pPrev.id, U), /ড্রাফট/); ok('ড্রাফট থাকলে বন্ধ আটকায়');
        await accounting.postJournal(c, T, draft.id, U);
        await per.closePeriod(c, T, pPrev.id, U); ok('ড্রাফট পোস্ট করে পরের মাস বন্ধ হলো');
        await assert.rejects(per.closePeriod(c, T, pPrev.id, U), /আগেই বন্ধ/); ok('দুবার বন্ধ আটকায়');

        await assert.rejects(mk(prevMonth), /বন্ধ/); ok('বন্ধ মাসে নতুন জার্নাল পোস্ট আটকায়');
        const live = await mk(today); assert.strictEqual(live.status, 'posted'); ok('চলতি মাসে পোস্ট চলে');
        const rev = await accounting.reverseJournal(c, T, curJ.id, {}, U); assert.ok(rev); ok('বন্ধ মাসের জার্নাল উল্টাতে গেলে আজকের তারিখে রিভার্সাল পোস্ট হয়');

        await assert.rejects(per.reopenPeriod(c, T, pPrev2.id, U, 'কারণ'), /পরের মাস/); ok('পরের মাস বন্ধ থাকলে আগেরটা খোলা আটকায়');
        await assert.rejects(per.reopenPeriod(c, T, pPrev.id, U, ''), /কারণ/); ok('কারণ ছাড়া খোলা আটকায়');
        await per.reopenPeriod(c, T, pPrev.id, U, 'ভুল সংশোধন'); await mk(prevMonth); ok('কারণসহ খোলার পর আবার পোস্ট চলে');
        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); console.error(e.stack.split('\n').slice(0, 5).join('\n')); process.exit(1); });
