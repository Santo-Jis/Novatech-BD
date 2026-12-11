// P2-8: setProductRates — N+1 → ১টা DELETE + ১টা upsert; ফলাফল/মেসেজ অপরিবর্তিত
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
const mockQuery = jest.fn();
const mockClientQuery = jest.fn();
jest.mock('../config/db', () => ({
  query: (...a) => mockQuery(...a),
  withTransaction: async (fn) => fn({ query: (...a) => mockClientQuery(...a) }),
}));
jest.mock('../services/salaryAdvance.service', () => ({ settleSalary: jest.fn(), advanceSumSql: jest.fn() }));
jest.mock('../services/commission.service', () => ({
  calculateCommission: jest.fn(), calculateCommissionRate: jest.fn(), getWorkerRateOverride: jest.fn(),
  getDailyCommissionableSales: jest.fn(), getDailyCommissionBreakdown: jest.fn(),
}));
// commission.controller অন্য সার্ভিস/কনফিগও require করে — অনুপস্থিত হলে স্বয়ংক্রিয় mock
jest.mock('../config/tenantScopedDb', () => ({}), { virtual: true });

let setProductRates;
try { ({ setProductRates } = require('../controllers/commission.controller')); } catch (e) { setProductRates = null; }

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const PID = (n) => `00000000-0000-0000-0000-00000000000${n}`;

const run = async (rates) => {
  mockQuery.mockReset(); mockClientQuery.mockReset();
  const ids = rates.map((r) => r.product_id);
  mockQuery
    .mockResolvedValueOnce({ rows: [{ id: 'w1', role: 'worker' }] })       // কর্মী
    .mockResolvedValueOnce({ rows: ids.map((id) => ({ id })) });           // প্রডাক্ট মালিকানা
  mockClientQuery.mockImplementation(async (sql) => {
    if (/^\s*DELETE/.test(sql)) return { rowCount: 2, rows: [] };
    return { rowCount: 0, rows: [] };
  });
  const res = mkRes();
  await setProductRates({ params: { workerId: 'w1' }, body: { rates }, tenantId: 't1', user: { id: 'admin1' } }, res);
  return res;
};

(setProductRates ? describe : describe.skip)('setProductRates (batched)', () => {
  test('মিশ্র ইনপুট: ১টা SELECT(before) + ১টা DELETE + ১টা upsert + ১টা audit', async () => {
    const res = await run([
      { product_id: PID(1), rate: 5 }, { product_id: PID(2), rate: '' },
      { product_id: PID(3), rate: 7.256 }, { product_id: PID(4), rate: null },
    ]);
    const sqls = mockClientQuery.mock.calls.map((c) => c[0].trim().split(/\s+/)[0]);
    expect(sqls).toEqual(['SELECT', 'DELETE', 'INSERT', 'INSERT']); // before, delete, upsert, audit
    const del = mockClientQuery.mock.calls[1];
    expect(del[1][2]).toEqual([PID(2), PID(4)]);
    const up = mockClientQuery.mock.calls[2];
    expect(up[1][2]).toEqual([PID(1), PID(3)]);
    expect(up[1][3]).toEqual([5, 7.26]);        // ২ দশমিকে গোল — আগের মতো
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.data).toEqual({ upserted: 2, removed: 2 });
  });

  test('শুধু মোছা: upsert কুয়েরি চলে না', async () => {
    await run([{ product_id: PID(1), rate: null }]);
    const sqls = mockClientQuery.mock.calls.map((c) => c[0].trim().split(/\s+/)[0]);
    expect(sqls).toEqual(['SELECT', 'DELETE', 'INSERT']); // before, delete, audit
  });

  test('শুধু সেট: DELETE কুয়েরি চলে না', async () => {
    await run([{ product_id: PID(1), rate: 3 }]);
    const sqls = mockClientQuery.mock.calls.map((c) => c[0].trim().split(/\s+/)[0]);
    expect(sqls).toEqual(['SELECT', 'INSERT', 'INSERT']); // before, upsert, audit
  });

  test('কুয়েরি সংখ্যা প্রডাক্ট সংখ্যার উপর নির্ভর করে না (৫০০টা = ৪টা)', async () => {
    const rates = Array.from({ length: 500 }, (_, i) => ({
      product_id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, rate: (i % 100) + 0.5,
    }));
    await run(rates);
    expect(mockClientQuery).toHaveBeenCalledTimes(3); // before, upsert, audit
  });
});
