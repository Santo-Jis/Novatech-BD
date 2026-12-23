jest.mock('../config/db', () => ({ query: jest.fn() }));
const { rankCustomers } = require('../services/collectionPriority.service');

test('পুরনো → সীমা পূর্ণ → ৩১–৬০ দিন → বাকিরা', () => {
    const row = (id, amount, limit, oldest) => ({ id, shop_name: id, current_credit: amount, credit_limit: limit, oldest });
    const out = rankCustomers([
        row('new', 9000, 20000, '2026-12-20'), row('mid', 1000, 20000, '2026-11-10'),
        row('full', 5000, 5000, '2026-12-20'), row('old', 500, 20000, '2026-09-01'),
    ], '2026-12-23');
    expect(out.map(r => r.id)).toEqual(['old', 'full', 'mid', 'new']);
});
