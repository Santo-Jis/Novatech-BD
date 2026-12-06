/**
 * কম-নগদে "ছাড়" কমিশনযোগ্য বিক্রি কমায়:
 *   ৩০২৫ টাকার নগদ বিক্রি, ২৫ ছাড় (অপেক্ষায়/অনুমোদিত) → commissionable ৩০০০।
 *   নামঞ্জুর হলে বাদ যায় না (ঘাটতি SR-এর নিজের)।
 */
jest.mock('../config/db', () => ({ query: jest.fn() }));
jest.mock('../config/tenantScopedDb', () => {
    const clientQuery = jest.fn();
    const withTenantScope = jest.fn(async (tenantId, cb) => cb({ query: clientQuery }));
    return { withTenantScope, __clientQuery: clientQuery };
});

const { query } = require('../config/db');
const { __clientQuery: rlsQuery } = require('../config/tenantScopedDb');
const { getDailyCommissionBreakdown } = require('../services/commission.service');

const run = async (status) => {
    query.mockImplementation(async (sql) => {
        if (sql.includes('FROM sales_transactions st')) return { rows: [{
            id: 's1', invoice_number: 'INV-1', payment_method: 'cash',
            total_amount: 3025, net_amount: 3025, cash_received: 3000,
            short_discount: 25, short_discount_status: status,
            at: '2026-12-05T04:00:00Z', shop_name: 'Shop',
        }] };
        if (sql.includes('FROM collections co'))     return { rows: [] };
        if (sql.includes('FROM credit_payments cp')) return { rows: [] };
        if (sql.includes('FROM commission'))         return { rows: [] };
        if (sql.includes('commission_rate_override')) return { rows: [{ commission_rate_override: null }] };
        return { rows: [] };
    });
    rlsQuery.mockResolvedValue({ rows: [{ rate: 2 }] });
    return getDailyCommissionBreakdown('w1', '2026-12-05', 't1');
};

beforeEach(() => { query.mockReset(); rlsQuery.mockReset(); });

describe('কমিশন — কম-নগদে ছাড়', () => {
    test('অপেক্ষায় থাকা ছাড় বাদ → ৩০০০', async () => {
        const r = await run('pending');
        expect(r.entries[0].commissionable).toBe(3000);
    });
    test('অনুমোদিত ছাড় বাদ → ৩০০০', async () => {
        const r = await run('approved');
        expect(r.entries[0].commissionable).toBe(3000);
    });
    test('নামঞ্জুর ছাড় বাদ যায় না → ৩০২৫', async () => {
        const r = await run('rejected');
        expect(r.entries[0].commissionable).toBe(3025);
    });
    test('ছাড় ছাড়া বিক্রি আগের মতোই → ৩০২৫', async () => {
        const r = await run(null);
        expect(r.entries[0].commissionable).toBe(3025);
    });
});
