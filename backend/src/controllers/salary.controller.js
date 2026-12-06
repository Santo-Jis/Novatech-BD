const logger = require('../config/logger');
const { query, withTransaction } = require('../config/db');
const { postCash, reverseCash, accountOf, todayBD } = require('../services/cashLedger.service');
const { addDuesLedgerEntry } = require('../services/dues.service');
const { settleSalary, advanceSumSql, isMonthClosed } = require('../services/salaryAdvance.service');

// ============================================================
// GET SALARY SHEET (Admin/Accountant)
// GET /api/salary/sheet?month=&year=
// সব worker এর মাসিক বেতন হিসাব
// ============================================================

const getSalarySheet = async (req, res) => {
    try {
        const { month, year, page = 1, limit = 50 } = req.query;
        const currentYear  = parseInt(year  || new Date().getFullYear());
        const currentMonth = parseInt(month || new Date().getMonth() + 1);
        const pageNum      = Math.max(1, parseInt(page));
        const limitNum     = Math.min(200, Math.max(1, parseInt(limit)));
        const offset       = (pageNum - 1) * limitNum;

        // Manager শুধু নিজের টিমের worker দেখবে
        const isManager = req.user.role === 'manager';

        // মোট active worker count (pagination-এর জন্য) — parameterized
        const countParams = isManager ? [req.tenantId, req.user.id] : [req.tenantId];
        const countFilter = isManager ? ' AND manager_id = $2' : '';
        const countRes = await query(
            `SELECT COUNT(*) FROM users WHERE role = 'worker' AND status = 'active' AND tenant_id = $1${countFilter}`,
            countParams
        );
        const totalWorkers = parseInt(countRes.rows[0].count);

        // main query: $1=year, $2=month, $3=limit, $4=offset, $5=tenantId, $6=managerId (optional)
        const managerFilter = isManager ? ' AND u.manager_id = $6' : '';
        const queryParams   = [currentYear, currentMonth, limitNum, offset, req.tenantId];
        if (isManager) queryParams.push(req.user.id);

        const result = await query(
            `SELECT
                u.id             AS worker_id,
                u.name_bn,
                u.employee_code,
                u.basic_salary,
                u.outstanding_dues,

                -- উপস্থিতি
                a.present_days,
                a.absent_days,
                a.late_days,
                a.attendance_deduction,

                -- কমিশন
                c.sales_commission,
                c.attendance_bonus,
                c.total_commission,

                -- অগ্রিম
                ${advanceSumSql('u.id', '$2', '$1')} AS advance_total,
                sp.advance_deducted,

                -- বেতন পরিশোধ ইতিহাস
                sp.id                         AS payment_id,
                sp.status                     AS payment_status,
                sp.net_payable                AS paid_amount,
                sp.outstanding_dues_deducted,
                sp.paid_at,
                sp.payment_reference,
                sp.payment_method,
                sp.note,
                approver.name_bn              AS approved_by_name

             FROM users u

             -- আলাদা আলাদা যোগফল: একসাথে join করলে সারি গুণ হয়ে কর্তন বেশি দেখাত
             LEFT JOIN LATERAL (
                SELECT COUNT(*) FILTER (WHERE status IN ('present','late')) AS present_days,
                       COUNT(*) FILTER (WHERE status = 'absent')            AS absent_days,
                       COUNT(*) FILTER (WHERE status = 'late')              AS late_days,
                       COALESCE(SUM(salary_deduction), 0)                   AS attendance_deduction
                FROM attendance
                WHERE user_id = u.id
                  AND EXTRACT(YEAR  FROM date) = $1
                  AND EXTRACT(MONTH FROM date) = $2
             ) a ON true

             LEFT JOIN LATERAL (
                SELECT COALESCE(SUM(commission_amount) FILTER (WHERE type = 'daily'), 0)            AS sales_commission,
                       COALESCE(SUM(commission_amount) FILTER (WHERE type = 'attendance_bonus'), 0) AS attendance_bonus,
                       COALESCE(SUM(commission_amount), 0)                                          AS total_commission
                FROM commission
                WHERE user_id = u.id
                  AND EXTRACT(YEAR  FROM date) = $1
                  AND EXTRACT(MONTH FROM date) = $2
             ) c ON true

             LEFT JOIN salary_payments sp
                ON u.id = sp.worker_id
                AND sp.month = $2
                AND sp.year  = $1

             LEFT JOIN users approver ON sp.approved_by = approver.id

             WHERE u.role   = 'worker'
               AND u.status = 'active'
               AND u.tenant_id = $5${managerFilter}

             ORDER BY u.name_bn ASC
             LIMIT $3 OFFSET $4`,
            queryParams
        );

        // চলতি মাস শেষ না হলে বেতন এখনো পাওনা হয়নি — শুধু আনুমানিক দেখানো হয়
        const monthClosed = isMonthClosed(currentMonth, currentYear);

        // নেট বেতন হিসাব (পরিশোধ না হলে)
        const enriched = result.rows.map(row => {
            const basic      = parseFloat(row.basic_salary         || 0);
            const commission = parseFloat(row.total_commission      || 0);
            const attDed     = parseFloat(row.attendance_deduction  || 0);

            // paid হলে salary_payments-এর আসল কর্তন, না হলে বর্তমান হিসাব
            const calc = settleSalary({
                basic, commission, attendanceDeduction: attDed,
                advance: row.advance_total, dues: row.outstanding_dues,
            });
            const dues = row.payment_id ? parseFloat(row.outstanding_dues_deducted || 0) : calc.duesDeducted;
            const advanceDeduction = row.payment_id ? parseFloat(row.advance_deducted || 0) : calc.advanceDeducted;
            const net = calc.netPayable;

            return {
                ...row,
                basic_salary:          basic,
                total_commission:      commission,
                attendance_deduction:  attDed,
                outstanding_dues:      dues,
                advance_total:         parseFloat(row.advance_total || 0),
                advance_deduction:     advanceDeduction,
                net_payable:           row.payment_id ? parseFloat(row.paid_amount || 0) : net,
                calculated_net:        net,
                is_paid:               !!row.payment_id && row.payment_status === 'paid',
                is_payable:            monthClosed
            };
        });

        return res.status(200).json({
            success: true,
            data: {
                month:      currentMonth,
                year:       currentYear,
                month_closed: monthClosed,
                workers:    enriched,
                pagination: {
                    total:       totalWorkers,
                    page:        pageNum,
                    limit:       limitNum,
                    total_pages: Math.ceil(totalWorkers / limitNum)
                }
            }
        });

    } catch (error) {
        logger.error('❌ Salary Sheet Error:', error.message);
        return res.status(500).json({ success: false, message: 'বেতন শীট আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET SINGLE WORKER SALARY DETAILS
// GET /api/salary/worker/:id?month=&year=
// একজন worker এর বিস্তারিত বেতন স্লিপ
// ============================================================

const getWorkerSalaryDetail = async (req, res) => {
    try {
        const workerId = req.params.id;
        const { month, year } = req.query;
        const currentYear  = parseInt(year  || new Date().getFullYear());
        const currentMonth = parseInt(month || new Date().getMonth() + 1);

        // Worker info
        const workerRes = await query(
            `SELECT id, name_bn, employee_code, basic_salary, outstanding_dues, phone,
                    ${advanceSumSql('users.id', '$3', '$4')} AS advance_total
             FROM users WHERE id = $1
             AND tenant_id = $2`,
            [workerId, req.tenantId, currentMonth, currentYear]
        );
        if (!workerRes.rows.length) {
            return res.status(404).json({ success: false, message: 'কর্মী পাওয়া যায়নি।' });
        }
        const worker = workerRes.rows[0];

        // উপস্থিতি বিবরণ
        const attRes = await query(
            `SELECT date, status, check_in_time, check_out_time,
                    late_minutes, salary_deduction
             FROM attendance
             WHERE user_id = $1
               AND EXTRACT(YEAR  FROM date) = $2
               AND EXTRACT(MONTH FROM date) = $3
             AND tenant_id = $4
             ORDER BY date ASC`,
            [workerId, currentYear, currentMonth, req.tenantId]
        );

        // কমিশন বিবরণ
        const commRes = await query(
            `SELECT date, type, sales_amount, commission_rate, commission_amount,
                    paid, paid_at, payment_reference
             FROM commission
             WHERE user_id = $1
               AND EXTRACT(YEAR  FROM date) = $2
               AND EXTRACT(MONTH FROM date) = $3
             ORDER BY date ASC`,
            [workerId, currentYear, currentMonth]
        );

        // বেতন পরিশোধ রেকর্ড
        const payRes = await query(
            `SELECT sp.*, approver.name_bn AS approved_by_name
             FROM salary_payments sp
             LEFT JOIN users approver ON sp.approved_by = approver.id
             WHERE sp.worker_id = $1
               AND sp.month = $2
               AND sp.year  = $3
             AND sp.tenant_id = $4`,
            [workerId, currentMonth, currentYear, req.tenantId]
        );

        // হিসাব
        const att         = attRes.rows;
        const comm        = commRes.rows;
        const payment     = payRes.rows[0] || null;
        const presentDays = att.filter(a => ['present','late'].includes(a.status)).length;
        const absentDays  = att.filter(a => a.status === 'absent').length;
        const lateDays    = att.filter(a => a.status === 'late').length;
        const attDed      = att.reduce((s, a) => s + parseFloat(a.salary_deduction || 0), 0);
        const salesComm   = comm.filter(c => c.type === 'daily')
                               .reduce((s, c) => s + parseFloat(c.commission_amount || 0), 0);
        const bonus       = comm.filter(c => c.type === 'attendance_bonus')
                               .reduce((s, c) => s + parseFloat(c.commission_amount || 0), 0);
        const basic       = parseFloat(worker.basic_salary    || 0);

        // paid হলে salary_payments-এর আসল কর্তন, না হলে বর্তমান হিসাব
        const calc = settleSalary({
            basic, commission: salesComm + bonus, attendanceDeduction: attDed,
            advance: worker.advance_total, dues: worker.outstanding_dues,
        });
        const dues = payment ? parseFloat(payment.outstanding_dues_deducted || 0) : calc.duesDeducted;
        const advanceDeduction = payment ? parseFloat(payment.advance_deducted || 0) : calc.advanceDeducted;
        const netPayable = payment?.net_payable != null ? parseFloat(payment.net_payable) : calc.netPayable;

        return res.status(200).json({
            success: true,
            data: {
                worker,
                month: currentMonth,
                year:  currentYear,
                attendance: {
                    records:      att,
                    present_days: presentDays,
                    absent_days:  absentDays,
                    late_days:    lateDays,
                    deduction:    attDed
                },
                commission: {
                    records:           comm,
                    sales_commission:  salesComm,
                    attendance_bonus:  bonus,
                    total:             salesComm + bonus
                },
                salary: {
                    basic_salary:         basic,
                    sales_commission:     salesComm,
                    attendance_bonus:     bonus,
                    attendance_deduction: attDed,
                    outstanding_dues:     dues,
                    advance_deduction:    advanceDeduction,
                    net_payable:          netPayable
                },
                payment: payment
            }
        });

    } catch (error) {
        logger.error('❌ Worker Salary Detail Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// PAY SALARY
// POST /api/salary/pay
// একজন worker এর মাসিক বেতন পরিশোধ
// ============================================================

const paySalary = async (req, res) => {
    try {
        const {
            worker_id, month, year,
            payment_method = 'cash',
            payment_reference,
            note,
            deduct_dues = true
        } = req.body;

        if (!worker_id || !month || !year) {
            return res.status(400).json({
                success: false,
                message: 'worker_id, month এবং year দিন।'
            });
        }

        // পদ্ধতি অচেনা হলে কোন অ্যাকাউন্ট থেকে টাকা বেরোল জানা যায় না — আগেই থামাও
        if (!accountOf(payment_method)) {
            return res.status(400).json({ success: false, message: 'পেমেন্ট পদ্ধতি সঠিক নয়।' });
        }

        // মাস শেষ হওয়ার আগে বেতন পরিশোধ নয় (অগ্রিম আলাদাভাবে দেওয়া যায়)
        if (!isMonthClosed(parseInt(month), parseInt(year))) {
            return res.status(400).json({
                success: false,
                message: 'মাস শেষ না হওয়া পর্যন্ত বেতন পরিশোধ করা যাবে না। এখন শুধু অগ্রিম দেওয়া যাবে।'
            });
        }

        // ইতিমধ্যে পরিশোধ হয়েছে কিনা
        const existing = await query(
            `SELECT id FROM salary_payments
             WHERE worker_id = $1 AND month = $2 AND year = $3
             AND tenant_id = $4`,
            [worker_id, parseInt(month), parseInt(year), req.tenantId]
        );
        if (existing.rows.length > 0) {
            return res.status(400).json({
                success: false,
                message: 'এই মাসের বেতন ইতিমধ্যে পরিশোধ করা হয়েছে।'
            });
        }

        // Worker ও হিসাব
        const workerRes = await query(
            `SELECT name_bn, basic_salary, outstanding_dues,
                    ${advanceSumSql('users.id', '$3', '$4')} AS advance_total
             FROM users WHERE id = $1
             AND tenant_id = $2`,
            [worker_id, req.tenantId, parseInt(month), parseInt(year)]
        );
        if (!workerRes.rows.length) {
            return res.status(404).json({ success: false, message: 'কর্মী পাওয়া যায়নি।' });
        }
        const worker = workerRes.rows[0];

        // উপস্থিতি কর্তন
        const attRes = await query(
            `SELECT COALESCE(SUM(salary_deduction), 0) AS total_deduction
             FROM attendance
             WHERE user_id = $1
               AND EXTRACT(YEAR  FROM date) = $2
               AND EXTRACT(MONTH FROM date) = $3
             AND tenant_id = $4`,
            [worker_id, parseInt(year), parseInt(month), req.tenantId]
        );

        // কমিশন — শুধু এখনও-অপরিশোধিত অংশ (দেখো নিচের P0 FIX কমেন্ট)
        const commRes = await query(
            `SELECT
                COALESCE(SUM(CASE WHEN type='daily'            THEN commission_amount END), 0) AS sales_commission,
                COALESCE(SUM(CASE WHEN type='attendance_bonus' THEN commission_amount END), 0) AS attendance_bonus,
                COALESCE(SUM(commission_amount), 0) AS total_commission
             FROM commission
             WHERE user_id = $1
               AND EXTRACT(YEAR  FROM date) = $2
               AND EXTRACT(MONTH FROM date) = $3
               AND paid = false`,
            [worker_id, parseInt(year), parseInt(month)]
        );

        const basic      = parseFloat(worker.basic_salary         || 0);
        const attDed     = parseFloat(attRes.rows[0]?.total_deduction || 0);
        const salesComm  = parseFloat(commRes.rows[0]?.sales_commission  || 0);
        const attBonus   = parseFloat(commRes.rows[0]?.attendance_bonus  || 0);
        const totalComm  = parseFloat(commRes.rows[0]?.total_commission  || 0);
        const advanceTotal = parseFloat(worker.advance_total || 0);
        // যতটুকু বেতনে কুলায় ততটুকুই বকেয়া কাটে — বাকিটা বকেয়া হিসেবেই থাকে
        const {
            duesDeducted: dues, advanceDeducted, advanceCarried, netPayable,
        } = settleSalary({
            basic, commission: totalComm, attendanceDeduction: attDed,
            advance: advanceTotal,
            dues: deduct_dues ? worker.outstanding_dues : 0,
        });

        // payment reference
        const ref = payment_reference?.trim() ||
            `SAL-${year}-${String(month).padStart(2,'0')}-${Date.now().toString().slice(-5)}`;

        await withTransaction(async (client) => {
            // হিসাবের পর কেউ অগ্রিম যোগ/বাতিল করে থাকলে পরিশোধ থামাও
            await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [worker_id]);
            const check = await client.query(
                `SELECT ${advanceSumSql('$1', '$2', '$3')} AS advance_check`,
                [worker_id, parseInt(month), parseInt(year)]
            );
            const latest = check?.rows?.[0]?.advance_check;
            if (latest !== undefined && parseFloat(latest) !== advanceTotal) {
                throw new Error('অগ্রিমের হিসাব বদলেছে');
            }

            // salary_payments এ রেকর্ড সংরক্ষণ
            const salaryInsert = await client.query(
                `INSERT INTO salary_payments (worker_id, month, year, basic_salary, sales_commission,
                     attendance_bonus, total_commission, attendance_deduction,
                     outstanding_dues_deducted, net_payable, payment_method,
                     payment_reference, note, approved_by, paid_at, status, tenant_id,
                     advance_deducted, advance_carried_to_dues) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW(),'paid',$15,$16,$17) RETURNING id`,
                [
                    worker_id, parseInt(month), parseInt(year),
                    basic, salesComm, attBonus, totalComm,
                    attDed, dues, netPayable,
                    payment_method, ref,
                    note || null, req.user.id, req.tenantId, // $15 tenant_id
                    advanceDeducted, advanceCarried
                ]
            );

            // ক্যাশ লেজার: পরিশোধের পদ্ধতি অনুযায়ী অ্যাকাউন্ট থেকে নেট টাকা বেরোয়
            // (অগ্রিম আগেই কাটা, তাই অগ্রিম এখানে দুইবার গোনা হয় না)
            const salaryId = salaryInsert?.rows?.[0]?.id;
            if (!salaryId) throw new Error('বেতনের রেকর্ড আইডি পাওয়া যায়নি');
            await postCash(client, {
                tenantId: req.tenantId, entryDate: todayBD(), direction: 'out', amount: netPayable,
                category: 'salary', account: accountOf(payment_method),
                sourceTable: 'salary_payments', sourceId: salaryId,
                note: `বেতন ${month}/${year} — ${worker.name_bn}`, createdBy: req.user.id,
            });

            // commission টেবিলও paid=true করো
            await client.query(
                `UPDATE commission
                 SET paid = true, paid_at = NOW(),
                     approved_by = $1, payment_reference = $2, updated_at = NOW()
                 WHERE user_id = $3
                   AND EXTRACT(YEAR  FROM date) = $4
                   AND EXTRACT(MONTH FROM date) = $5
                   AND paid = false`,
                [req.user.id, ref, worker_id, parseInt(year), parseInt(month)]
            );

            // dues পরিশোধ হলে users টেবিল থেকে কমাও
            if (deduct_dues && dues > 0) {
                await client.query(
                    `UPDATE users
                     SET outstanding_dues = GREATEST(0, outstanding_dues - $1)
                     WHERE id = $2
             AND tenant_id = $3`,
                    [dues, worker_id, req.tenantId]
                );
            }

            // অগ্রিমের যে অংশ এই বেতনে কুলায়নি সেটা বকেয়ায় যায়
            if (advanceCarried > 0) {
                await addDuesLedgerEntry(client, {
                    workerId:  worker_id,
                    dueType:   'other',
                    amount:    advanceCarried,
                    note:      `অগ্রিম বেতনের বাকি অংশ (${ref})`,
                    createdBy: req.user.id,
                    tenantId:  req.tenantId,
                });
            }

            // Audit log
            await client.query(
                `INSERT INTO audit_logs (user_id, action, table_name, new_value, tenant_id) VALUES ($1, 'PAY_SALARY', 'salary_payments', $2, $3)`,
                [req.user.id, JSON.stringify({
                    worker_id, month, year,
                    basic, salesComm, attBonus, attDed, dues,
                    advance_deducted: advanceDeducted, advance_carried: advanceCarried,
                    net_payable: netPayable,
                    payment_reference: ref,
                    payment_method
                }), req.tenantId]
            );
        });

        return res.status(200).json({
            success: true,
            message: `${worker.name_bn} এর ৳${Math.round(netPayable)} বেতন পরিশোধ সফল।`,
            data: {
                net_payable:       netPayable,
                payment_reference: ref,
                paid_at:           new Date().toISOString(),
                approved_by_name:  req.user.name_bn
            }
        });

    } catch (error) {
        logger.error('❌ Pay Salary Error:', error.message);
        return res.status(500).json({ success: false, message: 'বেতন পরিশোধে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET MY SALARY HISTORY (Worker)
// GET /api/salary/my
// SR এর নিজের বেতন ইতিহাস
// ============================================================

const getMySalaryHistory = async (req, res) => {
    try {
        const result = await query(
            `SELECT sp.*, approver.name_bn AS approved_by_name
             FROM salary_payments sp
             LEFT JOIN users approver ON sp.approved_by = approver.id
             WHERE sp.worker_id = $1
             AND sp.tenant_id = $2
             ORDER BY sp.year DESC, sp.month DESC
             LIMIT 24`,
            [req.user.id, req.tenantId]
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ My Salary History Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// CANCEL SALARY PAYMENT (Admin only)
// DELETE /api/salary/payment/:id
// ভুল পরিশোধ বাতিল (শুধু same-day)
// ============================================================

const cancelSalaryPayment = async (req, res) => {
    try {
        const { id } = req.params;

        const payRes = await query(
            `SELECT * FROM salary_payments WHERE id = $1
             AND tenant_id = $2`,
            [id, req.tenantId]
        );
        if (!payRes.rows.length) {
            return res.status(404).json({ success: false, message: 'রেকর্ড পাওয়া যায়নি।' });
        }

        const pay = payRes.rows[0];
        const paidAt = new Date(pay.paid_at);
        const now    = new Date();
        const hoursDiff = (now - paidAt) / (1000 * 60 * 60);

        if (hoursDiff > 24) {
            return res.status(400).json({
                success: false,
                message: '২৪ ঘণ্টার বেশি আগের পরিশোধ বাতিল করা যাবে না।'
            });
        }

        await withTransaction(async (client) => {
            // salary_payments মুছুন
            await client.query(`DELETE FROM salary_payments WHERE id = $1
             AND tenant_id = $2`, [id, req.tenantId]);

            // ক্যাশ লেজারে উল্টো এন্ট্রি — টাকা অ্যাকাউন্টে ফিরে আসে (লেজারে না থাকলে কিছু হয় না)
            await reverseCash(client, {
                tenantId: req.tenantId, sourceTable: 'salary_payments', sourceId: id,
                reason: 'বেতন পরিশোধ বাতিল', createdBy: req.user.id,
            });

            // commission unpaid করুন
            await client.query(
                `UPDATE commission
                 SET paid = false, paid_at = NULL,
                     approved_by = NULL, payment_reference = NULL, updated_at = NOW()
                 WHERE user_id = $1
                   AND EXTRACT(YEAR  FROM date) = $2
                   AND EXTRACT(MONTH FROM date) = $3
                   AND payment_reference = $4`,
                [pay.worker_id, pay.year, pay.month, pay.payment_reference]
            );

            // dues ফেরত দিন
            if (parseFloat(pay.outstanding_dues_deducted) > 0) {
                await client.query(
                    `UPDATE users
                     SET outstanding_dues = outstanding_dues + $1
                     WHERE id = $2
             AND tenant_id = $3`,
                    [pay.outstanding_dues_deducted, pay.worker_id, req.tenantId]
                );
            }

            // পরিশোধের সময় বকেয়ায় নেওয়া অগ্রিম ফিরিয়ে নাও
            if (parseFloat(pay.advance_carried_to_dues) > 0) {
                await client.query(
                    `UPDATE users SET outstanding_dues = GREATEST(0, outstanding_dues - $1)
                     WHERE id = $2 AND tenant_id = $3`,
                    [pay.advance_carried_to_dues, pay.worker_id, req.tenantId]
                );
                await client.query(
                    `DELETE FROM dues_ledger
                     WHERE worker_id = $1 AND tenant_id = $2 AND due_type = 'other' AND note = $3`,
                    [pay.worker_id, req.tenantId, `অগ্রিম বেতনের বাকি অংশ (${pay.payment_reference})`]
                );
            }

            await client.query(
                `INSERT INTO audit_logs (user_id, action, table_name, new_value, tenant_id) VALUES ($1, 'CANCEL_SALARY', 'salary_payments', $2, $3)`,
                [req.user.id, JSON.stringify({ payment_id: id, worker_id: pay.worker_id, month: pay.month, year: pay.year }), req.tenantId]
            );
        });

        return res.status(200).json({ success: true, message: 'বেতন পরিশোধ বাতিল করা হয়েছে।' });

    } catch (error) {
        logger.error('❌ Cancel Salary Error:', error.message);
        return res.status(500).json({ success: false, message: 'বাতিল করতে সমস্যা হয়েছে।' });
    }
};

module.exports = {
    getSalarySheet,
    getWorkerSalaryDetail,
    paySalary,
    getMySalaryHistory,
    cancelSalaryPayment
};
