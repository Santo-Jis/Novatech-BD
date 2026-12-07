/** adminCashBalance.test.js — getCashBalance: পুরনো হিসাব + লেজার একসাথে */
jest.mock('../config/db', () => ({ query: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../config/encryption', () => ({ encrypt: jest.fn() }));
jest.mock('../services/wallet.service', () => ({}));
jest.mock('../services/billing.service', () => ({}));
jest.mock('../services/recruitmentFormConfig', () => ({ RECRUITMENT_CONFIG_KEY: 'x' }));
jest.mock('../services/cashBalanceView.service', () => ({ resolveCashBalance: jest.fn() }));

const { query } = require('../config/db');
const { resolveCashBalance } = require('../services/cashBalanceView.service');
const { getCashBalance } = require('../controllers/admin.controller');

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const total = (v) => ({ rows: [{ total: String(v), cnt: '1' }] });

beforeEach(() => {
    jest.clearAllMocks();
    // পুরনো হিসাবের ৯টা query: sales, collections, credit_payments, shortage, expense, supplier, salary, advances, today
    query
        .mockResolvedValueOnce(total(1000)).mockResolvedValueOnce(total(500)).mockResolvedValueOnce(total(0))
        .mockResolvedValueOnce(total(0)).mockResolvedValueOnce(total(300)).mockResolvedValueOnce(total(200))
        .mockResolvedValueOnce(total(0)).mockResolvedValueOnce(total(0))
        .mockResolvedValueOnce({ rows: [{ cash_in_today: '0', expense_today: '0' }] });
});

test('পুরনো হিসাবের data লেজার-মিলানোর ফাংশনে যায়, ফলাফল কার্ডে ফেরে', async () => {
    resolveCashBalance.mockResolvedValue({ balance: 1000, source: 'legacy', compare: { diff: 0 } });
    const res = mkRes();
    await getCashBalance({ tenantId: 'T' }, res);
    expect(resolveCashBalance.mock.calls[0][0]).toMatchObject({
        tenantId: 'T', legacyData: expect.objectContaining({ balance: 1000, total_in: 1500, total_out: 500 }),
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: expect.objectContaining({ source: 'legacy' }) });
});

test('লেজার অংশ ব্যর্থ হলে পুরনো সংখ্যাই ফেরে — কার্ড ভাঙে না', async () => {
    resolveCashBalance.mockRejectedValue(new Error('boom'));
    const res = mkRes();
    await getCashBalance({ tenantId: 'T' }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.success).toBe(true);
    expect(body.data.balance).toBe(1000);
});

test('পুরনো হিসাব নিজেই ব্যর্থ হলে ৫০০ (আগের মতো)', async () => {
    query.mockReset();
    query.mockRejectedValue(new Error('db down'));
    const res = mkRes();
    await getCashBalance({ tenantId: 'T' }, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(resolveCashBalance).not.toHaveBeenCalled();
});
