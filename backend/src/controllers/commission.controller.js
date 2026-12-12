const logger = require('../config/logger');
const { query, withTransaction } = require('../config/db');
const { settleSalary, advanceSumSql } = require('../services/salaryAdvance.service');

// ============================================================
// Commission হিসাব Helper
// বিক্রয় অনুযায়ী কমিশন রেট বের করা
// ============================================================

const { calculateCommission, calculateCommissionRate, getWorkerRateOverride, getDailyCommissionableSales, getDailyCommissionBreakdown } = require('../services/commission.service');

// ============================================================
// GET MY COMMISSION
// GET /api/commission/my
// ============================================================

const getMyCommission = async (req, res) => {
    try {
        const { month, year } = req.query;
        const currentYear     = parseInt(year  || new Date().getFullYear());
        const currentMonth    = parseInt(month || new Date().getMonth() + 1);

        // দৈনিক কমিশন
        const daily = await query(
            `SELECT c.date, c.sales_amount, c.commission_rate,
                    c.commission_amount, c.type, c.paid,
                    c.paid_at, c.payment_reference,
                    approver.name_bn AS approved_by_name
             FROM commission c
             LEFT JOIN users approver ON c.approved_by = approver.id
             WHERE c.user_id = $1
               AND EXTRACT(YEAR  FROM c.date) = $2
               AND EXTRACT(MONTH FROM c.date) = $3
             ORDER BY c.date DESC`,
            [req.user.id, currentYear, currentMonth]
        );

        // মাসিক সারসংক্ষেপ
        const summary = await query(
            `SELECT
                COALESCE(SUM(sales_amount), 0)                              AS total_sales,
                COALESCE(SUM(CASE WHEN type='daily' THEN commission_amount END), 0) AS daily_commission,
                COALESCE(SUM(CASE WHEN type='attendance_bonus' THEN commission_amount END), 0) AS bonus,
                COALESCE(SUM(commission_amount), 0)                         AS total_commission
             FROM commission
             WHERE user_id = $1
               AND EXTRACT(YEAR  FROM date) = $2
               AND EXTRACT(MONTH FROM date) = $3`,
            [req.user.id, currentYear, currentMonth]
        );

        // বেতনের সাথে যোগ হওয়ার হিসাব
        // ✅ P0 FIX (Bug #5): cash_dues আগে SELECT-এ ছিলই না, অথচ নিচে ব্যবহার
        // হতো — ফলে সবসময় undefined→০ হতো, আর product_dues সবসময় পুরো
        // outstanding_dues-এর সমান দেখাত (নগদ/পণ্য ঘাটতির ব্রেকডাউন ভুল থাকত)।
        const worker = await query(
            `SELECT basic_salary, outstanding_dues, cash_dues,
                    ${advanceSumSql('users.id', '$2', '$3')} AS advance_total
             FROM users WHERE id = $1`,
            [req.user.id, currentMonth, currentYear]
        );

        // ✅ P0 FIX (Bug #6): এই মাসের attendance deduction — salary.controller.js
        // আর monthlyLedger.controller.js-এর net_payable ফর্মুলায় এটা বাদ যায়, এখানে
        // যোগ হতো না। ফলে একই SR Commission ট্যাব vs Salary ট্যাবে গিয়ে দুই রকম
        // "net payable" দেখতে পারত। এখন দুই জায়গায় একই ফর্মুলা।
        const attendanceRes = await query(
            `SELECT COALESCE(SUM(salary_deduction), 0) AS attendance_deduction
             FROM attendance
             WHERE user_id = $1
               AND EXTRACT(YEAR  FROM date) = $2
               AND EXTRACT(MONTH FROM date) = $3`,
            [req.user.id, currentYear, currentMonth]
        );

        const basicSalary       = parseFloat(worker.rows[0]?.basic_salary      || 0);
        const totalCommission   = parseFloat(summary.rows[0]?.total_commission || 0);
        const outstandingDues   = parseFloat(worker.rows[0]?.outstanding_dues  || 0);
        const cashDues          = parseFloat(worker.rows[0]?.cash_dues         || 0);
        const productDues       = Math.max(0, outstandingDues - cashDues);
        const attendanceDeduction = parseFloat(attendanceRes.rows[0]?.attendance_deduction || 0);
        const { netPayable, advanceDeducted } = settleSalary({
            basic: basicSalary, commission: totalCommission, attendanceDeduction,
            advance: worker.rows[0]?.advance_total, dues: outstandingDues,
        });

        return res.status(200).json({
            success: true,
            data: {
                month:          currentMonth,
                year:           currentYear,
                daily:          daily.rows,
                summary:        summary.rows[0],
                salary_preview: {
                    basic_salary:         basicSalary,
                    total_commission:     totalCommission,
                    attendance_deduction: attendanceDeduction,
                    outstanding_dues:     outstandingDues,
                    cash_dues:            cashDues,
                    product_dues:         productDues,
                    advance_deduction:    advanceDeducted,
                    net_payable:          netPayable
                }
            }
        });

    } catch (error) {
        logger.error('❌ My Commission Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET BONUS STATUS
// GET /api/commission/bonus-status
// বোনাসের অগ্রগতি
// ============================================================

const getBonusStatus = async (req, res) => {
    try {
        // গত ৮ মাসের বোনাস ট্র্যাকিং
        const result = await query(
            `SELECT year, month, working_days, present_days,
                    is_perfect, bonus_amount, bonus_paid, bonus_paid_at
             FROM attendance_bonus_tracking
             WHERE user_id = $1
             ORDER BY year DESC, month DESC
             LIMIT 8`,
            [req.user.id]
        );

        const perfectMonths = result.rows.filter(r => r.is_perfect).length;
        const totalBonus    = result.rows
            .filter(r => r.is_perfect && !r.bonus_paid)
            .reduce((sum, r) => sum + parseFloat(r.bonus_amount || 0), 0);

        return res.status(200).json({
            success: true,
            data: {
                months:          result.rows,
                perfect_months:  perfectMonths,
                total_8_months:  8,
                pending_bonus:   totalBonus,
                next_bonus_in:   Math.max(0, 8 - perfectMonths)
            }
        });

    } catch (error) {
        logger.error('❌ Bonus Status Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET TEAM COMMISSION
// GET /api/commission/team
// ============================================================

const getTeamCommission = async (req, res) => {
    try {
        const { month, year } = req.query;
        const currentYear     = parseInt(year  || new Date().getFullYear());
        const currentMonth    = parseInt(month || new Date().getMonth() + 1);

        let conditions = [
            "u.role = 'worker'",
            "u.status = 'active'",
            'u.tenant_id = $1',
            'EXTRACT(YEAR FROM c.date) = $2',
            'EXTRACT(MONTH FROM c.date) = $3'
        ];
        let params     = [req.tenantId, currentYear, currentMonth];
        let paramCount = 3;

        if (req.teamFilter) {
            paramCount++;
            conditions.push(`u.manager_id = $${paramCount}`);
            params.push(req.teamFilter);
        }

        const result = await query(
            `SELECT u.id, u.name_bn, u.employee_code,
                    COALESCE(SUM(c.sales_amount), 0)     AS total_sales,
                    COALESCE(SUM(CASE WHEN c.type='daily' THEN c.commission_amount END), 0) AS commission,
                    COALESCE(SUM(CASE WHEN c.type='attendance_bonus' THEN c.commission_amount END), 0) AS bonus
             FROM users u
             LEFT JOIN commission c ON u.id = c.user_id
                AND EXTRACT(YEAR FROM c.date)  = $2
                AND EXTRACT(MONTH FROM c.date) = $3
             WHERE ${conditions.join(' AND ')}
             GROUP BY u.id, u.name_bn, u.employee_code
             ORDER BY total_sales DESC`,
            params
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ Team Commission Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET ALL COMMISSION (Admin)
// GET /api/commission/all
// ============================================================

const getAllCommission = async (req, res) => {
    try {
        const { month, year, worker_id } = req.query;
        const currentYear                = parseInt(year  || new Date().getFullYear());
        const currentMonth               = parseInt(month || new Date().getMonth() + 1);

        let conditions = [
            'EXTRACT(YEAR FROM c.date) = $1',
            'EXTRACT(MONTH FROM c.date) = $2',
            'u.tenant_id = $3'
        ];
        let params     = [currentYear, currentMonth, req.tenantId];
        let paramCount = 3;

        if (worker_id) {
            paramCount++;
            conditions.push(`c.user_id = $${paramCount}`);
            params.push(worker_id);
        }

        const result = await query(
            `SELECT c.*, u.name_bn, u.employee_code
             FROM commission c
             JOIN users u ON c.user_id = u.id
             WHERE ${conditions.join(' AND ')}
             ORDER BY c.date DESC, u.name_bn ASC`,
            params
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ All Commission Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET COMMISSION SETTINGS
// GET /api/commission/settings
// ============================================================

const getSettings = async (req, res) => {
    try {
        const result = await query(
            `SELECT * FROM commission_settings
             WHERE is_active = true
               AND tenant_id = $1
             ORDER BY slab_min ASC`,
            [req.tenantId]
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ Get Settings Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// UPDATE COMMISSION SETTINGS
// PUT /api/commission/settings
// Admin কমিশন স্ল্যাব পরিবর্তন করবে
//
// ✅ FIX: Settings.jsx-এর slab editor-এ প্রতিটা row-এর পাশে আলাদা delete
// বাটন আছে, কিন্তু সেভ করার আগে কোনো validation ছিল না। ফলে কেউ ভুলবশত
// একটা মাঝের row মুছে ফেললে (নতুন একটা row যোগ করার সময়ও হতে পারে) পুরো
// ফাঁকা রেঞ্জটা silently save হয়ে যেত — সেই রেঞ্জে বিক্রি করা SR-রা
// commission_rate = 0 পেত, কোনো error/warning ছাড়াই। প্রোডাকশনেই ঠিক এই
// প্যাটার্নের একটা batch পাওয়া গেছে (৩০,০০১–৯৯,৯৯৯ টাকার রেঞ্জ পুরো
// অনুপস্থিত ছিল একটা সেভে)। এই ফিক্স কোনো রেট নাম্বার ঠিক করে না —
// কোন রেঞ্জে কত % হবে সেটা প্রতিটা tenant-এর নিজস্ব Admin-এর সিদ্ধান্ত।
// এটা শুধু নিশ্চিত করে যে যা-ই সেভ হোক, তাতে কোনো ফাঁকা রেঞ্জ বা overlap
// থেকে না যায়।
// ============================================================

const validateSlabContinuity = (slabs) => {
    // মৌলিক ভ্যালিডেশন — প্রতিটা slab-এ সংখ্যা আছে কিনা
    for (const slab of slabs) {
        const min  = parseFloat(slab.slab_min);
        const rate = parseFloat(slab.rate);
        if (isNaN(min) || min < 0) {
            return `প্রতিটা স্ল্যাবের "সর্বনিম্ন বিক্রয়" একটা বৈধ, ০ বা তার বেশি সংখ্যা হতে হবে।`;
        }
        if (isNaN(rate) || rate < 0) {
            return `প্রতিটা স্ল্যাবের "হার" একটা বৈধ, ০ বা তার বেশি সংখ্যা হতে হবে।`;
        }
        if (slab.slab_max !== null && slab.slab_max !== undefined && slab.slab_max !== '') {
            const max = parseFloat(slab.slab_max);
            if (isNaN(max) || max <= min) {
                return `"সর্বোচ্চ বিক্রয়" থাকলে সেটা "সর্বনিম্ন"-এর চেয়ে বড় হতে হবে (স্ল্যাব: ৳${slab.slab_min})।`;
            }
        }
    }

    // slab_min অনুযায়ী সাজিয়ে ধারাবাহিকতা যাচাই — গ্যাপ বা overlap থাকলে
    // সেই SR-দের জন্য commission_rate silently ০ resolve করবে, তাই hard reject।
    const sorted = [...slabs]
        .map(s => ({
            min: parseFloat(s.slab_min),
            max: (s.slab_max === null || s.slab_max === undefined || s.slab_max === '') ? null : parseFloat(s.slab_max),
        }))
        .sort((a, b) => a.min - b.min);

    for (let i = 0; i < sorted.length - 1; i++) {
        const current = sorted[i];
        const next    = sorted[i + 1];

        if (current.max === null) {
            return `৳${current.min}-এর পর একটা "সীমাহীন" (সর্বোচ্চ ফাঁকা) স্ল্যাব আছে, কিন্তু তার পরেও আরও স্ল্যাব দেওয়া আছে — এই দুটো একসাথে overlap করছে। শুধু সবচেয়ে উপরের স্ল্যাবটাই সীমাহীন হতে পারে।`;
        }
        if (next.min > current.max + 1) {
            return `৳${current.max}-এর পর আর ৳${next.min}-এর আগে কোনো স্ল্যাব নেই (গ্যাপ ৳${current.max + 1}–৳${next.min - 1})। এই রেঞ্জে বিক্রি করা SR কোনো কমিশন পাবে না। এই গ্যাপ পূরণ করা একটা স্ল্যাব যোগ করুন।`;
        }
        if (next.min <= current.max) {
            return `৳${next.min}–৳${current.max} রেঞ্জ দুইটা স্ল্যাবে overlap করছে। একটা রেঞ্জের জন্য একটাই স্ল্যাব থাকা উচিত।`;
        }
    }

    // সবচেয়ে উপরের স্ল্যাবের max সীমাহীন (null) হওয়া উচিত — না হলে সর্বোচ্চ
    // স্ল্যাবের বাইরে বিক্রি করা SR-রাও silently ০% পাবে।
    const top = sorted[sorted.length - 1];
    if (top.max !== null) {
        return `সবচেয়ে বেশি বিক্রয়ের স্ল্যাবের "সর্বোচ্চ বিক্রয়" ফাঁকা (সীমাহীন) রাখতে হবে — নাহলে ৳${top.max}-এর বেশি বিক্রি করা SR কোনো কমিশন পাবে না।`;
    }

    return null; // ভ্যালিড
};

const updateSettings = async (req, res) => {
    try {
        const { slabs } = req.body;

        if (!slabs || !Array.isArray(slabs) || slabs.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'কমিশন স্ল্যাব তালিকা দিন।'
            });
        }

        const validationError = validateSlabContinuity(slabs);
        if (validationError) {
            return res.status(400).json({
                success: false,
                message: validationError
            });
        }

        // ✅ FIX: আগে এই দুইটা ধাপ আলাদা query() call ছিল (transaction ছাড়া), আর
        // deactivate-এ tenant_id filter ছিল না। ফলাফল:
        //  (ক) মাঝপথে fail করলে (network/validation) সব slab inactive হয়ে
        //      পড়ে থাকতো, কোনো নতুন active batch ছাড়াই।
        //  (খ) tenant_id ছাড়া UPDATE হওয়ায় এক tenant slab বাঁচালে অন্য সব
        //      tenant-এর active slab-ও নিষ্ক্রিয় হয়ে যেত (cross-tenant bug)।
        // এখন পুরো ব্যাপারটা একটা transaction-এ, শুধু নিজের tenant scope-এ।
        await withTransaction(async (client) => {
            // পুরনো স্ল্যাব নিষ্ক্রিয় করো — শুধু নিজের tenant-এর
            await client.query(
                'UPDATE commission_settings SET is_active = false WHERE tenant_id = $1',
                [req.tenantId]
            );

            // নতুন স্ল্যাব যোগ করো
            for (const slab of slabs) {
                await client.query(
                    `INSERT INTO commission_settings (slab_min, slab_max, rate, effective_from, is_active, tenant_id) VALUES ($1, $2, $3, CURRENT_DATE, true, $4)`,
                    [slab.slab_min, slab.slab_max || null, slab.rate, req.tenantId]
                );
            }

            // Audit log — একই transaction-এ, যাতে partial state না থাকে
            await client.query(
                `INSERT INTO audit_logs (user_id, action, table_name, new_value, tenant_id) VALUES ($1, 'UPDATE_COMMISSION_SETTINGS', 'commission_settings', $2, $3)`,
                [req.user.id, JSON.stringify(slabs), req.tenantId]
            );
        });

        return res.status(200).json({
            success: true,
            message: 'কমিশন স্ল্যাব আপডেট সফল।'
        });

    } catch (error) {
        logger.error('❌ Update Settings Error:', error.message);
        return res.status(500).json({ success: false, message: 'আপডেটে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET COMMISSION SUMMARY (Admin Dashboard)
// GET /api/commission/summary
// ============================================================

const getCommissionSummary = async (req, res) => {
    try {
        const { month, year } = req.query;
        const currentYear     = parseInt(year  || new Date().getFullYear());
        const currentMonth    = parseInt(month || new Date().getMonth() + 1);

        const result = await query(
            `SELECT
                COUNT(DISTINCT user_id)              AS total_workers,
                COALESCE(SUM(sales_amount), 0)       AS total_sales,
                COALESCE(SUM(CASE WHEN type='daily' THEN commission_amount END), 0) AS total_commission,
                COALESCE(SUM(CASE WHEN type='attendance_bonus' THEN commission_amount END), 0) AS total_bonus,
                COALESCE(SUM(commission_amount), 0)  AS grand_total
             FROM commission
             WHERE EXTRACT(YEAR  FROM date) = $1
               AND EXTRACT(MONTH FROM date) = $2
               AND user_id IN (SELECT id FROM users WHERE tenant_id = $3)`,
            [currentYear, currentMonth, req.tenantId]
        );

        return res.status(200).json({ success: true, data: result.rows[0] });

    } catch (error) {
        logger.error('❌ Commission Summary Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// PAY COMMISSION
// POST /api/commission/pay
// Admin/Accountant একজন worker এর মাসের কমিশন পরিশোধ করবে
// ============================================================

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const payCommission = async (req, res) => {
    try {
        const { worker_id, month, year, payment_reference, note } = req.body;

        if (!worker_id || !month || !year) {
            return res.status(400).json({
                success: false,
                message: 'worker_id, month এবং year দিন।'
            });
        }

        const monthNum = parseInt(month);
        const yearNum  = parseInt(year);
        if (!UUID_RE.test(String(worker_id)) ||
            !Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12 ||
            !Number.isInteger(yearNum)  || yearNum < 2000 || yearNum > 2100) {
            return res.status(400).json({
                success: false,
                message: 'worker_id, month বা year সঠিক নয়।'
            });
        }

        // payment reference না দিলে auto generate করো
        const ref = payment_reference?.trim() ||
            `PAY-${yearNum}-${String(monthNum).padStart(2, '0')}-${Date.now().toString().slice(-5)}`;

        // সবকিছু একটা transaction-এ: worker-এর tenant যাচাই → unpaid লক → আপডেট → audit।
        // FOR UPDATE থাকায় একই কমিশন দুজন একসাথে পরিশোধ করতে পারবে না।
        const result = await withTransaction(async (client) => {
            // 🔒 SECURITY: worker অবশ্যই এই tenant-এর হতে হবে।
            // অন্য tenant-এর worker হলে "নেই" বলা হয়, যাতে UUID আছে কিনা সেটাও ফাঁস না হয়।
            const workerRes = await client.query(
                'SELECT name_bn FROM users WHERE id = $1 AND tenant_id = $2',
                [worker_id, req.tenantId]
            );
            if (workerRes.rows.length === 0) {
                return { notFound: true };
            }

            const unpaid = await client.query(
                `SELECT id, commission_amount FROM commission
                 WHERE user_id = $1
                   AND EXTRACT(YEAR  FROM date) = $2
                   AND EXTRACT(MONTH FROM date) = $3
                   AND paid = false
                 FOR UPDATE`,
                [worker_id, yearNum, monthNum]
            );

            if (unpaid.rows.length === 0) {
                return { nothingToPay: true };
            }

            const totalAmount = unpaid.rows.reduce(
                (sum, r) => sum + parseFloat(r.commission_amount || 0), 0
            );

            await client.query(
                `UPDATE commission
                 SET paid              = true,
                     paid_at           = NOW(),
                     approved_by       = $1,
                     payment_reference = $2,
                     updated_at        = NOW()
                 WHERE id = ANY($3::uuid[])`,
                [req.user.id, ref, unpaid.rows.map(r => r.id)]
            );

            await client.query(
                `INSERT INTO audit_logs (user_id, action, table_name, new_value, tenant_id) VALUES ($1, 'PAY_COMMISSION', 'commission', $2, $3)`,
                [req.user.id, JSON.stringify({
                    worker_id, month: monthNum, year: yearNum,
                    total_amount: totalAmount,
                    payment_reference: ref,
                    entries_count: unpaid.rows.length,
                    note: note || null
                }), req.tenantId]
            );

            return {
                workerName:  workerRes.rows[0].name_bn,
                entriesPaid: unpaid.rows.length,
                totalAmount
            };
        });

        if (result.notFound) {
            return res.status(404).json({ success: false, message: 'Worker পাওয়া যায়নি।' });
        }
        if (result.nothingToPay) {
            return res.status(400).json({
                success: false,
                message: 'এই মাসে পরিশোধযোগ্য কোনো কমিশন নেই।'
            });
        }

        return res.status(200).json({
            success: true,
            message: `${result.workerName || 'Worker'} এর ৳${Math.round(result.totalAmount)} কমিশন পরিশোধ সফল।`,
            data: {
                entries_paid:      result.entriesPaid,
                total_amount:      result.totalAmount,
                payment_reference: ref,
                paid_at:           new Date().toISOString(),
                approved_by_name:  req.user.name_bn
            }
        });

    } catch (error) {
        logger.error('❌ Pay Commission Error:', error.message);
        return res.status(500).json({ success: false, message: 'পরিশোধে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET PAYABLE COMMISSIONS (Admin)
// GET /api/commission/payable
// সব worker এর unpaid commission summary
// ============================================================

const getPayableCommissions = async (req, res) => {
    try {
        const { month, year } = req.query;
        const currentYear  = parseInt(year  || new Date().getFullYear());
        const currentMonth = parseInt(month || new Date().getMonth() + 1);

        // 🚨 CRITICAL FIX (31 July 2026): tenant_id filter ছিল না —
        // প্রতিটা tenant-এর worker commission/salary ডেটা অন্য সব
        // tenant-এর কাছেও visible ছিল।
        const result = await query(
            `SELECT
                u.id          AS worker_id,
                u.name_bn,
                u.employee_code,
                u.basic_salary,
                COALESCE(SUM(c.commission_amount), 0)                              AS total_commission,
                COALESCE(SUM(CASE WHEN c.type='daily' THEN c.commission_amount END), 0) AS sales_commission,
                COALESCE(SUM(CASE WHEN c.type='attendance_bonus' THEN c.commission_amount END), 0) AS bonus,
                COUNT(c.id)   AS total_entries,
                COUNT(CASE WHEN c.paid = false THEN 1 END) AS unpaid_entries,
                COALESCE(SUM(CASE WHEN c.paid = false THEN c.commission_amount END), 0) AS unpaid_amount,
                bool_and(c.paid) AS fully_paid,
                MAX(c.paid_at)   AS last_paid_at,
                MAX(c.payment_reference) AS last_payment_ref
             FROM users u
             LEFT JOIN commission c
                ON u.id = c.user_id
                AND EXTRACT(YEAR  FROM c.date) = $1
                AND EXTRACT(MONTH FROM c.date) = $2
             WHERE u.role      = 'worker'
               AND u.status    = 'active'
               AND u.tenant_id = $3
             GROUP BY u.id, u.name_bn, u.employee_code, u.basic_salary
             ORDER BY unpaid_amount DESC, u.name_bn ASC`,
            [currentYear, currentMonth, req.tenantId]
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ Payable Commissions Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET LIVE COMMISSION — আজকের চলমান commission (real-time)
// GET /api/commission/live
// SR প্রতিটি sale-এর পরে এই endpoint poll করবে অথবা
// Firebase live/commission/{userId} node listen করবে
// ============================================================

const getLiveCommission = async (req, res) => {
    try {
        const workerId = req.user.id;
        const bdOffset = 6 * 60 * 60 * 1000;
        const today    = new Date(Date.now() + bdOffset).toISOString().split('T')[0];

        // আজকের commission DB থেকে নাও
        const commRes = await query(
            `SELECT
                sales_amount      AS total_sales,
                commission_rate   AS rate,
                commission_amount AS amount,
                paid,
                paid_at
             FROM commission
             WHERE user_id = $1 AND date = $2 AND type = 'daily'`,
            [workerId, today]
        );

        // আজকের বিক্রয় সংখ্যা (invoice count — payment method নির্বিশেষে)
        const saleCountRes = await query(
            `SELECT COUNT(*) AS count
             FROM sales_transactions
             WHERE worker_id = $1 AND date = $2
             AND tenant_id = $3`,
            [workerId, today, req.tenantId]
        );

        // commission slab info — SR জানবে পরের slab কত দূরে
        const slabRes = await query(
            `SELECT slab_min, slab_max, rate
             FROM commission_settings
             WHERE is_active = true
               AND tenant_id = $1
             ORDER BY slab_min ASC`,
            [req.tenantId]
        );

        const commission   = commRes.rows[0] || null;
        const sales        = saleCountRes.rows[0];
        // ✅ FIX: raw SUM(total_amount) না নিয়ে commissionable sales (বাকি বাদে,
        // আজ verified হওয়া collection যোগে) — commission টেবিলে যা আসলে জমা
        // হয়েছে সেটার সাথে slab progress যেন মিলে থাকে
        const totalSales   = await getDailyCommissionableSales(workerId, today);
        const currentRate  = parseFloat(commission?.rate   || 0);
        const earnedAmount = parseFloat(commission?.amount || 0);

        // এই SR-এর নিজস্ব রেট সেট থাকলে স্ল্যাব প্রযোজ্য নয় — "পরের স্ল্যাব" দেখানো হবে না
        const customRate = await getWorkerRateOverride(workerId, req.tenantId);

        // পরের slab কত দূরে
        const currentSlab = customRate !== null ? null : slabRes.rows.find(s =>
            totalSales >= parseFloat(s.slab_min) &&
            (s.slab_max === null || totalSales <= parseFloat(s.slab_max))
        );
        const nextSlab = customRate !== null ? null : slabRes.rows.find(s =>
            parseFloat(s.slab_min) > totalSales
        );

        return res.status(200).json({
            success: true,
            data: {
                date:           today,
                total_sales:    totalSales,
                sale_count:     parseInt(sales.count) || 0,
                commission: {
                    rate:       currentRate,
                    amount:     earnedAmount,
                    paid:       commission?.paid || false,
                    paid_at:    commission?.paid_at || null,
                },
                // null হলে কোম্পানির স্ল্যাব চলছে; সংখ্যা হলে এই SR-এর নির্দিষ্ট রেট (%)
                custom_rate:  customRate,
                current_slab: currentSlab
                    ? { min: currentSlab.slab_min, max: currentSlab.slab_max, rate: currentSlab.rate }
                    : null,
                // পরের slab-এ যেতে আর কত বিক্রি করতে হবে
                next_slab: nextSlab
                    ? {
                        min:          nextSlab.slab_min,
                        rate:         nextSlab.rate,
                        needed_sales: parseFloat(nextSlab.slab_min) - totalSales,
                        bonus_if_reached: Math.round(
                            (parseFloat(nextSlab.slab_min) * parseFloat(nextSlab.rate) / 100) - earnedAmount
                        )
                      }
                    : null, // সর্বোচ্চ slab-এ আছে
            }
        });

    } catch (error) {
        logger.error('❌ Live Commission Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET MY DAY COMMISSION BREAKDOWN (SR)
// GET /api/commission/my/day/:date
// কোন বিক্রি/আদায় থেকে কত কমিশন এসেছে — শুধু নিজের (req.user.id)
// ============================================================

const getMyDayBreakdown = async (req, res) => {
    try {
        const { date } = req.params;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
            return res.status(400).json({ success: false, message: 'তারিখ YYYY-MM-DD ফরম্যাটে দিন।' });
        }
        const data = await getDailyCommissionBreakdown(req.user.id, date, req.tenantId);
        return res.status(200).json({ success: true, data });
    } catch (error) {
        logger.error('❌ My Day Breakdown Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET WORKER COMMISSION RATES (Admin/Accountant)
// GET /api/commission/worker-rates
// প্রতিটি SR-এর নিজস্ব কমিশন রেট (null = কোম্পানির স্ল্যাব)
// ============================================================

const getWorkerRates = async (req, res) => {
    try {
        const result = await query(
            `SELECT id, employee_code, name_bn, name_en, status, commission_rate_override
             FROM users
             WHERE tenant_id = $1 AND role = 'worker'
             ORDER BY (status = 'active') DESC, name_en ASC NULLS LAST`,
            [req.tenantId]
        );
        return res.status(200).json({
            success: true,
            data: result.rows.map(r => ({
                id:            r.id,
                employee_code: r.employee_code,
                name:          r.name_bn || r.name_en,
                status:        r.status,
                rate:          r.commission_rate_override === null ? null : parseFloat(r.commission_rate_override),
            }))
        });
    } catch (error) {
        logger.error('❌ Get Worker Rates Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// SET WORKER COMMISSION RATE (শুধু Admin)
// PUT /api/commission/worker-rates/:userId
// body: { rate: 0..100 } — অথবা { rate: null } দিলে কোম্পানির স্ল্যাবে ফিরে যায়
//
// প্রভাব: নতুন রেট এই SR-এর পরের প্রতিটি বিক্রয়/আদায়ে (এবং রাতের জবে) আজকের
// অপরিশোধিত কমিশন নতুন করে হিসাব করে। যে দিনের কমিশন আগেই পরিশোধ (paid) হয়ে
// গেছে সেটা বদলায় না।
// ============================================================

const setWorkerRate = async (req, res) => {
    try {
        const { userId } = req.params;
        let { rate } = req.body || {};

        if (rate === '' || rate === undefined) rate = null;
        if (rate !== null) {
            const n = Number(rate);
            if (!Number.isFinite(n) || n < 0 || n > 100) {
                return res.status(400).json({ success: false, message: 'কমিশন রেট ০ থেকে ১০০ এর মধ্যে হতে হবে।' });
            }
            rate = Math.round(n * 100) / 100;
        }

        const user = await query(
            `SELECT id, role, commission_rate_override FROM users WHERE id = $1 AND tenant_id = $2`,
            [userId, req.tenantId]
        );
        if (user.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কর্মী পাওয়া যায়নি।' });
        }
        if (user.rows[0].role !== 'worker') {
            return res.status(400).json({ success: false, message: 'শুধু SR (worker)-এর জন্য আলাদা রেট সেট করা যায়।' });
        }

        const before = user.rows[0].commission_rate_override;

        await withTransaction(async (client) => {
            await client.query(
                `UPDATE users SET commission_rate_override = $1, updated_at = NOW()
                 WHERE id = $2 AND tenant_id = $3`,
                [rate, userId, req.tenantId]
            );
            await client.query(
                `INSERT INTO audit_logs (user_id, action, table_name, old_value, new_value, tenant_id)
                 VALUES ($1, 'UPDATE_WORKER_COMMISSION_RATE', 'users', $2, $3, $4)`,
                [
                    req.user.id,
                    JSON.stringify({ worker_id: userId, rate: before === null ? null : parseFloat(before) }),
                    JSON.stringify({ worker_id: userId, rate }),
                    req.tenantId,
                ]
            );
        });

        return res.status(200).json({
            success: true,
            message: rate === null
                ? 'এই SR এখন থেকে কোম্পানির স্ল্যাব অনুযায়ী কমিশন পাবে।'
                : `এই SR এখন থেকে সব বিক্রয়ে ${rate}% কমিশন পাবে।`,
            data: { id: userId, rate }
        });
    } catch (error) {
        logger.error('❌ Set Worker Rate Error:', error.message);
        return res.status(500).json({ success: false, message: 'আপডেটে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// SR × প্রডাক্ট ভিত্তিক কমিশন রেট
// ============================================================
// রেট বাছাই: (SR, প্রডাক্ট) রেট → SR-এর নির্দিষ্ট রেট → কোম্পানির স্ল্যাব।
// সারি না থাকলে/মুছলে ঐ প্রডাক্ট আগের নিয়মে (২ বা ৩ নম্বর) কমিশন দেয়।

// GET /api/commission/product-rates?worker_id=<uuid>&search=<text>
// এই SR-এর জন্য সব active প্রডাক্ট + (থাকলে) আলাদা রেট। (Admin/Accountant)
const getProductRates = async (req, res) => {
    try {
        const { worker_id: workerId, search } = req.query;
        if (!workerId) {
            return res.status(400).json({ success: false, message: 'SR নির্বাচন করুন।' });
        }
        const w = await query(
            `SELECT id, role, commission_rate_override FROM users WHERE id = $1 AND tenant_id = $2`,
            [workerId, req.tenantId]
        );
        if (w.rows.length === 0 || w.rows[0].role !== 'worker') {
            return res.status(404).json({ success: false, message: 'SR পাওয়া যায়নি।' });
        }

        const params = [req.tenantId, workerId];
        let searchSql = '';
        if (search && String(search).trim()) {
            params.push(`%${String(search).trim()}%`);
            searchSql = `AND (p.name ILIKE $3 OR p.sku ILIKE $3)`;
        }

        const result = await query(
            `SELECT p.id, p.name, p.sku, p.price, p.unit,
                    r.rate
             FROM products p
             LEFT JOIN sr_product_commission_rates r
                    ON r.product_id = p.id AND r.worker_id = $2 AND r.tenant_id = $1
             WHERE p.tenant_id = $1 AND p.is_active = true ${searchSql}
             ORDER BY (r.rate IS NOT NULL) DESC, p.name ASC`,
            params
        );

        const overrideRaw = w.rows[0].commission_rate_override;
        return res.status(200).json({
            success: true,
            data: {
                worker_id: workerId,
                // প্রডাক্টে আলাদা রেট না থাকলে এই রেট প্রযোজ্য (null = কোম্পানির স্ল্যাব)
                fallback_rate: overrideRaw === null || overrideRaw === undefined ? null : parseFloat(overrideRaw),
                products: result.rows.map(r => ({
                    id:            r.id,
                    name:          r.name,
                    sku:           r.sku,
                    price:         r.price === null ? null : parseFloat(r.price),
                    unit:          r.unit,
                    rate:          r.rate === null ? null : parseFloat(r.rate),
                })),
            },
        });
    } catch (error) {
        logger.error('❌ Get Product Rates Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// PUT /api/commission/product-rates/:workerId   (শুধু Admin)
// body: { rates: [{ product_id, rate }] } — rate: 0..100 (সেট) অথবা null (আলাদা রেট মুছে ফেলো)
// প্রভাব: পরের বিক্রয়/আদায় থেকে; পরিশোধ হয়ে যাওয়া দিনের কমিশন বদলায় না।
const setProductRates = async (req, res) => {
    try {
        const { workerId } = req.params;
        const list = Array.isArray(req.body?.rates) ? req.body.rates : null;
        if (!list || list.length === 0) {
            return res.status(400).json({ success: false, message: 'কোনো পরিবর্তন পাঠানো হয়নি।' });
        }
        if (list.length > 1000) {
            return res.status(400).json({ success: false, message: 'একবারে সর্বোচ্চ ১০০০টি প্রডাক্ট সেভ করা যায়।' });
        }

        // ইনপুট যাচাই + একই প্রডাক্ট দুইবার এলে শেষটা নেওয়া
        const cleaned = new Map();
        for (const it of list) {
            const pid = it && it.product_id;
            if (!pid || typeof pid !== 'string') {
                return res.status(400).json({ success: false, message: 'প্রডাক্ট আইডি সঠিক নয়।' });
            }
            let rate = it.rate;
            if (rate === '' || rate === undefined) rate = null;
            if (rate !== null) {
                const n = Number(rate);
                if (!Number.isFinite(n) || n < 0 || n > 100) {
                    return res.status(400).json({ success: false, message: 'কমিশন রেট ০ থেকে ১০০ এর মধ্যে হতে হবে।' });
                }
                rate = Math.round(n * 100) / 100;
            }
            cleaned.set(pid, rate);
        }
        const productIds = [...cleaned.keys()];

        const w = await query(
            `SELECT id, role FROM users WHERE id = $1 AND tenant_id = $2`,
            [workerId, req.tenantId]
        );
        if (w.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কর্মী পাওয়া যায়নি।' });
        }
        if (w.rows[0].role !== 'worker') {
            return res.status(400).json({ success: false, message: 'শুধু SR (worker)-এর জন্য প্রডাক্ট রেট সেট করা যায়।' });
        }

        // সব প্রডাক্ট এই কোম্পানির কিনা
        const owned = await query(
            `SELECT id FROM products WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
            [req.tenantId, productIds]
        );
        if (owned.rows.length !== productIds.length) {
            return res.status(400).json({ success: false, message: 'কিছু প্রডাক্ট পাওয়া যায়নি।' });
        }

        let upserted = 0, removed = 0;
        await withTransaction(async (client) => {
            const before = await client.query(
                `SELECT product_id, rate FROM sr_product_commission_rates
                 WHERE tenant_id = $1 AND worker_id = $2 AND product_id = ANY($3::uuid[])`,
                [req.tenantId, workerId, productIds]
            );
            const beforeMap = {};
            for (const r of before.rows) beforeMap[r.product_id] = parseFloat(r.rate);

            // ✅ N+1 fix (P2-8): প্রতি প্রডাক্টে আলাদা DELETE/INSERT-এর বদলে একটা DELETE + একটা upsert।
            // cleaned একটা Map, তাই product_id ইউনিক — ON CONFLICT একই সারি দুইবার ছোঁয় না।
            const toDelete = [], upsertIds = [], upsertRates = [];
            for (const [pid, rate] of cleaned) {
                if (rate === null) toDelete.push(pid);
                else { upsertIds.push(pid); upsertRates.push(rate); }
            }
            if (toDelete.length > 0) {
                const d = await client.query(
                    `DELETE FROM sr_product_commission_rates
                     WHERE tenant_id = $1 AND worker_id = $2 AND product_id = ANY($3::uuid[])`,
                    [req.tenantId, workerId, toDelete]
                );
                removed += d.rowCount || 0;
            }
            if (upsertIds.length > 0) {
                await client.query(
                    `INSERT INTO sr_product_commission_rates (tenant_id, worker_id, product_id, rate)
                     SELECT $1, $2, t.pid, t.rate
                     FROM unnest($3::uuid[], $4::numeric[]) AS t(pid, rate)
                     ON CONFLICT (tenant_id, worker_id, product_id)
                     DO UPDATE SET rate = EXCLUDED.rate, updated_at = NOW()`,
                    [req.tenantId, workerId, upsertIds, upsertRates]
                );
                upserted += upsertIds.length;
            }

            const afterMap = {};
            for (const [pid, rate] of cleaned) afterMap[pid] = rate;
            await client.query(
                `INSERT INTO audit_logs (user_id, action, table_name, old_value, new_value, tenant_id)
                 VALUES ($1, 'UPDATE_SR_PRODUCT_COMMISSION_RATES', 'sr_product_commission_rates', $2, $3, $4)`,
                [
                    req.user.id,
                    JSON.stringify({ worker_id: workerId, rates: beforeMap }),
                    JSON.stringify({ worker_id: workerId, rates: afterMap }),
                    req.tenantId,
                ]
            );
        });

        return res.status(200).json({
            success: true,
            message: `${upserted}টি প্রডাক্টের রেট সেভ হয়েছে${removed ? `, ${removed}টি মুছেছে` : ''}।`,
            data: { upserted, removed },
        });
    } catch (error) {
        if (error.code === '42P01') {
            return res.status(500).json({ success: false, message: 'ডেটাবেস মাইগ্রেশন (migration_sr_product_commission_rates.sql) এখনো চালানো হয়নি।' });
        }
        logger.error('❌ Set Product Rates Error:', error.message);
        return res.status(500).json({ success: false, message: 'আপডেটে সমস্যা হয়েছে।' });
    }
};

module.exports = {
    getMyCommission,
    getBonusStatus,
    getTeamCommission,
    getAllCommission,
    getSettings,
    updateSettings,
    getCommissionSummary,
    calculateCommission,
    payCommission,
    getPayableCommissions,
    getLiveCommission,
    getWorkerRates,
    setWorkerRate,
    getProductRates,
    setProductRates,
    getMyDayBreakdown
};
