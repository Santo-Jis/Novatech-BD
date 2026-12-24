/**
 * gl-loans-selftest.js — Phase 4g (ব্যক্তির কাছ থেকে নেওয়া ধার)-এর আসল PostgreSQL-এ যাচাই
 *
 * চালানোর নিয়ম (root ছাড়া, অস্থায়ীভাবে embedded-postgres নিয়ে):
 *   cd backend && npm i --no-save embedded-postgres && node scripts/gl-persons-selftest.js
 *
 * আসল migration + আসল postCash/reverseCash + আসল glPersons সার্ভিস চালায়; শুধু DB pool ও logger নকল।
 * প্রতিটি দৃশ্য controller-এর মতোই BEGIN … COMMIT-এর ভেতরে চলে।
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const EmbeddedPostgres = require('embedded-postgres').default;

process.env.GL_AUTOPOST_IN_TEST = '1';
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub('../src/config/db', { query: async () => { throw new Error('pool ব্যবহার হওয়ার কথা নয়'); }, withTransaction: async () => { throw new Error('নয়'); } });
stub('../src/config/logger', { info() {}, debug() {}, warn() {}, error() {} });

const accounting = require('../src/services/accounting.service.js');
const auto = require('../src/services/glAutoPost.service.js');
const persons = require('../src/services/glPersons.service.js');
const loans = require('../src/services/glLoans.service.js');
const root = path.join(__dirname, '../..');

const T = '00000000-0000-0000-0000-0000000000aa';
const U = '00000000-0000-0000-0000-0000000000cc';
const TODAY = '2026-12-10';
let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };
const rejects = async (p, re, name) => {
    try { await p; } catch (e) { assert.ok(re.test(e.message + ' ' + (e.code || '')), `${name}: অপ্রত্যাশিত error: ${e.message}`); ok(name); return e; }
    assert.fail(`${name}: error আশা করা হয়েছিল`);
};

(async () => {
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-loans-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54338, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glloans');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54338, user: 'postgres', password: 'pw', database: 'glloans' });
    await c.connect();
    const tx = async (fn) => { await c.query('BEGIN'); try { const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } };
    const bal = async (code) => Number((await c.query(
        `SELECT COALESCE(SUM(l.debit - l.credit),0) AS n FROM gl_journal_lines l
           JOIN gl_accounts a ON a.id = l.account_id JOIN gl_journals j ON j.id = l.journal_id
          WHERE a.tenant_id = $1 AND a.code = $2 AND j.status = 'posted'`, [T, code])).rows[0].n);
    const autoJournals = async () => Number((await c.query(`SELECT COUNT(*) n FROM gl_journals WHERE tenant_id=$1 AND voucher_type='auto'`, [T])).rows[0].n);
    const cashNet = async (account, cat) => Number((await c.query(
        `SELECT COALESCE(SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END),0) n FROM cash_ledger
          WHERE tenant_id=$1 AND account=$2 ${cat ? `AND category='${cat}'` : ''}`, [T, account])).rows[0].n);
    const open = async () => (await c.query(`SELECT * FROM gl_posting_failures WHERE tenant_id=$1 AND resolved_at IS NULL`, [T])).rows;

    try {
        await c.query(`CREATE TABLE tenants (id UUID PRIMARY KEY); CREATE TABLE users (id UUID PRIMARY KEY, name_bn TEXT, name_en TEXT);
            INSERT INTO tenants VALUES ('${T}'); INSERT INTO users VALUES ('${U}','হিসাবরক্ষক',NULL);`);
        for (const f of ['database/history/migration_cash_ledger.sql', 'database/history/migration_cash_day_close.sql', 'database/history/migration_sr_holding.sql', 'database/history/migration_gl_core.sql', 'database/history/migration_gl_autopost.sql']) {
            await c.query(fs.readFileSync(path.join(root, f), 'utf8'));
        }
        await tx(async (cl) => { await accounting.ensureChartOfAccounts(cl, T); });
        await c.query(`DELETE FROM gl_accounts WHERE tenant_id=$1 AND code IN ('1440','2510')`, [T]);
        for (const f of ['database/history/migration_gl_persons.sql']) await c.query(fs.readFileSync(path.join(root, f), 'utf8'));
        const sql = fs.readFileSync(path.join(root, 'database/history/migration_gl_loans.sql'), 'utf8');
        await c.query(sql); ok('Phase 4g migration প্রথমবার চলে');
        await c.query(sql); ok('দ্বিতীয়বার চলে (idempotent)');
        const a = (await c.query(`SELECT type, normal_side, parent_id FROM gl_accounts WHERE tenant_id=$1 AND code='2510'`, [T])).rows;
        assert.strictEqual(a.length, 1); assert.strictEqual(a[0].type, 'liability'); assert.strictEqual(a[0].normal_side, 'credit'); assert.ok(a[0].parent_id);
        ok('পুরনো tenant-এ 2510 অ্যাকাউন্ট বসে (liability/credit)');
        const credit = async (code) => -(await bal(code));
        await tx((cl) => auto.updateSettings(cl, T, { auto_post_enabled: true, go_live_date: '2026-12-01' }, U));

        // ক্যাশে আগে কিছু টাকা
        const rahim = await tx((cl) => loans.createLender(cl, T, { name: 'রহিম ভাই', opening_due: 5000, opening_date: '2026-12-01' }, U, TODAY));
        let list = await tx((cl) => loans.listLenders(cl, T));
        assert.strictEqual(list.lenders.length, 1); assert.strictEqual(list.lenders[0].balance, 5000); ok('শুরুর দেনা ৫০০০ — তালিকায় আসে');
        assert.strictEqual(list.summary.gl_balance, 0); assert.strictEqual(list.summary.difference, 5000); ok('শুরুর দেনার জার্নাল না দিলে লেজারের সাথে ফারাক দেখায় (৫০০০)');

        const r1 = await tx((cl) => loans.addLoanEntry(cl, T, rahim.id, { entry_type: 'borrow', amount: 2000, method: 'cash', entry_date: '2026-12-05', note: 'জরুরি' }, U, TODAY));
        assert.strictEqual(r1.balance, 7000); assert.strictEqual(await cashNet('cash', 'person_borrow'), 2000); ok('ধার নেওয়া ২০০০ → দেনা ৭০০০, ক্যাশে +২০০০');
        assert.strictEqual(await credit('2510'), 2000); assert.strictEqual(await bal('1110'), 2000); ok('জার্নাল: Dr নগদ ২০০০ / Cr 2510 ২০০০');
        assert.strictEqual((await open()).length, 0);

        const r2 = await tx((cl) => loans.addLoanEntry(cl, T, rahim.id, { entry_type: 'payback', amount: 3000, method: 'bkash', entry_date: '2026-12-08' }, U, TODAY));
        assert.strictEqual(r2.balance, 4000); assert.strictEqual(await cashNet('bkash', 'person_payback'), -3000); ok('ফেরত ৩০০০ (bKash) → দেনা ৪০০০');
        assert.strictEqual(await credit('2510'), -1000); ok('জার্নাল: Dr 2510 ৩০০০ / Cr bKash (2510 = ২০০০−৩০০০)');
        await rejects(tx((cl) => loans.addLoanEntry(cl, T, rahim.id, { entry_type: 'payback', amount: 4000.01, method: 'cash' }, U, TODAY)), /OVER_PAYBACK|বেশি/, 'দেনার বেশি ফেরত আটকায়');
        await rejects(tx((cl) => loans.addLoanEntry(cl, T, rahim.id, { entry_type: 'lend', amount: 10 }, U, TODAY)), /BAD_TYPE/, 'ভুল ধরন আটকায়');
        await rejects(tx((cl) => loans.addLoanEntry(cl, T, rahim.id, { entry_type: 'borrow', amount: 10, entry_date: '2027-01-01' }, U, TODAY)), /FUTURE_DATE/, 'ভবিষ্যৎ তারিখ আটকায়');

        // ওপেনিং জার্নাল Dr 3100 / Cr 2510 ৫০০০ হাতে দিলে মিলে যায়
        const eq = (await c.query(`SELECT id FROM gl_accounts WHERE tenant_id=$1 AND code IN ('3100','2510') ORDER BY code`, [T])).rows;
        assert.strictEqual(eq.length, 2);
        const per = (await c.query(`SELECT id FROM gl_periods WHERE tenant_id=$1 LIMIT 1`, [T])).rows;
        list = await tx((cl) => loans.listLenders(cl, T));
        assert.strictEqual(list.lenders[0].balance, 4000); assert.strictEqual(list.lenders[0].total_borrowed, 7000); assert.strictEqual(list.lenders[0].total_paid, 3000); ok('তালিকা: মোট নেওয়া ৭০০০, ফেরত ৩০০০, বাকি ৪০০০');

        // বাতিল
        // r1 বাতিল করলে ৭০০০−২০০০−... : আগে r2 (ফেরত ৩০০০) বাতিল করতে হবে না; শুরুর ৫০০০ থাকায় ঋণাত্মক হয় না — তবে ফেরত বাতিল ঠিকঠাক
        await tx((cl) => loans.voidLoanEntry(cl, T, r2.entry.id, 'ভুল এন্ট্রি', U, TODAY));
        assert.strictEqual(await cashNet('bkash'), 0); ok('ফেরত বাতিল → bKash ক্যাশ আগের অবস্থায়');
        assert.strictEqual(await credit('2510'), 2000); ok('বাতিলের পর 2510 আবার ২০০০');
        list = await tx((cl) => loans.listLenders(cl, T)); assert.strictEqual(list.lenders[0].balance, 7000); ok('দেনা ফের ৭০০০');
        await rejects(tx((cl) => loans.voidLoanEntry(cl, T, r2.entry.id, 'আবার', U, TODAY)), /ALREADY_VOID/, 'দুবার বাতিল আটকায়');
        await rejects(tx((cl) => loans.voidLoanEntry(cl, T, r1.entry.id, '', U, TODAY)), /REASON_REQUIRED/, 'কারণ ছাড়া বাতিল আটকায়');

        // ব্যক্তির পাওনা তালিকায় শুধু-ধারদাতা আসে না; পাওনার হিসাব অক্ষত
        let pl = await tx((cl) => persons.listPersons(cl, T));
        assert.strictEqual(pl.persons.length, 0); assert.strictEqual(pl.summary.total, 0); ok('শুধু-ধারদাতা "ব্যক্তির পাওনা" তালিকায় আসে না');
        const both = await tx((cl) => persons.createPerson(cl, T, { name: 'করিম', opening_balance: 800, opening_date: '2026-12-01' }, U, TODAY));
        await tx((cl) => loans.createLender(cl, T, { name: 'করিম', opening_due: 300, opening_date: '2026-12-02' }, U, TODAY));
        pl = await tx((cl) => persons.listPersons(cl, T)); assert.strictEqual(pl.persons.length, 1); assert.strictEqual(pl.persons[0].balance, 800); ok('একই ব্যক্তি দুদিকেই থাকলে পাওনা ৮০০ অক্ষত');
        list = await tx((cl) => loans.listLenders(cl, T)); assert.strictEqual(list.lenders.length, 2);
        assert.strictEqual(list.lenders.find(x => x.name === 'করিম').balance, 300); ok('তার ধার-দেনা আলাদা ৩০০');
        const gp = await tx((cl) => persons.getPerson(cl, T, both.id)); assert.strictEqual(gp.balance, 800); assert.strictEqual(gp.loan_balance, 300); ok('getPerson-এ দুটো ব্যালেন্স আলাদা');
        await rejects(tx((cl) => persons.updatePerson(cl, T, both.id, { is_active: false })), /BALANCE_NOT_ZERO/, 'ধার-দেনা থাকলে নিষ্ক্রিয় করা যায় না');
        const openId = (await c.query(`SELECT id FROM gl_person_entries WHERE person_id=$1 AND entry_type='opening'`, [both.id])).rows[0].id;
        await rejects(tx((cl) => loans.voidLoanEntry(cl, T, openId, 'x', U, TODAY)), /ENTRY_NOT_FOUND/, 'পাওনার এন্ট্রি ধার-বাতিলে আসে না');
        const bad = await c.query(`INSERT INTO gl_person_entries (tenant_id, person_id, entry_date, entry_type, amount) VALUES ($1,$2,'2026-12-01','xx',1)`, [T, both.id]).then(() => false, () => true);
        assert.ok(bad); ok('entry_type CHECK এখনও অচেনা ধরন আটকায়');
        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); process.exit(1); });
