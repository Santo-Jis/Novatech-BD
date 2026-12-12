/**
 * commission.recalc.test.js
 * ─────────────────────────────────────────────────────────────
 * ধাপ ২-এর ফিক্সগুলোর টেস্ট:
 *  1. রাতের জব ডিফল্টে "গতকাল" (BD) হিসাব করে, "আজ" নয়
 *  2. দিনের commissionable বিক্রয় শূন্য হলে আগের unpaid কমিশন শূন্য হয়
 * ─────────────────────────────────────────────────────────────
 */

jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../config/tenantScopedDb', () => {
    const clientQuery = jest.fn();
    const withTenantScope = jest.fn(async (tenantId, cb) => cb({ query: clientQuery }));
    return { withTenantScope, __clientQuery: clientQuery };
});
jest.mock('../services/commissionLedger.service', () => ({
    recordDailyEarnDelta: jest.fn().mockResolvedValue(null),
}));
jest.mock('../services/firebase.notify', () => ({ firebaseNotify: jest.fn() }));
jest.mock('node-cron', () => ({ schedule: jest.fn() }), { virtual: true });

const { query } = require('../config/db');
const { __clientQuery: rlsQuery } = require('../config/tenantScopedDb');
const { recordDailyEarnDelta } = require('../services/commissionLedger.service');

beforeEach(() => {
    jest.clearAllMocks();
    rlsQuery.mockReset();
});

// ─── ১. জবের তারিখ ───────────────────────────────────────────
describe('getBDDate — রাতের জবের ডিফল্ট তারিখ', () => {
    afterEach(() => jest.useRealTimers());

    test('রাত ১২:০০:০৫ BD-তে গতকাল = যে দিনটা এইমাত্র শেষ হলো', () => {
        jest.useFakeTimers();
        // ২০২৬-১২-১০ ০০:০০:০৫ BD = ২০২৬-১২-০৯ ১৮:০০:০৫ UTC
        jest.setSystemTime(new Date('2026-12-09T18:00:05Z'));
        const { getBDDate } = require('../jobs/commission.job');
        expect(getBDDate(0)).toBe('2026-12-10');   // নতুন দিন (এটাই আগে ভুলে ধরা হতো)
        expect(getBDDate(-1)).toBe('2026-12-09');  // সঠিক: গতকাল
    });

    test('মাস/বছর পেরোলেও ঠিক থাকে', () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-12-31T18:00:00Z')); // BD: ২০২৭-০১-০১ ০০:০০
        const { getBDDate } = require('../jobs/commission.job');
        expect(getBDDate(-1)).toBe('2026-12-31');
    });

    test('runDailyCommissionJob() তারিখ না দিলে গতকাল ব্যবহার করে', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-12-09T18:00:05Z'));
        query.mockResolvedValue({ rows: [] }); // কোনো tenant নেই
        const { runDailyCommissionJob } = require('../jobs/commission.job');
        const logger = require('../config/logger');
        await runDailyCommissionJob();
        expect(logger.info.mock.calls.some(c => String(c[0]).includes('2026-12-09'))).toBe(true);
        expect(logger.info.mock.calls.some(c => String(c[0]).includes('2026-12-10'))).toBe(false);
    });
});

// ─── ২. বিক্রয় শূন্য হলে পুরনো কমিশন শূন্য ──────────────────
describe('updateCommissionRealtime — শূন্য বিক্রয়', () => {
    const { updateCommissionRealtime } = require('../services/commission.service');

    function emptyDay() {
        // product-rate নেই + sales/collections/credit_payments সব খালি
        query.mockImplementation(async (sql) => {
            if (/sr_product_commission_rates/.test(sql)) return { rows: [] };
            return { rows: [{ total: 0 }] };
        });
    }

    test('আগে জমা unpaid কমিশন থাকলে শূন্য করে + ledger-এ ডেল্টা লেখে', async () => {
        emptyDay();
        rlsQuery.mockResolvedValue({ rowCount: 1 });
        const r = await updateCommissionRealtime('w1', '2026-12-09', 't1');
        expect(r).toEqual({ rate: 0, amount: 0, totalSales: 0 });
        const sql = rlsQuery.mock.calls[0][0];
        expect(sql).toMatch(/UPDATE commission/);
        expect(sql).toMatch(/paid = false/);          // paid=true ছোঁয়া হয় না
        expect(recordDailyEarnDelta).toHaveBeenCalledWith(
            expect.objectContaining({ newAmount: 0, newTotalSales: 0, userId: 'w1', date: '2026-12-09' })
        );
    });

    test('জমা কিছুই না থাকলে ledger-এ কিছু লেখে না', async () => {
        emptyDay();
        rlsQuery.mockResolvedValue({ rowCount: 0 });
        await updateCommissionRealtime('w1', '2026-12-09', 't1');
        expect(recordDailyEarnDelta).not.toHaveBeenCalled();
    });
});
