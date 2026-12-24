/**
 * accounting.service.test.js — Layer 1 (DB ছাড়া)
 * Accounting Phase 1: খাঁটি ফাংশন, ডিফল্ট Chart of Accounts-এর অখণ্ডতা, মাইগ্রেশন ফাইলের গার্ড,
 * আর পোস্টিংয়ের নিয়ম (mock client দিয়ে)।
 *
 * DB trigger ও পুরো ফ্লো আসল PostgreSQL-এ যাচাই করতে: backend/scripts/gl-postgres-selftest.js
 */
const fs   = require('fs');
const path = require('path');
const svc  = require('../services/accounting.service');

const rows = (...r) => ({ rows: r });
const T = 'tenant-1';

describe('fiscalYearOf — জুলাই–জুন আর্থিক বছর', () => {
    test.each([
        ['2026-12-08', '2026-27'],
        ['2027-03-01', '2026-27'],
        ['2027-06-30', '2026-27'],
        ['2027-07-01', '2027-28'],
        ['2026-07-01', '2026-27'],
        ['2026-06-30', '2025-26'],
        ['2099-07-01', '2099-00'],
    ])('%s → %s', (d, fy) => expect(svc.fiscalYearOf(d)).toBe(fy));
});

describe('monthBounds', () => {
    test('সাধারণ মাস ও ফেব্রুয়ারি (লিপ ও নন-লিপ)', () => {
        expect(svc.monthBounds('2026-12-08')).toEqual({ start: '2026-12-01', end: '2026-12-31', name: '2026-12' });
        expect(svc.monthBounds('2027-02-10').end).toBe('2027-02-28');
        expect(svc.monthBounds('2028-02-10').end).toBe('2028-02-29');
        expect(svc.monthBounds('2026-04-30').end).toBe('2026-04-30');
    });
});

describe('normalizeLines — লাইন যাচাই', () => {
    test('একই অ্যাকাউন্ট Debit ও Credit দুই পাশে — ম্যানুয়ালে ব্লক, অটো/রিভার্সালে অনুমোদিত', () => {
        const two = [{ account_id: A, debit: 5 }, { account_id: A, credit: 5 }];
        expect(() => svc.normalizeLines(two)).toThrow(/দুই পাশে/);
        expect(svc.normalizeLines(two, { allowSameAccountBothSides: true }).total).toBe(5);
    });
    const A = 'acc-a'; const B = 'acc-b';
    test('সমতুল জার্নাল ঠিক ফেরত দেয়, মোট দশমিকসহ', () => {
        const r = svc.normalizeLines([{ account_id: A, debit: 100.1 }, { account_id: B, credit: '100.10' }]);
        expect(r.total).toBe(100.1);
        expect(r.lines.map(l => l.line_no)).toEqual([1, 2]);
    });
    test('০.১ + ০.২ = ০.৩ ভাসমান-বিন্দু ভুল ছাড়াই মেলে', () => {
        expect(() => svc.normalizeLines([
            { account_id: A, debit: 0.1 }, { account_id: A, debit: 0.2 }, { account_id: B, credit: 0.3 },
        ])).not.toThrow();
    });
    test('১ লাইন → TOO_FEW_LINES', () => {
        expect(() => svc.normalizeLines([{ account_id: A, debit: 5 }])).toThrow(/কমপক্ষে ২/);
        expect(() => svc.normalizeLines(null)).toThrow(/কমপক্ষে ২/);
    });
    test('অসমতুল → UNBALANCED', () => {
        try { svc.normalizeLines([{ account_id: A, debit: 100 }, { account_id: B, credit: 99.99 }]); throw new Error('no'); }
        catch (e) { expect(e.code).toBe('UNBALANCED'); expect(e.status).toBe(400); }
    });
    test('দুই পাশেই অঙ্ক বা দুই পাশই শূন্য → BAD_LINE_SIDE', () => {
        expect(() => svc.normalizeLines([{ account_id: A, debit: 5, credit: 5 }, { account_id: B, credit: 0 }])).toThrow(/ঠিক একটিতে/);
        expect(() => svc.normalizeLines([{ account_id: A }, { account_id: B, credit: 5 }])).toThrow(/ঠিক একটিতে/);
    });
    test('ঋণাত্মক অঙ্ক ও অ্যাকাউন্ট ছাড়া লাইন বাতিল', () => {
        expect(() => svc.normalizeLines([{ account_id: A, debit: -5 }, { account_id: B, credit: -5 }])).toThrow(/ঋণাত্মক/);
        expect(() => svc.normalizeLines([{ debit: 5 }, { account_id: B, credit: 5 }])).toThrow(/অ্যাকাউন্ট বেছে/);
    });
    test('২০০-র বেশি লাইন বাতিল', () => {
        const many = Array.from({ length: 201 }, (_, i) => ({ account_id: A, [i % 2 ? 'credit' : 'debit']: 1 }));
        expect(() => svc.normalizeLines(many)).toThrow(/সর্বোচ্চ 200/);
    });
});

describe('DEFAULT_COA — ডিফল্ট Chart of Accounts-এর অখণ্ডতা', () => {
    const byCode = new Map(svc.DEFAULT_COA.map(a => [a.code, a]));
    test('কোড অনন্য', () => expect(byCode.size).toBe(svc.DEFAULT_COA.length));
    test('প্রতিটির ধরন বৈধ, পিতা আগে সংজ্ঞায়িত, হেডার, এবং একই ধরনের', () => {
        const seen = new Set();
        for (const a of svc.DEFAULT_COA) {
            expect(svc.ACCOUNT_TYPES).toContain(a.type);
            if (a.parent) {
                expect(seen.has(a.parent)).toBe(true);          // seed ক্রমে পিতা আগে
                const p = byCode.get(a.parent);
                expect(p.group).toBe(true);
                expect(p.type).toBe(a.type);
            }
            seen.add(a.code);
        }
    });
    test('হেডারে cash সংযোগ নেই; cash_account নাম বৈধ ও অনন্য; শুধু সম্পদে', () => {
        const names = [];
        for (const a of svc.DEFAULT_COA.filter(x => x.cash)) {
            expect(svc.CASH_ACCOUNTS).toContain(a.cash);
            expect(a.group).toBeFalsy();
            expect(a.type).toBe('asset');
            names.push(a.cash);
        }
        expect(new Set(names).size).toBe(names.length);
        expect(names.sort()).toEqual(['bank', 'bkash', 'cash', 'nagad', 'rocket', 'sr_holding']);
    });
    test('cash_ledger-এর সব অ্যাকাউন্টের জন্য GL অ্যাকাউন্ট আছে', () => {
        const ledgerSrc = fs.readFileSync(path.join(__dirname, '../services/cashLedger.service.js'), 'utf8');
        const m = ledgerSrc.match(/const ACCOUNTS = \[([^\]]+)\]/);
        const ledgerAccounts = m[1].split(',').map(s => s.trim().replace(/'/g, ''));
        expect(svc.CASH_ACCOUNTS.sort()).toEqual(ledgerAccounts.sort());
    });
    test('Contra অ্যাকাউন্টে স্পষ্ট দিক আছে (জমাকৃত অবচয়, ছাড়, ফেরত, উত্তোলন)', () => {
        for (const code of ['1590', '3300', '4110', '4120']) expect(byCode.get(code).side).toBeDefined();
        expect(byCode.get('1590').side).toBe('credit');
        expect(byCode.get('4110').side).toBe('debit');
    });
    test('পরবর্তী ফেজের পোস্টিংয়ের জন্য দরকারি অ্যাকাউন্টগুলো আছে', () => {
        for (const code of ['1110', '1200', '1300', '2100', '2200', '4100', '5100', '6100', '6910', '6920', '3200'])
            expect(byCode.has(code)).toBe(true);
    });
});

describe('ensureChartOfAccounts', () => {
    test('আগে থেকে থাকলে কিছু লেখে না', async () => {
        const client = { query: jest.fn().mockResolvedValueOnce(rows({ '?column?': 1 })) };
        expect(await svc.ensureChartOfAccounts(client, T)).toEqual({ seeded: false });
        expect(client.query).toHaveBeenCalledTimes(1);
    });
    test('না থাকলে প্রতিটি অ্যাকাউন্ট বসায়, পিতার id সন্তানকে দেয়', async () => {
        let n = 0;
        const client = { query: jest.fn(async (sql) => {
            if (/SELECT 1 FROM gl_accounts/.test(sql)) return rows();
            return rows({ id: `id-${++n}` });
        }) };
        const r = await svc.ensureChartOfAccounts(client, T);
        expect(r).toEqual({ seeded: true, count: svc.DEFAULT_COA.length });
        const inserts = client.query.mock.calls.filter(c => /INSERT INTO gl_accounts/.test(c[0]));
        expect(inserts).toHaveLength(svc.DEFAULT_COA.length);
        expect(inserts[0][1][6]).toBeNull();                 // '1000'-এর পিতা নেই
        expect(inserts[1][1][6]).toBe('id-1');               // '1100'-এর পিতা '1000'
    });
});

describe('postJournal — নিয়ম', () => {
    test('বন্ধ পিরিয়ডে পোস্ট হয় না, ভাউচার নম্বরও বাড়ে না', async () => {
        const client = { query: jest.fn()
            .mockResolvedValueOnce(rows({ id: 'J', status: 'draft', voucher_type: 'journal', entry_date: '2026-12-08', period_id: 'P' })) // lock
            .mockResolvedValueOnce(rows())                                                                                                 // ensurePeriod insert
            .mockResolvedValueOnce(rows({ id: 'P', name: '2026-12', fiscal_year: '2026-27', status: 'closed' })) };                          // select period
        await expect(svc.postJournal(client, T, 'J', 'u1')).rejects.toMatchObject({ code: 'PERIOD_CLOSED', status: 409 });
        expect(client.query.mock.calls.some(c => /gl_voucher_counters/.test(c[0]))).toBe(false);
    });
    test('আগেই পোস্টেড হলে ALREADY_POSTED', async () => {
        const client = { query: jest.fn().mockResolvedValueOnce(rows({ id: 'J', status: 'posted' })) };
        await expect(svc.postJournal(client, T, 'J', 'u1')).rejects.toMatchObject({ code: 'ALREADY_POSTED' });
    });
    test('জার্নাল না পেলে ৪০৪', async () => {
        const client = { query: jest.fn().mockResolvedValueOnce(rows()) };
        await expect(svc.postJournal(client, T, 'nope', 'u1')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    });
});

describe('createJournal — ইনপুট যাচাই (DB-তে যাওয়ার আগেই)', () => {
    const lines = [{ account_id: 'a', debit: 1 }, { account_id: 'b', credit: 1 }];
    test('ভুল তারিখ', async () => {
        const client = { query: jest.fn() };
        await expect(svc.createJournal(client, T, { entry_date: '2026-13-40', lines }, 'u')).rejects.toMatchObject({ code: 'BAD_DATE' });
        expect(client.query).not.toHaveBeenCalled();
    });
    test('ম্যানুয়ালি reversal/auto ভাউচার তৈরি নিষিদ্ধ', async () => {
        const client = { query: jest.fn() };
        for (const voucher_type of ['reversal', 'auto'])
            await expect(svc.createJournal(client, T, { entry_date: '2026-12-08', voucher_type, lines }, 'u')).rejects.toMatchObject({ code: 'BAD_VOUCHER_TYPE' });
        expect(client.query).not.toHaveBeenCalled();
    });
    test('অসমতুল লাইনে DB query-ই হয় না', async () => {
        const client = { query: jest.fn() };
        await expect(svc.createJournal(client, T, { entry_date: '2026-12-08',
            lines: [{ account_id: 'a', debit: 5 }, { account_id: 'b', credit: 4 }] }, 'u')).rejects.toMatchObject({ code: 'UNBALANCED' });
        expect(client.query).not.toHaveBeenCalled();
    });
});

describe('getLedger / getAccountBalances — তারিখ যাচাই', () => {
    test('শুরু > শেষ হলে ব্যর্থ', async () => {
        const client = { query: jest.fn().mockResolvedValueOnce(rows({ id: 'a', normal_side: 'debit' })) };
        await expect(svc.getLedger(client, T, 'a', { from: '2026-12-31', to: '2026-12-01' })).rejects.toMatchObject({ code: 'BAD_DATE' });
    });
    test('ভুল as_of', async () => {
        await expect(svc.getAccountBalances({ query: jest.fn() }, T, '2026/12/01')).rejects.toMatchObject({ code: 'BAD_DATE' });
    });
});

describe('migration_gl_core.sql — গার্ড মজুত আছে (বিষয়বস্তু-পরীক্ষা)', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../../../database/history/migration_gl_core.sql'), 'utf8');
    test.each([
        'CREATE TABLE IF NOT EXISTS gl_accounts', 'CREATE TABLE IF NOT EXISTS gl_journals',
        'CREATE TABLE IF NOT EXISTS gl_journal_lines', 'CREATE TABLE IF NOT EXISTS gl_periods',
        'CREATE TABLE IF NOT EXISTS gl_voucher_counters',
        'CHECK ((debit > 0) <> (credit > 0))',
        'trg_gl_journals_guard', 'trg_gl_lines_guard', 'trg_gl_accounts_guard',
        'trg_gl_journals_no_truncate', 'trg_gl_lines_no_truncate',
        'uq_gl_journals_source_revision', 'uq_gl_journals_reverses', 'uq_gl_journals_opening',
    ])('%s', (needle) => expect(sql).toContain(needle));
    test('সব gl_* টেবিলে RLS চালু (scripts/check-rls.js-এর নিয়ম)', () => {
        const created = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (gl_\w+)/g)].map(m => m[1]);
        expect(created.length).toBe(5);
        for (const t of created) expect(sql).toMatch(new RegExp(`ALTER TABLE ${t}\\s+ENABLE ROW LEVEL SECURITY`));
    });
});

describe('accounting.routes — শুধু admin/accountant', () => {
    test('প্রতিটি রুটে auth + allowRoles("admin","accountant")', () => {
        const src = fs.readFileSync(path.join(__dirname, '../routes/accounting.routes.js'), 'utf8');
        expect(src).toMatch(/const fin = \[auth, allowRoles\('admin', 'accountant'\)\]/);
        const routeLines = src.split('\n').filter(l => /^router\.(get|post|put|delete)\(/.test(l));
        expect(routeLines.length).toBe(43);
        // একমাত্র ব্যতিক্রম: অটো-পোস্টিং সুইচ বদলানো — শুধু admin (accountant নয়)
        const adminOnly = routeLines.filter(l => !l.includes('...fin'));
        expect(adminOnly).toHaveLength(1);
        expect(adminOnly[0]).toMatch(/put\('\/autopost\/settings',\s+auth, allowRoles\('admin'\)/);
    });
    test('/accounts/balances, /accounts/:id-এর আগে', () => {
        const src = fs.readFileSync(path.join(__dirname, '../routes/accounting.routes.js'), 'utf8');
        expect(src.indexOf("'/accounts/balances'")).toBeLessThan(src.indexOf("'/accounts/:id'"));
    });
});
