const { buildReminder } = require('../services/billReminder.helpers');
const base = { today: '2026-12-25', cash: 100000, bills: [], templates: [], supplier: {}, salary: [], money: n => `৳${n}` };
const kisti = { expense_type: 'কিস্তি', amount: '7500', day_of_month: 28, is_active: true, skip_months: [], start_date: '2026-11-28', end_date: null };

test('কিছু বাকি না থাকলে ও ক্যাশ যথেষ্ট হলে বার্তা নেই', () => expect(buildReminder(base)).toBeNull());
test('৩ দিন আগে কিস্তি জানায়, মেয়াদোত্তীর্ণ আগে থাকে', () => {
    const r = buildReminder({ ...base, templates: [kisti], supplier: { overdue: 500 } });
    expect(r.body.split('\n')[0]).toContain('সাপ্লায়ার');
    expect(r.body).toContain('কিস্তি: ৳7500 (2026-12-28)');
});
test('মুক্ত ক্যাশ ঋণাত্মক হলে ঘাটতি জানায়', () =>
    expect(buildReminder({ ...base, cash: 0, supplier: { due_soon: 550 } }).body).toContain('ঘাটতি ৳550'));
test('বাজেটের ৮০% ও তারিখওয়ালা ধার বার্তায় আসে', () => {
    const r = buildReminder({ ...base, budgets: [{ name: 'যাতায়াত', pct: 85 }], loans: [{ name: 'রহিম', balance: 8000, loan_due_date: '2026-12-26' }] });
    expect(r.body).toContain('ধার: রহিম');
    expect(r.body).toContain('যাতায়াত 85%');
});
