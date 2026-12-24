/**
 * gl-persons-selftest.js — Accounting Phase 3 (ব্যক্তির পাওনা)-এর আসল PostgreSQL-এ যাচাই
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
    const pg = new EmbeddedPostgres({ databaseDir: path.join(os.tmpdir(), 'gl-persons-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54332, persistent: false });
    await pg.initialise(); await pg.start(); await pg.createDatabase('glpersons');
    const admin = pg.getPgClient(); await admin.connect();
    const c = new (require('pg').Client)({ host: 'localhost', port: 54332, user: 'postgres', password: 'pw', database: 'glpersons' });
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
        // CoA আগে থেকে তৈরি, কিন্তু 1440 ছাড়া — পুরনো tenant নকল
        await tx(async (cl) => { await accounting.ensureChartOfAccounts(cl, T); });
        await c.query(`DELETE FROM gl_accounts WHERE tenant_id=$1 AND code='1440'`, [T]);
        const sql3 = fs.readFileSync(path.join(root, 'database/history/migration_gl_persons.sql'), 'utf8');
        await c.query(sql3); ok('Phase 3 migration প্রথমবার চলে');
        await c.query(sql3); ok('Phase 3 migration দ্বিতীয়বার চলে (idempotent)');
        const a1440 = (await c.query(`SELECT type, normal_side, parent_id FROM gl_accounts WHERE tenant_id=$1 AND code='1440'`, [T])).rows;
        assert.strictEqual(a1440.length, 1); assert.strictEqual(a1440[0].type, 'asset'); assert.strictEqual(a1440[0].normal_side, 'debit');
        assert.ok(a1440[0].parent_id); ok('পুরনো tenant-এ migration 1440 অ্যাকাউন্ট বসায় (asset/debit, পিতা 1100)');

        // ── ১. ব্যক্তি তৈরি ──
        const mamu = await tx((cl) => persons.createPerson(cl, T, { name: 'মাইনুল মামা', kind: 'person', phone: '01700000000', opening_balance: 3100, opening_date: '2026-12-09' }, U, TODAY));
        const imran = await tx((cl) => persons.createPerson(cl, T, { name: 'ইমরান ভাই', kind: 'sr', opening_balance: 8090, opening_date: '2026-12-09' }, U, TODAY));
        let list = await tx((cl) => persons.listPersons(cl, T));
        assert.strictEqual(list.summary.total, 11190); assert.strictEqual(list.summary.by_kind.sr, 8090); assert.strictEqual(list.summary.by_kind.person, 3100);
        ok('শুরুর বাকিসহ ব্যক্তি তৈরি; মোট ও ধরন-ভিত্তিক যোগফল ঠিক');
        assert.strictEqual(list.summary.gl_balance, 0); assert.strictEqual(list.summary.difference, 11190);
        ok('জেনারেল লেজারে ওপেনিং ভাউচার না থাকলে পার্থক্য দেখায়');
        await rejects(tx((cl) => persons.createPerson(cl, T, { name: 'মাইনুল মামা' }, U, TODAY)), /আগেই একজন আছেন/, 'একই নামে দ্বিতীয়জন হয় না (বড়/ছোট হাতের অক্ষরেও)');
        await rejects(tx((cl) => persons.createPerson(cl, T, { name: '  ' }, U, TODAY)), /নাম দিন/, 'খালি নাম হয় না');
        await rejects(tx((cl) => persons.createPerson(cl, T, { name: 'X', kind: 'boss' }, U, TODAY)), /ধরন/, 'অচেনা ধরন হয় না');

        // ওপেনিং ভাউচার (ম্যানুয়াল) পোস্ট করলে পার্থক্য মেটে
        await tx(async (cl) => {
            const accs = (await cl.query(`SELECT id, code FROM gl_accounts WHERE tenant_id=$1 AND code IN ('1440','3100')`, [T])).rows;
            const id = (code) => accs.find(a => a.code === code).id;
            await accounting.createJournal(cl, T, { entry_date: '2026-12-09', voucher_type: 'opening', description: 'শুরুর ব্যালেন্স', post: true,
                lines: [{ account_id: id('1440'), debit: 3100, description: 'মাইনুল মামা' }, { account_id: id('1440'), debit: 8090, description: 'ইমরান ভাই' }, { account_id: id('3100'), credit: 11190 }] }, U);
        });
        list = await tx((cl) => persons.listPersons(cl, T));
        assert.strictEqual(list.summary.difference, 0); ok('ওপেনিং ভাউচারে একই অ্যাকাউন্ট একাধিক Debit লাইন চলে; তালিকা = জেনারেল লেজার (পার্থক্য ০)');

        // ── ২. সুইচ বন্ধ: ক্যাশ বুকে যায়, জার্নালে নয় ──
        const r1 = await tx((cl) => persons.addEntry(cl, T, mamu.id, { entry_type: 'lend', amount: 1000, method: 'cash', entry_date: TODAY, note: 'জরুরি' }, U, TODAY));
        assert.strictEqual(r1.balance, 4100);
        assert.strictEqual(await cashNet('cash', 'person_lend'), -1000); assert.strictEqual(await autoJournals(), 0);
        assert.ok(r1.entry.cash_ledger_id); ok('সুইচ বন্ধ: ধার ক্যাশ বুকে বেরোনো, জার্নাল নেই; এন্ট্রি ক্যাশ-লেজারের সাথে যুক্ত');
        await rejects(tx((cl) => persons.addEntry(cl, T, mamu.id, { entry_type: 'repay', amount: 5000, method: 'cash' }, U, TODAY)), /বাকির চেয়ে বেশি/, 'বাকির চেয়ে বেশি ফেরত নেওয়া যায় না');
        await rejects(tx((cl) => persons.addEntry(cl, T, mamu.id, { entry_type: 'lend', amount: 0 }, U, TODAY)), /অঙ্ক/, 'শূন্য অঙ্ক হয় না');
        await rejects(tx((cl) => persons.addEntry(cl, T, mamu.id, { entry_type: 'lend', amount: 10, entry_date: '2027-01-01' }, U, TODAY)), /ভবিষ্যতের/, 'ভবিষ্যতের তারিখ হয় না');
        await rejects(tx((cl) => persons.addEntry(cl, T, mamu.id, { entry_type: 'lend', amount: 10, method: 'card' }, U, TODAY)), /পদ্ধতি/, 'অচেনা পেমেন্ট পদ্ধতি হয় না');
        await rejects(tx((cl) => persons.addEntry(cl, T, '00000000-0000-0000-0000-000000000999', { entry_type: 'lend', amount: 10 }, U, TODAY)), /পাওয়া যায়নি/, 'অচেনা ব্যক্তিতে এন্ট্রি হয় না');

        // ── ৩. সুইচ চালু: ক্যাশ বুক + জেনারেল লেজার একসাথে ──
        await tx((cl) => auto.updateSettings(cl, T, { auto_post_enabled: true, go_live_date: '2026-12-10' }, U));
        const r2 = await tx((cl) => persons.addEntry(cl, T, imran.id, { entry_type: 'lend', amount: 500, method: 'bkash', entry_date: TODAY }, U, TODAY));
        assert.strictEqual(await bal('1440'), 11190 + 500); assert.strictEqual(await bal('1130'), -500);
        ok('সুইচ চালু: ধার (bKash) → Dr 1440 / Cr bKash');
        await tx((cl) => persons.addEntry(cl, T, imran.id, { entry_type: 'repay', amount: 200, method: 'cash', entry_date: TODAY }, U, TODAY));
        assert.strictEqual(await bal('1440'), 11190 + 500 - 200); assert.strictEqual(await bal('1110'), 200);
        ok('সুইচ চালু: ফেরত (নগদ) → Dr নগদ / Cr 1440');
        list = await tx((cl) => persons.listPersons(cl, T));
        const imranRow = list.persons.find(p => p.id === imran.id);
        assert.strictEqual(imranRow.balance, 8090 + 500 - 200);
        // সুইচ-বন্ধ থাকাকালীন ধার (১০০০) জেনারেল লেজারে নেই — তাই পার্থক্য ঠিক ১০০০
        assert.strictEqual(list.summary.difference, 1000); ok('সুইচ-বন্ধ থাকাকালীন ধারের ফাঁক (১০০০) পার্থক্যে ঠিক ধরা পড়ে');
        assert.strictEqual((await open()).length, 0); ok('কোনো ব্যর্থ পোস্টিং নেই');

        // ── ৪. বাতিল ──
        await rejects(tx((cl) => persons.voidEntry(cl, T, r2.entry.id, '', U, TODAY)), /কারণ/, 'কারণ ছাড়া বাতিল হয় না');
        await tx((cl) => persons.voidEntry(cl, T, r2.entry.id, 'ভুলে লেখা', U, TODAY));
        assert.strictEqual(await cashNet('bkash', 'person_lend'), -500 + 500 - 0 + 0, 'bKash-এ উল্টো এন্ট্রি');
        assert.strictEqual(await bal('1130'), 0); assert.strictEqual(await bal('1440'), 11190 - 200);
        const det = await tx((cl) => persons.getPerson(cl, T, imran.id));
        assert.strictEqual(det.balance, 8090 - 200); assert.ok(det.entries.some(e => e.voided_at));
        ok('বাতিল: ক্যাশ বুক ও জার্নালে উল্টো এন্ট্রি, ব্যালেন্স ঠিক, এন্ট্রি voided চিহ্নিত (মোছা নয়)');
        await rejects(tx((cl) => persons.voidEntry(cl, T, r2.entry.id, 'আবার', U, TODAY)), /আগেই বাতিল/, 'দুইবার বাতিল হয় না');

        // ── ৫. ঋণাত্মক ব্যালেন্স রোধ ──
        const p3 = await tx((cl) => persons.createPerson(cl, T, { name: 'আরিফ ভাই' }, U, TODAY));
        const l3 = await tx((cl) => persons.addEntry(cl, T, p3.id, { entry_type: 'lend', amount: 100 }, U, TODAY));
        await tx((cl) => persons.addEntry(cl, T, p3.id, { entry_type: 'repay', amount: 100 }, U, TODAY));
        await rejects(tx((cl) => persons.voidEntry(cl, T, l3.entry.id, 'ভুল', U, TODAY)), /ঋণাত্মক/, 'ফেরত থাকা অবস্থায় ধার বাতিল করা যায় না (ব্যালেন্স ঋণাত্মক হতো)');

        // ── ৬. নিষ্ক্রিয় ──
        await rejects(tx((cl) => persons.updatePerson(cl, T, imran.id, { is_active: false })), /বাকি থাকলে/, 'বাকি থাকলে নিষ্ক্রিয় হয় না');
        await tx((cl) => persons.updatePerson(cl, T, p3.id, { is_active: false }));
        await rejects(tx((cl) => persons.addEntry(cl, T, p3.id, { entry_type: 'lend', amount: 5 }, U, TODAY)), /নিষ্ক্রিয়/, 'নিষ্ক্রিয় ব্যক্তিতে এন্ট্রি হয় না');
        list = await tx((cl) => persons.listPersons(cl, T));
        assert.ok(!list.persons.some(p => p.id === p3.id)); ok('শূন্য বাকির ব্যক্তি নিষ্ক্রিয় হয় ও তালিকা থেকে সরে');

        // ── ৭. ক্যাশ বুক ↔ জেনারেল লেজার মিল (সুইচ চালুর পর) ──
        const rec = await auto.getCashReconciliation(c, T);
        const bk = rec.rows.find(x => x.account === 'bkash');
        assert.ok(!bk || bk.difference === 0); ok('bKash: ক্যাশ বুক ও জেনারেল লেজার মেলে');

        console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
    } finally { await c.end(); await admin.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); console.error(e.stack.split('\n').slice(0, 5).join('\n')); process.exit(1); });
