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

// ─── ঝুঁকিপূর্ণ পণ্যের তালিকা ──────────────────────────────────
const { riskAdjustedMargin, buildRiskRow, getReplaceRisk } = require('../services/replaceStats.service');

describe('riskAdjustedMargin — সাপ্লায়ার ফেরত সহ', () => {
    const base = { price: 180, discount: 0, discountType: 'flat', cost: 80 };
    test('ফেরত ছাড়া: ১০০−৮০−(৮০×৫%) = ১৬', () => {
        const r = riskAdjustedMargin({ ...base, price: 100, replacePct: 5 });
        expect(r.loss).toBeCloseTo(4); expect(r.adjusted).toBeCloseTo(16);
    });
    test('৬০% ফেরত: ক্ষতি ৪ → ১.৬, লাভ ১৮.৪', () => {
        const r = riskAdjustedMargin({ ...base, price: 100, replacePct: 5, refundPct: 60 });
        expect(r.loss).toBeCloseTo(1.6); expect(r.adjusted).toBeCloseTo(18.4);
    });
    test('ফেরত ১০০% → ক্ষতি ০; সেট নেই → ০% ধরা', () => {
        expect(riskAdjustedMargin({ ...base, replacePct: 10, refundPct: 100 }).loss).toBe(0);
        expect(riskAdjustedMargin({ ...base, replacePct: 10, refundPct: null }).loss).toBeCloseTo(8);
    });
    test('রিপ্লেস% সেট না থাকলে adjusted = null; ছাড় (percent) বাদ যায়', () => {
        expect(riskAdjustedMargin({ ...base, replacePct: null }).adjusted).toBeNull();
        const r = riskAdjustedMargin({ price: 200, discount: 10, discountType: 'percent', cost: 100, replacePct: 0 });
        expect(r.sell).toBe(180); expect(r.nominal).toBe(80);
    });
});

describe('buildRiskRow — সতর্কতার পতাকা', () => {
    const prod = (o = {}) => ({ id: 'p1', name: 'X', sku: 'S', price: 100, discount: 0, discount_type: 'flat', cost_price: 80, warranty_months: 6, expected_replace_pct: 3, supplier_refund_pct: null, ...o });
    const st = (sold, repl) => computeReplaceStats({ soldQty: sold, replacedQty: repl });

    test('আসল ≥ অনুমান+২ → underestimated', () => {
        const r = buildRiskRow(prod(), st(200, 20));       // ১০%
        expect(r.flags).toContain('underestimated'); expect(r.gap_pp).toBe(7);
    });
    test('কাছাকাছি (গ্যাপ <২) → সতর্কতা নেই', () => {
        expect(buildRiskRow(prod(), st(200, 8)).flags).toEqual([]);          // ৪% বনাম ৩%
    });
    test('ডেটা কম → আসল-ভিত্তিক কোনো পতাকা নয়', () => {
        const r = buildRiskRow(prod(), st(20, 5));
        expect(r.actual_rate_pct).toBeNull(); expect(r.flags).toEqual([]); expect(r.adjusted_margin_at_actual).toBeNull();
    });
    test('আসল হারে লোকসান → loss_at_actual', () => {
        const r = buildRiskRow(prod({ price: 100, cost_price: 95 }), st(200, 40));   // ২০%: ১০০−৯৫−১৯ <০
        expect(r.flags).toContain('loss_at_actual');
    });
    test('অনুমানেই লোকসান → loss_at_estimate (ডেটা না থাকলেও)', () => {
        const r = buildRiskRow(prod({ price: 100, cost_price: 99, expected_replace_pct: 10 }), st(0, 0));
        expect(r.flags).toContain('loss_at_estimate');
    });
    test('অনুমান নেই কিন্তু আসল ≥২% → no_estimate', () => {
        const r = buildRiskRow(prod({ expected_replace_pct: null }), st(200, 10));
        expect(r.flags).toContain('no_estimate');
    });
    test('সাপ্লায়ার ফেরত লোকসান এড়ায়', () => {
        const noRefund = buildRiskRow(prod({ price: 100, cost_price: 95 }), st(200, 40));
        const refund   = buildRiskRow(prod({ price: 100, cost_price: 95, supplier_refund_pct: 100 }), st(200, 40));
        expect(noRefund.flags).toContain('loss_at_actual'); expect(refund.flags).not.toContain('loss_at_actual');
    });
});

describe('getReplaceRisk (মক DB)', () => {
    test('সতর্কতাওয়ালা আগে; tenant ফিল্টার; ২টা অ্যাগ্রিগেট কোয়েরি (পণ্য-প্রতি নয়)', async () => {
        const run = jest.fn(async (sql) => {
            if (/FROM products/.test(sql)) return { rows: [
                { id: 'a', name: 'A', sku: 'A', price: 100, discount: 0, discount_type: 'flat', cost_price: 80, warranty_months: 6, expected_replace_pct: 3, supplier_refund_pct: null },
                { id: 'b', name: 'B', sku: 'B', price: 100, discount: 0, discount_type: 'flat', cost_price: 80, warranty_months: 6, expected_replace_pct: 3, supplier_refund_pct: null },
            ] };
            if (/FROM sales_transactions/.test(sql)) return { rows: [{ pid: 'a', qty: '300' }, { pid: 'b', qty: '300' }] };
            return { rows: [{ pid: 'a', qty: '30' }, { pid: 'b', qty: '9' }] };   // a: ১০%, b: ৩%
        });
        const r = await getReplaceRisk(run, { tenantId: 't1' });
        expect(run).toHaveBeenCalledTimes(3);
        expect(run.mock.calls.every(([, p]) => p[0] === 't1')).toBe(true);
        expect(r.total_warranty_products).toBe(2);
        expect(r.flagged).toBe(1);
        expect(r.items.map(i => i.id)).toEqual(['a']);
        const all = await getReplaceRisk(run, { tenantId: 't1', onlyFlagged: false });
        expect(all.items).toHaveLength(2); expect(all.items[0].id).toBe('a');
    });
});
