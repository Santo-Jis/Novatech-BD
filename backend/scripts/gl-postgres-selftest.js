/**
 * gl-postgres-selftest.js — Accounting Phase 1-এর আসল PostgreSQL-এ যাচাই
 *
 * jest unit test (src/tests/accounting.service.test.js) DB mock করে। কিন্তু "পোস্টেড জার্নাল বদলানো যায় না",
 * "Debit≠Credit পোস্ট হয় না" ইত্যাদি নিয়ম DB trigger-এ — সেগুলো শুধু আসল Postgres-এই প্রমাণ হয়।
 * এই স্ক্রিপ্ট একটি অস্থায়ী embedded Postgres চালিয়ে migration_gl_core.sql + সার্ভিস পুরো পরীক্ষা করে।
 * আপনার আসল ডেটাবেসে কিছু করে না।
 *
 * চালানো (backend ফোল্ডার থেকে):
 *   npm i --no-save embedded-postgres
 *   node scripts/gl-postgres-selftest.js
 * ⚠️ Postgres root ইউজারে চলে না — root হলে অন্য ইউজার দিয়ে চালান (যেমন runuser -u nobody -- …)।
 */
const fs = require('fs');
const assert = require('assert');
const EmbeddedPostgres = require('embedded-postgres').default;
const path = require('path');
const svc = require('../src/services/accounting.service.js');

const T = '00000000-0000-0000-0000-0000000000aa';
const T2 = '00000000-0000-0000-0000-0000000000bb';
const U = '00000000-0000-0000-0000-0000000000cc';
let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };
const rejects = async (p, re, name) => {
  try { await p; } catch (e) { assert.ok(re.test(e.message + ' ' + (e.code||'')), `${name}: unexpected error: ${e.message}`); ok(name); return e; }
  assert.fail(`${name}: expected rejection`);
};

(async () => {
  const pg = new EmbeddedPostgres({ databaseDir: path.join(require('os').tmpdir(), 'gl-selftest-pgdata-' + process.pid), user: 'postgres', password: 'pw', port: 54329, persistent: false });
  await pg.initialise(); await pg.start(); await pg.createDatabase('gl');
  const client = pg.getPgClient(); await client.connect();
  await client.query('CREATE DATABASE gl2').catch(()=>{});
  const c = new (require('pg').Client)({ host:'localhost', port:54329, user:'postgres', password:'pw', database:'gl' });
  await c.connect();
  try {
    await c.query(`CREATE TABLE tenants (id UUID PRIMARY KEY); CREATE TABLE users (id UUID PRIMARY KEY, name_bn TEXT, name_en TEXT);
                   INSERT INTO tenants VALUES ('${T}'),('${T2}'); INSERT INTO users VALUES ('${U}','হিসাবরক্ষক',NULL);`);
    const sql = fs.readFileSync(path.join(__dirname, '../../database/history/migration_gl_core.sql'), 'utf8');
    await c.query(sql); ok('migration প্রথমবার চলে');
    await c.query(sql); ok('migration দ্বিতীয়বার চলে (idempotent)');

    // ── CoA ──
    const s1 = await svc.ensureChartOfAccounts(c, T);
    assert.strictEqual(s1.seeded, true); ok('ডিফল্ট CoA বসে');
    const s2 = await svc.ensureChartOfAccounts(c, T);
    assert.strictEqual(s2.seeded, false); ok('দ্বিতীয়বার আবার বসে না');
    const accts = await svc.listAccounts(c, T);
    assert.strictEqual(accts.length, svc.DEFAULT_COA.length);
    const by = Object.fromEntries(accts.map(a => [a.code, a]));
    assert.strictEqual(by['1110'].cash_account, 'cash'); assert.strictEqual(by['1590'].normal_side, 'credit');
    assert.strictEqual(by['1100'].parent_id, by['1000'].id); ok('CoA গাছ, cash_account, contra দিক ঠিক');
    await svc.ensureChartOfAccounts(c, T2);
    assert.strictEqual((await svc.listAccounts(c, T2)).length, accts.length); ok('দ্বিতীয় tenant-এর আলাদা CoA');

    const cash = by['1110'].id, cap = by['3100'].id, sales = by['4100'].id, rent = by['6200'].id, ar = by['1200'].id;

    // ── জার্নাল: যাচাই ──
    const base = { entry_date: '2026-12-08', description: 'টেস্ট' };
    await rejects(svc.createJournal(c, T, { ...base, lines: [{ account_id: cash, debit: 100 }] }, U), /কমপক্ষে ২/, '১ লাইনে ব্যর্থ');
    await rejects(svc.createJournal(c, T, { ...base, lines: [{ account_id: cash, debit: 100 }, { account_id: cap, credit: 90 }] }, U), /সমতুল নয়/, 'অসমতুল ব্যর্থ');
    await rejects(svc.createJournal(c, T, { ...base, lines: [{ account_id: cash, debit: 100, credit: 100 }, { account_id: cap, credit: 0, debit: 0 }] }, U), /ঠিক একটি/, 'দুই পাশে অঙ্ক ব্যর্থ');
    await rejects(svc.createJournal(c, T, { ...base, lines: [{ account_id: by['1100'].id, debit: 100 }, { account_id: cap, credit: 100 }] }, U), /হেডার/, 'হেডারে পোস্ট ব্যর্থ');
    await rejects(svc.createJournal(c, T, { ...base, lines: [{ account_id: cash, debit: 100 }, { account_id: cap, credit: 100 }], voucher_type: 'reversal' }, U), /ভাউচার ধরন/, 'ম্যানুয়ালি reversal ব্যর্থ');
    const t2cash = (await svc.listAccounts(c, T2)).find(a => a.code === '1110').id;
    await rejects(svc.createJournal(c, T, { ...base, lines: [{ account_id: t2cash, debit: 100 }, { account_id: cap, credit: 100 }] }, U), /পাওয়া যায়নি/, 'অন্য tenant-এর অ্যাকাউন্ট ব্যর্থ');

    // ── ড্রাফট → পোস্ট ──
    const d = await svc.createJournal(c, T, { ...base, voucher_type: 'opening', lines: [{ account_id: cash, debit: 50000.5 }, { account_id: cap, credit: 50000.5 }] }, U);
    assert.strictEqual(d.status, 'draft'); assert.strictEqual(d.voucher_no, null); assert.strictEqual(d.total, 50000.5); ok('ড্রাফট তৈরি');
    const d2 = await svc.updateDraftJournal(c, T, d.id, { description: 'সংশোধিত', lines: [{ account_id: cash, debit: 60000 }, { account_id: cap, credit: 60000 }] });
    assert.strictEqual(d2.total, 60000); ok('ড্রাফট সম্পাদনা');
    const p = await svc.postJournal(c, T, d.id, U);
    assert.strictEqual(p.status, 'posted'); assert.strictEqual(p.voucher_no, 'OB-2026-27-000001'); ok('পোস্ট + ভাউচার নম্বর OB-2026-27-000001');
    await rejects(svc.postJournal(c, T, d.id, U), /আগেই পোস্ট/, 'দুইবার পোস্ট ব্যর্থ');
    await rejects(svc.updateDraftJournal(c, T, d.id, { description: 'x' }), /শুধু ড্রাফট/, 'পোস্টেড সম্পাদনা (সার্ভিস) ব্যর্থ');
    await rejects(svc.deleteDraftJournal(c, T, d.id), /পোস্টেড জার্নাল মোছা/, 'পোস্টেড মোছা (সার্ভিস) ব্যর্থ');
    await rejects(svc.createJournal(c, T, { ...base, voucher_type: 'opening', lines: [{ account_id: cash, debit: 1 }, { account_id: cap, credit: 1 }], post: true }, U), /Opening/, 'দ্বিতীয় Opening ব্যর্থ');

    // ── DB trigger সরাসরি (সার্ভিস এড়িয়ে) ──
    await rejects(c.query(`UPDATE gl_journals SET description='hack' WHERE id=$1`, [d.id]), /পোস্টেড জার্নাল বদলানো/, 'DB: পোস্টেড UPDATE আটকায়');
    await rejects(c.query(`DELETE FROM gl_journals WHERE id=$1`, [d.id]), /পোস্টেড জার্নাল মোছা/, 'DB: পোস্টেড DELETE আটকায়');
    await rejects(c.query(`UPDATE gl_journal_lines SET debit=1 WHERE journal_id=$1 AND line_no=1`, [d.id]), /পোস্টেড জার্নালের লাইন/, 'DB: লাইন UPDATE আটকায়');
    await rejects(c.query(`DELETE FROM gl_journal_lines WHERE journal_id=$1`, [d.id]), /পোস্টেড জার্নালের লাইন/, 'DB: লাইন DELETE আটকায়');
    await rejects(c.query(`INSERT INTO gl_journal_lines (tenant_id,journal_id,line_no,account_id,debit) VALUES ($1,$2,9,$3,5)`, [T, d.id, cash]), /পোস্টেড জার্নালের লাইন/, 'DB: পোস্টেডে নতুন লাইন আটকায়');
    await rejects(c.query(`TRUNCATE gl_journals CASCADE`), /TRUNCATE/, 'DB: TRUNCATE আটকায়');
    // অসমতুল ড্রাফট সরাসরি লিখে পোস্ট
    const raw = (await c.query(`INSERT INTO gl_journals (tenant_id, entry_date, period_id, status, voucher_no, posted_at)
        VALUES ($1,'2026-12-08',(SELECT id FROM gl_periods WHERE tenant_id=$1 LIMIT 1),'draft',NULL,NULL) RETURNING id`, [T])).rows[0].id;
    await c.query(`INSERT INTO gl_journal_lines (tenant_id,journal_id,line_no,account_id,debit) VALUES ($1,$2,1,$3,100)`, [T, raw, cash]);
    await c.query(`INSERT INTO gl_journal_lines (tenant_id,journal_id,line_no,account_id,credit) VALUES ($1,$2,2,$3,70)`, [T, raw, cap]);
    await rejects(c.query(`UPDATE gl_journals SET status='posted', voucher_no='X-1' WHERE id=$1`, [raw]), /সমতুল নয়/, 'DB: অসমতুল পোস্ট আটকায়');
    await c.query(`DELETE FROM gl_journals WHERE id=$1`, [raw]); ok('DB: ড্রাফট মুছলে লাইনসহ যায় (cascade)');
    await rejects(c.query(`INSERT INTO gl_journal_lines (tenant_id,journal_id,line_no,account_id,debit,credit) VALUES ($1,(SELECT id FROM gl_journals LIMIT 1),5,$2,0,0)`, [T, cash]), /gl_lines_one_side|পোস্টেড/, 'DB: দুই পাশ শূন্য আটকায়');

    // ── আরও জার্নাল, লেজার ──
    const j2 = await svc.createJournal(c, T, { entry_date: '2026-12-09', description: 'বিক্রয়', post: true,
        lines: [{ account_id: ar, debit: 1500.25 }, { account_id: sales, credit: 1500.25 }] }, U);
    assert.strictEqual(j2.voucher_no, 'JV-2026-27-000001'); ok('JV নম্বর আলাদা কাউন্টারে শুরু');
    const j3 = await svc.createJournal(c, T, { entry_date: '2026-12-10', description: 'ভাড়া', post: true,
        lines: [{ account_id: rent, debit: 20000 }, { account_id: cash, credit: 20000 }] }, U);
    assert.strictEqual(j3.voucher_no, 'JV-2026-27-000002');
    const led = await svc.getLedger(c, T, cash, { from: '2026-12-01', to: '2026-12-31' });
    assert.strictEqual(led.opening_balance, 0); assert.strictEqual(led.rows.length, 2);
    assert.deepStrictEqual(led.rows.map(r => r.balance), [60000, 40000]);
    assert.strictEqual(led.closing_balance, 40000); ok('লেজার: চলমান ব্যালেন্স ৬০০০০ → ৪০০০০');
    const led2 = await svc.getLedger(c, T, cash, { from: '2026-12-10', to: '2026-12-31' });
    assert.strictEqual(led2.opening_balance, 60000); assert.deepStrictEqual(led2.rows.map(r => r.balance), [40000]); ok('লেজার: opening = from-এর আগের ব্যালেন্স');
    const ledGroup = await svc.getLedger(c, T, by['1100'].id, { from: '2026-12-01', to: '2026-12-31' });
    assert.strictEqual(ledGroup.closing_balance, 60000 - 20000 + 1500.25); ok('হেডার অ্যাকাউন্টের লেজার সব বংশধর মিলিয়ে');
    const bal = await svc.getAccountBalances(c, T, '2026-12-31');
    const b = Object.fromEntries(bal.map(a => [a.code, a]));
    assert.strictEqual(b['1110'].balance, 40000); assert.strictEqual(b['3100'].balance, 60000);
    assert.strictEqual(b['4100'].balance, 1500.25); assert.strictEqual(b['1000'].balance, 41500.25);
    const sumDr = bal.filter(a=>!a.is_group).reduce((s,a)=>s+a.debit*100,0), sumCr = bal.filter(a=>!a.is_group).reduce((s,a)=>s+a.credit*100,0);
    assert.strictEqual(Math.round(sumDr), Math.round(sumCr)); ok('ব্যালেন্স: হেডার রোল-আপ ঠিক; মোট Debit = মোট Credit');
    const bal0 = await svc.getAccountBalances(c, T, '2026-12-08');
    assert.strictEqual(Object.fromEntries(bal0.map(a=>[a.code,a]))['1110'].balance, 60000); ok('as_of তারিখ অনুযায়ী ব্যালেন্স');

    // ── রিভার্সাল ──
    const rv = await svc.reverseJournal(c, T, j3.id, { entryDate: '2026-12-11', reason: 'ভুল অ্যাকাউন্ট' }, U);
    assert.strictEqual(rv.voucher_type, 'reversal'); assert.strictEqual(rv.voucher_no, 'RV-2026-27-000001');
    assert.strictEqual(rv.lines.find(l => l.account_id === rent).credit, 20000); ok('রিভার্সাল: দিক অদলবদল, RV নম্বর');
    const orig = await svc.getJournal(c, T, j3.id);
    assert.strictEqual(orig.reversed_by_voucher_no, rv.voucher_no); assert.strictEqual(orig.status, 'posted'); ok('মূল জার্নাল অক্ষত, reversed_by দেখায়');
    await rejects(svc.reverseJournal(c, T, j3.id, {}, U), /আগেই উল্টানো/, 'দ্বিতীয়বার রিভার্স ব্যর্থ');
    await rejects(svc.reverseJournal(c, T, rv.id, {}, U), /আবার উল্টানো/, 'রিভার্সালের রিভার্সাল ব্যর্থ');
    assert.strictEqual((await svc.getAccountBalances(c, T, '2026-12-31')).find(a=>a.code==='1110').balance, 60000); ok('রিভার্সালের পর নগদ ব্যালেন্স আবার ৬০০০০');

    // ── বন্ধ পিরিয়ড ──
    await c.query(`UPDATE gl_periods SET status='closed' WHERE tenant_id=$1 AND name='2026-12'`, [T]);
    await rejects(svc.createJournal(c, T, { entry_date: '2026-12-15', lines: [{ account_id: cash, debit: 1 }, { account_id: cap, credit: 1 }], post: true }, U), /বন্ধ/, 'বন্ধ পিরিয়ডে পোস্ট ব্যর্থ (সার্ভিস)');
    const dr = await svc.createJournal(c, T, { entry_date: '2027-01-05', lines: [{ account_id: cash, debit: 1 }, { account_id: cap, credit: 1 }] }, U);
    await c.query(`UPDATE gl_periods SET status='locked' WHERE tenant_id=$1 AND name='2027-01'`, [T]);
    await c.query('BEGIN'); await rejects(c.query(`UPDATE gl_journals SET status='posted', voucher_no='Z-1', posted_at=NOW() WHERE id=$1`, [dr.id]), /পিরিয়ড বন্ধ/, 'DB: লকড পিরিয়ডে পোস্ট আটকায়'); await c.query('ROLLBACK');
    const fy = await svc.generateFiscalYearPeriods(c, T, 2026);
    assert.strictEqual(fy.length, 12); assert.strictEqual(fy[fy.length-1].name, '2026-07'); assert.strictEqual(fy[0].name, '2027-06'); ok('আর্থিক বছরের ১২ পিরিয়ড (জুলাই–জুন)');
    assert.strictEqual(svc.fiscalYearOf('2027-06-30'), '2026-27'); assert.strictEqual(svc.fiscalYearOf('2027-07-01'), '2027-28'); ok('fiscalYearOf সীমানা');

    // ── অ্যাকাউন্ট নিয়ম ──
    await rejects(svc.updateAccount(c, T, cash, { is_active: false }), /সিস্টেমের/, 'সিস্টেম অ্যাকাউন্ট নিষ্ক্রিয় ব্যর্থ');
    await rejects(svc.deleteAccount(c, T, cash), /সিস্টেমের/, 'সিস্টেম অ্যাকাউন্ট মোছা ব্যর্থ');
    const na = await svc.createAccount(c, T, { code: '6930', name_bn: 'ট্রেড প্রমোশন', type: 'expense', parent_id: by['6000'].id }, U);
    assert.strictEqual(na.normal_side, 'debit'); ok('নতুন অ্যাকাউন্ট তৈরি');
    await rejects(svc.createAccount(c, T, { code: '6930', name_bn: 'ডুপ', type: 'expense' }, U), /আগে থেকেই/, 'ডুপ্লিকেট কোড ব্যর্থ');
    await rejects(svc.createAccount(c, T, { code: '6931', name_bn: 'ভুল পিতা', type: 'income', parent_id: by['6000'].id }, U), /ধরন/, 'পিতার ধরন না মিললে ব্যর্থ');
    await rejects(svc.createAccount(c, T, { code: '6932', name_bn: 'পাতা পিতা', type: 'expense', parent_id: by['6200'].id }, U), /হেডার/, 'পাতা অ্যাকাউন্টকে পিতা করা ব্যর্থ');
    await rejects(svc.createAccount(c, T, { code: '1111', name_bn: 'দ্বিতীয় নগদ', type: 'asset', parent_id: by['1100'].id, cash_account: 'cash' }, U), /সক্রিয় GL/, 'একই cash_account দুইবার ব্যর্থ');
    const ren = await svc.updateAccount(c, T, na.id, { name_bn: 'ট্রেড প্রমোশন ব্যয়', is_active: false });
    assert.strictEqual(ren.is_active, false);
    await rejects(svc.createJournal(c, T, { entry_date: '2027-02-01', lines: [{ account_id: na.id, debit: 5 }, { account_id: cap, credit: 5 }] }, U), /নিষ্ক্রিয়/, 'নিষ্ক্রিয় অ্যাকাউন্টে পোস্ট ব্যর্থ');
    await rejects(svc.updateAccount(c, T, by['6000'].id, { parent_id: by['6100'].id }), /সিস্টেমের/, 'সিস্টেম অ্যাকাউন্টের পিতা বদল ব্যর্থ');
    const g1 = await svc.createAccount(c, T, { code: '6940', name_bn: 'গ্রুপ ক', type: 'expense', is_group: true, parent_id: by['6000'].id }, U);
    const g2 = await svc.createAccount(c, T, { code: '6941', name_bn: 'গ্রুপ খ', type: 'expense', is_group: true, parent_id: g1.id }, U);
    await rejects(svc.updateAccount(c, T, g1.id, { parent_id: g2.id }), /চক্র/, 'অ্যাকাউন্ট-গাছে চক্র ব্যর্থ');
    await svc.deleteAccount(c, T, g2.id); ok('অব্যবহৃত অ্যাকাউন্ট মোছা যায়');
    // লেনদেন-ওয়ালা অ্যাকাউন্টের ধরন বদল (নন-সিস্টেম) — DB trigger
    const used = await svc.createAccount(c, T, { code: '6950', name_bn: 'ব্যবহৃত', type: 'expense', parent_id: by['6000'].id }, U);
    await svc.createJournal(c, T, { entry_date: '2026-11-10', post: true, lines: [{ account_id: used.id, debit: 10 }, { account_id: cap, credit: 10 }] }, U);
    await rejects(svc.updateAccount(c, T, used.id, { type: 'income' }), /লেনদেন আছে/, 'DB: লেনদেনওয়ালা অ্যাকাউন্টের ধরন বদল আটকায়');
    await rejects(c.query('DELETE FROM gl_accounts WHERE id=$1', [used.id]), /foreign key|violates/, 'DB: লেনদেনওয়ালা অ্যাকাউন্ট মোছা আটকায়');

    // ── ড্রাফট মোছা, তালিকা ──
    const dd = await svc.createJournal(c, T, { entry_date: '2026-11-11', lines: [{ account_id: cash, debit: 7 }, { account_id: cap, credit: 7 }] }, U);
    await svc.deleteDraftJournal(c, T, dd.id); assert.strictEqual(await svc.getJournal(c, T, dd.id), null); ok('ড্রাফট মোছা');
    const list = await svc.listJournals(c, T, { status: 'posted', limit: 2, page: 1 });
    assert.strictEqual(list.rows.length, 2); assert.ok(list.pagination.total >= 5);
    const rev = list.rows.concat((await svc.listJournals(c, T, { status: 'posted', limit: 50 })).rows).find(r => r.id === j3.id);
    assert.strictEqual(rev.is_reversed, true); ok('তালিকা: পেজিনেশন + is_reversed');
    const srch = await svc.listJournals(c, T, { q: 'ভাড়া' }); assert.ok(srch.rows.length >= 1); ok('তালিকা: খোঁজ');

    // ── tenant আলাদা ──
    assert.strictEqual(await svc.getJournal(c, T2, j2.id), null); ok('অন্য tenant জার্নাল দেখতে পায় না');
    // ── অটো-পোস্টিং ডুপ্লিকেট উৎস ──
    const auto = { entry_date: '2026-11-12', voucher_type: 'auto', source_table: 'sales_transactions', source_id: 'S1', post: true,
                   lines: [{ account_id: ar, debit: 9 }, { account_id: sales, credit: 9 }] };
    await svc.createJournal(c, T, auto, U, { allowedTypes: ['auto'] });
    await rejects(svc.createJournal(c, T, auto, U, { allowedTypes: ['auto'] }), /উৎসের জার্নাল আগেই/, 'একই উৎস দুইবার ব্যর্থ (idempotent)');

    console.log(`\nসব ${passed}টি পরীক্ষা পাস`);
  } finally { await c.end(); await client.end(); await pg.stop(); }
})().catch(e => { console.error('\n✗ FAIL:', e.message); console.error(e.stack.split('\n').slice(0,4).join('\n')); process.exit(1); });
