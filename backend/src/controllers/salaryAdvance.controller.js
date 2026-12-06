const logger = require('../config/logger');
const { query, withTransaction } = require('../config/db');
const { postCash, reverseCash, accountOf } = require('../services/cashLedger.service');

const METHODS = ['cash', 'bkash', 'nagad', 'bank', 'rocket'];
const todayBD = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
const fail = (status, message) => Object.assign(new Error(message), { status });

const sendError = (res, error, fallback) => {
    if (!error.status) logger.error('❌ Salary Advance Error:', error.message);
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : fallback });
};

// GET /api/salary/advances?worker_id=&month=&year=
const listAdvances = async (req, res) => {
    try {
        const { worker_id, month, year } = req.query;
        if (!worker_id || !month || !year) throw fail(400, 'worker_id, month এবং year দিন।');
        const result = await query(
            `SELECT sa.id, sa.amount, sa.advance_date::text, sa.payment_method, sa.note,
                    u.name_bn AS created_by_name
             FROM salary_advances sa
             LEFT JOIN users u ON u.id = sa.created_by
             WHERE sa.worker_id = $1 AND sa.month = $2 AND sa.year = $3 AND sa.tenant_id = $4
             ORDER BY sa.advance_date, sa.created_at`,
            [worker_id, parseInt(month, 10), parseInt(year, 10), req.tenantId]
        );
        return res.json({ success: true, data: result.rows });
    } catch (error) {
        return sendError(res, error, 'অগ্রিমের তালিকা আনতে সমস্যা হয়েছে।');
    }
};

const assertNotPaid = async (client, workerId, month, year) => {
    const paid = await client.query(
        'SELECT 1 FROM salary_payments WHERE worker_id = $1 AND month = $2 AND year = $3',
        [workerId, month, year]
    );
    if (paid.rows.length) throw fail(400, 'এই মাসের বেতন পরিশোধ হয়ে গেছে।');
};

// POST /api/salary/advances  { worker_id, amount, advance_date, payment_method, note }
// অগ্রিম যে তারিখে দেওয়া, সেই মাসের বেতন থেকে কাটবে। মাসে সর্বোচ্চ মূল বেতন পর্যন্ত।
const createAdvance = async (req, res) => {
    try {
        const { worker_id, note, payment_method = 'cash' } = req.body;
        const amount = Number(req.body.amount);
        const date   = req.body.advance_date || todayBD();

        if (!worker_id) throw fail(400, 'কর্মী বেছে নিন।');
        if (!Number.isFinite(amount) || amount <= 0) throw fail(400, 'সঠিক টাকার পরিমাণ দিন।');
        const parsed = new Date(`${date}T00:00:00Z`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime())
            || parsed.toISOString().slice(0, 10) !== date) throw fail(400, 'সঠিক তারিখ দিন।');
        if (date > todayBD()) throw fail(400, 'ভবিষ্যতের তারিখ দেওয়া যাবে না।');
        if (!METHODS.includes(payment_method)) throw fail(400, 'পেমেন্ট পদ্ধতি সঠিক নয়।');

        const [year, month] = date.split('-').map(Number);

        const advance = await withTransaction(async (client) => {
            // একই কর্মীর দুইটা request একসাথে এলে সীমা পার হওয়া আটকায়
            const worker = await client.query(
                `SELECT basic_salary FROM users
                 WHERE id = $1 AND tenant_id = $2 AND role = 'worker' FOR UPDATE`,
                [worker_id, req.tenantId]
            );
            if (!worker.rows.length) throw fail(404, 'কর্মী পাওয়া যায়নি।');
            await assertNotPaid(client, worker_id, month, year);

            const taken = await client.query(
                `SELECT COALESCE(SUM(amount), 0) AS total FROM salary_advances
                 WHERE worker_id = $1 AND month = $2 AND year = $3`,
                [worker_id, month, year]
            );
            const left = parseFloat(worker.rows[0].basic_salary || 0) - parseFloat(taken.rows[0].total);
            if (amount > left) {
                throw fail(400, `এই মাসে আর সর্বোচ্চ ৳${Math.max(0, Math.floor(left))} অগ্রিম দেওয়া যাবে।`);
            }

            const inserted = await client.query(
                `INSERT INTO salary_advances
                     (tenant_id, worker_id, amount, advance_date, month, year, payment_method, note, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
                [req.tenantId, worker_id, amount, date, month, year, payment_method,
                 note?.trim() || null, req.user.id]
            );
            // ক্যাশ লেজার: অগ্রিম দেওয়ার তারিখে, দেওয়ার পদ্ধতির অ্যাকাউন্ট থেকে টাকা বেরোয়
            await postCash(client, {
                tenantId: req.tenantId, entryDate: date, direction: 'out', amount,
                category: 'salary_advance', account: accountOf(payment_method),
                sourceTable: 'salary_advances', sourceId: inserted.rows[0].id,
                note: `অগ্রিম বেতন ${date}`, createdBy: req.user.id,
            });
            await client.query(
                `INSERT INTO audit_logs (user_id, action, table_name, record_id, new_value, tenant_id)
                 VALUES ($1, 'SALARY_ADVANCE', 'salary_advances', $2, $3, $4)`,
                [req.user.id, inserted.rows[0].id,
                 JSON.stringify({ worker_id, amount, date, payment_method }), req.tenantId]
            );
            return inserted.rows[0];
        });

        return res.status(201).json({ success: true, message: `৳${amount} অগ্রিম রেকর্ড হয়েছে।`, data: advance });
    } catch (error) {
        return sendError(res, error, 'অগ্রিম রেকর্ড করতে সমস্যা হয়েছে।');
    }
};

// DELETE /api/salary/advances/:id — বেতন পরিশোধের আগে ভুল এন্ট্রি বাতিল
const deleteAdvance = async (req, res) => {
    try {
        await withTransaction(async (client) => {
            const found = await client.query(
                'SELECT * FROM salary_advances WHERE id = $1 AND tenant_id = $2',
                [req.params.id, req.tenantId]
            );
            if (!found.rows.length) throw fail(404, 'রেকর্ড পাওয়া যায়নি।');
            const adv = found.rows[0];
            await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [adv.worker_id]);
            await assertNotPaid(client, adv.worker_id, adv.month, adv.year);
            await client.query('DELETE FROM salary_advances WHERE id = $1', [adv.id]);
            // ক্যাশ লেজারে উল্টো এন্ট্রি — অগ্রিমের টাকা অ্যাকাউন্টে ফিরে আসে
            await reverseCash(client, {
                tenantId: req.tenantId, sourceTable: 'salary_advances', sourceId: adv.id,
                reason: 'অগ্রিম বাতিল', createdBy: req.user.id,
            });
            await client.query(
                `INSERT INTO audit_logs (user_id, action, table_name, record_id, old_value, tenant_id)
                 VALUES ($1, 'SALARY_ADVANCE_DELETE', 'salary_advances', $2, $3, $4)`,
                [req.user.id, adv.id, JSON.stringify(adv), req.tenantId]
            );
        });
        return res.json({ success: true, message: 'অগ্রিম বাতিল হয়েছে।' });
    } catch (error) {
        return sendError(res, error, 'অগ্রিম বাতিল করতে সমস্যা হয়েছে।');
    }
};

module.exports = { listAdvances, createAdvance, deleteAdvance };
