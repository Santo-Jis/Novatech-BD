// রিমাইন্ডারের বার্তা। হিসাব আসে freeCash থেকে — এখানে শুধু বাছাই ও লেখা।
const { addDays } = require('./freeCash.helpers');

const buildReminder = ({ outlook, budgets = [], money }) => {
    // items আগে থেকেই অগ্রাধিকার অনুযায়ী সাজানো
    const urgent = outlook.items.filter(i => i.overdue || (i.date && i.date <= addDays(outlook.today, 3)));
    if (!urgent.length && outlook.free >= 0 && !budgets.length) return null;

    const lines = urgent.slice(0, 6).map((i, k) =>
        `${k + 1}. ${i.name}: ${money(i.amount)} (${i.overdue ? 'মেয়াদ পেরিয়েছে' : i.date})`);
    if (urgent.length > 6) lines.push(`আরও ${urgent.length - 6}টি`);
    if (outlook.free < 0) lines.push(`মুক্ত ক্যাশে ঘাটতি ${money(-outlook.free)}`);
    budgets.forEach(b => lines.push(`বাজেট সতর্কতা: ${b.name} ${b.pct}%`));
    return { title: 'দেনা পরিশোধের রিমাইন্ডার', body: lines.join('\n'), urgent: outlook.free < 0 || urgent.some(i => i.overdue) };
};

module.exports = { buildReminder };
