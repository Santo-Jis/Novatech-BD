/**
 * return.warranty.test.js — submitReturn / reviewReturn-এ গ্যারান্টি-নীতি
 * ─────────────────────────────────────────────────────────────
 * লক্ষ্য: (১) নিয়ম শুধু replacement + damaged/other-এ খাটে; বাকি সব আগের মতো,
 *         (২) ব্লক হলে 422 + কারণ; ব্যতিক্রম চাইলে কারণসহ জমা হয়,
 *         (৩) ম্যানেজার ব্যতিক্রম অনুমোদনে কারণ লিখতে বাধ্য, সিদ্ধান্ত রেকর্ড হয়।
 * ─────────────────────────────────────────────────────────────
 */
jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../controllers/ledger.controller', () => ({ addLedgerEntry: jest.fn() }));
jest.mock('../services/teamAccess.service', () => ({
    denyWorkerOutsideTeam: jest.fn().mockResolvedValue(false),
}));
jest.mock('../services/price.utils', () => ({
    calcFromProduct: (p, qty) => ({ finalPrice: Number(p.price), subtotal: Number(p.price) * Number(qty) }),
}));

const { query } = require('../config/db');
const { submitReturn, reviewReturn } = require('../controllers/return.controller');

const P = '11111111-1111-4111-8111-111111111111';
const Q = '22222222-2222-4222-8222-222222222222';
const TODAY = new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
const monthsAgo = (n) => { const d = new Date(Date.now() + 6 * 3600 * 1000); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 10); };

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const out = (res) => res.json.mock.calls[0][0];

// db: { products: {id: {warranty_months,...}}, sales: [{id,sale_date,items}], claims: [{items}], shelf }
const setDb = ({ wm = { [P]: 6 }, sales, claims = [], shelf = [] } = {}) => {
    const salesRows = sales || [{ id: 's1', sale_date: monthsAgo(3), items: [{ product_id: P, qty: 5 }, { product_id: Q, qty: 5 }] }];
    query.mockImplementation(async (sql, params) => {
        if (sql.includes('FROM customers')) return { rows: [{ id: 'c1' }] };
        if (/FROM products\s+WHERE id = ANY\(\$1\) AND is_active/.test(sql))
            return { rows: [P, Q].filter(id => (params[0] || []).includes(id)).map(id => ({ id, name: id === P ? 'X 200' : 'Y 100', price: 180, vat: 0, tax: 0, unit: 'pcs' })) };
        if (/SELECT id, warranty_months FROM products/.test(sql))
            return { rows: Object.entries(wm).map(([id, warranty_months]) => ({ id, warranty_months })) };
        if (sql.includes('FROM sales_transactions') && sql.includes('customer_id = $2') && !sql.includes('worker_id'))
            return { rows: salesRows };
        if (sql.includes('FROM sales_transactions')) return { rows: [{ id: 's1' }] };   // sale_id মালিকানা যাচাই
        if (sql.includes('FROM return_requests') && sql.includes("type = 'replacement'")) return { rows: claims };
        if (sql.includes('system_settings')) return { rows: shelf };
        if (sql.includes('INSERT INTO return_requests'))
            return { rows: [{ id: 'r1', status: 'pending', _params: params }] };
        return { rows: [] };
    });
};
const insertParams = () => query.mock.calls.find(([s]) => s.includes('INSERT INTO return_requests'))?.[1];
const inserted = () => !!insertParams();

const req = (body) => ({ user: { id: 'sr1', role: 'worker' }, tenantId: 't1',
    body: { customer_id: 'c1', type: 'replacement', reason: 'damaged', items: [{ product_id: P, qty: 1 }], ...body } });

beforeEach(() => { query.mockReset(); });

describe('submitReturn — গ্যারান্টি-নীতি প্রযোজ্য', () => {
    test('কার্ডে বৈধ তারিখ → জমা হয়, warranty_check = ok, প্রমাণ রেকর্ড হয়', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ proof_type: 'card', shop_sale_date: monthsAgo(1) }), res);
        expect(res.status).toHaveBeenCalledWith(201);
        const p = insertParams();
        expect(p[10]).toBe('card');
        expect(p[11]).toBe(monthsAgo(1));
        expect(JSON.parse(p[12]).status).toBe('ok');
    });
    test('মুখের কথা → জমা হয়, কিন্তু warranty_check = review ("মৌখিক")', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ proof_type: 'verbal' }), res);
        expect(res.status).toHaveBeenCalledWith(201);
        const chk = JSON.parse(insertParams()[12]);
        expect(chk.status).toBe('review');
        expect(chk.items[0].flags).toContain('verbal');
    });
    test('proof_type না দিলে verbal ধরা হয়', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({}), res);
        expect(insertParams()[10]).toBe('verbal');
    });
    test('নন-গ্যারান্টি পণ্য → 422, কিছুই সেভ হয় না, ব্যতিক্রম চাওয়া যায় না', async () => {
        setDb({ wm: { [P]: 0 } }); const res = mkRes();
        await submitReturn(req({ proof_type: 'verbal' }), res);
        expect(res.status).toHaveBeenCalledWith(422);
        expect(out(res)).toMatchObject({ success: false, code: 'WARRANTY_BLOCKED', data: { can_request_exception: false } });
        expect(out(res).message).toContain('নন-গ্যারান্টি');
        expect(inserted()).toBe(false);
    });
    test('নন-গ্যারান্টি পণ্যে request_exception দিলেও আটকায় (ব্যতিক্রম নেই)', async () => {
        setDb({ wm: { [P]: 0 } }); const res = mkRes();
        await submitReturn(req({ request_exception: true, exception_note: 'গ্রাহক খুব চেনা, অনুরোধ' }), res);
        expect(res.status).toHaveBeenCalledWith(422);
        expect(inserted()).toBe(false);
    });
    test('কেনার চেয়ে বেশি চাইলে → 422, ব্যতিক্রম চাওয়া যায়', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ items: [{ product_id: P, qty: 9 }] }), res);
        expect(res.status).toHaveBeenCalledWith(422);
        expect(out(res).data.can_request_exception).toBe(true);
        expect(inserted()).toBe(false);
    });
    test('ব্যতিক্রম চাইলে কারণসহ জমা হয়, status = exception_requested', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ items: [{ product_id: P, qty: 9 }], request_exception: true, exception_note: 'অন্য SR-এর বিক্রি, সিস্টেমে নেই' }), res);
        expect(res.status).toHaveBeenCalledWith(201);
        const chk = JSON.parse(insertParams()[12]);
        expect(chk.status).toBe('exception_requested');
        expect(chk.exception.note).toContain('অন্য SR');
    });
    test('ব্যতিক্রম চাইলে কারণ (≥৫ অক্ষর) বাধ্যতামূলক', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ items: [{ product_id: P, qty: 9 }], request_exception: true, exception_note: 'ok' }), res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(inserted()).toBe(false);
    });
    test('মুখের কথায় জানালা পার → 422 beyond_window', async () => {
        setDb({ sales: [{ id: 's1', sale_date: monthsAgo(20), items: [{ product_id: P, qty: 5 }] }] });
        const res = mkRes();
        await submitReturn(req({ proof_type: 'verbal' }), res);
        expect(res.status).toHaveBeenCalledWith(422);
        expect(out(res).data.blocked[0].code).toBe('beyond_window');
    });
    test('একই পণ্য দুই লাইনে ভাগ করে সীমা এড়ানো যায় না (যোগফল ধরা হয়)', async () => {
        setDb({ sales: [{ id: 's1', sale_date: monthsAgo(2), items: [{ product_id: P, qty: 3 }] }] });
        const res = mkRes();
        await submitReturn(req({ items: [{ product_id: P, qty: 2 }, { product_id: P, qty: 2 }] }), res);   // মোট ৪ > ৩
        expect(res.status).toHaveBeenCalledWith(422);
        expect(out(res).data.blocked[0].code).toBe('qty_exceeded');
    });
    test('আগের রিপ্লেস গোনা হয়: কেনা ৩, আগে ২, এখন ২ → আটকায়', async () => {
        setDb({ sales: [{ id: 's1', sale_date: monthsAgo(2), items: [{ product_id: P, qty: 3 }] }],
                claims: [{ items: [{ product_id: P, qty: 2 }] }] });
        const res = mkRes();
        await submitReturn(req({ items: [{ product_id: P, qty: 2 }] }), res);
        expect(res.status).toHaveBeenCalledWith(422);
    });
    test('অবৈধ পরিমাণ (০, ঋণাত্মক, দশমিক-ভাঙা) → 400', async () => {
        for (const qty of [0, -2, 'abc']) {
            setDb(); const res = mkRes(); query.mockClear();
            await submitReturn(req({ items: [{ product_id: P, qty }] }), res);
            expect(res.status).toHaveBeenCalledWith(400);
        }
    });
    test('নীতি সেট না থাকলে (NULL) জমা হয়, "policy_not_set" চিহ্নসহ', async () => {
        setDb({ wm: { [P]: null } }); const res = mkRes();
        await submitReturn(req({}), res);
        expect(res.status).toHaveBeenCalledWith(201);
        expect(JSON.parse(insertParams()[12]).items[0].flags).toContain('policy_not_set');
    });
    test('একাধিক পণ্যের একটা নন-গ্যারান্টি হলে পুরোটাই আটকায়', async () => {
        setDb({ wm: { [P]: 6, [Q]: 0 } }); const res = mkRes();
        await submitReturn(req({ items: [{ product_id: P, qty: 1 }, { product_id: Q, qty: 1 }] }), res);
        expect(res.status).toHaveBeenCalledWith(422);
        expect(inserted()).toBe(false);
    });
    test('🔒 লোড-কোয়েরিতে tenant সবসময় আছে', async () => {
        setDb(); await submitReturn(req({}), mkRes());
        const warrantyQueries = query.mock.calls.filter(([s]) => /warranty_months|FROM sales_transactions\s+WHERE tenant_id|FROM return_requests/.test(s));
        expect(warrantyQueries.length).toBeGreaterThan(0);
        for (const [, params] of warrantyQueries) expect(params).toContain('t1');
    });
});

describe('submitReturn — নিয়ম প্রযোজ্য নয় → আগের আচরণ হুবহু', () => {
    const cases = [
        ['type=return (ফেরত)',        { type: 'return',      reason: 'damaged' }],
        ['reason=wrong_item (ভুল মাল)', { type: 'replacement', reason: 'wrong_item' }],
        ['reason=expired',            { type: 'replacement', reason: 'expired' }],
        ['reason=customer_reject',    { type: 'replacement', reason: 'customer_reject' }],
    ];
    test.each(cases)('%s: নন-গ্যারান্টি পণ্যেও জমা হয়, গ্যারান্টি-কোয়েরি চলে না, warranty_check = null', async (_n, body) => {
        setDb({ wm: { [P]: 0 } }); const res = mkRes();
        await submitReturn(req(body), res);
        expect(res.status).toHaveBeenCalledWith(201);
        const p = insertParams();
        expect(p[10]).toBeNull(); expect(p[11]).toBeNull(); expect(p[12]).toBeNull();
        expect(query.mock.calls.some(([s]) => /SELECT id, warranty_months/.test(s))).toBe(false);
    });
});

describe('reviewReturn — ব্যতিক্রম অনুমোদন', () => {
    const mkReview = (rr) => {
        query.mockImplementation(async (sql, params) => {
            if (sql.includes('FROM return_requests rr')) return { rows: [{ id: 'r1', status: 'pending', manager_id: 'm1', ...rr }] };
            if (sql.includes('UPDATE return_requests')) return { rows: [{ id: 'r1', status: params[0] }] };
            return { rows: [] };
        });
    };
    const review = (body, role = 'admin') => ({ params: { id: 'r1' }, tenantId: 't1', body, user: { id: 'a1', role } });

    test('ব্যতিক্রম-অনুরোধ অনুমোদনে কারণ ছাড়া → 400, আপডেট হয় না', async () => {
        mkReview({ warranty_check: { status: 'exception_requested' } }); const res = mkRes();
        await reviewReturn(review({ status: 'approved' }), res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(query.mock.calls.some(([s]) => s.includes('UPDATE return_requests'))).toBe(false);
    });
    test('কারণসহ অনুমোদন → হয়, আপডেটে সিদ্ধান্ত রেকর্ডের SQL আছে', async () => {
        mkReview({ warranty_check: { status: 'exception_requested' } }); const res = mkRes();
        await reviewReturn(review({ status: 'approved', review_note: 'গ্রাহক পুরনো, নিশ্চিত করেছি' }), res);
        expect(res.status).not.toHaveBeenCalledWith(400);
        const upd = query.mock.calls.find(([s]) => s.includes('UPDATE return_requests'));
        expect(upd[0]).toContain('exception_decision');
    });
    test('ব্যতিক্রম-অনুরোধ বাতিল করতে কারণ লাগে না', async () => {
        mkReview({ warranty_check: { status: 'exception_requested' } }); const res = mkRes();
        await reviewReturn(review({ status: 'rejected' }), res);
        expect(res.status).not.toHaveBeenCalledWith(400);
    });
    test('সাধারণ (ব্যতিক্রম নয়) রিকোয়েস্টে নোট ছাড়াই অনুমোদন — আগের মতো', async () => {
        for (const wc of [null, { status: 'review' }, { status: 'ok' }]) {
            query.mockReset(); mkReview({ warranty_check: wc }); const res = mkRes();
            await reviewReturn(review({ status: 'approved' }), res);
            expect(res.status).not.toHaveBeenCalledWith(400);
        }
    });
});

// ─────────────────────────────────────────────────────────────
// Phase 3b (টাকার ভাগের প্রস্তাব, শুধু type='return') + গ্যারান্টি-নীতি (শুধু replacement)
// দুটো একই INSERT/UPDATE-এ মিলেছে — প্যারামিটার-ক্রম ভুল হলে ভুল কলামে ডেটা যেত
//   $11 proof_type | $12 shop_sale_date | $13 warranty_check | $14 proposed_split
// ─────────────────────────────────────────────────────────────
describe('Phase 3b (proposed_split) + গ্যারান্টি — একই INSERT-এ সহাবস্থান', () => {
    jest.mock('../services/salesReturn.service', () => ({
        resolveSplit: (total, pref, by) => (!pref || !pref.mode || pref.mode === 'none') ? null
            : (pref.mode === 'bad' ? (() => { throw new Error('ভাগের ধরন ঠিক নয়।'); })()
               : { due: total, cash: 0, credit: 0, method: null, by }),
    }), { virtual: false });

    test('type=return + settle_preference → proposed_split ($14) ভরে; গ্যারান্টি-কলাম ($11–$13) null', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ type: 'return', reason: 'damaged', settle_preference: { mode: 'due' } }), res);
        expect(res.status).toHaveBeenCalledWith(201);
        const p = insertParams();
        expect(p).toHaveLength(14);
        expect([p[10], p[11], p[12]]).toEqual([null, null, null]);
        expect(JSON.parse(p[13])).toMatchObject({ by: 'sr' });
        expect(JSON.parse(p[13]).due).toBeGreaterThan(0);
    });
    test('type=return, settle_preference নেই → দুই দিকই null', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ type: 'return', reason: 'damaged' }), res);
        const p = insertParams();
        expect([p[10], p[11], p[12], p[13]]).toEqual([null, null, null, null]);
    });
    test('type=replacement + গ্যারান্টি → warranty_check ভরে; proposed_split ($14) null', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ proof_type: 'verbal' }), res);
        const p = insertParams();
        expect(p).toHaveLength(14);
        expect(p[10]).toBe('verbal');
        expect(JSON.parse(p[12]).status).toBe('review');
        expect(p[13]).toBeNull();
    });
    test('replacement-এ settle_preference পাঠালেও উপেক্ষিত (টাকার নিষ্পত্তি শুধু return-এ)', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ settle_preference: { mode: 'due' } }), res);
        expect(insertParams()[13]).toBeNull();
    });
    test('অবৈধ settle_preference → ৪০০ (আগের আচরণ), কিছু সেভ হয় না', async () => {
        setDb(); const res = mkRes();
        await submitReturn(req({ type: 'return', reason: 'damaged', settle_preference: { mode: 'bad' } }), res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(insertParams()).toBeUndefined();
    });
    test('গ্যারান্টিতে আটকালে proposed_split-এর কারণে কিছু বদলায় না — তবু ৪২২', async () => {
        setDb({ wm: { [P]: 0 } }); const res = mkRes();
        await submitReturn(req({ settle_preference: { mode: 'due' } }), res);
        expect(res.status).toHaveBeenCalledWith(422);
    });
});

describe('reviewReturn — UPDATE-এ দুই কলাম একসাথে', () => {
    const mk = (rr) => query.mockImplementation(async (sql, params) => {
        if (sql.includes('FROM return_requests rr')) return { rows: [{ id: 'r1', status: 'pending', manager_id: 'm1', total_value: 500, type: 'return', ...rr }] };
        if (sql.includes('UPDATE return_requests')) return { rows: [{ id: 'r1', status: params[0] }] };
        return { rows: [] };
    });
    const rev = (body) => ({ params: { id: 'r1' }, tenantId: 't1', body, user: { id: 'a1', role: 'admin' } });

    test('অনুমোদনে ম্যানেজার ভাগ বদলালে splitJson ($6) আর warranty CASE একই UPDATE-এ', async () => {
        mk({ warranty_check: null }); const res = mkRes();
        await reviewReturn(rev({ status: 'approved', settle_preference: { mode: 'due' } }), res);
        const upd = query.mock.calls.find(([s]) => s.includes('UPDATE return_requests'));
        expect(upd[0]).toContain('proposed_split = COALESCE($6::jsonb, proposed_split)');
        expect(upd[0]).toContain('exception_decision');
        expect(upd[1]).toHaveLength(6);
        expect(JSON.parse(upd[1][5])).toMatchObject({ by: 'manager' });
    });
    test('settle_preference না দিলে $6 = null (প্রস্তাব অক্ষত থাকে)', async () => {
        mk({ warranty_check: null }); const res = mkRes();
        await reviewReturn(rev({ status: 'approved' }), res);
        const upd = query.mock.calls.find(([s]) => s.includes('UPDATE return_requests'));
        expect(upd[1][5]).toBeNull();
    });
});
