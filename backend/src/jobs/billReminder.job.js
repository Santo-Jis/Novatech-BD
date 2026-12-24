// প্রতিদিন সকাল ১০টায় Admin-কে: ৩ দিনের মধ্যে/মেয়াদ পেরোনো দেনা এবং মুক্ত ক্যাশ ঋণাত্মক হলে।
// বন্ধ রাখতে: BILL_REMINDER_ENABLED=false
const cron = require('node-cron');
const { query } = require('../config/db');
const logger = require('../config/logger');
const { sendPushToMany } = require('../services/fcm.service');
const { dhakaParts, formatMoney } = require('../services/unpaidSalaryReminder.helpers');
const { getFreeCash } = require('../services/freeCash.service');
const { addDays } = require('../services/freeCash.helpers');
const { buildReminder } = require('../services/billReminder.helpers');

const remindTenant = async (tenantId, today) => {
    const [outlook, budgets] = await Promise.all([
        getFreeCash(tenantId, today),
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

    const message = buildReminder({ outlook, budgets: budgets.rows, money: formatMoney });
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
