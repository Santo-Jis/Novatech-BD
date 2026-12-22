const { sendEmail } = require('../services/email.service');
const bcrypt            = require('bcryptjs');
const logger            = require('../config/logger');
const { query, withTransaction } = require('../config/db');
const {
    generateEmployeeCode,
    uploadToCloudinary,
    uploadToDrive,
    generateTempPassword,   // একটিমাত্র পাসওয়ার্ড জেনারেটর — service থেকে import
    sendWelcomeSMS,
    generateEmployeePDF
} = require('../services/employee.service');
const { deleteAllUserSessions } = require('../services/auth.service');

// ============================================================
// SEAT LIMIT (রোল-ভিত্তিক সীমা) — trial/paid প্ল্যান অনুযায়ী
// signup-এর সময় (onboarding.controller.js) role অনুযায়ী seat_count
// tenant_seats টেবিলে সেভ হয় (যেমন: worker=4, manager=1)। এতদিন সেটা
// শুধু রেকর্ড হিসেবে থাকত, বাস্তবে কর্মচারী তৈরির সময় চেক হতো না —
// এখানে সেটাই enforce করা হচ্ছে।
// ============================================================
const ROLE_LABELS = {
    admin:        'Admin',
    manager:      'Manager',
    worker:       'Sr (Worker)',
    shop_keeper:  'Shop Keeper',
    stock_keeper: 'Stock Keeper',
};

// admin-এর জন্য tenant_seats-এ কোনো row থাকে না (onboarding.controller.js-এ
// admin আলাদাভাবে হ্যান্ডেল হয়, সবসময় ১টা — যে সাইনআপ করেছে), তাই এখানেও
// admin-কে seat-limit চেকের বাইরে রাখা হলো
const SEAT_EXEMPT_ROLES = ['admin'];

// role এখনো ফিচার-হিসেবে লাইভ না — users.role ENUM-এই এই ভ্যালু নেই, আর
// "কর্মচারী যোগ করুন" ফর্মের role dropdown-এও (EmployeeForm.jsx) এই দুইটা
// role নেই। onboarding.controller.js এখন এই role-গুলোতে trial সাইনআপে সিট
// রিজার্ভ/বুক করতে দেয় (২টা পর্যন্ত), কিন্তু আসল কর্মচারী তৈরি এখনো এখানেই
// আটকানো — নিচে assertSeatAvailable দেখো। এই তালিকা বদলানোর একমাত্র সময়
// হলো যখন role দুটো সত্যিকারের ফিচার হিসেবে চালু হবে (ENUM migration +
// role dropdown + permissions সব একসাথে যোগ করে)।
const NOT_YET_LIVE_ROLES_DISPLAY = ['shop_keeper', 'stock_keeper'];

/**
 * নতুন কর্মচারী তৈরির আগে (বা archived কর্মচারী reactivate করার আগে)
 * চেক করে যে এই role-এ tenant-এর কেনা সিট এখনো খালি আছে কিনা।
 *
 * অবশ্যই withTransaction-এর ভেতরের `client` দিয়ে কল করতে হবে —
 * FOR UPDATE দিয়ে tenant_seats row লক করা হয়, যাতে দুইটা request
 * একসাথে এলেও (race condition) সীমার বেশি সিট বুক না হয়ে যায়।
 *
 * সিট না থাকলে থ্রো করে একটা Error যার { code: 'SEAT_LIMIT_REACHED',
 * role, used, limit } থাকে — ক্যাচ ব্লকে সেটা ধরে 403 রিটার্ন করতে হবে।
 */
const assertSeatAvailable = async (client, tenantId, role) => {
    if (SEAT_EXEMPT_ROLES.includes(role)) return;

    // shop_keeper/stock_keeper-এর জন্য সিট রিজার্ভ থাকতে পারে (trial প্যাকেজে
    // ২টা পর্যন্ত), কিন্তু role এখনো ফিচার-হিসেবে চালু হয়নি — সরাসরি এখানেই
    // পরিষ্কার একটা এরর দিয়ে আটকানো হচ্ছে, যাতে EmployeeForm.jsx-এর dropdown
    // বাইপাস করে কেউ সরাসরি API কল করলে raw DB এরর (invalid input value for
    // enum user_role) না দেখে, একটা বোধগম্য মেসেজ পায়।
    if (NOT_YET_LIVE_ROLES_DISPLAY.includes(role)) {
        const err = new Error('ROLE_NOT_LIVE');
        err.code  = 'ROLE_NOT_LIVE';
        err.role  = role;
        throw err;
    }

    const seatRow = await client.query(
        `SELECT seat_count FROM tenant_seats WHERE tenant_id = $1 AND role = $2 FOR UPDATE`,
        [tenantId, role]
    );
    const limit = seatRow.rows[0]?.seat_count ?? 0;

    const usedRow = await client.query(
        // role::text — একই কারণে (দেখো getSeatStatus-এর কমেন্ট) users.role
        // ENUM হওয়ায় সরাসরি তুলনা করলে shop_keeper/stock_keeper-এর মতো
        // এখনো-লাইভ-না role-এর জন্য "invalid input value for enum" এরর হতে পারে
        `SELECT COUNT(*)::int AS used FROM users
         WHERE tenant_id = $1 AND role::text = $2 AND status != 'archived'`,
        [tenantId, role]
    );
    const used = usedRow.rows[0]?.used ?? 0;

    if (used >= limit) {
        const err = new Error('SEAT_LIMIT_REACHED');
        err.code  = 'SEAT_LIMIT_REACHED';
        err.role  = role;
        err.used  = used;
        err.limit = limit;
        throw err;
    }
};

// ============================================================
// GET SEAT STATUS — রোল-ভিত্তিক সিট ব্যবহার (Admin dashboard)
// GET /api/employees/seats
// প্রতিটা role-এ কতটা সিট কেনা আছে (tenant_seats), কতটা ব্যবহৃত হচ্ছে
// (active/pending/suspended users), আর কতটা বাকি আছে — সেইটা রিটার্ন
// করে, যাতে Admin নতুন কর্মচারী যোগ করার আগেই বুঝতে পারে সিট আছে কিনা।
// ============================================================
const getSeatStatus = async (req, res) => {
    try {
        const roles = Object.keys(ROLE_LABELS);

        const seatRows = await query(
            `SELECT role, seat_count FROM tenant_seats WHERE tenant_id = $1`,
            [req.tenantId]
        );
        const limitByRole = {};
        seatRows.rows.forEach((r) => { limitByRole[r.role] = r.seat_count; });

        const usedRows = await query(
            // ⚠️ role::text cast করা জরুরি — users.role আসলে একটা Postgres
            // ENUM (user_role), আর সেই enum-এ এখনো 'shop_keeper'/'stock_keeper'
            // value যোগ করা হয়নি (এই role গুলো এখনো লাইভ না)। ANY($2)-এ ওই
            // দুইটা role থাকলে Postgres পুরো array-টা enum-এ cast করার
            // চেষ্টা করে, আর সেটা fail করে পুরো query-ই ভেঙে দিতো
            // (22P02: invalid input value for enum) — role::text দিয়ে
            // সেটা এড়ানো হলো
            `SELECT role::text AS role, COUNT(*)::int AS used FROM users
             WHERE tenant_id = $1 AND status != 'archived'
             GROUP BY role::text`,
            [req.tenantId]
        );
        const usedByRole = {};
        usedRows.rows.forEach((r) => { usedByRole[r.role] = r.used; });

        const seats = roles.map((role) => {
            const isExempt = SEAT_EXEMPT_ROLES.includes(role); // admin — সীমা নেই
            const limit    = limitByRole[role] ?? 0;
            const used     = usedByRole[role] ?? 0;

            return {
                role,
                label: ROLE_LABELS[role],
                unlimited: isExempt,
                limit: isExempt ? null : limit,
                used,
                remaining: isExempt ? null : Math.max(limit - used, 0),
                live: !NOT_YET_LIVE_ROLES_DISPLAY.includes(role),
            };
        });

        return res.status(200).json({ success: true, data: { seats } });
    } catch (error) {
        logger.error('❌ Get Seat Status Error:', error.message);
        return res.status(500).json({ success: false, message: 'সিট তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET ALL EMPLOYEES
// GET /api/employees
// Admin → সব, Manager → নিজের টিম
// ============================================================

const getEmployees = async (req, res) => {
    try {
        const { role, status, search, page = 1, limit = 20 } = req.query;
        const offset = (page - 1) * limit;

        // 🚨 CRITICAL FIX (31 July 2026): এখানে tenant_id filter ছিল না —
        // যেকোনো tenant-এর Admin/Manager প্ল্যাটফর্মের সব tenant-এর
        // পুরো কর্মচারী তালিকা (নাম, ফোন, salary, outstanding dues সহ)
        // দেখতে পেত। এটা এখন সবার আগে filter হিসেবে বসানো হলো।
        let conditions = ['u.tenant_id = $1', 'u.status != $2'];
        let params     = [req.tenantId, 'archived'];
        let paramCount = 2;

        // Team filter (Manager শুধু নিজের টিম)
        if (req.teamFilter) {
            paramCount++;
            conditions.push(`u.manager_id = $${paramCount}`);
            params.push(req.teamFilter);
        }

        // Worker নিজের ডাটা
        if (req.user.role === 'worker') {
            paramCount++;
            conditions.push(`u.id = $${paramCount}`);
            params.push(req.user.id);
        }

        if (role) {
            paramCount++;
            conditions.push(`u.role = $${paramCount}`);
            params.push(role);
        }

        if (status) {
            paramCount++;
            conditions.push(`u.status = $${paramCount}`);
            params.push(status);
        }

        if (search) {
            paramCount++;
            conditions.push(
                `(u.name_bn ILIKE $${paramCount} OR u.name_en ILIKE $${paramCount} 
                  OR u.phone ILIKE $${paramCount} OR u.employee_code ILIKE $${paramCount})`
            );
            params.push(`%${search}%`);
        }

        const whereClause = conditions.join(' AND ');

        // মোট সংখ্যা
        const countResult = await query(
            `SELECT COUNT(*) FROM users u WHERE ${whereClause}`,
            params
        );

        // ডাটা
        paramCount++;
        params.push(limit);
        paramCount++;
        params.push(offset);

        const result = await query(
            `SELECT u.id, u.role, u.employee_code, u.name_bn, u.name_en,
                    u.email, u.phone, u.status, u.join_date, u.profile_photo,
                    u.basic_salary, u.outstanding_dues,
                    m.name_bn AS manager_name
             FROM users u
             LEFT JOIN users m ON u.manager_id = m.id
             WHERE ${whereClause}
             ORDER BY u.created_at DESC
             LIMIT $${paramCount - 1} OFFSET $${paramCount}`,
            params
        );

        return res.status(200).json({
            success: true,
            data: {
                employees:  result.rows,
                total:      parseInt(countResult.rows[0].count),
                page:       parseInt(page),
                totalPages: Math.ceil(countResult.rows[0].count / limit)
            }
        });

    } catch (error) {
        logger.error('❌ Get Employees Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET ONE EMPLOYEE
// GET /api/employees/:id
// ============================================================

const getEmployee = async (req, res) => {
    try {
        const result = await query(
            `SELECT u.*, m.name_bn AS manager_name, m.employee_code AS manager_code
             FROM users u
             LEFT JOIN users m ON u.manager_id = m.id
             WHERE u.id = $1
             AND u.tenant_id = $2`,
            [req.params.id, req.tenantId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কর্মচারী পাওয়া যায়নি।' });
        }

        const { password_hash, ...employee } = result.rows[0];

        return res.status(200).json({ success: true, data: employee });

    } catch (error) {
        logger.error('❌ Get Employee Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// emergency_contact (jsonb কলাম): object {name, relation, phone, address}, plain string বা null রাখা যায়।
// Frontend FormData-তে object JSON string হয়ে আসে, তাই আগে parse করি।
// ফাঁকা হলে null; নইলে jsonb-এর জন্য JSON string ফেরত দেয়।
const normalizeEmergencyContact = (value) => {
    if (value === undefined || value === null) return null;
    let v = value;
    if (typeof v === 'string') {
        const t = v.trim();
        if (t === '') return null;
        if (t.startsWith('{') || t.startsWith('[')) {
            try { v = JSON.parse(t); } catch { return JSON.stringify(t); }
        } else {
            return JSON.stringify(t);
        }
    }
    if (typeof v === 'object' && v !== null) {
        const hasValue = Object.values(v).some(x => x !== null && x !== undefined && String(x).trim() !== '');
        return hasValue ? JSON.stringify(v) : null;
    }
    return JSON.stringify(String(v));
};

// ============================================================
// CREATE EMPLOYEE
// POST /api/employees
// Admin/Manager → pending status এ সেভ হবে
// ============================================================

const createEmployee = async (req, res) => {
    try {
        const {
            role, name_bn, name_en, father_name, mother_name,
            email, phone, phone2, dob, gender, marital_status, nid,
            permanent_address, current_address, district, thana,
            skills, education, experience, emergency_contact,
            basic_salary, manager_id
        } = req.body;

        // প্রয়োজনীয় তথ্য যাচাই
        if (!name_bn || !name_en || !phone || !role) {
            return res.status(400).json({
                success: false,
                message: 'নাম (বাংলা/ইংরেজি), ফোন এবং পদবী আবশ্যক।'
            });
        }

        // বাধ্যতামূলক তথ্য যাচাই (frontend বাইপাস হলেও backend আটকাবে)
        const blank = v => v === undefined || v === null || String(v).trim() === '';
        const bdPhone = /^01[3-9]\d{8}$/;
        const missing = [];
        if (blank(father_name))       missing.push('পিতার নাম');
        if (blank(dob))               missing.push('জন্ম তারিখ');
        if (blank(nid))               missing.push('NID নম্বর');
        else if (!/^(\d{10}|\d{13}|\d{17})$/.test(String(nid).trim())) missing.push('সঠিক NID নম্বর');
        if (!bdPhone.test(String(phone).trim())) missing.push('সঠিক মোবাইল নম্বর (01XXXXXXXXX)');
        if (!blank(email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) missing.push('সঠিক ইমেইল');
        if (blank(district))          missing.push('জেলা');
        if (blank(thana))             missing.push('থানা/উপজেলা');
        if (blank(permanent_address)) missing.push('স্থায়ী ঠিকানা');
        if (blank(current_address))   missing.push('বর্তমান ঠিকানা');
        if (blank(basic_salary) || Number(basic_salary) < 0) missing.push('মূল বেতন');
        let ecObj = emergency_contact;
        if (typeof ecObj === 'string') { try { ecObj = JSON.parse(ecObj); } catch { ecObj = null; } }
        if (!ecObj || typeof ecObj !== 'object' || blank(ecObj.name) || blank(ecObj.relation) || !bdPhone.test(String(ecObj.phone || '').trim())) {
            missing.push('জরুরি যোগাযোগ (নাম, সম্পর্ক, সঠিক মোবাইল)');
        }
        if (missing.length > 0) {
            return res.status(400).json({
                success: false,
                message: 'এগুলো পূরণ করুন: ' + missing.join(', ')
            });
        }

        // ফোন নম্বর আগে থেকে আছে কিনা
        const existing = await query(
            'SELECT id, status FROM users WHERE phone = $1 OR (email IS NOT NULL AND email = $2)',
            [phone, email || null]
        );

        if (existing.rows.length > 0) {
            const found = existing.rows[0];
            // যদি archived হয় → reactivate করার সুযোগ দাও
            if (found.status === 'archived') {
                return res.status(409).json({
                    success: false,
                    code: 'ARCHIVED_EXISTS',
                    message: 'এই কর্মচারী আগে বরখাস্ত হয়েছিলেন। পুনরায় যুক্ত করবেন?',
                    data: { existing_id: found.id }
                });
            }
            // active/pending/suspended → সত্যিকারের duplicate
            return res.status(400).json({
                success: false,
                message: 'এই ফোন নম্বর বা ইমেইল আগে থেকেই নিবন্ধিত।'
            });
        }

        // প্রোফাইল ছবি Cloudinary তে আপলোড
        let profilePhotoUrl = null;
        if (req.files?.profile_photo?.[0]) {
            profilePhotoUrl = await uploadToCloudinary(
                req.files.profile_photo[0].buffer,
                'profiles',
                `emp_${phone}_${Date.now()}`
            );
        }

        // ডকুমেন্ট Drive তে আপলোড
        let documentUrls = [];
        if (req.files?.documents) {
            for (const doc of req.files.documents) {
                const uploaded = await uploadToDrive(
                    doc.buffer,
                    doc.originalname,
                    doc.mimetype
                );
                if (uploaded) documentUrls.push(uploaded);
            }
        }

        // অস্থায়ী পাসওয়ার্ড তৈরি
        const tempPassword = generateTempPassword();
        const passwordHash = await bcrypt.hash(tempPassword, 10) // 12→10: Render free CPU অপ্টিমাইজড;

        // DB তে সেভ (pending status) — seat-limit চেক ও insert একই
        // transaction-এ (row-lock সহ), যাতে race condition-এ কেউ সীমার
        // বেশি কর্মচারী তৈরি করতে না পারে
        const newEmployee = await withTransaction(async (client) => {
            await assertSeatAvailable(client, req.tenantId, role);

            const result = await client.query(
                `INSERT INTO users (
                    role, name_bn, name_en, father_name, mother_name,
                    email, phone, phone2, dob, gender, marital_status, nid,
                    permanent_address, current_address, district, thana,
                    skills, education, experience, emergency_contact,
                    profile_photo, basic_salary, manager_id,
                    password_hash, status, join_date, tenant_id) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                    $11, $12, $13, $14, $15, $16, $17, $18, $19,
                    $20, $21, $22, $23, $24, 'pending', CURRENT_DATE
                 , $25) RETURNING id, name_bn, phone, role, status`,
                [
                    role, name_bn, name_en, father_name || null, mother_name || null,
                    email || null, phone, phone2 || null,
                    dob || null, gender || null, marital_status || null, nid || null,
                    permanent_address || null, current_address || null,
                    district || null, thana || null,
                    skills ? JSON.stringify(skills) : '{}',
                    education ? JSON.stringify(education) : '[]',
                    experience ? JSON.stringify(experience) : '[]',
                    normalizeEmergencyContact(emergency_contact),
                    profilePhotoUrl,
                    basic_salary || 0,
                    manager_id || req.user.manager_id || null,
                    passwordHash,
                    req.tenantId  // SaaS: tenant_id = $25
                ]
            );

            return result.rows[0];
        });

        // temp password সাময়িক সংরক্ষণ (approval এর পরে SMS যাবে)
        // এখন শুধু response এ দেখাচ্ছি (Admin দেখবে)
        return res.status(201).json({
            success: true,
            message: `কর্মচারী তৈরি হয়েছে। Admin এর অনুমোদনের অপেক্ষায়।`,
            data: {
                ...newEmployee,
                temp_password: tempPassword, // Admin দেখবে, approval এর পরে SMS যাবে
                documents: documentUrls
            }
        });

    } catch (error) {
        if (error.code === 'SEAT_LIMIT_REACHED') {
            const label = ROLE_LABELS[error.role] || error.role;
            return res.status(403).json({
                success: false,
                code: 'SEAT_LIMIT_REACHED',
                message: `"${label}" রোলের সব সিট (${error.used}/${error.limit}) ব্যবহার হয়ে গেছে। নতুন কর্মচারী যোগ করতে হলে আগে সিট বাড়াতে হবে।`,
                data: { role: error.role, used: error.used, limit: error.limit }
            });
        }
        if (error.code === 'ROLE_NOT_LIVE') {
            const label = ROLE_LABELS[error.role] || error.role;
            return res.status(400).json({
                success: false,
                code: 'ROLE_NOT_LIVE',
                message: `"${label}" রোলটা এখনো চালু হয়নি (শীঘ্রই আসছে) — সিট রিজার্ভ করা থাকলেও এই মুহূর্তে এই রোলে কর্মচারী তৈরি করা যাবে না।`,
                data: { role: error.role }
            });
        }
        logger.error(`❌ Create Employee Error: ${error.message}`);
        if (error.code === '23505') {
            return res.status(400).json({ success: false, message: 'এই তথ্য আগে থেকেই আছে।' });
        }
        return res.status(500).json({ success: false, message: 'কর্মচারী তৈরিতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET PENDING EMPLOYEES
// GET /api/employees/pending
// ============================================================

const getPendingEmployees = async (req, res) => {
    try {
        // Manager শুধু নিজের টিমের pending employee দেখবে
        const isManager = req.user.role === 'manager';
        const params = isManager ? [req.tenantId, req.user.id] : [req.tenantId];
        const whereExtra = isManager ? ' AND manager_id = $2' : '';

        const result = await query(
            `SELECT id, role, name_bn, name_en, email, phone,
                    join_date, profile_photo, created_at, manager_id
             FROM users
             WHERE status = 'pending' AND tenant_id = $1${whereExtra}
             ORDER BY created_at DESC`,
            params
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ Get Pending Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// APPROVE EMPLOYEE
// PUT /api/employees/:id/approve
// ============================================================

const approveEmployee = async (req, res) => {
    try {
        const { id }         = req.params;
        // অ্যাডমিন পাসওয়ার্ড লিখে দিলে সেটাই বসবে, না দিলে অটো তৈরি হবে
        const typed = String(req.body?.temp_password || '').trim();
        if (typed && typed.length < 6) {
            return res.status(400).json({ success: false, message: 'পাসওয়ার্ড কমপক্ষে ৬ ক্যারেক্টার দিন।' });
        }
        const temp_password = typed || generateTempPassword();
        const passwordHash  = await bcrypt.hash(temp_password, 10); // ✅ DB তে save করার জন্য hash

        // Employee তথ্য নাও
        const empResult = await query(
            'SELECT * FROM users WHERE id = $1 AND status = $2',
            [id, 'pending']
        );

        if (empResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'পেন্ডিং কর্মচারী পাওয়া যায়নি।'
            });
        }

        const employee = empResult.rows[0];

        // Manager শুধু নিজের টিমের employee approve করতে পারবে
        if (req.user.role === 'manager' && employee.manager_id !== req.user.id) {
            return res.status(403).json({
                success: false,
                message: 'এই কর্মচারী আপনার টিমের সদস্য নন।'
            });
        }

        // Employee Code জেনারেট
        const employeeCode = await generateEmployeeCode(
            employee.role,
            employee.join_date,
            req.tenantId
        );

        // Status আপডেট + নতুন password_hash ✅ save করো
        await query(
            `UPDATE users 
             SET status = 'active', employee_code = $1, password_hash = $2, updated_at = NOW()
             WHERE id = $3
             AND tenant_id = $4`,
            [employeeCode, passwordHash, id, req.tenantId]
        );

        // Audit Log
        await query(
            `INSERT INTO audit_logs (user_id, action, table_name, record_id, new_value, tenant_id) VALUES ($1, 'APPROVE_EMPLOYEE', 'users', $2, $3, $4)`,
            [req.user.id, id, JSON.stringify({ employee_code: employeeCode, status: 'active' }), req.tenantId]
        );

        // SMS পাঠাও
        if (temp_password) {
            await sendWelcomeSMS(employee, employeeCode, temp_password, req.tenantId);
            if (employee.email) {
              const html = `<div style="font-family:Arial;max-width:500px;margin:auto;border:1px solid #eee;border-radius:10px;overflow:hidden">
                <div style="background:#1e3a8a;padding:20px;text-align:center">
                  <h2 style="color:white;margin:0">ZovoriX</h2>
                </div>
                <div style="padding:24px">
                  <p>আস্সালামু আলাইকুম <strong>${employee.name_bn}</strong>,</p>
                  <p>আপনার অ্যাকাউন্ট অনুমোদিত হয়েছে। ✅</p>
                  <div style="background:#f0f4ff;border-radius:8px;padding:16px;margin:16px 0">
                    <p style="margin:4px 0">🪪 কর্মচারী কোড: <strong>${employeeCode}</strong></p>
                    <p style="margin:4px 0">🔑 অস্থায়ী পাসওয়ার্ড: <strong>${temp_password}</strong></p>
                  </div>
                  <p style="color:#e74c3c">প্রথম লগইনের পর পাসওয়ার্ড পরিবর্তন করুন।</p>
                  <div style="text-align:center;margin:20px 0">
                    <a href="https://zovorix.vercel.app" style="background:#1e3a8a;color:white;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:bold;display:inline-block">🚀 অ্যাপে লগইন করুন</a>
                  </div>
                  <p style="font-size:13px;color:#666;text-align:center">অথবা এই লিংকে যান: <a href="https://zovorix.vercel.app" style="color:#1e3a8a">https://zovorix.vercel.app</a></p>
                  <p>ধন্যবাদ,<br><strong>ZovoriX টিম</strong></p>
                </div>
              </div>`;
              var _approveEmailResult = await sendEmail(employee.email, 'ZovoriX - অ্যাকাউন্ট অনুমোদিত ✅', html, '', { type: 'account_approved', tenant_id: req.tenantId });
            }
        }

        return res.status(200).json({
            success: true,
            message: `কর্মচারী অনুমোদন সফল। কোড: ${employeeCode}` + (typeof _approveEmailResult !== 'undefined' && _approveEmailResult && !_approveEmailResult.success
                ? (_approveEmailResult.blocked ? ' (ইমেইল পাঠানো যায়নি — ব্যালেন্স কম)' : ' (ইমেইল পাঠানো যায়নি)')
                : ''),
            data: { employee_code: employeeCode, temp_password }
        });

    } catch (error) {
        logger.error('❌ Approve Employee Error:', error.message);
        return res.status(500).json({ success: false, message: 'অনুমোদনে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// REJECT EMPLOYEE
// PUT /api/employees/:id/reject
// ============================================================

const rejectEmployee = async (req, res) => {
    try {
        const { id }     = req.params;
        const { reason } = req.body;

        // Manager শুধু নিজের টিমের employee reject করতে পারবে
        if (req.user.role === 'manager') {
            const check = await query(
                'SELECT manager_id FROM users WHERE id = $1 AND status = $2',
                [id, 'pending']
            );
            if (!check.rows.length || check.rows[0].manager_id !== req.user.id) {
                return res.status(403).json({
                    success: false,
                    message: 'এই কর্মচারী আপনার টিমের সদস্য নন।'
                });
            }
        }

        await query(
            `UPDATE users SET status = 'archived', updated_at = NOW() WHERE id = $1
             AND tenant_id = $2`,
            [id, req.tenantId]
        );

        // ✅ FIX: archived হলে সব session + Redis blocklist — instant token revoke
        await deleteAllUserSessions(id);

        await query(
            `INSERT INTO audit_logs (user_id, action, table_name, record_id, new_value, tenant_id) VALUES ($1, 'REJECT_EMPLOYEE', 'users', $2, $3, $4)`,
            [req.user.id, id, JSON.stringify({ reason }), req.tenantId]
        );

        return res.status(200).json({ success: true, message: 'কর্মচারীর আবেদন বাতিল করা হয়েছে।' });

    } catch (error) {
        logger.error('❌ Reject Employee Error:', error.message);
        return res.status(500).json({ success: false, message: 'বাতিলে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// SUSPEND EMPLOYEE
// PUT /api/employees/:id/suspend
// শুধু Admin
// ============================================================

const suspendEmployee = async (req, res) => {
    try {
        const { id }     = req.params;
        const { reason } = req.body;

        // Manager শুধু নিজের টিমের worker suspend করতে পারবে
        if (req.user.role === 'manager') {
            const check = await query(
                'SELECT manager_id, role FROM users WHERE id = $1',
                [id]
            );
            if (!check.rows.length || check.rows[0].manager_id !== req.user.id) {
                return res.status(403).json({
                    success: false,
                    message: 'এই কর্মচারী আপনার টিমের সদস্য নন।'
                });
            }
        }

        const result = await query(
            `UPDATE users 
             SET status = 'suspended', updated_at = NOW()
             WHERE id = $1 AND role != 'admin'
             AND tenant_id = $2
             RETURNING name_bn`,
            [id, req.tenantId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কর্মচারী পাওয়া যায়নি।' });
        }

        // ✅ FIX: suspended হলে সব session + Redis blocklist — instant token revoke
        await deleteAllUserSessions(id);

        await query(
            `INSERT INTO audit_logs (user_id, action, table_name, record_id, new_value, tenant_id) VALUES ($1, 'SUSPEND_EMPLOYEE', 'users', $2, $3, $4)`,
            [req.user.id, id, JSON.stringify({ reason, status: 'suspended' }), req.tenantId]
        );

        return res.status(200).json({
            success: true,
            message: `${result.rows[0].name_bn} কে বরখাস্ত করা হয়েছে।`
        });

    } catch (error) {
        logger.error('❌ Suspend Error:', error.message);
        return res.status(500).json({ success: false, message: 'বরখাস্তে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// EDIT EMPLOYEE
// PUT /api/employees/:id
// Worker/Manager এডিট করলে audit তৈরি হবে
// Admin সরাসরি এডিট করতে পারবে
// ============================================================

const editEmployee = async (req, res) => {
    try {
        const { id }   = req.params;
        const isAdmin  = req.user.role === 'admin';
        const isSelf   = req.user.id === id;

        // বর্তমান তথ্য নাও
        const current = await query(
            'SELECT * FROM users WHERE id = $1',
            [id]
        );

        if (current.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কর্মচারী পাওয়া যায়নি।' });
        }

        const currentData = current.rows[0];

        // নতুন ছবি আপলোড
        let profilePhotoUrl = currentData.profile_photo;
        if (req.files?.profile_photo?.[0]) {
            profilePhotoUrl = await uploadToCloudinary(
                req.files.profile_photo[0].buffer,
                'profiles',
                `emp_${currentData.phone}_${Date.now()}`
            );
        }

        // পরিবর্তনের তথ্য তৈরি
        const changes = {};
        const allowedFields = [
            'name_bn', 'name_en', 'father_name', 'mother_name',
            'email', 'phone2', 'dob', 'gender', 'marital_status',
            'permanent_address', 'current_address', 'district', 'thana',
            'skills', 'education', 'experience', 'emergency_contact'
        ];

        // Admin অতিরিক্ত ফিল্ড এডিট করতে পারবে
        if (isAdmin) {
            allowedFields.push('basic_salary', 'manager_id', 'role', 'expense_daily_limit');
        }

        allowedFields.forEach(field => {
            if (req.body[field] !== undefined) {
                changes[field] = req.body[field];
            }
        });
        if (changes.emergency_contact !== undefined) {
            changes.emergency_contact = normalizeEmergencyContact(changes.emergency_contact);
        }
        // প্রতি-কর্মী দৈনিক খরচ সীমা: খালি/'null' = কোম্পানির সাধারণ সীমা (NULL)
        if (changes.expense_daily_limit !== undefined) {
            const raw = changes.expense_daily_limit;
            if (raw === null || String(raw).trim() === '' || String(raw).trim() === 'null') {
                changes.expense_daily_limit = null;
            } else {
                const n = Number(raw);
                if (!Number.isFinite(n) || n < 0 || n > 9999999) {
                    return res.status(400).json({ success: false, message: 'দৈনিক খরচ সীমা সঠিক সংখ্যা হতে হবে।' });
                }
                changes.expense_daily_limit = n;
            }
        }

        if (profilePhotoUrl !== currentData.profile_photo) {
            changes.profile_photo = profilePhotoUrl;
        }

        if (Object.keys(changes).length === 0) {
            return res.status(400).json({ success: false, message: 'কোনো পরিবর্তন নেই।' });
        }

        if (isAdmin) {
            // Admin → সরাসরি আপডেট
            const setClause = Object.keys(changes)
                .map((key, i) => `${key} = $${i + 2}`)
                .join(', ');

            const updateParams = [id, ...Object.values(changes), req.tenantId];
            await query(
                `UPDATE users SET ${setClause}, updated_at = NOW() WHERE id = $1 AND tenant_id = $${updateParams.length}`,
                updateParams
            );

            await query(
                `INSERT INTO audit_logs (user_id, action, table_name, record_id, old_value, new_value, tenant_id) VALUES ($1, 'EDIT_EMPLOYEE', 'users', $2, $3, $4, $5)`,
                [req.user.id, id, JSON.stringify(currentData), JSON.stringify(changes), req.tenantId]
            );

            // ✅ FIX #9: role বা manager_id পরিবর্তন হলে সব refresh token মুছে দাও।
            // পুরনো token-এ পুরনো role থাকে — re-login না হওয়া পর্যন্ত stale role দিয়ে
            // কাজ করতে পারত। softLogout: refresh tokens মুছে দেয়, block করে না।
            if (changes.role !== undefined || changes.manager_id !== undefined) {
                await deleteAllUserSessions(id, { softLogout: true });
            }

            return res.status(200).json({ success: true, message: 'তথ্য আপডেট হয়েছে।' });

        } else {
            // Worker/Manager → audit তৈরি + সাথে সাথে দেখাবে (pending)
            // আগের মান সংরক্ষণ
            const previousValues = {};
            Object.keys(changes).forEach(key => {
                previousValues[key] = currentData[key];
            });

            // Audit তৈরি
            const auditResult = await query(
                `INSERT INTO employees_audit 
                 (user_id, changes, previous_values, status, requested_by)
                 VALUES ($1, $2, $3, 'pending', $4)
                 RETURNING id`,
                [id, JSON.stringify(changes), JSON.stringify(previousValues), req.user.id]
            );

            // সাথে সাথে User এ আপডেট (কিন্তু pending অবস্থায়)
            const setClause = Object.keys(changes)
                .map((key, i) => `${key} = $${i + 2}`)
                .join(', ');

            const updateParams = [id, ...Object.values(changes), req.tenantId];
            await query(
                `UPDATE users SET ${setClause}, updated_at = NOW() WHERE id = $1 AND tenant_id = $${updateParams.length}`,
                updateParams
            );

            return res.status(200).json({
                success: true,
                message: 'তথ্য আপডেট হয়েছে। Admin/Manager অনুমোদনের অপেক্ষায়।',
                data: { audit_id: auditResult.rows[0].id }
            });
        }

    } catch (error) {
        logger.error('❌ Edit Employee Error:', error.message);
        return res.status(500).json({ success: false, message: 'আপডেটে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET PENDING EDITS
// GET /api/employees/audit
// ============================================================

const getPendingEdits = async (req, res) => {
    try {
        const result = await query(
            `SELECT ea.*, 
                    u.name_bn, u.name_en, u.employee_code, u.role,
                    r.name_bn AS requested_by_name
             FROM employees_audit ea
             JOIN users u  ON ea.user_id = u.id
             JOIN users r  ON ea.requested_by = r.id
             WHERE ea.status = 'pending'
             ORDER BY ea.created_at DESC`
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ Get Pending Edits Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// APPROVE EDIT
// PUT /api/employees/audit/:id/approve
// ============================================================

const approveEdit = async (req, res) => {
    try {
        await query(
            `UPDATE employees_audit 
             SET status = 'approved', approved_by = $1, updated_at = NOW()
             WHERE id = $2`,
            [req.user.id, req.params.id]
        );

        return res.status(200).json({ success: true, message: 'এডিট অনুমোদন সফল।' });

    } catch (error) {
        logger.error('❌ Approve Edit Error:', error.message);
        return res.status(500).json({ success: false, message: 'অনুমোদনে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// REJECT EDIT
// PUT /api/employees/audit/:id/reject
// রিজেক্ট হলে আগের তথ্যে ফিরে যাবে
// ============================================================

const rejectEdit = async (req, res) => {
    try {
        const { reason } = req.body;

        // Audit তথ্য নাও
        const auditResult = await query(
            'SELECT * FROM employees_audit WHERE id = $1',
            [req.params.id]
        );

        if (auditResult.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'এডিট রিকোয়েস্ট পাওয়া যায়নি।' });
        }

        const audit = auditResult.rows[0];

        // আগের তথ্যে ফিরিয়ে দাও
        const previousValues = audit.previous_values;
        if (Object.keys(previousValues).length > 0) {
            const setClause = Object.keys(previousValues)
                .map((key, i) => `${key} = $${i + 2}`)
                .join(', ');

            const updateParams = [audit.user_id, ...Object.values(previousValues), req.tenantId];
            await query(
                `UPDATE users SET ${setClause}, updated_at = NOW() WHERE id = $1 AND tenant_id = $${updateParams.length}`,
                updateParams
            );
        }

        // Audit status আপডেট
        await query(
            `UPDATE employees_audit 
             SET status = 'rejected', approved_by = $1, 
                 reject_reason = $2, updated_at = NOW()
             WHERE id = $3`,
            [req.user.id, reason || null, req.params.id]
        );

        return res.status(200).json({
            success: true,
            message: 'এডিট বাতিল করা হয়েছে। আগের তথ্যে ফিরে গেছে।'
        });

    } catch (error) {
        logger.error('❌ Reject Edit Error:', error.message);
        return res.status(500).json({ success: false, message: 'বাতিলে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET EMPLOYEE PDF
// GET /api/employees/:id/pdf
// ============================================================

const getEmployeePDF = async (req, res) => {
    try {
        const result = await query(
            'SELECT * FROM users WHERE id = $1 AND tenant_id = $2',
            [req.params.id, req.tenantId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কর্মচারী পাওয়া যায়নি।' });
        }

        const { password_hash, ...employee } = result.rows[0];
        const pdfBuffer = await generateEmployeePDF(employee);

        res.setHeader('Content-Type',        'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="employee_${employee.employee_code}.pdf"`);
        res.send(pdfBuffer);

    } catch (error) {
        logger.error('❌ PDF Error:', error.message);
        return res.status(500).json({ success: false, message: 'PDF তৈরিতে সমস্যা হয়েছে।' });
    }
};


// ============================================================
// UPDATE OWN PROFILE
// PUT /api/employees/profile
// Worker নিজের তথ্য আপডেট করবে
// ============================================================

const updateOwnProfile = async (req, res) => {
    try {
        const { name_bn, name_en, phone, current_address, emergency_contact } = req.body;
        const userId = req.user.id;

        // emergency_contact সবসময় plain string হিসেবে store করো
        // যদি object আসে (data inconsistency) তাহলে number/phone বের করো
        let emergencyContactStr = null;
        if (emergency_contact !== undefined && emergency_contact !== null) {
            if (typeof emergency_contact === 'object') {
                emergencyContactStr = emergency_contact?.number
                    || emergency_contact?.phone
                    || emergency_contact?.value
                    || '';
            } else {
                emergencyContactStr = String(emergency_contact).trim();
            }
        }

        await query(
            `UPDATE users SET
                name_bn           = COALESCE($1, name_bn),
                name_en           = COALESCE($2, name_en),
                phone             = COALESCE($3, phone),
                current_address   = COALESCE($4, current_address),
                emergency_contact = COALESCE($5::text, emergency_contact),
                updated_at        = NOW()
             WHERE id = $6
             AND tenant_id = $7`,
            [name_bn, name_en, phone, current_address, emergencyContactStr, userId, req.tenantId]
        );

        return res.status(200).json({
            success: true,
            message: 'প্রোফাইল আপডেট হয়েছে।'
        });

    } catch (error) {
        logger.error('❌ Update Profile Error:', error.message);
        return res.status(500).json({ success: false, message: 'প্রোফাইল আপডেটে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// UPLOAD PROFILE PHOTO
// POST /api/employees/profile-photo
// Worker নিজের ছবি আপলোড করবে
// ============================================================

const uploadProfilePhoto = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'ছবি দিন।' });
        }

        const photoUrl = await uploadToCloudinary(
            req.file.buffer,
            'profiles',
            `profile_${req.user.id}`
        );

        if (!photoUrl) {
            return res.status(500).json({ success: false, message: 'ছবি আপলোড হয়নি। Cloudinary config চেক করুন।' });
        }

        await query(
            'UPDATE users SET profile_photo = $1, updated_at = NOW() WHERE id = $2',
            [photoUrl, req.user.id]
        );

        return res.status(200).json({
            success: true,
            message: 'ছবি আপলোড হয়েছে।',
            data: { profile_photo: photoUrl }
        });

    } catch (error) {
        logger.error('❌ Profile Photo Error:', error.message);
        return res.status(500).json({ success: false, message: 'ছবি আপলোডে সমস্যা হয়েছে।' });
    }
};

// POST /api/employees/broadcast-email
const broadcastEmail = async (req, res) => {
  try {
    const { subject, message } = req.body;
    if (!subject || !message) return res.status(400).json({ success: false, message: 'Subject ও message দিন।' });

    const result = await query(`SELECT name_bn, email FROM users WHERE status = 'active' AND email IS NOT NULL AND email != ''
             AND tenant_id = $1`, [req.tenantId]);
    const employees = result.rows;

    if (employees.length === 0) return res.status(200).json({ success: false, message: 'কোনো email পাওয়া যায়নি।' });

    const { sendEmail } = require('../services/email.service');
    let sent = 0, blocked = 0, failed = 0;
    for (const emp of employees) {
      const html = `<div style="font-family:Arial;max-width:500px;margin:auto;border:1px solid #eee;border-radius:10px;overflow:hidden">
        <div style="background:#1e3a8a;padding:20px;text-align:center">
          <h2 style="color:white;margin:0">ZovoriX</h2>
        </div>
        <div style="padding:24px">
          <p>আস্সালামু আলাইকুম <strong>${emp.name_bn}</strong>,</p>
          <div style="background:#f0f4ff;border-radius:8px;padding:16px;margin:16px 0">
            ${message.replace(/\n/g, '<br>')}
          </div>
          <div style="text-align:center;margin:20px 0">
            <a href="https://zovorix.vercel.app" style="background:#1e3a8a;color:white;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:bold;display:inline-block">🚀 অ্যাপে যান</a>
          </div>
          <p style="font-size:13px;color:#666;text-align:center">অথবা এই লিংকে যান: <a href="https://zovorix.vercel.app" style="color:#1e3a8a">https://zovorix.vercel.app</a></p>
          <p>ধন্যবাদ,<br><strong>ZovoriX টিম</strong></p>
        </div>
      </div>`;
      // ⚠️ আগে এখানে sendEmail()-এর ফলাফল না দেখেই sent++ করা হতো —
      // ব্লক/ফেইল হলেও Admin "সবাইকে পাঠানো হয়েছে" success message পেতো।
      // এখন প্রকৃত ফলাফল অনুযায়ী গোনা হয় এবং response-এ সততার সাথে জানানো হয়।
      const result = await sendEmail(emp.email, subject, html, '', { type: 'broadcast', tenant_id: req.tenantId });
      if (result && result.success) sent++;
      else if (result && result.blocked) blocked++;
      else failed++;
    }

    const parts = [`${sent} জনকে email পাঠানো হয়েছে`];
    if (blocked > 0) parts.push(`${blocked} জনকে ব্যালেন্স কম থাকায় পাঠানো যায়নি`);
    if (failed > 0)  parts.push(`${failed} জনকে অন্য কারণে পাঠানো যায়নি`);

    res.status(200).json({
      success: blocked === 0 && failed === 0,
      message: parts.join(', ') + '।',
      data: { total: employees.length, sent, blocked, failed },
    });
  } catch (err) {
    logger.error('Broadcast Email Error:', err.message);
    res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
  }
};

// POST /api/employees/:id/reset-password
const resetPassword = async (req, res) => {
  try {
    const { id } = req.params;
    const { send_email } = req.body;
    const newPass = generateTempPassword();
    const hashed = await bcrypt.hash(newPass, 10);
    const emp = await query(`UPDATE users SET password_hash=$1, updated_at=NOW() WHERE id=$2
             AND tenant_id = $3
             RETURNING name_bn, email`, [hashed, id, req.tenantId]);
    if (emp.rows.length === 0) return res.status(404).json({ success: false, message: 'কর্মচারী পাওয়া যায়নি।' });
    let _resetEmailResult = null;
    if (send_email && emp.rows[0].email) {
      const { sendEmail } = require('../services/email.service');
      const html = `<div style="font-family:Arial;max-width:500px;margin:auto;border:1px solid #eee;border-radius:10px;overflow:hidden"><div style="background:#1e3a8a;padding:20px;text-align:center"><h2 style="color:white;margin:0">ZovoriX</h2></div><div style="padding:24px"><p>আস্সালামু আলাইকুম <strong>${emp.rows[0].name_bn}</strong>,</p><p>আপনার পাসওয়ার্ড রিসেট করা হয়েছে।</p><div style="background:#f0f4ff;border-radius:8px;padding:16px"><p>🔑 নতুন পাসওয়ার্ড: <strong>${newPass}</strong></p></div><p style="color:red">প্রথম লগইনের পর পাসওয়ার্ড পরিবর্তন করুন।</p><div style="text-align:center;margin:20px 0"><a href="https://zovorix.vercel.app" style="background:#1e3a8a;color:white;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:bold;display:inline-block">🚀 অ্যাপে লগইন করুন</a></div><p style="font-size:13px;color:#666;text-align:center">অথবা এই লিংকে যান: <a href="https://zovorix.vercel.app" style="color:#1e3a8a">https://zovorix.vercel.app</a></p><p>ধন্যবাদ,<br><strong>ZovoriX টিম</strong></p></div></div>`;
      _resetEmailResult = await sendEmail(emp.rows[0].email, 'ZovoriX - পাসওয়ার্ড রিসেট 🔑', html, '', { type: 'password_reset', tenant_id: req.tenantId });
    }
    res.status(200).json({
      success: true,
      message: 'পাসওয়ার্ড রিসেট সফল।' + (_resetEmailResult && !_resetEmailResult.success
          ? (_resetEmailResult.blocked ? ' (ইমেইল পাঠানো যায়নি — ব্যালেন্স কম, পাসওয়ার্ড নিচে দেখুন)' : ' (ইমেইল পাঠানো যায়নি, পাসওয়ার্ড নিচে দেখুন)')
          : ''),
      data: { new_password: newPass, name_bn: emp.rows[0].name_bn },
    });
  } catch (err) {
    logger.error('Reset Password Error:', err.message);
    res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
  }
};

// ============================================================
// REACTIVATE ARCHIVED EMPLOYEE
// PUT /api/employees/:id/reactivate
// ============================================================

const reactivateEmployee = async (req, res) => {
    try {
        const { id } = req.params;

        const empResult = await query(
            'SELECT * FROM users WHERE id = $1 AND status = $2',
            [id, 'archived']
        );

        if (empResult.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'আর্কাইভ কর্মচারী পাওয়া যায়নি।' });
        }

        const employee = empResult.rows[0];

        // নতুন পাসওয়ার্ড তৈরি
        const newPassword  = generateTempPassword();
        const passwordHash = await bcrypt.hash(newPassword, 10);

        // নতুন employee code তৈরি
        const { generateEmployeeCode } = require('../services/employee.service');
        const newCode = await generateEmployeeCode(employee.role, new Date(), req.tenantId);

        // reactivate — এটাও একটা সিট আবার দখল করে, তাই এখানেও seat-limit
        // চেক করা হচ্ছে (নাহলে archive/reactivate দিয়ে সীমা এড়ানো যেত)
        await withTransaction(async (client) => {
            await assertSeatAvailable(client, req.tenantId, employee.role);

            await client.query(
                `UPDATE users
                 SET status = 'active', employee_code = $1, password_hash = $2,
                     join_date = CURRENT_DATE, updated_at = NOW()
                 WHERE id = $3
                 AND tenant_id = $4`,
                [newCode, passwordHash, id, req.tenantId]
            );
        });

        // ✅ FIX: reactivate হলে blocklist থেকে সরাও (আগে suspend ছিল)
        await deleteAllUserSessions(id, { reactivating: true });

        await query(
            `INSERT INTO audit_logs (user_id, action, table_name, record_id, new_value, tenant_id) VALUES ($1, 'REACTIVATE_EMPLOYEE', 'users', $2, $3, $4)`,
            [req.user.id, id, JSON.stringify({ employee_code: newCode, status: 'active' }), req.tenantId]
        );

        // Email পাঠাও
        if (employee.email) {
            const { sendEmail } = require('../services/email.service');
            const html = `<div style="font-family:Arial;max-width:500px;margin:auto;border:1px solid #eee;border-radius:10px;overflow:hidden">
                <div style="background:#1e3a8a;padding:20px;text-align:center">
                  <h2 style="color:white;margin:0">ZovoriX</h2>
                </div>
                <div style="padding:24px">
                  <p>আস্সালামু আলাইকুম <strong>${employee.name_bn}</strong>,</p>
                  <p>আপনাকে পুনরায় যুক্ত করা হয়েছে। ✅</p>
                  <div style="background:#f0f4ff;border-radius:8px;padding:16px;margin:16px 0">
                    <p style="margin:4px 0">🪪 নতুন কর্মচারী কোড: <strong>${newCode}</strong></p>
                    <p style="margin:4px 0">🔑 অস্থায়ী পাসওয়ার্ড: <strong>${newPassword}</strong></p>
                  </div>
                  <p style="color:#e74c3c">প্রথম লগইনের পর পাসওয়ার্ড পরিবর্তন করুন।</p>
                  <div style="text-align:center;margin:20px 0">
                    <a href="https://zovorix.vercel.app" style="background:#1e3a8a;color:white;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:bold;display:inline-block">🚀 অ্যাপে লগইন করুন</a>
                  </div>
                  <p style="font-size:13px;color:#666;text-align:center">অথবা এই লিংকে যান: <a href="https://zovorix.vercel.app" style="color:#1e3a8a">https://zovorix.vercel.app</a></p>
                  <p>ধন্যবাদ,<br><strong>ZovoriX টিম</strong></p>
                </div>
              </div>`;
            var _reactivateEmailResult = await sendEmail(employee.email, 'ZovoriX - পুনরায় যুক্ত হয়েছেন ✅', html, '', { type: 'reactivated', tenant_id: req.tenantId });
        }

        return res.status(200).json({
            success: true,
            message: `${employee.name_bn} কে পুনরায় যুক্ত করা হয়েছে। নতুন কোড: ${newCode}` + (typeof _reactivateEmailResult !== 'undefined' && _reactivateEmailResult && !_reactivateEmailResult.success
                ? (_reactivateEmailResult.blocked ? ' (ইমেইল পাঠানো যায়নি — ব্যালেন্স কম)' : ' (ইমেইল পাঠানো যায়নি)')
                : ''),
            data: { employee_code: newCode, new_password: newPassword }
        });

    } catch (error) {
        if (error.code === 'SEAT_LIMIT_REACHED') {
            const label = ROLE_LABELS[error.role] || error.role;
            return res.status(403).json({
                success: false,
                code: 'SEAT_LIMIT_REACHED',
                message: `"${label}" রোলের সব সিট (${error.used}/${error.limit}) ব্যবহার হয়ে গেছে। পুনরায় যুক্ত করতে হলে আগে সিট বাড়াতে হবে।`,
                data: { role: error.role, used: error.used, limit: error.limit }
            });
        }
        if (error.code === 'ROLE_NOT_LIVE') {
            const label = ROLE_LABELS[error.role] || error.role;
            return res.status(400).json({
                success: false,
                code: 'ROLE_NOT_LIVE',
                message: `"${label}" রোলটা এখনো চালু হয়নি — এই মুহূর্তে এই রোলে কর্মচারী পুনরায় যুক্ত করা যাবে না।`,
                data: { role: error.role }
            });
        }
        logger.error('❌ Reactivate Error:', error.message);
        return res.status(500).json({ success: false, message: 'পুনরায় যুক্ত করতে সমস্যা হয়েছে।' });
    }
};

module.exports = {
    resetPassword,
    broadcastEmail,
    getEmployees,
    getEmployee,
    createEmployee,
    getPendingEmployees,
    approveEmployee,
    rejectEmployee,
    suspendEmployee,
    editEmployee,
    getPendingEdits,
    approveEdit,
    rejectEdit,
    getEmployeePDF,
    updateOwnProfile,
    uploadProfilePhoto,
    reactivateEmployee,
    getSeatStatus
};



