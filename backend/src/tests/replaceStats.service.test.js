// replaceStats.service — আসল রিপ্লেস হার (শুধু তথ্য)
const { computeReplaceStats, sumQty, getReplaceStats } = require('../services/replaceStats.service');

describe('computeReplaceStats', () => {
    test('যথেষ্ট বিক্রি → হার ২ দশমিকে', () => {
        const r = computeReplaceStats({ soldQty: 420, replacedQty: 13 });
        expect(r).toMatchObject({ enough_data: true, rate_pct: 3.1, sold_qty: 420, replaced_qty: 13, window_months: 12 });
    });
    test('বিক্রি ১০০-এর কম → হার null ("ডেটা কম"), ০% নয়', () => {
        const r = computeReplaceStats({ soldQty: 20, replacedQty: 0 });
        expect(r.enough_data).toBe(false);
        expect(r.rate_pct).toBeNull();
    });
    test('ঠিক ১০০ পিস → হার দেখায়; রিপ্লেস ০ হলে ০', () => {
        const r = computeReplaceStats({ soldQty: 100, replacedQty: 0 });
        expect(r).toMatchObject({ enough_data: true, rate_pct: 0 });
    });
    test('অবৈধ/ফাঁকা ইনপুট ক্র্যাশ করে না', () => {
        expect(computeReplaceStats({}).rate_pct).toBeNull();
    });
});

describe('sumQty', () => {
    const rows = [
        { items: [{ product_id: 'p1', qty: 5 }, { product_id: 'p2', qty: 9 }, { product_id: 'p1', qty: '3' }] },
        { items: JSON.stringify([{ product_id: 'p1', qty: 2 }]) },
        { items: 'not-json' },
        { items: [{ product_id: 'p1', qty: -4 }, { product_id: null, qty: 7 }] },
    ];
    test('একই পণ্যের সব লাইন/সারি যোগ; অবৈধ বাদ', () => {
        expect(sumQty(rows, 'p1')).toBe(10);
        expect(sumQty(rows, 'p2')).toBe(9);
        expect(sumQty(rows, 'p3')).toBe(0);
    });
});

describe('getReplaceStats (মক DB)', () => {
    test('tenant_id দিয়ে ফিল্টার ও rejected বাদ; ফল হিসাব হয়', async () => {
        const calls = [];
        const run = jest.fn(async (sql, params) => {
            calls.push({ sql, params });
            if (/FROM sales_transactions/.test(sql)) return { rows: [{ items: [{ product_id: 'p1', qty: 200 }] }, { items: [{ product_id: 'p1', qty: 50 }] }] };
            return { rows: [{ items: [{ product_id: 'p1', qty: 5 }] }] };
        });
        const r = await getReplaceStats(run, { tenantId: 't1', productId: 'p1' });
        expect(r).toMatchObject({ enough_data: true, sold_qty: 250, replaced_qty: 5, rate_pct: 2 });
        expect(calls).toHaveLength(2);
        expect(calls[0].params[0]).toBe('t1');
        expect(calls[1].params[0]).toBe('t1');
        expect(calls[1].params[2]).not.toContain('rejected');
        expect(calls[1].params[2]).toEqual(['pending', 'approved', 'completed']);
        expect(calls[1].sql).toMatch(/type = 'replacement'/);
    });
});
