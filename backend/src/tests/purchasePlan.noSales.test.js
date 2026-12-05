jest.mock('../config/db', () => ({ query: jest.fn() }));
jest.mock('../services/planning.service', () => ({ analysisWindow: jest.fn(), getDataStart: jest.fn() }));
jest.mock('../services/seasonality.service', () => ({ getSeasonFactors: jest.fn() }));
const { planPurchase } = require('../services/purchasePlan.service');

const products = [
    { id: 'a', name: 'বিক্রি হয়', stock: 0, reorder_point: 30, cost_price: 100, price: 150 },
    { id: 'b', name: 'বিক্রি নেই', stock: 0, reorder_point: 10, cost_price: 100, price: 150 },
];
const base = { products, sold: new Map([['a', 60]]), srHand: new Map(), onOrder: new Map(), windowDays: 60, lead: 2, buffer: 3 };

test('ডিফল্ট: বিক্রি-নেই পণ্য তালিকায় আসে না', () => {
    const rows = planPurchase(base);
    expect(rows.map(r => r.id)).toEqual(['a']);
    expect(rows[0].need).toBe(5);            // ১/দিন × ৫ দিন
});
test('includeNoSales=true: সীমা×২ − সরবরাহ, "সীমার নিচে" সবার শেষে', () => {
    const rows = planPurchase({ ...base, includeNoSales: true });
    expect(rows.map(r => r.id)).toEqual(['a', 'b']);
    expect(rows[1]).toMatchObject({ urgency: 'reorder', need: 20 });
});
