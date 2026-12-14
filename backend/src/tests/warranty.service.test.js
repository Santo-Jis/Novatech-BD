/**
 * warranty.service.test.js — গ্যারান্টি-নীতি
 * ─────────────────────────────────────────────────────────────
 * মূল বাস্তবতা: মেয়াদ গোনা হয় দোকানদারের বিক্রির তারিখ থেকে (সিস্টেমে নেই, বেশিরভাগ মুখের কথা)।
 * তাই তারিখ "প্রমাণ" হয় না; সিস্টেম যা জানে (নন-গ্যারান্টি, কেনা-পরিমাণ, আমাদের বিক্রির তারিখ)
 * তা কঠোরভাবে যাচাই হয়, আর মুখের কথা "review" চিহ্ন পায়।
 * ─────────────────────────────────────────────────────────────
 */
const {
    addMonths, isYmd, appliesTo, evaluateItem, evaluateRequest, loadFacts,
} = require('../services/warranty.service');

const P = '11111111-1111-4111-8111-111111111111';
const Q = '22222222-2222-4222-8222-222222222222';
const SHELF = 6;

// ডিফল্ট: আমরা ২০২৬-০১-০১ বিক্রি করেছি, ৬ মাস গ্যারান্টি, ১০ পিস কেনা, ০ রিপ্লেস
const item = (o = {}) => evaluateItem({
    productId: P, productName: 'X 200', warrantyMonths: 6, qty: 1,
    boughtQty: 10, claimedQty: 0, ourSaleDate: '2026-01-01',
    proofType: 'verbal', shopSaleDate: null, today: '2026-09-01', shelfMonths: SHELF,
    ...o,
});

describe('তারিখ-হেল্পার', () => {
    test('addMonths: সাধারণ ও বছর পেরোনো', () => {
        expect(addMonths('2026-01-01', 6)).toBe('2026-07-01');
        expect(addMonths('2026-09-15', 6)).toBe('2027-03-15');
        expect(addMonths('2026-06-01', 12)).toBe('2027-06-01');
        expect(addMonths('2026-12-31', 1)).toBe('2027-01-31');
    });
    test('addMonths: মাসের শেষ দিনে ছাঁটা (৩১ জানুয়ারি + ১ মাস)', () => {
        expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
        expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');   // লিপ ইয়ার
        expect(addMonths('2026-08-31', 6)).toBe('2027-02-28');
    });
    test('isYmd: অবৈধ তারিখ বাদ', () => {
        expect(isYmd('2026-06-01')).toBe(true);
        expect(isYmd('2026-02-30')).toBe(false);
        expect(isYmd('01-06-2026')).toBe(false);
        expect(isYmd(null)).toBe(false);
        expect(isYmd(undefined)).toBe(false);
    });
});

describe('appliesTo — কখন নিয়ম খাটে', () => {
    test('শুধু replacement + damaged/other', () => {
        expect(appliesTo('replacement', 'damaged')).toBe(true);
        expect(appliesTo('replacement', 'other')).toBe(true);
    });
    test('ভুল মাল/মেয়াদোত্তীর্ণ/কাস্টমারের অপছন্দ আর type=return-এ খাটে না', () => {
        for (const r of ['wrong_item', 'expired', 'customer_reject']) expect(appliesTo('replacement', r)).toBe(false);
        expect(appliesTo('return', 'damaged')).toBe(false);
    });
});

describe('🔹 আপনার উদাহরণ: আমরা ০১-০১ বিক্রি, দোকান ০১-০৬ বিক্রি, ফেরত ০১-০৯, মেয়াদ ৬ মাস', () => {
    test('কার্ডে তারিখ ০১-০৬ → মেয়াদ ০১-১২ পর্যন্ত → ০১-০৯ এ রিপ্লেস বৈধ', () => {
        const r = item({ proofType: 'card', shopSaleDate: '2026-06-01', today: '2026-09-01' });
        expect(r.status).toBe('ok');
        expect(r.deadline).toBe('2026-12-01');
    });
    test('আমাদের বিক্রি থেকে গুনলে ০১-০৭ এ শেষ হতো — সেটা ভুল নিয়ম, এখানে আটকায় না', () => {
        const r = item({ proofType: 'card', shopSaleDate: '2026-06-01', today: '2026-09-01' });
        expect(r.status).not.toBe('blocked');
    });
    test('মুখের কথা: আটকায় না, তবে "মৌখিক" চিহ্ন → ম্যানেজার দেখবেন (স্বয়ংক্রিয় অনুমোদন নেই)', () => {
        const r = item({ proofType: 'verbal', today: '2026-09-01' });
        expect(r.status).toBe('review');
        expect(r.flags).toContain('verbal');
        expect(r.window_end).toBe('2027-01-01');          // ০১-০১ + (৬+৬) মাস
    });
});

describe('নন-গ্যারান্টি (warranty_months = 0)', () => {
    test('রিপ্লেস চলে না, ব্যতিক্রমও চাওয়া যায় না', () => {
        const r = item({ warrantyMonths: 0 });
        expect(r.status).toBe('blocked');
        expect(r.code).toBe('non_guarantee');
        expect(r.exception_allowed).toBe(false);
    });
    test('কার্ডে তারিখ থাকলেও নন-গ্যারান্টি আটকায়', () => {
        const r = item({ warrantyMonths: 0, proofType: 'card', shopSaleDate: '2026-08-01' });
        expect(r.code).toBe('non_guarantee');
    });
});

describe('কেনা-পরিমাণের সীমা (মুখের কথার সবচেয়ে শক্ত বাঁধ)', () => {
    test('কেনা ৩, আগে রিপ্লেস ০, চায় ৩ → বৈধ', () => {
        expect(item({ boughtQty: 3, qty: 3 }).status).not.toBe('blocked');
    });
    test('কেনা ৩, চায় ৪ → আটকায়, ব্যতিক্রম চাওয়া যায়', () => {
        const r = item({ boughtQty: 3, qty: 4 });
        expect(r).toMatchObject({ status: 'blocked', code: 'qty_exceeded', exception_allowed: true, remaining_qty: 3 });
    });
    test('কেনা ৩, আগে রিপ্লেস ২, চায় ২ → আটকায় (বাকি ১)', () => {
        const r = item({ boughtQty: 3, claimedQty: 2, qty: 2 });
        expect(r.code).toBe('qty_exceeded');
        expect(r.remaining_qty).toBe(1);
        expect(r.message).toContain('মাত্র 1 পিস');
    });
    test('কখনো কেনেনি (০) → "কেনেনি" বার্তা', () => {
        const r = item({ boughtQty: 0, qty: 1 });
        expect(r.code).toBe('not_purchased');
        expect(r.exception_allowed).toBe(true);
    });
    test('সব রিপ্লেস হয়ে গেলে আর নয়', () => {
        expect(item({ boughtQty: 2, claimedQty: 2, qty: 1 }).code).toBe('qty_exceeded');
    });
});

describe('কার্ডে তারিখ: মেয়াদ ও যুক্তিসঙ্গততা', () => {
    const card = (shop, today = '2026-09-01', extra = {}) =>
        item({ proofType: 'card', shopSaleDate: shop, today, ...extra });

    test('মেয়াদের শেষ দিনেও বৈধ (সীমা অন্তর্ভুক্ত)', () => {
        expect(card('2026-06-01', '2026-12-01').status).toBe('ok');
    });
    test('মেয়াদের পরের দিন আটকায়, ব্যতিক্রম চাওয়া যায়', () => {
        const r = card('2026-06-01', '2026-12-02');
        expect(r).toMatchObject({ status: 'blocked', code: 'expired', exception_allowed: true, deadline: '2026-12-01' });
    });
    test('তারিখ আজকের পরে → আটকায়, ব্যতিক্রম নয়', () => {
        const r = card('2026-09-02', '2026-09-01');
        expect(r).toMatchObject({ code: 'bad_date', exception_allowed: false });
    });
    test('কার্ডের তারিখ আমাদের বিক্রির আগে → আটকায় (দোকান আমাদের কাছে কেনার আগে বিক্রি করতে পারে না)', () => {
        const r = card('2025-12-31');
        expect(r).toMatchObject({ code: 'bad_date', exception_allowed: false });
    });
    test('আমাদের বিক্রির দিনেই দোকানের বিক্রি → বৈধ', () => {
        // আজ ২০২৬-০২-০১ — মেয়াদ (০১-০৭) এখনো শেষ হয়নি, তাই শুধু "একই দিন" কিনারাটাই পরীক্ষিত হয়
        expect(card('2026-01-01', '2026-02-01').status).toBe('ok');
    });
    test('তারিখ নেই / অবৈধ ফরম্যাট / অসম্ভব তারিখ → bad_date', () => {
        for (const bad of [null, '', 'কাল', '2026-02-30', '01-06-2026']) {
            expect(card(bad).code).toBe('bad_date');
        }
    });
    test('কার্ডে ভিন্ন মেয়াদ: ৩ মাস ও ১২ মাস', () => {
        expect(card('2026-06-01', '2026-09-01', { warrantyMonths: 3 }).status).toBe('ok');           // ঠিক ০১-০৯ শেষ দিন
        expect(card('2026-06-01', '2026-09-02', { warrantyMonths: 3 }).code).toBe('expired');
        expect(card('2026-06-01', '2027-06-01', { warrantyMonths: 12 }).status).toBe('ok');
    });
});

describe('মুখের কথা: সর্বোচ্চ সম্ভাব্য সময়-জানালা (আমাদের বিক্রি + মেয়াদ + শেলফ)', () => {
    const verbal = (today, extra = {}) => item({ proofType: 'verbal', today, ...extra });

    test('জানালার শেষ দিনে → review', () => {
        expect(verbal('2027-01-01').status).toBe('review');           // ০১-০১-২৬ + ১২ মাস
    });
    test('জানালার পরে → আটকায়, ব্যতিক্রম চাওয়া যায়', () => {
        const r = verbal('2027-01-02');
        expect(r).toMatchObject({ status: 'blocked', code: 'beyond_window', exception_allowed: true, window_end: '2027-01-01' });
    });
    test('৩ মাস মেয়াদে জানালা ছোট: ০১-০১ + (৩+৬) = ০১-১০', () => {
        expect(verbal('2026-10-01', { warrantyMonths: 3 }).status).toBe('review');
        expect(verbal('2026-10-02', { warrantyMonths: 3 }).code).toBe('beyond_window');
    });
    test('শেলফ-সময় সেটিংস বদলালে জানালা বদলায়', () => {
        expect(verbal('2027-01-02', { shelfMonths: 12 }).status).toBe('review');
        expect(verbal('2026-07-02', { shelfMonths: 0 }).code).toBe('beyond_window');
    });
});

describe('নীতি সেট না থাকলে (warranty_months = NULL)', () => {
    test('রিপ্লেস চলে, কিন্তু "policy_not_set" চিহ্নে ম্যানেজারকে জানানো', () => {
        const r = item({ warrantyMonths: null });
        expect(r.status).toBe('review');
        expect(r.flags).toContain('policy_not_set');
    });
    test('তবু কেনা-পরিমাণের সীমা খাটে', () => {
        expect(item({ warrantyMonths: null, boughtQty: 1, qty: 2 }).code).toBe('qty_exceeded');
    });
    test('মেয়াদ অজানা তাই সময়-জানালা বা কার্ড-মেয়াদ যাচাই হয় না (ভুলভাবে আটকায় না)', () => {
        expect(item({ warrantyMonths: null, today: '2035-01-01' }).status).toBe('review');
        expect(item({ warrantyMonths: null, proofType: 'card', shopSaleDate: '2020-02-02' }).code).toBe('bad_date'); // আমাদের বিক্রির আগে
        expect(item({ warrantyMonths: null, proofType: 'card', shopSaleDate: '2026-02-02', today: '2035-01-01' }).status).toBe('review');
    });
});

describe('evaluateRequest — পুরো রিকোয়েস্ট', () => {
    const facts = (o = {}) => ({
        byProduct: {
            [P]: { warranty_months: 6, bought_qty: 5, claimed_qty: 0, our_sale_date: '2026-01-01' },
            [Q]: { warranty_months: 0, bought_qty: 5, claimed_qty: 0, our_sale_date: '2026-01-01' },
            ...o,
        },
    });
    const run = (items, f = facts(), extra = {}) =>
        evaluateRequest({ items, facts: f, proofType: 'verbal', today: '2026-09-01', shelfMonths: SHELF, ...extra });

    test('সব ঠিক + মুখের কথা → review (স্বয়ংক্রিয় অনুমোদন কখনো নয়)', () => {
        const r = run([{ product_id: P, product_name: 'X 200', qty: 1 }]);
        expect(r.status).toBe('review');
        expect(r.proof_type).toBe('verbal');
        expect(r.shop_sale_date).toBeNull();
    });
    test('সব ঠিক + কার্ড → ok', () => {
        const r = run([{ product_id: P, product_name: 'X 200', qty: 1 }], facts(), { proofType: 'card', shopSaleDate: '2026-06-01' });
        expect(r.status).toBe('ok');
        expect(r.shop_sale_date).toBe('2026-06-01');
    });
    test('একটা পণ্য নন-গ্যারান্টি হলে পুরো রিকোয়েস্ট blocked, ব্যতিক্রম চাওয়া যায় না', () => {
        const r = run([{ product_id: P, product_name: 'A', qty: 1 }, { product_id: Q, product_name: 'B', qty: 1 }]);
        expect(r.status).toBe('blocked');
        expect(r.blocked).toHaveLength(1);
        expect(r.can_request_exception).toBe(false);
    });
    test('শুধু পরিমাণ-সমস্যা হলে ব্যতিক্রম চাওয়া যায়', () => {
        const r = run([{ product_id: P, product_name: 'A', qty: 9 }]);
        expect(r.status).toBe('blocked');
        expect(r.can_request_exception).toBe(true);
    });
    test('proof_type অচেনা/ফাঁকা হলে নিরাপদ ডিফল্ট = verbal (কঠোরতর পথ)', () => {
        for (const pt of [undefined, null, '', 'photo', 'CARD']) {
            expect(run([{ product_id: P, product_name: 'A', qty: 1 }], facts(), { proofType: pt }).proof_type).toBe('verbal');
        }
    });
    test('facts-এ পণ্য না থাকলে (অজানা) কেনা ০ ধরে আটকায়, ক্র্যাশ করে না', () => {
        const r = run([{ product_id: 'zzz', product_name: 'অজানা', qty: 1 }]);
        expect(r.status).toBe('blocked');
    });
});

describe('loadFacts — ডেটা-লোড', () => {
    const mkRun = ({ products = [], sales = [], claims = [], shelf = [] }) => jest.fn(async (sql) => {
        if (sql.includes('FROM products')) return { rows: products };
        if (sql.includes('FROM sales_transactions')) return { rows: sales };
        if (sql.includes('FROM return_requests')) return { rows: claims };
        if (sql.includes('system_settings')) return { rows: shelf };
        return { rows: [] };
    });
    const args = (o = {}) => ({ tenantId: 't1', customerId: 'c1', productIds: [P], ...o });

    test('কেনা-পরিমাণ সব বিক্রি যোগ করে; আমাদের বিক্রির তারিখ = সর্বশেষ', async () => {
        const run = mkRun({
            products: [{ id: P, warranty_months: 6 }],
            sales: [
                { id: 's1', sale_date: '2026-01-01', items: JSON.stringify([{ product_id: P, qty: 3 }]) },
                { id: 's2', sale_date: '2026-03-01', items: [{ product_id: P, qty: 2 }, { product_id: Q, qty: 9 }] },
            ],
        });
        const f = await loadFacts(run, args());
        expect(f.byProduct[P]).toMatchObject({ warranty_months: 6, bought_qty: 5, our_sale_date: '2026-03-01' });
        expect(f.byProduct[Q]).toBeUndefined();                // চাওয়া হয়নি এমন পণ্য ঢোকে না
    });
    test('free-gift লাইনও কেনা ধরা হয় (ভৌত পণ্য, গ্যারান্টি প্রযোজ্য)', async () => {
        const run = mkRun({ products: [{ id: P, warranty_months: 6 }],
            sales: [{ id: 's1', sale_date: '2026-01-01', items: [{ product_id: P, qty: 1, is_free_gift: true }] }] });
        expect((await loadFacts(run, args())).byProduct[P].bought_qty).toBe(1);
    });
    test('sale_id দিলে সেই বিক্রির তারিখ ভিত্তি (সর্বশেষ নয়)', async () => {
        const run = mkRun({ products: [{ id: P, warranty_months: 6 }],
            sales: [
                { id: 's1', sale_date: '2026-01-01', items: [{ product_id: P, qty: 1 }] },
                { id: 's2', sale_date: '2026-05-01', items: [{ product_id: P, qty: 1 }] },
            ] });
        const f = await loadFacts(run, args({ saleId: 's1' }));
        expect(f.byProduct[P].our_sale_date).toBe('2026-01-01');
        expect(f.byProduct[P].bought_qty).toBe(2);             // পরিমাণ সব বিক্রি মিলিয়েই
    });
    test('আগের রিপ্লেস গোনা হয়; অবৈধ/শূন্য/ঋণাত্মক পরিমাণ উপেক্ষিত', async () => {
        const run = mkRun({ products: [{ id: P, warranty_months: 6 }],
            sales: [{ id: 's1', sale_date: '2026-01-01', items: [{ product_id: P, qty: 5 }, { product_id: P, qty: -3 }, { product_id: P, qty: 'x' }] }],
            claims: [{ items: [{ product_id: P, qty: 2 }] }, { items: [{ product_id: P, qty: 0 }] }] });
        const f = await loadFacts(run, args());
        expect(f.byProduct[P]).toMatchObject({ bought_qty: 5, claimed_qty: 2 });
    });
    test('ভাঙা items JSON ক্র্যাশ করে না', async () => {
        const run = mkRun({ products: [{ id: P, warranty_months: null }],
            sales: [{ id: 's1', sale_date: '2026-01-01', items: '{ভাঙা' }], claims: [{ items: 'null' }] });
        const f = await loadFacts(run, args());
        expect(f.byProduct[P]).toMatchObject({ warranty_months: null, bought_qty: 0, claimed_qty: 0 });
    });
    test('শেলফ-সময়: সেটিংস থাকলে সেটা, নইলে/অবৈধ হলে ৬', async () => {
        expect((await loadFacts(mkRun({ shelf: [{ value: '9' }] }), args())).shelfMonths).toBe(9);
        expect((await loadFacts(mkRun({ shelf: [] }), args())).shelfMonths).toBe(6);
        for (const bad of ['abc', '-1', '99', '']) {
            expect((await loadFacts(mkRun({ shelf: [{ value: bad }] }), args())).shelfMonths).toBe(6);
        }
    });
    test('সেটিংস টেবিলে ত্রুটি হলেও ডিফল্ট ৬ (রিটার্ন আটকায় না)', async () => {
        const run = jest.fn(async (sql) => {
            if (sql.includes('system_settings')) throw new Error('boom');
            return { rows: [] };
        });
        expect((await loadFacts(run, args())).shelfMonths).toBe(6);
    });
    test('🔒 সব কোয়েরি tenant দিয়ে সীমাবদ্ধ', async () => {
        const run = mkRun({});
        await loadFacts(run, args({ tenantId: 'T-X' }));
        for (const [sql, params] of run.mock.calls) {
            expect(sql).toMatch(/tenant_id/);
            expect(params).toContain('T-X');
        }
    });
});
