/**
 * expense.ledger.test.js — খরচ (manual / SR রিপোর্ট / অগ্রিম) ক্যাশ লেজারে ঠিকমতো যায় কিনা
 */
jest.mock('../config/db', () => {
    const query = jest.fn();
    const client = { query: jest.fn() };
    return { query, withTransaction: jest.fn(async (cb) => cb(client)), __client: client };
});
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../config/firebase', () => ({ uploadToStorage: jest.fn() }));
jest.mock('../services/recurringExpense.service', () => ({
    generateRecurringExpenses: jest.fn().mockResolvedValue(0),
    generatePrepaidExpenses: jest.fn().mockResolvedValue(0),
}));
jest.mock('../services/cashLedger.service', () => ({
    postCashByMethod: jest.fn().mockResolvedValue({ entry: {} }),
    reverseCash: jest.fn().mockResolvedValue({ id: 'R' }),
    toYmd: (v) => (v instanceof Date
        ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
        : String(v).slice(0, 10)),
}));

const db = require('../config/db');
const { postCashByMethod, reverseCash } = require('../services/cashLedger.service');
const company = require('../controllers/companyExpense.controller');
const expenseCtl = require('../controllers/expense.controller');

const client = db.__client;
const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const baseReq = (o = {}) => ({ tenantId: 'T', user: { id: 'U', role: 'admin' }, params: {}, query: {}, body: {}, ...o });
const catRow = { id: 'c1', name: 'অফিস ভাড়া' };

beforeEach(() => {
    jest.clearAllMocks();
    db.query.mockReset();
    client.query.mockReset();
});

describe('createCompanyExpense', () => {
    const body = { amount: '500', date: '2026-12-02', expense_type: 'চা', payment_method: 'bkash' };

    test('খরচের সাথে একই transaction-এ লেজারে বেরোনো এন্ট্রি যায় (বিকাশ অ্যাকাউন্ট পদ্ধতি দিয়ে)', async () => {
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1' }] });
        const res = mkRes();
        await company.createCompanyExpense(baseReq({ body }), res);
        expect(res.status).toHaveBeenCalledWith(201);
        expect(postCashByMethod).toHaveBeenCalledTimes(1);
        expect(postCashByMethod.mock.calls[0][1]).toMatchObject({
            tenantId: 'T', method: 'bkash', entryDate: '2026-12-02', direction: 'out', amount: 500,
            category: 'expense', sourceTable: 'expenses', sourceId: 'e1',
        });
    });

    test('পদ্ধতি না দিলে method null যায় (সার্ভিস সেটাকে নগদ ধরে)', async () => {
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1' }] });
        await company.createCompanyExpense(baseReq({ body: { ...body, payment_method: '' } }), mkRes());
        expect(postCashByMethod.mock.calls[0][1].method).toBeNull();
    });

    test('লেজারে লিখতে ব্যর্থ হলে পুরো অপারেশন ব্যর্থ (500), খরচ একা থেকে যায় না', async () => {
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1' }] });
        postCashByMethod.mockRejectedValueOnce(new Error('ledger down'));
        const res = mkRes();
        await company.createCompanyExpense(baseReq({ body }), res);
        expect(res.status).toHaveBeenCalledWith(500);
    });

    test('ভুল ইনপুটে লেজারে কিছু যায় না', async () => {
        const res = mkRes();
        await company.createCompanyExpense(baseReq({ body: { ...body, amount: '0' } }), res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(postCashByMethod).not.toHaveBeenCalled();
    });
});

describe('updateCompanyExpense', () => {
    const cur = (o = {}) => ({ rows: [{ id: 'e1', category_id: null, receipt_url: null, source: 'manual',
        amount: '500.00', date: '2026-12-02', payment_method: 'cash', ...o }] });
    const body = (o = {}) => ({ amount: '500', date: '2026-12-02', expense_type: 'চা', payment_method: 'cash', ...o });

    // আংশিক পরিশোধের যোগফল (ডিফল্ট: কিছু দেওয়া হয়নি)
    beforeEach(() => { db.query.mockResolvedValue({ rows: [] }); });

    test('অঙ্ক বদলালে পুরনো এন্ট্রি উল্টে নতুনটা লেখে', async () => {
        db.query.mockResolvedValueOnce(cur());
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1' }] });
        const res = mkRes();
        await company.updateCompanyExpense(baseReq({ params: { id: 'e1' }, body: body({ amount: '700' }) }), res);
        expect(reverseCash).toHaveBeenCalledTimes(1);
        expect(reverseCash.mock.calls[0][1]).toMatchObject({ sourceTable: 'expenses', sourceId: 'e1' });
        expect(postCashByMethod.mock.calls[0][1]).toMatchObject({ amount: 700, sourceId: 'e1' });
        // উল্টানো আগে, লেখা পরে
        expect(reverseCash.mock.invocationCallOrder[0]).toBeLessThan(postCashByMethod.mock.invocationCallOrder[0]);
    });

    test('শুধু নোট/ক্যাটাগরি বদলালে লেজারে হাত দেয় না', async () => {
        db.query.mockResolvedValueOnce(cur());
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1' }] });
        await company.updateCompanyExpense(baseReq({ params: { id: 'e1' }, body: body({ note: 'নতুন নোট' }) }), mkRes());
        expect(reverseCash).not.toHaveBeenCalled();
        expect(postCashByMethod).not.toHaveBeenCalled();
    });

    test('পদ্ধতি নগদ → বিকাশ হলে ধরা পড়ে', async () => {
        db.query.mockResolvedValueOnce(cur());
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1' }] });
        await company.updateCompanyExpense(baseReq({ params: { id: 'e1' }, body: body({ payment_method: 'bkash' }) }), mkRes());
        expect(reverseCash).toHaveBeenCalledTimes(1);
        expect(postCashByMethod.mock.calls[0][1].method).toBe('bkash');
    });

    test('তারিখ Date অবজেক্ট হলেও (pg) অপরিবর্তিত তারিখকে বদল ধরে না', async () => {
        db.query.mockResolvedValueOnce(cur({ date: new Date(2026, 11, 2) }));
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1' }] });
        await company.updateCompanyExpense(baseReq({ params: { id: 'e1' }, body: body() }), mkRes());
        expect(reverseCash).not.toHaveBeenCalled();
    });

    test('অগ্রিমের কিস্তি edit করলে নগদে হাত পড়ে না', async () => {
        db.query.mockResolvedValueOnce(cur({ source: 'prepaid' }));
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1' }] });
        await company.updateCompanyExpense(baseReq({ params: { id: 'e1' }, body: body({ amount: '900' }) }), mkRes());
        expect(reverseCash).not.toHaveBeenCalled();
        expect(postCashByMethod).not.toHaveBeenCalled();
    });
});

describe('deleteCompanyExpense', () => {
    test('মুছলে উল্টো এন্ট্রি পড়ে', async () => {
        client.query.mockResolvedValueOnce({ rows: [] });   // পরিশোধের সারি নেই
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1', source: 'manual' }] });
        const res = mkRes();
        await company.deleteCompanyExpense(baseReq({ params: { id: 'e1' } }), res);
        expect(reverseCash.mock.calls[0][1]).toMatchObject({ sourceTable: 'expenses', sourceId: 'e1' });
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    });

    test('অগ্রিমের কিস্তি মুছলে লেজারে কিছু হয় না', async () => {
        client.query.mockResolvedValueOnce({ rows: [] });   // পরিশোধের সারি নেই
        client.query.mockResolvedValueOnce({ rows: [{ id: 'e1', source: 'prepaid' }] });
        await company.deleteCompanyExpense(baseReq({ params: { id: 'e1' } }), mkRes());
        expect(reverseCash).not.toHaveBeenCalled();
    });

    test('খরচ না পেলে ৪০৪, লেজারে কিছু নয়', async () => {
        client.query.mockResolvedValueOnce({ rows: [] });   // পরিশোধের সারি নেই
        client.query.mockResolvedValueOnce({ rows: [] });
        const res = mkRes();
        await company.deleteCompanyExpense(baseReq({ params: { id: 'zz' } }), res);
        expect(res.status).toHaveBeenCalledWith(404);
        expect(reverseCash).not.toHaveBeenCalled();
    });
});

describe('অগ্রিম খরচ', () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
    const body = { total_amount: '12000', months: '3', paid_date: today, start_month: today.slice(0, 7),
                   expense_type: 'বিমা', payment_method: 'bank' };

    test('তৈরির সময় পুরো অঙ্ক পরিশোধের দিনে একবার বেরোয়', async () => {
        client.query.mockResolvedValueOnce({ rows: [{ id: 'p1' }] });
        const res = mkRes();
        await company.createPrepaid(baseReq({ body }), res);
        expect(res.status).toHaveBeenCalledWith(201);
        expect(postCashByMethod).toHaveBeenCalledTimes(1);
        expect(postCashByMethod.mock.calls[0][1]).toMatchObject({
            method: 'bank', entryDate: today, amount: 12000, sourceTable: 'prepaid_expenses', sourceId: 'p1',
        });
    });

    test('কিস্তিসহ পুরো মুছলে টাকা ফেরত (উল্টো এন্ট্রি)', async () => {
        client.query.mockResolvedValue({ rows: [{ id: 'p1' }] });
        await company.deletePrepaid(baseReq({ params: { id: 'p1' }, query: { remove_posted: 'true' } }), mkRes());
        expect(reverseCash.mock.calls[0][1]).toMatchObject({ sourceTable: 'prepaid_expenses', sourceId: 'p1' });
    });

    test('শুধু বাকি কিস্তি বন্ধ করলে লেজার অপরিবর্তিত — টাকা খরচ হয়েই গেছে', async () => {
        client.query.mockResolvedValue({ rows: [{ id: 'p1' }] });
        await company.deletePrepaid(baseReq({ params: { id: 'p1' } }), mkRes());
        expect(reverseCash).not.toHaveBeenCalled();
    });
});

describe('SR খরচ রিপোর্ট অনুমোদন', () => {
    const report = { id: 'r1', worker_id: 'w1', report_date: '2026-12-03',
                     transport_cost: '100', food_cost: '50', misc_cost: '0', manager_id: null };
    const run = async (insertRows, status = 'approved') => {
        db.query.mockResolvedValueOnce({ rows: [{ ...report, status: 'pending' }] });
        client.query
            .mockResolvedValueOnce({ rows: [report] })       // UPDATE expense_reports
            .mockResolvedValueOnce({ rows: insertRows });    // INSERT expenses
        const res = mkRes();
        await expenseCtl.reviewExpense(baseReq({ params: { id: 'r1' }, body: { status } }), res);
        return res;
    };

    test('অনুমোদনে নগদ থেকে ১৫০ বেরোয়, রিপোর্টের তারিখে', async () => {
        await run([{ id: 'ex1' }]);
        expect(postCashByMethod).toHaveBeenCalledTimes(1);
        expect(postCashByMethod.mock.calls[0][1]).toMatchObject({
            method: null, entryDate: '2026-12-03', amount: 150, category: 'expense',
            sourceTable: 'expenses', sourceId: 'ex1',
        });
    });

    test('খরচ আগেই ঢোকা থাকলে (ON CONFLICT) লেজারে দ্বিতীয়বার যায় না', async () => {
        await run([]);
        expect(postCashByMethod).not.toHaveBeenCalled();
    });

    test('বাতিল করলে কিছুই লেজারে যায় না', async () => {
        db.query.mockResolvedValueOnce({ rows: [{ ...report, status: 'pending' }] });
        client.query.mockResolvedValueOnce({ rows: [report] });
        await expenseCtl.reviewExpense(baseReq({ params: { id: 'r1' }, body: { status: 'rejected' } }), mkRes());
        expect(postCashByMethod).not.toHaveBeenCalled();
    });
});

describe('payCompanyExpense (আংশিক পরিশোধ)', () => {
    const run = async (amount, paidBefore) => {
        client.query
            .mockResolvedValueOnce({ rows: [{ id: 'e1', expense_type: 'কিস্তি', amount: '7500.00' }] })
            .mockResolvedValueOnce({ rows: [{ paid: paidBefore }] })
            .mockResolvedValueOnce({ rows: [{ id: 'p1' }] })
            .mockResolvedValue({ rows: [] });
        const res = mkRes();
        await company.payCompanyExpense(baseReq({ params: { id: 'e1' }, body: { amount } }), res);
        return res;
    };
    const closed = () => client.query.mock.calls.some(c => c[0].includes('UPDATE expenses SET is_paid = true'));

    test('আংশিক দিলে শুধু ততটাই কাটে, বিল খোলা থাকে', async () => {
        await run('3000', '0');
        expect(postCashByMethod.mock.calls[0][1]).toMatchObject({ amount: 3000, sourceTable: 'expense_payments', sourceId: 'p1' });
        expect(closed()).toBe(false);
    });
    test('বাকিটা দিলে বিল বন্ধ হয়', async () => {
        await run('4500', '3000');
        expect(closed()).toBe(true);
    });
    test('বাকির বেশি দিলে ৪০০, লেজারে কিছু নয়', async () => {
        const res = await run('5000', '3000');
        expect(res.status).toHaveBeenCalledWith(400);
        expect(postCashByMethod).not.toHaveBeenCalled();
    });
});

describe('voidExpensePayment', () => {
    test('বাতিলে লেজার উল্টায় ও বিল আবার বকেয়া হয়', async () => {
        client.query.mockResolvedValueOnce({ rows: [{ expense_id: 'e1' }] }).mockResolvedValue({ rows: [] });
        await company.voidExpensePayment(baseReq({ params: { paymentId: 'p1' } }), mkRes());
        expect(client.query.mock.calls[1][0]).toContain('is_paid = false');
        expect(reverseCash.mock.calls[0][1]).toMatchObject({ sourceTable: 'expense_payments', sourceId: 'p1' });
    });
    test('আগেই বাতিল হলে ৪০৪, লেজারে কিছু নয়', async () => {
        client.query.mockResolvedValue({ rows: [] });
        const res = mkRes();
        await company.voidExpensePayment(baseReq({ params: { paymentId: 'p1' } }), res);
        expect(res.status).toHaveBeenCalledWith(404);
        expect(reverseCash).not.toHaveBeenCalled();
    });
});
