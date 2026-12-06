/**
 * salaryAdvance.ledger.test.js — অগ্রিম তৈরি/বাতিলের সাথে ক্যাশ লেজার (DB ছাড়া, সব mock)
 */
jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../config/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../services/cashLedger.service', () => ({
    ...jest.requireActual('../services/cashLedger.service'),
    postCash:    jest.fn().mockResolvedValue({ entry: {}, duplicate: false }),
    reverseCash: jest.fn().mockResolvedValue(null),
}));

const { withTransaction } = require('../config/db');
const { postCash, reverseCash } = require('../services/cashLedger.service');
const { createAdvance, deleteAdvance } = require('../controllers/salaryAdvance.controller');

const mockRes = () => { const r = {}; r.status = jest.fn().mockReturnValue(r); r.json = jest.fn().mockReturnValue(r); return r; };
const admin = { id: 'admin-1' };
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });

// worker → assertNotPaid → advances taken → INSERT → audit
const clientForCreate = () => ({
    query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ basic_salary: '8000' }] })   // worker FOR UPDATE
        .mockResolvedValueOnce({ rows: [] })                            // assertNotPaid: কেউ পরিশোধ পায়নি
        .mockResolvedValueOnce({ rows: [{ total: '0' }] })              // এ মাসে নেওয়া অগ্রিম
        .mockResolvedValueOnce({ rows: [{ id: 'adv-1', amount: '500' }] }) // INSERT ... RETURNING
        .mockResolvedValue({ rows: [] }),                               // audit
});

beforeEach(() => { jest.clearAllMocks(); });

describe('createAdvance — ক্যাশ লেজার', () => {
    test('নগদ অগ্রিম: নগদ অ্যাকাউন্ট থেকে অগ্রিমের তারিখে বেরোয়', async () => {
        withTransaction.mockImplementation(async (cb) => cb(clientForCreate()));
        const res = mockRes();
        await createAdvance({ body: { worker_id: 'w1', amount: 500, advance_date: today }, user: admin, tenantId: 't1' }, res);
        expect(res.status).toHaveBeenCalledWith(201);
        expect(postCash).toHaveBeenCalledTimes(1);
        expect(postCash.mock.calls[0][1]).toMatchObject({
            tenantId: 't1', entryDate: today, direction: 'out', amount: 500,
            category: 'salary_advance', account: 'cash',
            sourceTable: 'salary_advances', sourceId: 'adv-1',
        });
    });

    test('বিকাশে দেওয়া অগ্রিম: বিকাশ অ্যাকাউন্ট থেকে বেরোয়, নগদ থেকে নয়', async () => {
        withTransaction.mockImplementation(async (cb) => cb(clientForCreate()));
        const res = mockRes();
        await createAdvance({ body: { worker_id: 'w1', amount: 500, advance_date: today, payment_method: 'bkash' }, user: admin, tenantId: 't1' }, res);
        expect(res.status).toHaveBeenCalledWith(201);
        expect(postCash.mock.calls[0][1].account).toBe('bkash');
    });

    test('পুরনো তারিখের অগ্রিম সেই তারিখেই লেজারে যায়', async () => {
        withTransaction.mockImplementation(async (cb) => cb(clientForCreate()));
        const res = mockRes();
        await createAdvance({ body: { worker_id: 'w1', amount: 500, advance_date: '2026-12-02' }, user: admin, tenantId: 't1' }, res);
        expect(postCash.mock.calls[0][1].entryDate).toBe('2026-12-02');
    });

    test('লেজারে লেখা ব্যর্থ হলে অগ্রিমও ব্যর্থ (৫০০) — আধা-লেখা থাকে না', async () => {
        postCash.mockRejectedValueOnce(new Error('ledger down'));
        withTransaction.mockImplementation(async (cb) => cb(clientForCreate()));
        const res = mockRes();
        await createAdvance({ body: { worker_id: 'w1', amount: 500, advance_date: today }, user: admin, tenantId: 't1' }, res);
        expect(res.status).toHaveBeenCalledWith(500);
    });

    test('ভুল ইনপুটে (অচেনা পদ্ধতি) লেজারে কিছু লেখা হয় না', async () => {
        const res = mockRes();
        await createAdvance({ body: { worker_id: 'w1', amount: 500, payment_method: 'cheque' }, user: admin, tenantId: 't1' }, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(postCash).not.toHaveBeenCalled();
    });
});

describe('deleteAdvance — ক্যাশ লেজার', () => {
    test('অগ্রিম বাতিলে উল্টো এন্ট্রি (টাকা অ্যাকাউন্টে ফেরে)', async () => {
        const client = { query: jest.fn()
            .mockResolvedValueOnce({ rows: [{ id: 'adv-1', worker_id: 'w1', month: 12, year: 2026 }] })
            .mockResolvedValue({ rows: [] }) };
        withTransaction.mockImplementation(async (cb) => cb(client));
        const res = mockRes();
        await deleteAdvance({ params: { id: 'adv-1' }, user: admin, tenantId: 't1' }, res);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
        expect(reverseCash).toHaveBeenCalledTimes(1);
        expect(reverseCash.mock.calls[0][1]).toMatchObject({ tenantId: 't1', sourceTable: 'salary_advances', sourceId: 'adv-1' });
    });
});
