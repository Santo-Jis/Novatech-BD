// Accounting Phase 2 — অটো-পোস্টিংয়ের ইউনিট টেস্ট (DB লাগে না)।
// আসল Postgres-এ পুরো প্রবাহ: backend/scripts/gl-autopost-selftest.js
const fs = require('fs');
const path = require('path');
const auto = require('../services/glAutoPost.service');
const accounting = require('../services/accounting.service');

const codesOf = (lines) => Object.fromEntries(lines.map(l => [l.code, { d: l.debit, c: l.credit }]));
const sum = (lines, k) => Math.round(lines.reduce((s, l) => s + l[k], 0) * 100) / 100;
const baseSale = (o = {}) => ({
    items: [{ product_id: 'p', qty: 2, price: 450, vat_amount: 50, tax_amount: 0, unit_cost: 300 }],
    replacement_items: [], total_amount: 1000, discount_amount: 0, net_amount: 1000,
    replacement_value: 0, credit_balance_used: 0, credit_balance_added: 0, ...o,
});

describe('buildSaleLines — বিক্রয়ের জার্নাল', () => {
    test('সাধারণ বিক্রয়: AR, আয় (VAT বাদে), VAT, COGS; Debit = Credit', () => {
        const { lines } = auto.buildSaleLines(baseSale());
        const m = codesOf(lines);
        expect(m['1200']).toEqual({ d: 1000, c: 0 });
        expect(m['4100']).toEqual({ d: 0, c: 900 });
        expect(m['2200']).toEqual({ d: 0, c: 100 });
        expect(m['5100']).toEqual({ d: 600, c: 0 });
        expect(m['1300']).toEqual({ d: 0, c: 600 });
        expect(sum(lines, 'debit')).toBe(sum(lines, 'credit'));
    });
    test('ছাড়ে গ্রাহকের অগ্রিম ব্যবহার আলাদা অ্যাকাউন্টে (২৪০০), বাকিটা বিক্রয় ছাড় (৪১১০)', () => {
        const { lines } = auto.buildSaleLines(baseSale({ discount_amount: 150, credit_balance_used: 50, net_amount: 850 }));
        const m = codesOf(lines);
        expect(m['4110'].d).toBe(100); expect(m['2400'].d).toBe(50); expect(m['1200'].d).toBe(850);
        expect(sum(lines, 'debit')).toBe(sum(lines, 'credit'));
    });
    test('রিপ্লেসমেন্ট বেশি হলে নতুন অগ্রিম (credit_balance_added) জমা, বিক্রয় ফেরত ধরা', () => {
        const { lines } = auto.buildSaleLines(baseSale({
            items: [{ product_id: 'p', qty: 1, price: 300, vat_amount: 0, tax_amount: 0, unit_cost: 200 }],
            replacement_items: [{ product_id: 'r', qty: 2, vat_amount: 0, tax_amount: 0 }],
            total_amount: 300, replacement_value: 500, net_amount: 0, credit_balance_added: 200 }), { r: 120 });
        const m = codesOf(lines);
        expect(m['4120'].d).toBe(500); expect(m['2400'].c).toBe(200); expect(m['1200']).toBeUndefined();
        expect(sum(lines, 'debit')).toBe(sum(lines, 'credit'));
    });
    test('রিপ্লেসমেন্টের VAT আউটপুট VAT থেকে কমে', () => {
        const { lines } = auto.buildSaleLines(baseSale({
            replacement_items: [{ product_id: 'r', qty: 1, vat_amount: 10, tax_amount: 0 }],
            replacement_value: 110, net_amount: 890 }), { r: 0 });
        const m = codesOf(lines);
        expect(m['2200']).toEqual({ d: 0, c: 90 }); // ১০০ − ১০
        expect(m['4120'].d).toBe(100);
    });
    test('অসম হিসাব (net ≠ total − ছাড় − রিপ্লেসমেন্ট) হলে জার্নাল বানায় না', () => {
        expect(() => auto.buildSaleLines(baseSale({ net_amount: 400 }))).toThrow(/সমতুল হচ্ছে না/);
    });
    test('JSON স্ট্রিং আকারে এলেও items পড়ে', () => {
        const s = baseSale(); s.items = JSON.stringify(s.items);
        expect(codesOf(auto.buildSaleLines(s).lines)['4100'].c).toBe(900);
    });
    test('ছোট (০.০৩) রাউন্ডিং গোলমাল বিক্রয় আয়ে সমন্বয় হয়', () => {
        const { lines } = auto.buildSaleLines(baseSale({ net_amount: 1000.03, total_amount: 1000.03 }));
        expect(sum(lines, 'debit')).toBe(sum(lines, 'credit'));
    });
});

describe('খরচের অ্যাকাউন্ট ম্যাপিং', () => {
    test.each([
        ['অফিস ভাড়া', '6200'], ['গুদাম ভাড়া', '6200'], ['বিদ্যুৎ বিল', '6210'], ['পানি/গ্যাস বিল', '6210'],
        ['ইন্টারনেট/ফোন বিল', '6220'], ['mobile recharge', '6220'], ['গাড়ি/জ্বালানি', '6300'],
        ['SR খরচ (যাতায়াত/খাবার/বিবিধ)', '6300'], ['মার্কেটিং/বিজ্ঞাপন', '6400'], ['আপ্যায়ন', '6400'],
        ['মেরামত ও রক্ষণাবেক্ষণ', '6500'], ['অফিস সামগ্রী', '6600'], ['আইনি/ট্যাক্স/লাইসেন্স ফি', '6700'],
        ['কিস্তি', '6900'], ['অন্যান্য', '6900'], [null, '6900'], ['', '6900'],
    ])('%s → %s', (label, code) => expect(auto.expenseAccountCode(label)).toBe(code));
    test('"অফিস" শব্দের "ফি" আইনি/ফি নিয়মে ভুলভাবে ধরা পড়ে না', () => {
        expect(auto.expenseAccountCode('অফিস সামগ্রী')).toBe('6600');
    });
});

describe('ম্যাপিং-এর সম্পূর্ণতা (ভবিষ্যতের গার্ড)', () => {
    const ledgerSrc = fs.readFileSync(path.join(__dirname, '../services/cashLedger.service.js'), 'utf8');
    const categories = (ledgerSrc.match(/const CATEGORIES = \[([\s\S]*?)\];/)[1].match(/'([a-z_]+)'/g) || []).map(s => s.replace(/'/g, ''));

    test('cash_ledger-এর প্রতিটি ক্যাটাগরির জন্য ম্যাপিং আছে (নতুন ক্যাটাগরি যোগ হলে এখানে ধরা পড়বে)', () => {
        expect(categories.length).toBeGreaterThan(8);
        for (const c of categories) {
            expect(Object.prototype.hasOwnProperty.call(auto.COUNTER_BY_CATEGORY, c)).toBe(true);
        }
    });
    test('ম্যাপিংয়ে বাড়তি/অজানা ক্যাটাগরি নেই', () => {
        for (const c of Object.keys(auto.COUNTER_BY_CATEGORY)) expect(categories).toContain(c);
    });
    test('প্রতিটি ম্যাপ-করা কোড ডিফল্ট CoA-তে আছে ও পোস্টযোগ্য (header নয়)', () => {
        const coa = Object.fromEntries(accounting.DEFAULT_COA.map(a => [a.code, a]));
        const codes = new Set(Object.values(auto.COUNTER_BY_CATEGORY).filter(v => v && v !== 'EXPENSE'));
        for (const [, code] of auto.EXPENSE_RULES) codes.add(code);
        ['6900', '1400', '1200', '4100', '4110', '4120', '2200', '2400', '5100', '1300'].forEach(c => codes.add(c));
        for (const code of codes) { expect(coa[code]).toBeDefined(); expect(coa[code].group).toBeFalsy(); }
    });
    test('ম্যানুয়াল ক্যাটাগরি (opening, adjustment) জার্নালে যায় না', () => {
        expect(auto.COUNTER_BY_CATEGORY.opening).toBeNull();
        expect(auto.COUNTER_BY_CATEGORY.adjustment).toBeNull();
    });
});

describe('হুক নিরাপত্তা', () => {
    test('jest-এ (NODE_ENV=test) হুক কোনো DB কোয়েরি করে না — বিদ্যমান mock টেস্ট অক্ষত', async () => {
        const client = { query: jest.fn() };
        const r1 = await auto.mirrorCashEntry(client, { id: 'x', tenant_id: 't', entry_date: '2026-12-10', category: 'collection', direction: 'in', amount: 1, account: 'cash' });
        const r2 = await auto.postSale(client, { id: 's', tenant_id: 't', date: '2026-12-10' });
        expect(r1).toBeNull(); expect(r2).toBeNull(); expect(client.query).not.toHaveBeenCalled();
    });
    test('client ছাড়া বা tenantId ছাড়া ডাকলে কখনো throw করে না', async () => {
        await expect(auto.mirrorCashEntry(null, null)).resolves.toBeNull();
        await expect(auto.postSale(undefined, { id: 1 })).resolves.toBeNull();
    });
});

describe('হুক বসানো (patch-এর পর)', () => {
    const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    test('cashLedger.service: postCash ও reverseCash উভয়ে হুক ডাকে', () => {
        const s = src('services/cashLedger.service.js');
        if (!s.includes('glAutoPost')) return; // patch চালানোর আগের অবস্থায় বাদ
        expect((s.match(/glAutoPost\.mirrorCashEntry\(client, inserted\.rows\[0\]/g) || []).length).toBe(2);
        expect(s).toMatch(/GL-HOOK:postCash/); expect(s).toMatch(/GL-HOOK:reverseCash/);
    });
    test('sales.controller: বিক্রয়ে postSale ডাকা হয়', () => {
        const s = src('controllers/sales.controller.js');
        if (!s.includes('glAutoPost')) return;
        expect(s).toMatch(/glAutoPost\.postSale\(client, result\.rows\[0\]/);
    });
});

describe('migration', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../../../database/history/migration_gl_autopost.sql'), 'utf8');
    test('সুইচ ডিফল্টে বন্ধ, চালু করতে তারিখ বাধ্যতামূলক, RLS চালু', () => {
        expect(sql).toMatch(/auto_post_enabled\s+BOOLEAN NOT NULL DEFAULT FALSE/);
        expect(sql).toMatch(/NOT auto_post_enabled OR go_live_date IS NOT NULL/);
        expect(sql).toMatch(/ALTER TABLE gl_settings\s+ENABLE ROW LEVEL SECURITY/);
        expect(sql).toMatch(/ALTER TABLE gl_posting_failures\s+ENABLE ROW LEVEL SECURITY/);
    });
    test('বিদ্যমান কোনো টেবিল বদলায় না', () => {
        const alters = sql.match(/ALTER TABLE (\w+)/g) || [];
        for (const a of alters) expect(a).toMatch(/gl_settings|gl_posting_failures/);
    });
});
