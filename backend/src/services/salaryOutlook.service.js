// মুক্ত ক্যাশের জন্য অপরিশোধিত বেতন: গত মাস ও চলতি মাস (আনুমানিক)।
// হিসাব বেতন রিমাইন্ডারের মতোই; সাথে Manager ও বেতনভুক্ত Admin-ও ধরা হয়।
const { query } = require('../config/db');
const { getSettings } = require('./attendance.service');
const { settleSalary } = require('./salaryAdvance.service');
const { UNPAID_SQL } = require('../jobs/unpaidSalaryReminder.job');
const { dhakaParts, previousMonth, parseDueDay } = require('./unpaidSalaryReminder.helpers');

const ALL_STAFF_SQL = UNPAID_SQL.replace(
    "u.role = 'worker'",
    "(u.role IN ('worker', 'manager') OR (u.role = 'admin' AND COALESCE(u.basic_salary, 0) > 0))");

const getSalaryOutlook = async (tenantId, now = new Date()) => {
    const today  = dhakaParts(now);
    const dueDay = parseDueDay((await getSettings(tenantId)).salary_due_day);
    const current = { year: today.year, month: today.month };
    const months = [previousMonth(today.year, today.month), current];

    return Promise.all(months.map(async ({ year, month }) => {
        const { rows } = await query(ALL_STAFF_SQL, [tenantId, month, year]);
        const amount = rows.reduce((sum, r) => sum + Math.max(0, Number(settleSalary({
            basic: r.basic_salary, commission: r.commission,
            attendanceDeduction: r.attendance_deduction,
            advance: r.advance_total, dues: r.outstanding_dues,
        }).netPayable) || 0), 0);
        // বেতন দেওয়ার তারিখ পরের মাসের salary_due_day
        const due = new Date(Date.UTC(year, month, dueDay)).toISOString().slice(0, 10);
        return { month, year, due_date: due, amount: Math.round(amount * 100) / 100 };
    }));
};

module.exports = { getSalaryOutlook };
