/**
 * collection.ledger.test.js — SR আদায়, বাকি পরিশোধ ও আদায় বাতিল ক্যাশ লেজারে ঠিকমতো যায় কিনা
 */
jest.mock('../config/db', () => {
    const client = { query: jest.fn() };
    return { query: jest.fn(), withTransaction: jest.fn(async (cb) => cb(client)), __client: client };
});
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../config/firebase', () => ({ uploadToStorage: jest.fn() }));
jest.mock('../services/commission.service', () => ({ updateCommissionRealtime: jest.fn() }));
jest.mock('../services/firebase.notify', () => ({ firebaseNotify: jest.fn() }));
jest.mock('../services/paymentAllocation.service', () => ({
    allocatePaymentSafe: jest.fn().mockResolvedValue({ allocations: [] }),
    parseSaleIds: jest.fn(() => []),
    assertSaleIdsBelongToCustomer: jest.fn().mockResolvedValue([]),
}));
jest.mock('../controllers/customerNotification.controller', () => ({
    sendCustomerNotification: jest.fn().mockResolvedValue(),
}));
jest.mock('../services/collectionReceipt.service', () => ({
    sendCollectionReceipt: jest.fn().mockResolvedValue(),
    buildReceiptNo: jest.fn(() => 'R-1'),
    saveReceiptSnapshotSafe: jest.fn().mockResolvedValue(),
}));
jest.mock('../services/teamAccess.service', () => ({
    denyWorkerOutsideTeam: jest.fn().mockResolvedValue(false),
    denyWorkerOutsideTeamRoute: jest.fn().mockResolvedValue(false),
}));
jest.mock('../services/cashLedger.service', () => ({
    srWorkerOf: () => null,
    postCashByMethod: jest.fn().mockResolvedValue({ entry: {} }),
    reverseCash: jest.fn().mockResolvedValue({ id: 'R' }),
    dhakaYmd: (v) => new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }),
    toYmd: (v) => String(v).slice(0, 10),
}));
// customer.controller-এর বাকি নির্ভরতা
jest.mock('../services/employee.service', () => ({}));
jest.mock('../services/email.service', () => ({}));
jest.mock('../config/encryption', () => ({}));
jest.mock('../services/tenantLimits.service', () => ({}));
jest.mock('../services/customerConnection.service', () => ({}));

const db = require('../config/db');
const { postCashByMethod, reverseCash } = require('../services/cashLedger.service');
const collection = require('../controllers/collection.controller');
const customer = require('../controllers/customer.controller');

const client = db.__client;
const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const req = (o = {}) => ({ tenantId: 'T', user: { id: 'U', role: 'admin' }, params: {}, query: {}, body: {}, ...o });

beforeEach(() => {
    jest.clearAllMocks();
    db.query.mockReset();
    client.query.mockReset();
});

describe('createCollection', () => {
    const run = async (mode) => {
        db.query.mockResolvedValueOnce({ rows: [{ id: 'cu1', shop_name: 'দোকান' }] }); // কাস্টমার আছে
        client.query
            .mockResolvedValueOnce({ rows: [{ current_credit: '1000' }] })                                 // FOR UPDATE
            .mockResolvedValueOnce({ rows: [{ id: 'col1', created_at: '2026-12-05T20:30:00Z' }] })         // INSERT
            .mockResolvedValue({ rows: [{ current_credit: '500' }] });
        const res = mkRes();
        await collection.createCollection(req({ body: { customer_id: 'cu1', amount: '500', payment_mode: mode,
            cheque_bank: 'b', cheque_no: '1', cheque_date: '2026-12-10' } }), res);
        return res;
    };

    test('নগদ আদায় লেজারে ঢোকে; তারিখ ঢাকার (UTC ২০:৩০ = পরের দিন ০২:৩০)', async () => {
        await run('cash');
        expect(postCashByMethod).toHaveBeenCalledTimes(1);
        expect(postCashByMethod.mock.calls[0][1]).toMatchObject({
            method: 'cash', entryDate: '2026-12-06', direction: 'in', amount: 500,
            category: 'collection', sourceTable: 'collections', sourceId: 'col1',
        });
    });

    test('বিকাশে আদায় → method bkash পাঠায়', async () => {
        await run('bkash');
        expect(postCashByMethod.mock.calls[0][1].method).toBe('bkash');
    });

    test('বাকি কমানোর আগেই লেজারে লেখা (একই transaction-এর ভেতরে)', async () => {
        await run('cash');
        expect(db.withTransaction).toHaveBeenCalled();
        expect(postCashByMethod.mock.calls[0][0]).toBe(client);
    });
});

describe('verifyCollection — reject', () => {
    test('বাতিলে লেজারে উল্টো এন্ট্রি পড়ে', async () => {
        db.query.mockResolvedValueOnce({ rows: [{ id: 'col1', status: 'submitted', amount: '500',
            customer_id: 'cu1', balance_applied: true }] });
        client.query.mockResolvedValue({ rows: [] });
        const res = mkRes();
        await collection.verifyCollection(req({ params: { id: 'col1' }, body: { action: 'reject', reject_reason: 'ভুল' } }), res);
        expect(reverseCash).toHaveBeenCalledTimes(1);
        expect(reverseCash.mock.calls[0][1]).toMatchObject({ sourceTable: 'collections', sourceId: 'col1' });
    });

    test('verify (অনুমোদন) করলে লেজারে নতুন কিছু যায় না — টাকা আদায়ের সময়ই ঢুকেছে', async () => {
        db.query.mockResolvedValueOnce({ rows: [{ id: 'col1', status: 'submitted', amount: '500',
            customer_id: 'cu1', balance_applied: true, sr_id: 's1' }] });
        client.query.mockResolvedValue({ rows: [] });
        await collection.verifyCollection(req({ params: { id: 'col1' }, body: { action: 'verify' } }), mkRes());
        expect(postCashByMethod).not.toHaveBeenCalled();
        expect(reverseCash).not.toHaveBeenCalled();
    });
});

describe('collectCredit (সরাসরি বাকি পরিশোধ)', () => {
    test('পরিশোধ সারির তারিখ/পদ্ধতি দিয়ে লেজারে ঢোকে', async () => {
        db.query.mockResolvedValueOnce({ rows: [] }); // idempotency
        client.query
            .mockResolvedValueOnce({ rows: [{ shop_name: 'দোকান', current_credit: '900' }] })
            .mockResolvedValueOnce({ rows: [{ id: 'cp1', payment_date: '2026-12-06', payment_method: 'bkash' }] })
            .mockResolvedValue({ rows: [] });
        await customer.collectCredit(req({
            params: { id: 'cu1' },
            body: { amount: '400', idempotency_key: 'k1' },
        }), mkRes());
        expect(postCashByMethod).toHaveBeenCalledTimes(1);
        expect(postCashByMethod.mock.calls[0][1]).toMatchObject({
            method: 'bkash', entryDate: '2026-12-06', direction: 'in', amount: 400,
            category: 'credit_payment', sourceTable: 'credit_payments', sourceId: 'cp1',
        });
    });
});
