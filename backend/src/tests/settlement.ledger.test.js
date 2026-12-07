/** settlement.ledger.test.js — SR-এর ঘাটতি পরিশোধ ক্যাশ লেজারে */
jest.mock('../config/db', () => {
    const client = { query: jest.fn() };
    return { query: jest.fn(), withTransaction: jest.fn(async (cb) => cb(client)), __client: client };
});
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('axios', () => ({}));
jest.mock('../services/fcm.service', () => ({ sendPushNotification: jest.fn().mockResolvedValue() }));
jest.mock('../services/firebase.notify', () => ({ firebaseNotify: jest.fn().mockResolvedValue() }));
jest.mock('../controllers/collection.controller', () => ({ submitCollectionsWithSettlement: jest.fn() }));
jest.mock('../controllers/ledger.controller', () => ({ addLedgerEntry: jest.fn() }));
jest.mock('../services/dues.service', () => ({ addDuesLedgerEntry: jest.fn() }));
jest.mock('../services/settlementCash.service', () => ({
    getTodayCashBreakdown: jest.fn(), getStockSummary: jest.fn(), getSettlementBreakdown: jest.fn(),
}));
jest.mock('../services/cashLedger.service', () => ({
    postCashByMethod: jest.fn().mockResolvedValue({ entry: {} }),
    toYmd: (v) => (v ? String(v).slice(0, 10) : null),
    dhakaYmd: (v) => new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }),
}));

const db = require('../config/db');
const { postCashByMethod } = require('../services/cashLedger.service');
const { payShortage } = require('../controllers/settlement.controller');
const client = db.__client;
const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };

const run = async (body) => {
    db.query.mockResolvedValueOnce({ rows: [{ worker_id: 'w1' }] });
    client.query
        .mockResolvedValueOnce({ rows: [{ id: 'sp1', payment_date: '2026-12-06', created_at: '2026-12-06T10:00:00Z' }] })
        .mockResolvedValueOnce({ rows: [] })                              // users update
        .mockResolvedValueOnce({ rows: [{ outstanding_dues: '100' }] });  // বাকি আছে → settlement approve হয় না
    const res = mkRes();
    await payShortage({ tenantId: 'T', user: { id: 'U' }, params: { id: 's1' }, body }, res);
    return res;
};

beforeEach(() => { jest.clearAllMocks(); db.query.mockReset(); client.query.mockReset(); });

test('নগদে ঘাটতি পরিশোধ (ডিফল্ট) → লেজারে নগদ ঢোকে', async () => {
    await run({ amount: 300 });
    expect(postCashByMethod).toHaveBeenCalledTimes(1);
    expect(postCashByMethod.mock.calls[0][1]).toMatchObject({
        method: 'cash', entryDate: '2026-12-06', direction: 'in', amount: 300,
        category: 'shortage_payment', sourceTable: 'shortage_payments', sourceId: 'sp1',
    });
});

test('cash_paid স্পষ্ট দিলেও একই', async () => {
    await run({ amount: 300, payment_method: 'cash_paid' });
    expect(postCashByMethod).toHaveBeenCalledTimes(1);
});

test('বেতন থেকে কাটলে হাতে নগদ আসে না → লেজারে কিছু নয়', async () => {
    await run({ amount: 300, payment_method: 'salary_deduction' });
    expect(postCashByMethod).not.toHaveBeenCalled();
});

test('কমিশন থেকে কাটলেও নয়', async () => {
    await run({ amount: 300, payment_method: 'commission_deduction' });
    expect(postCashByMethod).not.toHaveBeenCalled();
});

test('অঙ্ক ভুল হলে ৪০০, কিছু লেখে না', async () => {
    const res = mkRes();
    await payShortage({ tenantId: 'T', user: { id: 'U' }, params: { id: 's1' }, body: { amount: 0 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(postCashByMethod).not.toHaveBeenCalled();
});
