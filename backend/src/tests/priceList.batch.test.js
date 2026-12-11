// P2-4: priceList N+1 → set-based। আচরণ অপরিবর্তিত + কুয়েরি সংখ্যা স্থির।
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
const mockQuery = jest.fn();
const mockClientQuery = jest.fn();
jest.mock('../config/db', () => ({
  query: (...a) => mockQuery(...a),
  withTransaction: async (fn) => fn({ query: (...a) => mockClientQuery(...a) }),
}));

const {
  setPriceListItems, addPriceListAreas, addPriceListCustomers,
  removePriceListItem, removePriceListArea, removePriceListCustomer,
} = require('../controllers/priceList.controller');

const mkRes = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const mkReq = (body) => ({ params: { id: 'pl1' }, tenantId: 't1', body });

beforeEach(() => { mockQuery.mockReset(); mockClientQuery.mockReset(); });

describe('setPriceListItems', () => {
  beforeEach(() => mockQuery.mockResolvedValue({ rows: [{ id: 'pl1' }] }));

  test('১০০ সারি = ১টাই INSERT', async () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ product_id: `p${i}`, price: i + 1 }));
    const res = mkRes();
    await setPriceListItems(mkReq({ items }), res);
    expect(mockClientQuery).toHaveBeenCalledTimes(1);
    const [, params] = mockClientQuery.mock.calls[0];
    expect(params[1]).toHaveLength(100);
    expect(params[2]).toHaveLength(100);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('খারাপ সারি স্কিপ হয় (দাম ঋণাত্মক/NaN/product_id নেই)', async () => {
    const items = [
      { product_id: 'a', price: 5 }, { product_id: 'b', price: -1 },
      { product_id: 'c', price: 'abc' }, { price: 3 }, { product_id: 'd', price: '7.5' },
    ];
    await setPriceListItems(mkReq({ items }), mkRes());
    const [, params] = mockClientQuery.mock.calls[0];
    expect(params[1]).toEqual(['a', 'd']);
    expect(params[2]).toEqual([5, 7.5]);
  });

  test('একই product_id দুইবার এলে শেষটা জেতে', async () => {
    const items = [{ product_id: 'a', price: 1 }, { product_id: 'b', price: 2 }, { product_id: 'a', price: 9 }];
    await setPriceListItems(mkReq({ items }), mkRes());
    const [, params] = mockClientQuery.mock.calls[0];
    expect(params[1]).toEqual(['a', 'b']);
    expect(params[2]).toEqual([9, 2]);
  });

  test('সব সারি অবৈধ হলে কোনো write নয়, তবু 200 (আগের মতো)', async () => {
    const res = mkRes();
    await setPriceListItems(mkReq({ items: [{ product_id: 'a', price: -5 }] }), res);
    expect(mockClientQuery).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('অন্য tenant-এর তালিকা হলে 404, কিছু লেখা হয় না', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = mkRes();
    await setPriceListItems(mkReq({ items: [{ product_id: 'a', price: 1 }] }), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockClientQuery).not.toHaveBeenCalled();
  });
});

describe('addPriceListAreas', () => {
  test('N টা route = মালিকানা যাচাই + ১টা INSERT', async () => {
    mockQuery.mockResolvedValue({ rows: [{ '?column?': 1 }] });
    const res = mkRes();
    await addPriceListAreas(mkReq({ route_ids: ['r1', 'r2', 'r3', 'r4'] }), res);
    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(mockQuery.mock.calls[1][0]).toMatch(/r\.tenant_id = \$3/);   // 🔒 শুধু নিজের tenant-এর রুট
    expect(mockQuery.mock.calls[1][1]).toEqual(['pl1', ['r1', 'r2', 'r3', 'r4'], 't1']);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('🔒 অন্য tenant-এর তালিকা হলে 404, কিছু লেখা হয় না', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = mkRes();
    await addPriceListAreas(mkReq({ route_ids: ['r1'] }), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockQuery).toHaveBeenCalledTimes(1); // শুধু যাচাইয়ের SELECT
  });
});

describe('🔒 remove* — মালিকানা যাচাই', () => {
  const cases = [
    ['removePriceListItem', removePriceListItem, { id: 'pl1', productId: 'p1' }, /DELETE FROM price_list_items/],
    ['removePriceListArea', removePriceListArea, { id: 'pl1', routeId: 'r1' }, /DELETE FROM price_list_areas/],
    ['removePriceListCustomer', removePriceListCustomer, { id: 'pl1', customerId: 'c1' }, /DELETE FROM price_list_customers/],
  ];
  test.each(cases)('%s: অন্য tenant-এর তালিকায় 404, DELETE চলে না', async (_n, fn, params) => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = mkRes();
    await fn({ params, tenantId: 't1' }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).not.toMatch(/DELETE/);
  });
  test.each(cases)('%s: নিজের তালিকায় আগের মতো 200', async (_n, fn, params, re) => {
    mockQuery.mockResolvedValue({ rows: [{ '?column?': 1 }] });
    const res = mkRes();
    await fn({ params, tenantId: 't1' }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockQuery.mock.calls[1][0]).toMatch(re);
  });
});

describe('addPriceListCustomers', () => {
  test('N জন কাস্টমার = transaction-এ ২টা কুয়েরি (DELETE+INSERT)', async () => {
    mockQuery.mockResolvedValue({ rows: [{ channel: 'retail' }] });
    const res = mkRes();
    await addPriceListCustomers(mkReq({ customer_ids: ['c1', 'c2', 'c3'] }), res);
    expect(mockClientQuery).toHaveBeenCalledTimes(2);
    const [delSql, delParams] = mockClientQuery.mock.calls[0];
    expect(delSql).toMatch(/DELETE FROM price_list_customers/);
    expect(delSql).toMatch(/pl\.tenant_id = \$3/); // tenant সীমা বজায়
    expect(delParams).toEqual([['c1', 'c2', 'c3'], 'retail', 't1']);
    expect(mockClientQuery.mock.calls[1][0]).toMatch(/INSERT INTO price_list_customers/);
    expect(mockClientQuery.mock.calls[1][0]).toMatch(/c\.tenant_id = \$3/); // 🔒 শুধু নিজের tenant-এর কাস্টমার
    expect(mockClientQuery.mock.calls[1][1]).toEqual(['pl1', ['c1', 'c2', 'c3'], 't1']);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('তালিকা না পেলে 404, কিছু লেখা হয় না', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = mkRes();
    await addPriceListCustomers(mkReq({ customer_ids: ['c1'] }), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockClientQuery).not.toHaveBeenCalled();
  });
});
