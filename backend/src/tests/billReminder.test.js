const { buildFreeCash } = require('../services/freeCash.helpers');
const { buildReminder } = require('../services/billReminder.helpers');
const money = n => `৳${n}`;
const free = (x = {}) => buildFreeCash({ today: '2026-12-25', cash: 100000, ...x });
const kisti = { expense_type: 'কিস্তি', amount: '7500', day_of_month: 28, is_active: true, skip_months: [], start_date: '2026-11-28', end_date: null };

test('মুক্ত ক্যাশ: সব দেনা বাদ যায়, মেয়াদোত্তীর্ণ আগে থাকে', () => {
    const r = free({ cash: 1000, templates: [kisti], supplier: { overdue: 500, due_soon: 50 },
        loans: [{ name: 'রহিম', balance: 8000, loan_due_date: '2026-12-26' }],
        salary: [{ month: 12, year: 2026, due_date: '2027-01-10', amount: 4000 }] });
    expect(r.total).toBe(16050);
    expect(r.free).toBe(-15050);
    expect(r.items[0]).toMatchObject({ name: 'সাপ্লায়ার', overdue: true });
    expect(r.items[1].name).toBe('কিস্তি');
    expect(r.later).toHaveLength(1);
});
test('বাদ দেওয়া মাস ধরা হয় না', () =>
    expect(free({ templates: [{ ...kisti, skip_months: ['2026-12'] }] }).items).toEqual([]));
test('কিছু বাকি না থাকলে বার্তা নেই', () => expect(buildReminder({ outlook: free(), money })).toBeNull());
test('রিমাইন্ডারে কার্ডের একই অঙ্ক ও বাজেট সতর্কতা', () => {
    const outlook = free({ cash: 0, templates: [kisti] });
    const r = buildReminder({ outlook, money, budgets: [{ name: 'যাতায়াত', pct: 85 }] });
    expect(r.body).toContain('কিস্তি: ৳7500 (2026-12-28)');
    expect(r.body).toContain(`ঘাটতি ৳${-outlook.free}`);
    expect(r.body).toContain('যাতায়াত 85%');
});
