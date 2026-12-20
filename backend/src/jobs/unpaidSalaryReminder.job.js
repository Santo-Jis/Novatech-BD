const cron   = require('node-cron');
const logger = require('../config/logger');
const { query } = require('../config/db');
const { getSettings } = require('../services/attendance.service');
const { settleSalary, advanceSumSql } = require('../services/salaryAdvance.service');
const { sendPushToMany } = require('../services/fcm.service');
const {
    dhakaParts, previousMonth, parseDueDay, shouldRemind, isUrgent, buildMessage
} = require('../services/unpaidSalaryReminder.helpers');

// ============================================================
// অপরিশোধিত বেতনের রিমাইন্ডার
//
// গত মাসের বেতন মাসের salary_due_day তারিখের (ডিফল্ট ১০) মধ্যে পরিশোধ না হলে
// প্রতিদিন সকাল ১০টায় Admin ও Manager-কে নোটিফিকেশন (bell + push)।
//   • Admin পায় সব SR-এর তালিকা
//   • Manager পায় শুধু নিজের টিমের SR-দের তালিকা
// বেতন পরিশোধ হলে (salary_payments-এ paid রেকর্ড) তালিকা থেকে বাদ যায়।
// একই দিনে একই বার্তা দ্বিতীয়বার যায় না (server restart-এও না)।
//
// সেটিং (system_settings, tenant অনুযায়ী): salary_due_day = 1–28
// বন্ধ রাখতে: SALARY_REMINDER_ENABLED=false
// ============================================================

// $1=tenantId, $2=month, $3=year
const UNPAID_SQL = `
    SELECT u.id, u.name_bn, u.name_en, u.manager_id,
           u.basic_salary, u.outstanding_dues,
           COALESCE(a.deduction, 0)  AS attendance_deduction,
           COALESCE(c.commission, 0) AS commission,
           ${advanceSumSql('u.id', '$2', '$3')} AS advance_total
    FROM users u
    LEFT JOIN LATERAL (
        SELECT SUM(salary_deduction) AS deduction
        FROM attendance
        WHERE user_id = u.id
          AND EXTRACT(MONTH FROM date) = $2
          AND EXTRACT(YEAR  FROM date) = $3
    ) a ON true
    LEFT JOIN LATERAL (
        SELECT SUM(commission_amount) AS commission
        FROM commission
        WHERE user_id = u.id
          AND EXTRACT(MONTH FROM date) = $2
          AND EXTRACT(YEAR  FROM date) = $3
    ) c ON true
    WHERE u.tenant_id = $1
      AND u.role = 'worker'
      AND u.status = 'active'
      AND u.join_date <= (make_date($3::int, $2::int, 1) + INTERVAL '1 month - 1 day')::date
      AND NOT EXISTS (
          SELECT 1 FROM salary_payments sp
          WHERE sp.worker_id = u.id AND sp.month = $2 AND sp.year = $3 AND sp.status = 'paid'
      )
    ORDER BY u.name_bn
`;

const sendToUsers = async ({ tenantId, senderId, userIds, message, urgent }) => {
    if (!userIds.length) return;
    await query(
        `INSERT INTO notifications
            (tenant_id, sender_id, title, body, category, is_urgent, audience, target_type,
             target_value, recipient_count)
         VALUES ($1, $2, $3, $4, 'hr', $5, 'staff', 'individual', $6, $7)`,
        [tenantId, senderId, message.title, message.body, urgent,
         JSON.stringify({ user_ids: userIds }), userIds.length]
    );
    sendPushToMany(userIds, { title: message.title, body: message.body, type: 'hr' })
        .catch(e => logger.error('[UnpaidSalaryReminder] push error:', e.message));
};

const remindTenant = async (tenantId, now) => {
    const today    = dhakaParts(now);
    const settings = await getSettings(tenantId);
    const dueDay   = parseDueDay(settings.salary_due_day);

    if (!shouldRemind(today, dueDay)) return 0;

    const { year, month } = previousMonth(today.year, today.month);

    const { rows } = await query(UNPAID_SQL, [tenantId, month, year]);

    // হিসাব শীটের মতোই: মূল বেতন + কমিশন − হাজিরা কর্তন − অগ্রিম − বাকি
    const unpaid = rows.map(r => {
        const calc = settleSalary({
            basic: r.basic_salary, commission: r.commission,
            attendanceDeduction: r.attendance_deduction,
            advance: r.advance_total, dues: r.outstanding_dues
        });
        return {
            id: r.id, managerId: r.manager_id,
            name: r.name_bn || r.name_en,
            net: calc.netPayable,
            earned: parseFloat(r.basic_salary || 0) + parseFloat(r.commission || 0)
        };
    // যার কোনো আয়ই নেই (বেতন ০, কমিশন ০) তার জন্য রিমাইন্ডার অর্থহীন
    }).filter(w => w.earned > 0);

    if (!unpaid.length) return 0;

    const { rows: admins } = await query(
        `SELECT id FROM users WHERE tenant_id = $1 AND role = 'admin' AND status = 'active' ORDER BY created_at`,
        [tenantId]
    );
    if (!admins.length) return 0;
    const senderId = admins[0].id;

    const adminMessage = buildMessage({ year, month, rows: unpaid });

    // একই দিনে একই বার্তা আগে গেলে আর না (restart-এ দ্বিতীয়বার যাওয়া ঠেকাতে)
    const { rows: already } = await query(
        `SELECT 1 FROM notifications
         WHERE tenant_id = $1 AND category = 'hr' AND title = $2
           AND (created_at AT TIME ZONE 'Asia/Dhaka')::date = (NOW() AT TIME ZONE 'Asia/Dhaka')::date
         LIMIT 1`,
        [tenantId, adminMessage.title]
    );
    if (already.length) return 0;

    const urgent = isUrgent(today.day, dueDay);

    await sendToUsers({
        tenantId, senderId, userIds: admins.map(a => a.id), message: adminMessage, urgent
    });

    // প্রতিটি Manager শুধু নিজের টিমের তালিকা পায়
    const { rows: managers } = await query(
        `SELECT id FROM users WHERE tenant_id = $1 AND role = 'manager' AND status = 'active'`,
        [tenantId]
    );
    for (const m of managers) {
        const team = unpaid.filter(w => w.managerId === m.id);
        if (!team.length) continue;
        await sendToUsers({
            tenantId, senderId, userIds: [m.id],
            message: buildMessage({ year, month, rows: team }), urgent
        });
    }

    return unpaid.length;
};

let running = false;

const runUnpaidSalaryReminder = async (now = new Date()) => {
    if (running) return;
    running = true;
    try {
        const tenants = await query('SELECT id FROM tenants');
        for (const { id } of tenants.rows) {
            try {
                const count = await remindTenant(id, now);
                if (count) logger.info(`💰 Unpaid salary reminder: tenant ${id} — ${count} জনের বেতন বাকি`);
            } catch (err) {
                logger.error(`❌ Unpaid salary reminder ব্যর্থ (tenant ${id}):`, err.message);
            }
        }
    } catch (error) {
        logger.error('❌ Unpaid Salary Reminder Job Error:', error.message);
    } finally {
        running = false;
    }
};

const startUnpaidSalaryReminderJob = () => {
    if (process.env.SALARY_REMINDER_ENABLED === 'false') {
        logger.info('⏸️ Unpaid Salary Reminder Job বন্ধ (SALARY_REMINDER_ENABLED=false)');
        return;
    }
    cron.schedule('0 10 * * *', () => runUnpaidSalaryReminder(), { timezone: 'Asia/Dhaka' });
    // Render restart/sleep-এ সকাল ১০টা miss হলে catch-up (একই দিনে দুইবার যাবে না)
    runUnpaidSalaryReminder();
};

module.exports = { startUnpaidSalaryReminderJob, runUnpaidSalaryReminder, UNPAID_SQL };
