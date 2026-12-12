/**
 * commission.shortDiscount.test.js
 * ─────────────────────────────────────────────────────────────
 * ছাড় (short discount) review-এর পর কমিশন পুনর্হিসাব:
 *  - বাতিল → বিক্রির নিজের তারিখে পুনর্হিসাব (বাদ-যাওয়া অঙ্ক ফিরে আসে)
 *  - অনুমোদন → কমিশন বদলায় না (pending/approved দুটোতেই ছাড় বাদ যায়), তাই ডাকা হয় না
 *  - পুনর্হিসাব ব্যর্থ হলেও review সফল (best-effort)
 * ─────────────────────────────────────────────────────────────
 */

jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../services/dues.service', () => ({ addDuesLedgerEntry: jest.fn() }));
jest.mock('../services/firebase.notify', () => ({ firebaseNotify: jest.fn() }));
jest.mock('../services/commission.service', () => ({
    updateCommissionRealtime: jest.fn(),
}));

const { withTransaction } = require('../config/db');
const { updateCommissionRealtime } = require('../services/commission.service');
const shortDiscount = require('../controllers/shortDiscount.controller');

const mkRes = () => {
    const res = {};
    res.status = jest.fn(() => res);
    res.json = jest.fn(() => res);
    return res;
};
const mkReq = (body = {}) => ({
    params: { saleId: 's1' }, body, tenantId: 't1',
    user: { id: 'admin1', role: 'admin' },
});

beforeEach(() => {
    jest.clearAllMocks();
    withTransaction.mockImplementation(async (fn) => fn({
        query: jest.fn(async (sql) => {
            if (/FOR UPDATE OF st/.test(sql)) {
                return { rows: [{
                    id: 's1', worker_id: 'w1', invoice_number: 'INV-1',
                    net_amount: 1000, discount_amount: 0, short_discount: 100,
                    short_discount_status: 'pending', sale_date: '2026-12-08',
                }] };
            }
            return { rows: [] };
        }),
    }));
});

test('বাতিল → বিক্রির নিজের তারিখ দিয়ে কমিশন পুনর্হিসাব (আজকের তারিখ নয়)', async () => {
    updateCommissionRealtime.mockResolvedValue({});
    const res = mkRes();
    await shortDiscount.rejectShortDiscount(mkReq({ review_note: 'কারণ' }), res);
    expect(updateCommissionRealtime).toHaveBeenCalledWith('w1', '2026-12-08', 't1');
    expect(res.status).toHaveBeenCalledWith(200);
});

test('অনুমোদন → কমিশন বদলায় না, তাই পুনর্হিসাব ডাকা হয় না', async () => {
    const res = mkRes();
    await shortDiscount.approveShortDiscount(mkReq(), res);
    expect(updateCommissionRealtime).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
});

test('পুনর্হিসাব ব্যর্থ হলেও বাতিল সফল থাকে (best-effort)', async () => {
    updateCommissionRealtime.mockRejectedValue(new Error('db down'));
    const res = mkRes();
    await shortDiscount.rejectShortDiscount(mkReq({ review_note: 'কারণ' }), res);
    expect(res.status).toHaveBeenCalledWith(200);
});

test('বাতিলের কারণ না দিলে ৪০০, পুনর্হিসাব হয় না', async () => {
    const res = mkRes();
    await shortDiscount.rejectShortDiscount(mkReq({}), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(updateCommissionRealtime).not.toHaveBeenCalled();
});
