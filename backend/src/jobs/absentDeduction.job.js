const cron   = require('node-cron');
const logger = require('../config/logger');
const { query } = require('../config/db');
const { getSettings } = require('../services/attendance.service');

// ============================================================
// Absent Deduction Job
// ছুটির আবেদন ছাড়া অনুপস্থিত থাকলে সেই দিনের বেতন (মূল বেতন / ২৬) কাটে।
//
// চালু করতে system_settings-এ tenant অনুযায়ী দিন:
//   absent_deduction_start_date = 'YYYY-MM-DD'
// এই সেটিং না থাকলে কিছুই কাটা হয় না। এর আগের দিন কখনো ধরা হয় না।
//
// বাদ: সাপ্তাহিক ছুটি (টিম override সহ), holidays, যোগদানের আগের দিন,
// pending বা approved ছুটির আবেদন, যে দিনের হাজিরা রেকর্ড আছে,
// আর যে মাসের বেতন ইতিমধ্যে পরিশোধ হয়েছে।
// শুধু গতকাল পর্যন্ত (আজ নয়), সর্বোচ্চ আগের মাসের ১ তারিখ থেকে —
// server বন্ধ থাকায় miss হওয়া দিন পরের run-এ ধরা পড়ে।
// ============================================================

// $1=tenantId, $2=startDate, $3=default weekly off, $4=holidays
const INSERT_ABSENT_SQL = `
    INSERT INTO attendance (user_id, date, status, salary_deduction, tenant_id)
    SELECT u.id, d.day, 'absent', ROUND(COALESCE(u.basic_salary, 0) / 26), u.tenant_id
    FROM users u
    LEFT JOIN teams t ON t.id = u.team_id AND t.is_active = true
    CROSS JOIN LATERAL (
        SELECT g::date AS day
        FROM generate_series(
            GREATEST(
                $2::date,
                u.join_date,
                (date_trunc('month', NOW() AT TIME ZONE 'Asia/Dhaka') - INTERVAL '1 month')::date
            )::timestamp,
            ((NOW() AT TIME ZONE 'Asia/Dhaka')::date - 1)::timestamp,
            INTERVAL '1 day'
        ) g
    ) d
    WHERE u.tenant_id = $1
      AND u.role = 'worker'
      AND u.status = 'active'
      AND EXTRACT(DOW FROM d.day) <> COALESCE(t.weekly_off_day, $3::int)
      AND NOT (d.day::text = ANY($4::text[]))
      AND NOT EXISTS (
          SELECT 1 FROM leave_requests lr
          WHERE lr.user_id = u.id
            AND lr.status IN ('pending', 'approved')
            AND d.day BETWEEN lr.start_date AND lr.end_date
      )
      AND NOT EXISTS (
          SELECT 1 FROM salary_payments sp
          WHERE sp.worker_id = u.id
            AND sp.year  = EXTRACT(YEAR  FROM d.day)
            AND sp.month = EXTRACT(MONTH FROM d.day)
      )
    ON CONFLICT (user_id, date) DO NOTHING
`;

const runAbsentDeduction = async () => {
    try {
        const tenants = await query('SELECT id FROM tenants');
        for (const { id } of tenants.rows) {
            try {
                const settings  = await getSettings(id);
                const startDate = settings.absent_deduction_start_date;
                if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate || '')) continue;

                // holidays পড়া না গেলে error হবে, ছুটির দিনে ভুল করে টাকা কাটবে না
                const holidays = JSON.parse(settings.holidays || '[]');

                const result = await query(INSERT_ABSENT_SQL, [
                    id, startDate, parseInt(settings.weekly_off_day || '5', 10), holidays
                ]);
                logger.info(`✅ Absent deduction: tenant ${id} — ${result.rowCount}টি অনুপস্থিতি`);
            } catch (err) {
                logger.error(`❌ Absent deduction ব্যর্থ (tenant ${id}):`, err.message);
            }
        }
    } catch (error) {
        logger.error('❌ Absent Deduction Job Error:', error.message);
    }
};

const startAbsentDeductionJob = () => {
    cron.schedule('15 0 * * *', runAbsentDeduction, { timezone: 'Asia/Dhaka' });
    // Render restart/sleep-এ miss হওয়া run-এর catch-up
    runAbsentDeduction();
};

module.exports = { startAbsentDeductionJob, runAbsentDeduction, INSERT_ABSENT_SQL };
