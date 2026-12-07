/**
 * supplierPayment.ledger.test.js — সাপ্লায়ার পেমেন্ট/void-এর সাথে ক্যাশ লেজার (DB ছাড়া, সব mock)
 */
jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../config/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../services/cashLedger.service', () => ({
    ...jest.requireActual('../services/cashLedger.service'),
    postCash:    jest.fn().mockResolvedValue({ entry: {}, duplicate: false }),
    reverseCash: jest.fn().mockResolvedValue(null),
}));

const { query, withTransaction } = require('../config/db');
const logger = require('../config/logger');
const { postCash, reverseCash } = require('../services/cashLedger.service');
const { paySupplier, voidSupplierPayment } = require('../controllers/supplierPayment.controller');

const mockRes = () => { const r = {}; r.status = jest.fn().mockReturnValue(r); r.json = jest.fn().mockReturnValue(r); return r; };
const user = { id: 'admin-1' };

// SQL-এর লেখা দেখে উত্তর দেয়, যাতে query-র ক্রম বদলালেও টেস্ট ভাঙে না
const payClient = () => ({
    query: jest.fn(async (sql) => {
        if (/FROM suppliers/.test(sql))                 return { rows: [{ id: 's1', name: 'আলফা ট্রেডার্স' }] };
        if (/AS payable/.test(sql))                     return { rows: [{ payable: '10000', cap: '10000' }] };
        if (/INSERT INTO supplier_payments/.test(sql))  return { rows: [{ id: 'sp-1' }] };
        return { rows: [] };
    }),
});

beforeEach(() => {
    jest.clearAllMocks();
    query.mockResolvedValue({ rows: [] });           // idempotency check: আগে হয়নি
    withTransaction.mockImplementation(async (cb) => cb(payClient()));
});

const pay = (extra = {}) => {
    const res = mockRes();
    return paySupplier({
        params: { id: 's1' }, tenantId: 't1', user,
        body: { amount: 4000, idempotency_key: 'k1', ...extra },
    }, res).then(() => res);
};

describe('paySupplier — ক্যাশ লেজার', () => {
    test('নগদ পেমেন্ট (ডিফল্ট): নগদ অ্যাকাউন্ট থেকে বেরোয়', async () => {
        const res = await pay();
        expect(res.status).toHaveBeenCalledWith(200);
        expect(postCash).toHaveBeenCalledTimes(1);
        expect(postCash.mock.calls[0][1]).toMatchObject({
            tenantId: 't1', direction: 'out', amount: 4000, category: 'supplier_payment',
            account: 'cash', sourceTable: 'supplier_payments', sourceId: 'sp-1',
        });
    });

    test('ব্যাংক ট্রান্সফার: ব্যাংক অ্যাকাউন্ট থেকে বেরোয়', async () => {
        await pay({ payment_method: 'bank_transfer' });
        expect(postCash.mock.calls[0][1].account).toBe('bank');
    });

    test('বিকাশ: বিকাশ অ্যাকাউন্ট থেকে বেরোয়', async () => {
        await pay({ payment_method: 'bkash' });
        expect(postCash.mock.calls[0][1].account).toBe('bkash');
    });

    test('অচেনা পদ্ধতি (card): পেমেন্ট সফল, কিন্তু লেজারে ওঠে না এবং সতর্কতা লগ হয়', async () => {
        const res = await pay({ payment_method: 'card' });
        expect(res.status).toHaveBeenCalledWith(200);
        expect(postCash).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('ক্যাশ লেজারে ওঠেনি'));
    });

    test.each([['cheque', 'bank'], ['other', 'cash']])('%s → %s অ্যাকাউন্ট থেকে বেরোয়', async (m, acct) => {
        const res = await pay({ payment_method: m });
        expect(res.status).toHaveBeenCalledWith(200);
        expect(postCash.mock.calls[0][1].account).toBe(acct);
    });

    test('একই idempotency_key আবার এলে লেজারে দ্বিতীয়বার লেখে না', async () => {
        query.mockResolvedValueOnce({ rows: [{ id: 'sp-1' }] });
        const res = await pay();
        expect(res.status).toHaveBeenCalledWith(200);
        expect(withTransaction).not.toHaveBeenCalled();
        expect(postCash).not.toHaveBeenCalled();
    });

    test('বকেয়ার বেশি দিতে চাইলে ৪০০ — লেজারে কিছু লেখা হয় না', async () => {
        const res = await pay({ amount: 999999 });
        expect(res.status).toHaveBeenCalledWith(400);
        expect(postCash).not.toHaveBeenCalled();
    });

    test('লেজারে লেখা ব্যর্থ হলে পেমেন্টও ব্যর্থ (৫০০) — আধা-লেখা থাকে না', async () => {
        postCash.mockRejectedValueOnce(new Error('ledger down'));
        const res = await pay();
        expect(res.status).toHaveBeenCalledWith(500);
    });
});

describe('voidSupplierPayment — ক্যাশ লেজার', () => {
    const voidClient = (row) => ({
        query: jest.fn(async (sql) => (/SELECT id, supplier_id/.test(sql) ? { rows: row ? [row] : [] } : { rows: [] })),
    });
    const callVoid = (reason = 'ভুল এন্ট্রি') => {
        const res = mockRes();
        return voidSupplierPayment({ params: { paymentId: 'sp-1' }, tenantId: 't1', user, body: { reason } }, res).then(() => res);
    };

    test('বাতিলে উল্টো এন্ট্রি, কারণসহ', async () => {
        withTransaction.mockImplementation(async (cb) => cb(voidClient({ id: 'sp-1', supplier_id: 's1', amount: '4000', voided_at: null })));
        const res = await callVoid();
        expect(res.status).toHaveBeenCalledWith(200);
        expect(reverseCash).toHaveBeenCalledTimes(1);
        expect(reverseCash.mock.calls[0][1]).toMatchObject({
            tenantId: 't1', sourceTable: 'supplier_payments', sourceId: 'sp-1',
            reason: expect.stringContaining('ভুল এন্ট্রি'),
        });
    });

    test('আগেই বাতিল হলে ৪০০, উল্টো এন্ট্রি হয় না', async () => {
        withTransaction.mockImplementation(async (cb) => cb(voidClient({ id: 'sp-1', supplier_id: 's1', amount: '4000', voided_at: '2026-12-05' })));
        const res = await callVoid();
        expect(res.status).toHaveBeenCalledWith(400);
        expect(reverseCash).not.toHaveBeenCalled();
    });

    test('পেমেন্ট না পেলে ৪০৪, উল্টো এন্ট্রি হয় না', async () => {
        withTransaction.mockImplementation(async (cb) => cb(voidClient(null)));
        const res = await callVoid();
        expect(res.status).toHaveBeenCalledWith(404);
        expect(reverseCash).not.toHaveBeenCalled();
    });

    test('কারণ ৩ অক্ষরের কম হলে ৪০০', async () => {
        const res = await callVoid('ক');
        expect(res.status).toHaveBeenCalledWith(400);
        expect(withTransaction).not.toHaveBeenCalled();
    });
});
