// দেনার রিমাইন্ডারের pure হিসাব (FreeCashCard-এর সাথে একই নিয়ম)
const addDays = (ymd, n) => new Date(Date.parse(ymd) + n * 86400000).toISOString().slice(0, 10);

// অগ্রাধিকার: ১ মেয়াদোত্তীর্ণ, ২ কিস্তি ও বেতন, ৩ ভাড়া/বিল/সাপ্লায়ার, ৪ অন্যান্য
const rankOf = (name, overdue) =>
    overdue ? 1 : /কিস্তি|বেতন/.test(name) ? 2 : /ভাড়া|বিল|সাপ্লায়ার/.test(name) ? 3 : 4;

const upcoming = (templates, today, days) => templates.flatMap((t) => {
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

const buildReminder = ({ today, cash, bills, templates, supplier, salary, money, loans = [], budgets = [] }) => {
    const all = [
        ...bills.map(b => ({ name: b.name, date: b.date, amount: Number(b.amount) })),
        ...upcoming(templates, today, 7),
        ...salary.filter(s => s.due_date <= addDays(today, 7))
            .map(s => ({ name: `বেতন ${s.month}/${s.year}`, date: s.due_date, amount: Number(s.amount) })),
        ...loans.filter(l => l.loan_due_date && l.loan_due_date <= addDays(today, 7))
            .map(l => ({ name: `ধার: ${l.name}`, date: l.loan_due_date, amount: Number(l.balance) })),
    ].map(i => ({ ...i, overdue: i.date < today }));
    if (Number(supplier.overdue) > 0) all.push({ name: 'সাপ্লায়ার', date: today, amount: Number(supplier.overdue), overdue: true });
    const items = all.filter(i => i.amount > 0);

    const total = items.reduce((s, i) => s + i.amount, 0) + Number(supplier.due_soon || 0);
    const free = cash - total;
    const urgentItems = items
        .filter(i => i.overdue || i.date <= addDays(today, 3))
        .sort((a, b) => rankOf(a.name, a.overdue) - rankOf(b.name, b.overdue) || a.date.localeCompare(b.date));
    if (!urgentItems.length && free >= 0 && !budgets.length) return null;

    const lines = urgentItems.slice(0, 6).map((i, k) =>
        `${k + 1}. ${i.name}: ${money(i.amount)} (${i.overdue ? 'মেয়াদ পেরিয়েছে' : i.date})`);
    if (urgentItems.length > 6) lines.push(`আরও ${urgentItems.length - 6}টি`);
    if (free < 0) lines.push(`মুক্ত ক্যাশে ঘাটতি ${money(-free)}`);
    budgets.forEach(b => lines.push(`বাজেট সতর্কতা: ${b.name} ${b.pct}%`));
    return { title: 'দেনা পরিশোধের রিমাইন্ডার', body: lines.join('\n'), urgent: free < 0 || urgentItems.some(i => i.overdue) };
};

module.exports = { buildReminder, rankOf, addDays };
