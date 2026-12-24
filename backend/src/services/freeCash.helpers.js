// pure হিসাব (DB/নেটওয়ার্ক নেই)। তারিখ 'YYYY-MM-DD'।
const addDays = (ymd, n) => new Date(Date.parse(ymd) + n * 86400000).toISOString().slice(0, 10);

// অগ্রাধিকার: ১ মেয়াদোত্তীর্ণ, ২ কিস্তি ও বেতন, ৩ ভাড়া/বিল/সাপ্লায়ার, ৪ অন্যান্য
const rankOf = (name, overdue) =>
    overdue ? 1 : /কিস্তি|বেতন/.test(name) ? 2 : /ভাড়া|বিল|সাপ্লায়ার/.test(name) ? 3 : 4;

// আগামী `days` দিনে যে নিয়মিত খরচ উঠবে (এখনো ওঠেনি)
const upcomingBills = (templates, today, days = 7) => templates.flatMap((t) => {
    if (!t.is_active) return [];
    for (let i = 0; i <= days; i++) {
        const date = addDays(today, i);
        const month = date.slice(0, 7);
        if (Number(date.slice(8)) !== Number(t.day_of_month)) continue;
        if (date < t.start_date || (t.end_date && date > t.end_date)) continue;
        if ((t.skip_months || []).includes(month)) continue;
        if (String(t.last_generated_date || '').slice(0, 7) === month) continue;
        return [{ name: t.expense_type, date, amount: Number(t.amount) }];
    }
    return [];
});

const buildFreeCash = ({ today, cash, bills = [], templates = [], supplier = {}, salary = [], loans = [] }) => {
    const limit = addDays(today, 7);
    const dated = [
        ...bills.map(b => ({ kind: 'bill', name: b.name, date: b.date, amount: Number(b.amount) })),
        ...upcomingBills(templates, today).map(b => ({ kind: 'recurring', ...b })),
        ...salary.filter(s => s.due_date <= limit)
            .map(s => ({ kind: 'salary', name: `বেতন ${s.month}/${s.year}`, date: s.due_date, amount: Number(s.amount) })),
        ...loans.filter(l => Number(l.balance) > 0 && l.loan_due_date && l.loan_due_date <= limit)
            .map(l => ({ kind: 'loan', name: `ধার: ${l.name}`, date: l.loan_due_date, amount: Number(l.balance) })),
    ].map(i => ({ ...i, overdue: i.date < today }));
    const items = [
        ...dated,
        { kind: 'supplier', name: 'সাপ্লায়ার', date: null, amount: Number(supplier.overdue || 0), overdue: true },
        { kind: 'supplier', name: 'সাপ্লায়ার', date: null, amount: Number(supplier.due_soon || 0), overdue: false },
    ].filter(i => i.amount > 0)
        .sort((a, b) => rankOf(a.name, a.overdue) - rankOf(b.name, b.overdue)
            || String(a.date || '9').localeCompare(String(b.date || '9')));

    const total = Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100;
    const free = Math.round((cash - total) * 100) / 100;
    // শুক্রবার বাদে কর্মদিবস
    const workDays = Array.from({ length: 8 }, (_, i) => addDays(today, i))
        .filter(d => new Date(d).getUTCDay() !== 5).length;
    const later = salary.filter(s => s.due_date > limit && Number(s.amount) > 0);
    return { today, cash, total, free, per_day: free < 0 ? Math.ceil(-free / workDays) : 0, items, later };
};

module.exports = { buildFreeCash, upcomingBills, rankOf, addDays };
