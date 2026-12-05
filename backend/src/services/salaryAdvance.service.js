// অগ্রিম ও বকেয়া সহ নেট বেতন হিসাবের একমাত্র জায়গা।
// আগে অগ্রিম কাটে, তারপর বকেয়া — যতটুকু বেতনে কুলায় ততটুকুই।
// অগ্রিমের যে অংশ কুলায় না (carried) সেটা বেতন পরিশোধের সময় বকেয়ায় যায়।
const num = (v) => parseFloat(v || 0) || 0;

const settleSalary = ({ basic, commission, attendanceDeduction, advance, dues }) => {
    const available       = Math.max(0, num(basic) + num(commission) - num(attendanceDeduction));
    const advanceDeducted = Math.min(num(advance), available);
    const duesDeducted    = Math.min(num(dues), available - advanceDeducted);
    return {
        advanceDeducted,
        advanceCarried: num(advance) - advanceDeducted,
        duesDeducted,
        netPayable: available - advanceDeducted - duesDeducted,
    };
};

// SQL subquery: একজন কর্মীর এক মাসের মোট অগ্রিম
const advanceSumSql = (worker, month, year) =>
    `(SELECT COALESCE(SUM(sa.amount), 0) FROM salary_advances sa
       WHERE sa.worker_id = ${worker} AND sa.month = ${month} AND sa.year = ${year})`;

// মাস শেষ হওয়ার পরেই বেতন পাওনা হয় (Asia/Dhaka হিসাবে)।
// চলতি বা ভবিষ্যৎ মাসে শুধু অগ্রিম দেওয়া যায়, বেতন পরিশোধ করা যায় না।
const isMonthClosed = (month, year, now = new Date()) => {
    const [y, m] = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }).split('-').map(Number);
    return year < y || (year === y && month < m);
};

module.exports = { settleSalary, advanceSumSql, isMonthClosed };
