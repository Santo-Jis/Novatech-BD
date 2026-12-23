// প্রতিদিন সকাল ১০টায় Admin-কে: ৩ দিনের মধ্যে/মেয়াদ পেরোনো দেনা এবং মুক্ত ক্যাশ ঋণাত্মক হলে।
// বন্ধ রাখতে: BILL_REMINDER_ENABLED=false
const cron = require('node-cron');
const { query } = require('../config/db');
const logger = require('../config/logger');
const { sendPushToMany } = require('../services/fcm.service');
const { getCashBalance } = require('../controllers/admin.controller');
const { getPayablesHealth } = require('../services/payablesHealth.service');
const { getSalaryOutlook } = require('../services/salaryOutlook.service');
const { dhakaParts, formatMoney } = require('../services/unpaidSalaryReminder.helpers');
const { listLenders } = require('../services/glLoans.service');
const { buildReminder, addDays } = require('../services/billReminder.helpers');

const cashOf = async (tenantId) => {
    let body = null;
    await getCashBalance({ tenantId }, { status() { return this; }, json(b) { body = b; return this; } });
    const n = Number(body?.data?.balance);
    if (!body?.data || !Number.isFinite(n)) throw new Error('ক্যাশ ব্যালেন্স পাওয়া যায়নি');
    return n;
};

const remindTenant = async (tenantId, today) => {
    const [bills, templates, supplier, salary, cash, loans, budgets] = await Promise.all([
        query(`SELECT e.expense_type AS name, to_char(COALESCE(e.due_date, e.date), 'YYYY-MM-DD') AS date,
                      e.amount - COALESCE((SELECT SUM(p.amount) FROM expense_payments p WHERE p.expense_id = e.id AND p.voided_at IS NULL), 0) AS amount
                 FROM expenses e WHERE e.tenant_id = $1 AND NOT e.is_paid`, [tenantId]),
        query(`SELECT r.expense_type, r.amount, r.day_of_month, r.is_active, r.skip_months,
                      to_char(r.start_date, 'YYYY-MM-DD') AS start_date, to_char(r.end_date, 'YYYY-MM-DD') AS end_date,
                      (SELECT to_char(MAX(e.date), 'YYYY-MM-DD') FROM expenses e WHERE e.recurring_expense_id = r.id) AS last_generated_date
                 FROM recurring_expenses r WHERE r.tenant_id = $1`, [tenantId]),
        getPayablesHealth({ tenantId }),
        getSalaryOutlook(tenantId),
        cashOf(tenantId),
        listLenders(null, tenantId),
        // চলতি মাসে যে ক্যাটাগরি বাজেটের ৮০% ছুঁয়েছে (মাসের বাজেট, না থাকলে ডিফল্ট)
        query(`SELECT c.name, ROUND(x.spent / b.amount * 100) AS pct
                 FROM expense_categories c
                 JOIN LATERAL (SELECT amount FROM expense_budgets
                                WHERE tenant_id = c.tenant_id AND category_id = c.id AND (month IS NULL OR month = date_trunc('month', $2::date))
                                ORDER BY month NULLS LAST LIMIT 1) b ON b.amount > 0
                 JOIN LATERAL (SELECT COALESCE(SUM(amount), 0) AS spent FROM expenses
                                WHERE tenant_id = c.tenant_id AND expense_type = c.name
                                  AND date_trunc('month', date) = date_trunc('month', $2::date)) x ON true
                WHERE c.tenant_id = $1 AND c.is_active AND x.spent >= b.amount * 0.8`, [tenantId, today]),
    ]);

    const message = buildReminder({
        today, cash, bills: bills.rows, templates: templates.rows,
        supplier: supplier.totals || {}, salary, money: formatMoney,
        loans: loans.lenders, budgets: budgets.rows,
    });
    if (!message) return false;

    const { rows: admins } = await query(
        `SELECT id FROM users WHERE tenant_id = $1 AND role = 'admin' AND status = 'active' ORDER BY created_at`, [tenantId]);
    if (!admins.length) return false;
    const already = await query(
        `SELECT 1 FROM notifications WHERE tenant_id = $1 AND title = $2
            AND (created_at AT TIME ZONE 'Asia/Dhaka')::date = $3::date LIMIT 1`, [tenantId, message.title, today]);
    if (already.rows.length) return false;

    const ids = admins.map(a => a.id);
    await query(
        `INSERT INTO notifications (tenant_id, sender_id, title, body, category, is_urgent, audience, target_type, target_value, recipient_count)
         VALUES ($1, $2, $3, $4, 'hr', $5, 'staff', 'individual', $6, $7)`,
        [tenantId, ids[0], message.title, message.body, message.urgent, JSON.stringify({ user_ids: ids }), ids.length]);
    sendPushToMany(ids, { title: message.title, body: message.body, type: 'hr' })
        .catch(e => logger.error('[BillReminder] push error:', e.message));
    return true;
};

const runBillReminder = async (now = new Date()) => {
    const { year, month, day, hour } = dhakaParts(now);
    if (hour < 10) return;
    const today = addDays(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, 0);
    try {
        const tenants = await query('SELECT id FROM tenants');
        for (const { id } of tenants.rows) {
            try { await remindTenant(id, today); }
            catch (err) { logger.error(`❌ Bill reminder ব্যর্থ (tenant ${id}):`, err.message); }
        }
    } catch (error) {
        logger.error('❌ Bill Reminder Job Error:', error.message);
    }
};

const startBillReminderJob = () => {
    if (process.env.BILL_REMINDER_ENABLED === 'false') return;
    cron.schedule('0 10 * * *', () => runBillReminder(), { timezone: 'Asia/Dhaka' });
    runBillReminder();
};

module.exports = { startBillReminderJob, runBillReminder };
