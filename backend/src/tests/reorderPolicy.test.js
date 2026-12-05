jest.mock('../config/db', () => ({ query: jest.fn() }));
const { query } = require('../config/db');
const rp = require('../services/reorderPolicy.service');

const auto = (cover_days, velocity_days = 60) => ({ mode: 'auto', cover_days, velocity_days });

describe('effectiveReorderPoint', () => {
    test('manual মোডে হাতে লেখা সীমাই', () => {
        expect(rp.effectiveReorderPoint({ manual: 30, sold: 67, policy: { mode: 'manual', cover_days: 5, velocity_days: 60 } })).toBe(30);
        expect(rp.effectiveReorderPoint({ manual: null, sold: 0, policy: null })).toBe(0);
    });
    test('auto: গড় বিক্রি × N, ওপরে রাউন্ড', () => {
        // ৬৭ পিস/৬০ দিন = ১.১১৬/দিন → ৫ দিনে ৫.৫৮ → ৬ ; ৩০ দিনে ৩৩.৫ → ৩৪
        expect(rp.effectiveReorderPoint({ manual: 30, sold: 67, policy: auto(5) })).toBe(6);
        expect(rp.effectiveReorderPoint({ manual: 30, sold: 67, policy: auto(30) })).toBe(34);
    });
    test('auto: বিক্রি নেই → ম্যানুয়াল fallback', () => {
        expect(rp.effectiveReorderPoint({ manual: 7, sold: 0, policy: auto(14) })).toBe(7);
    });
    test('auto: নতুন ডেটা (১০ দিনের জানালা) গতি ঠিকভাবে ধরে', () => {
        expect(rp.effectiveReorderPoint({ manual: 0, sold: 20, policy: auto(7, 10) })).toBe(14);
    });
});

describe('reorderPointSql', () => {
    test('manual → শুধু COALESCE কলাম', () => {
        expect(rp.reorderPointSql({ mode: 'manual' }, 'p.reorder_point', 'x')).toBe('COALESCE(p.reorder_point,0)');
    });
    test('auto → CASE, পূর্ণসংখ্যা লিটারেল', () => {
        const sql = rp.reorderPointSql(auto(14), 'p.reorder_point', 'COALESCE(s.q60,0)');
        expect(sql).toContain('CEIL(COALESCE(s.q60,0)::numeric / 60 * 14)');
    });
    test('ইনজেকশন-চেষ্টা: অবৈধ দিন ডিফল্টে নামে', () => {
        const sql = rp.reorderPointSql({ mode: 'auto', cover_days: "1; DROP TABLE x", velocity_days: "9;--" }, 'p.reorder_point', 's');
        expect(sql).not.toMatch(/DROP|--/);
    });
});

describe('sanitizeDays / velocityDaysFor', () => {
    test('সীমা', () => {
        expect(rp.sanitizeDays(0)).toBe(14);
        expect(rp.sanitizeDays(366)).toBe(14);
        expect(rp.sanitizeDays('45')).toBe(45);
    });
    test('জানালা ১..৬০', () => {
        expect(rp.velocityDaysFor('2026-12-01', '2026-12-05')).toBe(5);
        expect(rp.velocityDaysFor('2026-01-01', '2026-12-05')).toBe(60);
        expect(rp.velocityDaysFor(null, '2026-12-05')).toBe(60);
    });
});

describe('getReorderPolicy / saveReorderPolicy', () => {
    beforeEach(() => query.mockReset());
    test('সেটিং না থাকলে ডিফল্ট = ডেলিভারি+নিরাপত্তা দিন', async () => {
        query.mockResolvedValueOnce({ rows: [{ key: 'purchase_lead_days', value: '2' }, { key: 'purchase_buffer_days', value: '3' }] })
             .mockResolvedValueOnce({ rows: [{ d: '2026-01-01' }] });
        const p = await rp.getReorderPolicy('t1');
        expect(p).toMatchObject({ mode: 'manual', cover_days: 5, cover_days_is_default: true, velocity_days: 60 });
    });
    test('স্পষ্ট সেটিং অগ্রাধিকার পায়', async () => {
        query.mockResolvedValueOnce({ rows: [{ key: 'reorder_mode', value: 'auto' }, { key: 'reorder_cover_days', value: '30' }] })
             .mockResolvedValueOnce({ rows: [{ d: null }] });
        expect(await rp.getReorderPolicy('t1')).toMatchObject({ mode: 'auto', cover_days: 30, cover_days_is_default: false });
    });
    test('অবৈধ ইনপুটে ৪০০', async () => {
        for (const body of [{ mode: 'x', cover_days: 10 }, { mode: 'auto', cover_days: 0 }, { mode: 'auto', cover_days: 400 }, {}]) {
            await expect(rp.saveReorderPolicy({ body, user: { id: 1 }, tenantId: 't' })).rejects.toMatchObject({ status: 400 });
        }
        expect(query).not.toHaveBeenCalled();
    });
    test('বৈধ ইনপুটে upsert ×২ + audit + নতুন নীতি ফেরত', async () => {
        query.mockResolvedValue({ rows: [] });
        await rp.saveReorderPolicy({ body: { mode: 'auto', cover_days: 21 }, user: { id: 1 }, tenantId: 't' });
        const sqls = query.mock.calls.map(c => c[0]);
        expect(sqls.filter(s => s.includes('ON CONFLICT')).length).toBe(2);
        expect(sqls.some(s => s.includes('audit_logs'))).toBe(true);
    });
});
