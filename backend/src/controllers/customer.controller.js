const logger = require('../config/logger');
const { query, withTransaction } = require('../config/db');
const { postCashByMethod, toYmd, srWorkerOf } = require('../services/cashLedger.service');
const { uploadToCloudinary, generateCustomerCode } = require('../services/employee.service');
const { sendWelcomeEmail, sendOTPEmail } = require('../services/email.service');
const { generateOTP } = require('../config/encryption');
const { sendCustomerNotification } = require('./customerNotification.controller');
const { assertCustomerLimitAvailable } = require('../services/tenantLimits.service');
const { autoConnectStaffCreatedCustomer } = require('../services/customerConnection.service');
const { updateCommissionRealtime } = require('../services/commission.service');
const { firebaseNotify } = require('../services/firebase.notify');
const { allocatePaymentSafe, parseSaleIds, assertSaleIdsBelongToCustomer } = require('../services/paymentAllocation.service');
const { sendCollectionReceipt, saveReceiptSnapshotSafe } = require('../services/collectionReceipt.service');
const { denyWorkerOutsideTeam, denyWorkerOutsideTeamRoute } = require('../services/teamAccess.service');

// ✅ FIX: UTC নয়, BD local date — commission.service.js/sales.controller.js-এর
// getBDToday()-এর সাথে মিলবে (রাত ১২টা-ভোর ৬টা BD সময়ে UTC date এক দিন পিছিয়ে থাকে)
const getBDToday = () => {
    const bdOffset = 6 * 60 * 60 * 1000;
    return new Date(Date.now() + bdOffset).toISOString().split('T')[0];
};

// ============================================================
// GET CUSTOMERS
// GET /api/customers
// SR → নিজের অ্যাসাইন করা কাস্টমার (দূরত্ব সহ)
// ============================================================

const getCustomers = async (req, res) => {
    try {
        const {
            route_id, search,
            lat, lng,           // SR এর বর্তমান অবস্থান
            page = 1, limit = 50
        } = req.query;
        const offset = (page - 1) * limit;

        // SR শুধু নিজের ম্যানেজারের টিমের রুট দিয়ে কাস্টমার তালিকা আনতে পারবে
        if (route_id && await denyWorkerOutsideTeamRoute(req, res, route_id)) return;

        let conditions = ['c.is_active = true'];
        let params = [req.tenantId];
    let paramCount = 1;

        // ✅ route_id দেওয়া থাকলে (স্বাভাবিক flow — আগে রুট সিলেক্ট করে তারপর
        // কাস্টমার লিস্টে আসে) সেই route-এর সব কাস্টমার দেখাবে — শুধু নিজের
        // assigned গুলো না। কারণ যেকোনো SR যেকোনো দিন যেকোনো রুটে যেতে পারে,
        // এটা assignment কে access-control হিসেবে ব্যবহার করা থেকে সরিয়ে
        // এনেছে (primary_worker_id/name নিচে আলাদাভাবে যোগ হচ্ছে, শুধু তথ্যের
        // জন্য — কার নামে মূলত ধরা তা দেখানোর জন্য)।
        // route_id ছাড়া কল হলে (যেমন ভবিষ্যতে কোনো "আমার সব কাস্টমার" ভিউ)
        // আগের কড়া behavior-ই থাকছে — শুধু নিজের assigned + unclaimed leads।
        if (req.user.role === 'worker' && !route_id) {
            paramCount++;
            conditions.push(
                `(c.id IN (
                    SELECT customer_id FROM customer_assignments
                    WHERE worker_id = $${paramCount} AND is_active = true
                    AND customer_id IS NOT NULL
                 )
                 OR (c.route_id IS NULL AND c.is_verified = false))`
            );
            params.push(req.user.id);
        }

        // Manager শুধু নিজের রুটের কাস্টমার
        if (req.teamFilter && req.user.role !== 'worker') {
            paramCount++;
            conditions.push(
                `c.route_id IN (
                    SELECT id FROM routes WHERE manager_id = $${paramCount}
                 )`
            );
            params.push(req.teamFilter);
        }

        if (route_id) {
            paramCount++;
            conditions.push(`c.route_id = $${paramCount}`);
            params.push(route_id);
        }

        if (search) {
            paramCount++;
            conditions.push(
                `(c.shop_name ILIKE $${paramCount} OR c.owner_name ILIKE $${paramCount}
                  OR c.customer_code ILIKE $${paramCount})`
            );
            params.push(`%${search}%`);
        }

        // দূরত্ব হিসাব (SR এর অবস্থান থেকে)
        let distanceSelect = '';
        // ক্রম: visit_order → GPS দূরত্ব → নাম
        let orderBy = 'ca.visit_order ASC NULLS LAST, c.shop_name ASC';

        // ✅ FIX: lat/lng parameterized query-তে পাঠাও — SQL injection ঠেকাও
        const parsedLat = parseFloat(lat);
        const parsedLng = parseFloat(lng);
        const hasValidCoords = lat && lng
            && isFinite(parsedLat) && isFinite(parsedLng)
            && parsedLat >= -90  && parsedLat <= 90
            && parsedLng >= -180 && parsedLng <= 180;

        if (hasValidCoords) {
            paramCount++;
            params.push(parsedLng);  // ST_MakePoint(lng, lat) — longitude প্রথমে
            const lngParam = paramCount;
            paramCount++;
            params.push(parsedLat);
            const latParam = paramCount;

            distanceSelect = `,
                ROUND(
                    ST_Distance(
                        c.location::geography,
                        ST_SetSRID(ST_MakePoint($${lngParam}, $${latParam}), 4326)::geography
                    )::numeric, 0
                ) AS distance_meters`;
            orderBy = 'ca.visit_order ASC NULLS LAST, distance_meters ASC NULLS LAST';
        }

        conditions.unshift(`c.tenant_id = $1`); // SaaS: tenant isolation — ✅ ফিক্স: c. দিয়ে qualify করা হয়েছে, কারণ routes ও customer_assignments টেবিলেও tenant_id কলাম আছে ও এই query দুটোই JOIN করে (আগে bare "tenant_id" থাকায় Postgres ambiguous column error দিত: code 42702)
    const whereClause = conditions.join(' AND ');

        paramCount++;
        params.push(limit);
        paramCount++;
        params.push(offset);

        // Worker হলে ca JOIN-এ worker_id filter (param $1 সবসময় req.user.id worker-এর জন্য)
        const caWorkerCondition = req.user.role === 'worker' ? 'AND ca.worker_id = $1' : '';

        // visited_today — শুধু worker-এর জন্য প্রযোজ্য।
        // Worker-এর জন্য $1 = req.user.id (ইতোমধ্যে params-এ আছে), CURRENT_DATE = SQL function।
        // Extra query ছাড়াই EXISTS subquery-তে করা হচ্ছে।
        const visitedTodaySelect = req.user.role === 'worker'
            ? `,
                EXISTS(
                    SELECT 1 FROM visits v
                    WHERE v.customer_id = c.id
                      AND v.worker_id   = $1
                      AND v.visit_date  = CURRENT_DATE
                ) AS visited_today`
            : '';

        const result = await query(
            `SELECT c.id, c.customer_code, c.shop_name, c.owner_name,
                    c.shop_photo, c.business_type,
                    c.whatsapp, c.sms_phone, c.email,
                    c.credit_limit, c.current_credit, c.credit_balance,
                    c.has_pending_edit,
                    c.is_verified, c.registration_source,
                    r.name AS route_name,
                    ca.visit_order,
                    ST_Y(c.location::geometry) AS latitude,
                    ST_X(c.location::geometry) AS longitude,
                    -- ⬇️ নতুন (Phase 0 audit ফিক্স): WHERE clause-এ মোট কতগুলো সারি
                    -- মিলেছে (LIMIT/OFFSET-এর আগে) তা প্রতি সারিতে বসিয়ে দেয় — আলাদা
                    -- COUNT(*) কোয়েরির দরকার নেই, GROUP BY নেই বলে safe।
                    COUNT(*) OVER() AS total_count
                    ${distanceSelect},
                    COALESCE(crr.pending_return, 0)::int      AS pending_return_count,
                    COALESCE(crr.pending_replacement, 0)::int AS pending_replacement_count,
                    pw.primary_worker_id,
                    pw.primary_worker_name,
                    lv.last_visited_at,
                    lv.last_visited_by_name,
                    CASE WHEN ABS(COALESCE(cs.reconciled_total, 0) - c.current_credit) < 1
                         THEN COALESCE(cs.since_zero, cs.earliest)
                         ELSE NULL END AS credit_since
                    ${visitedTodaySelect}
             FROM customers c
             LEFT JOIN routes r ON c.route_id = r.id
             LEFT JOIN customer_assignments ca
               ON ca.customer_id = c.id
               AND ca.is_active = true
               ${caWorkerCondition}
             LEFT JOIN (
                 SELECT customer_id,
                        COUNT(*) FILTER (WHERE type = 'return'      AND status = 'approved') AS pending_return,
                        COUNT(*) FILTER (WHERE type = 'replacement' AND status = 'approved') AS pending_replacement
                 FROM customer_return_requests
                 WHERE status = 'approved'
                 GROUP BY customer_id
             ) crr ON crr.customer_id = c.id
             LEFT JOIN LATERAL (
                 -- এই কাস্টমার নির্দিষ্টভাবে কার নামে assigned (route-level থেকে আলাদা হতে পারে)
                 SELECT ca2.worker_id AS primary_worker_id,
                        u2.name_bn   AS primary_worker_name
                 FROM customer_assignments ca2
                 JOIN users u2 ON u2.id = ca2.worker_id
                 WHERE ca2.customer_id = c.id AND ca2.is_active = true
                 ORDER BY ca2.assigned_at DESC
                 LIMIT 1
             ) pw ON true
             LEFT JOIN LATERAL (
                 SELECT v.created_at AS last_visited_at,
                        u3.name_bn  AS last_visited_by_name
                 FROM visits v
                 JOIN users u3 ON v.worker_id = u3.id
                 WHERE v.customer_id = c.id
                 ORDER BY v.created_at DESC
                 LIMIT 1
             ) lv ON true
             -- বাকি "কতদিন ধরে" — sales_transactions.credit_used ও credit_payments.amount
             -- থেকেই current_credit ট্রিগার দিয়ে হিসাব হয় (নতুন কোনো টেবিল লাগেনি)।
             -- running balance যেই শেষ তারিখে শূন্যে ছিল, সেটাই "since"; কখনো শূন্য না
             -- হলে প্রথম credit sale-এর তারিখ। reconciled_total বর্তমান current_credit-এর
             -- সাথে না মিললে (ম্যানুয়াল অ্যাডজাস্টমেন্ট ইত্যাদি) since_zero/earliest বাদ
             -- দিয়ে NULL দেখানো হয় — ভুল তারিখ দেখানোর চেয়ে না-দেখানো ভালো।
             LEFT JOIN LATERAL (
                 SELECT
                     MAX(event_date) FILTER (WHERE running_balance <= 0.01) AS since_zero,
                     MIN(event_date) AS earliest,
                     SUM(delta) AS reconciled_total
                 FROM (
                     SELECT event_date, delta,
                            SUM(delta) OVER (ORDER BY event_date ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_balance
                     FROM (
                         SELECT created_at AS event_date, credit_used AS delta
                         FROM sales_transactions
                         WHERE customer_id = c.id AND payment_method = 'credit' AND credit_used > 0
                         UNION ALL
                         SELECT created_at AS event_date, -amount AS delta
                         FROM credit_payments
                         WHERE customer_id = c.id
                     ) evt
                 ) x
             ) cs ON true
             WHERE ${whereClause}
             ORDER BY ${orderBy}
             LIMIT $${paramCount - 1} OFFSET $${paramCount}`,
            params
        );

        // ⬇️ নতুন — প্রতি সারিতে ডুপ্লিকেট হওয়া total_count একবারই বের করা,
        // তারপর প্রতিটা customer অবজেক্ট থেকে বাদ দেওয়া (নাহলে অপ্রয়োজনীয়
        // রিপিটেড ডেটা যায়, আর has_pending_edit-এর মতো আসল কলামের সাথে গুলিয়ে যেতে পারে)
        const totalCount = result.rows.length > 0 ? parseInt(result.rows[0].total_count, 10) : 0;

        const customers = result.rows.map(({ total_count, ...c }) => ({
            ...c,
            visited_today: c.visited_today ?? false,
            has_pending_request: (
                parseInt(c.pending_return_count || 0) +
                parseInt(c.pending_replacement_count || 0)
            ) > 0
        }));

        return res.status(200).json({
            success: true,
            data: customers,
            // ⬇️ নতুন (Phase 0 audit ফিক্স) — আগে total/has_more ফেরত যেত না,
            // তাই default limit=50-এর বেশি কাস্টমার থাকা route নিঃশব্দে truncate
            // হয়ে যেত। এখন frontend চাইলে বুঝতে/দেখাতে পারবে।
            meta: {
                total_count:    totalCount,
                returned_count: customers.length,
                has_more:       offset + customers.length < totalCount
            }
        });

    } catch (error) {
        logger.error('❌ Get Customers Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET ONE CUSTOMER
// GET /api/customers/:id
// ============================================================

const getCustomer = async (req, res) => {
    try {
        // UUID format validation
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!uuidRegex.test(req.params.id)) {
            return res.status(400).json({ success: false, message: 'অবৈধ ID ফরম্যাট।' });
        }

        // SR: টিমের বাইরের কাস্টমার নয়
        if (await denyWorkerOutsideTeam(req, res, req.params.id)) return;

        const result = await query(
            `SELECT c.*,
                    r.name AS route_name,
                    u.name_bn AS created_by_name
             FROM customers c
             LEFT JOIN routes r ON c.route_id = r.id
             LEFT JOIN users  u ON c.created_by = u.id
             WHERE c.id = $1
             AND c.tenant_id = $2`,
            [req.params.id, req.tenantId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কাস্টমার পাওয়া যায়নি।' });
        }

        const customer = result.rows[0];

        // Manager শুধু নিজের রুটের customer দেখতে পারবে
        if (req.user.role === 'manager') {
            if (!customer.route_id) {
                return res.status(403).json({ success: false, message: 'এই কাস্টমার আপনার টিমে নেই।' });
            }
            const routeCheck = await query(
                `SELECT id FROM routes WHERE id = $1 AND manager_id = $2
             AND tenant_id = $3`,
                [customer.route_id, req.user.id, req.tenantId]
            );
            if (routeCheck.rows.length === 0) {
                return res.status(403).json({ success: false, message: 'এই কাস্টমার আপনার টিমে নেই।' });
            }
        }

        return res.status(200).json({ success: true, data: customer });

    } catch (error) {
        logger.error('❌ Get Customer Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// CREATE CUSTOMER
// POST /api/customers
// ============================================================

const createCustomer = async (req, res) => {
    try {
        const {
            shop_name, owner_name, business_type,
            whatsapp, sms_phone, email, route_id,
            latitude, longitude, credit_limit
        } = req.body;

        if (!shop_name || !owner_name) {
            return res.status(400).json({
                success: false,
                message: 'দোকানের নাম ও মালিকের নাম দিন।'
            });
        }

        // ✅ ট্রায়াল/প্ল্যান কাস্টমার সীমা — ছবি আপলোড/কোড জেনারেট করার আগেই
        // চেক করা হচ্ছে, যাতে সীমা পার হয়ে গেলে অযথা সেই কাজগুলো না হয়
        await assertCustomerLimitAvailable(req.tenantId);

        // দোকানের ছবি Cloudinary তে
        let shopPhotoUrl = null;
        if (req.file) {
            shopPhotoUrl = await uploadToCloudinary(
                req.file.buffer,
                'shops',
                `shop_${Date.now()}`
            );
        }

        // Customer Code জেনারেট
        const customerCode = await generateCustomerCode(new Date(), req.tenantId);

        // ✅ FIX: Location — parameterized ST_MakePoint ব্যবহার করো
        const parsedLat = parseFloat(latitude);
        const parsedLng = parseFloat(longitude);
        const hasValidCoords = latitude && longitude
            && isFinite(parsedLat) && isFinite(parsedLng)
            && parsedLat >= -90  && parsedLat <= 90
            && parsedLng >= -180 && parsedLng <= 180;

        // ── ডিফল্ট ক্রেডিট লিমিট — Admin সেটিংস থেকে পড়ো ──
        let defaultCreditLimit = 0;
        try {
            const settingRes = await query(
                `SELECT value FROM system_settings WHERE key = 'default_credit_limit' AND tenant_id = $1 LIMIT 1`,
                [req.tenantId]
            );
            if (settingRes.rows.length > 0) {
                defaultCreditLimit = parseFloat(settingRes.rows[0].value) || 0;
            }
        } catch { /* সমস্যা হলে 0 দিয়ে চলবে */ }

        // SR/Worker role হলে default-এর বেশি credit limit সেট করতে পারবে না
        let finalCreditLimit = credit_limit ? parseFloat(credit_limit) : defaultCreditLimit;
        if (req.user.role === 'worker' || req.user.role === 'supervisor') {
            finalCreditLimit = Math.min(finalCreditLimit, defaultCreditLimit);
        }

        let result;
        if (hasValidCoords) {
            result = await query(
                `INSERT INTO customers (customer_code, shop_name, owner_name, shop_photo,
                  business_type, whatsapp, sms_phone, email, route_id,
                  credit_limit, location, created_by, tenant_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                  ST_SetSRID(ST_MakePoint($11, $12), 4326)::geography, $13, $14)
                 RETURNING *`,
                [
                    customerCode, shop_name, owner_name, shopPhotoUrl,
                    business_type || null, whatsapp || null,
                    sms_phone || null, email || null,
                    route_id || null,
                    finalCreditLimit,
                    parsedLng, parsedLat,  // $11=longitude, $12=latitude
                    req.user.id,           // $13=created_by
                    req.tenantId           // 🐛 FIX: tenant_id-এর ভ্যালু আগে বাদ পড়ে ছিল
                                            // (13 কলাম বনাম 12 ভ্যালু — Postgres error দিত)
                ]
            );
        } else {
            result = await query(
                `INSERT INTO customers (customer_code, shop_name, owner_name, shop_photo,
                  business_type, whatsapp, sms_phone, email, route_id,
                  credit_limit, created_by, tenant_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                 RETURNING *`,
                [
                    customerCode, shop_name, owner_name, shopPhotoUrl,
                    business_type || null, whatsapp || null,
                    sms_phone || null, email || null,
                    route_id || null,
                    finalCreditLimit,
                    req.user.id,
                    req.tenantId  // 🐛 FIX: আগে hardcoded 2 ছিল, ভুল tenant-এ কাস্টমার যোগ হতো
                ]
            );
        }

        // SR নিজেই তৈরি করলে তাকে অ্যাসাইন করো
        if (req.user.role === 'worker') {
            await query(
                `INSERT INTO customer_assignments (worker_id, customer_id, route_id, assigned_by, tenant_id) VALUES ($1, $2, $3, $4, $5)`,
                [req.user.id, result.rows[0].id, route_id || null, req.user.id, req.tenantId]
            );
        }

        // ✅ NEW: দোকান অ্যাপে যুক্ত হলো মানেই এই কোম্পানির সাথে কানেক্টেড —
        // আলাদা QR স্ক্যান লাগবে না। best-effort: ব্যর্থ হলেও কাস্টমার তৈরি সফল থাকে
        // (person_id পরে portal login-এর self-heal বা ব্যাকফিল SQL দিয়ে মিলবে)।
        let connection = null;
        try {
            connection = await autoConnectStaffCreatedCustomer(
                result.rows[0].id, req.tenantId, req.user.id
            );
        } catch (connErr) {
            logger.warn(`⚠️ Auto-connect ব্যর্থ (customer ${result.rows[0].id}): ${connErr.message}`);
        }

        // ✅ স্বাগতম Email পাঠাও (email থাকলে)
        if (email) {
            try {
                // SR এর তথ্য আনো (worker হলে)
                let workerInfo = null;
                if (req.user.role === 'worker') {
                    const workerResult = await query(
                        `SELECT name_bn, name_en, phone FROM users WHERE id = $1
             AND tenant_id = $2`,
                        [req.user.id, req.tenantId]
                    );
                    workerInfo = workerResult.rows[0] || null;
                }

                await sendWelcomeEmail(email, result.rows[0], workerInfo, { tenant_id: req.tenantId });
                logger.info(`📧 স্বাগতম Email পাঠানো হয়েছে → ${email}`);
            } catch (emailErr) {
                // Email ব্যর্থ হলেও customer creation সফল রাখো
                logger.error('⚠️ Welcome Email পাঠানো যায়নি:', emailErr.message);
            }
        }

        return res.status(201).json({
            success: true,
            message: `কাস্টমার তৈরি সফল। কোড: ${customerCode}`,
            data: result.rows[0],
            connection  // { status, created } বা null (auto-connect ব্যর্থ হলে)
        });

    } catch (error) {
        if (error.code === 'CUSTOMER_LIMIT_REACHED') {
            return res.status(403).json({
                success: false,
                code: 'CUSTOMER_LIMIT_REACHED',
                message: `কাস্টমার সীমা (${error.used}/${error.limit}) শেষ হয়ে গেছে। নতুন কাস্টমার যোগ করতে হলে প্ল্যান আপগ্রেড করতে হবে।`,
                data: { used: error.used, limit: error.limit }
            });
        }
        logger.error('❌ Create Customer Error:', error.message);
        return res.status(500).json({ success: false, message: 'কাস্টমার তৈরিতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// UPDATE CUSTOMER
// PUT /api/customers/:id
// SR এডিট করলে pending, Admin/Manager সরাসরি
// ============================================================

const updateCustomer = async (req, res) => {
    try {
        const { id }  = req.params;
        const isAdmin = ['admin', 'manager'].includes(req.user.role);

        // বর্তমান তথ্য
        const current = await query('SELECT * FROM customers WHERE id = $1', [id]);
        if (current.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কাস্টমার পাওয়া যায়নি।' });
        }

        // ✅ FIX #1: Manager শুধু নিজের route-এর customer update করতে পারবে
        // getCustomer ও getCustomerHistory-তে এই check আছে — updateCustomer-এও থাকা দরকার।
        if (req.user.role === 'manager') {
            const customer = current.rows[0];
            if (!customer.route_id) {
                return res.status(403).json({ success: false, message: 'এই কাস্টমার আপনার টিমে নেই।' });
            }
            const routeCheck = await query(
                'SELECT id FROM routes WHERE id = $1 AND manager_id = $2',
                [customer.route_id, req.user.id]
            );
            if (routeCheck.rows.length === 0) {
                return res.status(403).json({ success: false, message: 'এই কাস্টমার আপনার টিমে নেই।' });
            }
        }

        // নতুন ছবি
        let shopPhotoUrl = current.rows[0].shop_photo;
        if (req.file) {
            shopPhotoUrl = await uploadToCloudinary(
                req.file.buffer,
                'shops',
                `shop_${id}_${Date.now()}`
            );
        }

        const {
            shop_name, owner_name, business_type,
            whatsapp, sms_phone, email, route_id,
            latitude, longitude
        } = req.body;

        // ✅ FIX: Location — parameterized ST_MakePoint ব্যবহার করো
        const parsedLat = parseFloat(latitude);
        const parsedLng = parseFloat(longitude);
        const hasValidCoords = latitude && longitude
            && isFinite(parsedLat) && isFinite(parsedLng)
            && parsedLat >= -90  && parsedLat <= 90
            && parsedLng >= -180 && parsedLng <= 180;

        if (hasValidCoords) {
            await query(
                `UPDATE customers SET
                    shop_name     = COALESCE($1, shop_name),
                    owner_name    = COALESCE($2, owner_name),
                    business_type = COALESCE($3, business_type),
                    whatsapp      = COALESCE($4, whatsapp),
                    sms_phone     = COALESCE($5, sms_phone),
                    email         = COALESCE($6, email),
                    route_id      = COALESCE($7, route_id),
                    shop_photo    = COALESCE($8, shop_photo),
                    location      = ST_SetSRID(ST_MakePoint($9, $10), 4326)::geography,
                    updated_at    = NOW()
                 WHERE id = $11
             AND tenant_id = $12`,
                [
                    shop_name, owner_name, business_type,
                    whatsapp, sms_phone, email || null,
                    route_id, shopPhotoUrl,
                    parsedLng, parsedLat,  // ST_MakePoint(lng, lat)
                    id,
                req.tenantId]
            );
        } else {
            await query(
                `UPDATE customers SET
                    shop_name     = COALESCE($1, shop_name),
                    owner_name    = COALESCE($2, owner_name),
                    business_type = COALESCE($3, business_type),
                    whatsapp      = COALESCE($4, whatsapp),
                    sms_phone     = COALESCE($5, sms_phone),
                    email         = COALESCE($6, email),
                    route_id      = COALESCE($7, route_id),
                    shop_photo    = COALESCE($8, shop_photo),
                    updated_at    = NOW()
                 WHERE id = $9
             AND tenant_id = $10`,
                [
                    shop_name, owner_name, business_type,
                    whatsapp, sms_phone, email || null,
                    route_id, shopPhotoUrl, id, req.tenantId]
            );
        }

        return res.status(200).json({ success: true, message: 'কাস্টমার আপডেট সফল।' });

    } catch (error) {
        logger.error('❌ Update Customer Error:', error.message);
        return res.status(500).json({ success: false, message: 'আপডেটে সমস্যা হয়েছে।' });
    }
};

// বিক্রয়ের items/replacement_items থেকে ক্রয়মূল্য (unit_cost) সরিয়ে দেয় —
// SR/ম্যানেজারের ইতিহাসে মার্জিন ফাঁস হওয়া ঠেকাতে।
const stripCostFromItems = (v) => {
    let arr = v;
    if (typeof v === 'string') { try { arr = JSON.parse(v); } catch { return v; } }
    if (!Array.isArray(arr)) return v;
    return arr.map((it) => {
        if (!it || typeof it !== 'object') return it;
        const { unit_cost, cost_price, purchase_price, ...rest } = it;
        return rest;
    });
};
const stripCostFields = (row) => ({
    ...row,
    items: stripCostFromItems(row.items),
    replacement_items: stripCostFromItems(row.replacement_items),
});

// কাস্টমারের কেনাকাটার সারাংশ (চলতি মাস / ৩ / ৬ / ১২ মাস / সব) + প্রতিটি বিক্রয়ে পাওয়া অফার।
// মূল ইতিহাস আটকাবে না — এখানে ব্যর্থ হলে ফাঁকা ডিফল্ট ফেরত যায়।
const loadHistoryExtras = async (customerId, tenantId, saleIds) => {
    const empty = { purchase_summary: null, offersBySale: {}, offer_summary: { count: 0, discount: 0, free_qty: 0 } };
    try {
        const sumRes = await query(
            `WITH t AS (
                SELECT date, net_amount, cash_received, credit_used, discount_amount
                  FROM sales_transactions
                 WHERE customer_id = $1 AND tenant_id = $2
             ), d AS (SELECT (NOW() AT TIME ZONE 'Asia/Dhaka')::date AS today)
             SELECT
               COUNT(*)::int                                                         AS all_count,
               COALESCE(SUM(net_amount),0)                                           AS all_amount,
               COALESCE(SUM(cash_received),0)                                        AS all_cash,
               COALESCE(SUM(credit_used),0)                                          AS all_credit,
               COALESCE(SUM(discount_amount),0)                                      AS all_discount,
               COUNT(*) FILTER (WHERE date >= date_trunc('month', d.today))::int     AS m1_count,
               COALESCE(SUM(net_amount) FILTER (WHERE date >= date_trunc('month', d.today)),0) AS m1_amount,
               COUNT(*) FILTER (WHERE date >= d.today - INTERVAL '3 months')::int    AS m3_count,
               COALESCE(SUM(net_amount) FILTER (WHERE date >= d.today - INTERVAL '3 months'),0) AS m3_amount,
               COUNT(*) FILTER (WHERE date >= d.today - INTERVAL '6 months')::int    AS m6_count,
               COALESCE(SUM(net_amount) FILTER (WHERE date >= d.today - INTERVAL '6 months'),0) AS m6_amount,
               COUNT(*) FILTER (WHERE date >= d.today - INTERVAL '12 months')::int   AS m12_count,
               COALESCE(SUM(net_amount) FILTER (WHERE date >= d.today - INTERVAL '12 months'),0) AS m12_amount,
               MAX(date)                                                             AS last_purchase_date
             FROM t, d
             GROUP BY d.today`,
            [customerId, tenantId]
        );
        const r = (sumRes && sumRes.rows && sumRes.rows[0]) || {};
        const n = (v) => parseFloat(v) || 0;
        const purchase_summary = {
            all:   { count: r.all_count || 0, amount: n(r.all_amount) },
            month: { count: r.m1_count  || 0, amount: n(r.m1_amount) },
            m3:    { count: r.m3_count  || 0, amount: n(r.m3_amount) },
            m6:    { count: r.m6_count  || 0, amount: n(r.m6_amount) },
            m12:   { count: r.m12_count || 0, amount: n(r.m12_amount) },
            cash: n(r.all_cash), credit: n(r.all_credit), discount: n(r.all_discount),
            last_purchase_date: r.last_purchase_date || null,
        };

        const offersBySale = {};
        const offer_summary = { count: 0, discount: 0, free_qty: 0 };
        const useRes = await query(
            `SELECT pu.sale_id, pu.discount_given, pu.free_qty_given, pu.used_at,
                    p.name, p.type, p.promo_code
               FROM promotion_uses pu
               JOIN promotions p ON p.id = pu.promotion_id
              WHERE pu.customer_id = $1 AND pu.tenant_id = $2
              ORDER BY pu.used_at DESC`,
            [customerId, tenantId]
        );
        for (const u of ((useRes && useRes.rows) || [])) {
            offer_summary.count += 1;
            offer_summary.discount += n(u.discount_given);
            offer_summary.free_qty += n(u.free_qty_given);
            if (u.sale_id && saleIds.includes(u.sale_id)) {
                (offersBySale[u.sale_id] = offersBySale[u.sale_id] || []).push({
                    name: u.name, type: u.type, promo_code: u.promo_code,
                    discount_given: n(u.discount_given), free_qty_given: n(u.free_qty_given),
                });
            }
        }
        return { purchase_summary, offersBySale, offer_summary };
    } catch (err) {
        logger.warn('⚠️ Customer history extras ব্যর্থ:', err.message);
        return empty;
    }
};

// ============================================================
// GET CUSTOMER HISTORY
// GET /api/customers/:id/history
// কেনার ইতিহাস, বাকি, রিপ্লেসমেন্ট
// ============================================================

const getCustomerHistory = async (req, res) => {
    try {
        const { id } = req.params;

        // SR: একই ম্যানেজারের টিমের সব কাস্টমারের history দেখতে পারবে, অন্য টিমের নয়
        if (await denyWorkerOutsideTeam(req, res, id)) return;

        // Manager শুধু নিজের রুটের customer এর history দেখতে পারবে
        if (req.user.role === 'manager') {
            const routeCheck = await query(
                `SELECT c.id FROM customers c
                 JOIN routes r ON c.route_id = r.id
                 WHERE c.id = $1 AND r.manager_id = $2
             AND c.tenant_id = $3`,
                [id, req.user.id, req.tenantId]
            );
            if (routeCheck.rows.length === 0) {
                return res.status(403).json({ success: false, message: 'এই কাস্টমার আপনার টিমে নেই।' });
            }
        }

        // বিক্রয় ইতিহাস
        // sale_status: Admin/Manager কে দেখায় প্রতিটি sale এর অবস্থা
        //   verified  → কাস্টমার OTP দিয়েছে ✅
        //   skipped   → কাস্টমার অনুপস্থিত, SR ছবি তুলেছে 📷
        //   pending   → OTP এখনো দেওয়া হয়নি ⏳
        const sales = await query(
            // ⚠️ st.* ব্যবহার করা হয় না — otp_code, verify_token ইত্যাদি গোপন কলাম
            // SR/ক্লায়েন্টের কাছে যাওয়া উচিত নয়। শুধু ইতিহাস দেখানোর কলাম নেওয়া হয়েছে।
            `SELECT st.id, st.worker_id, st.customer_id, st.visit_id, st.order_id, st.date,
                    st.items, st.total_amount, st.discount_amount, st.net_amount,
                    st.payment_method, st.cash_received, st.credit_used,
                    st.replacement_items, st.replacement_value,
                    st.credit_balance_used, st.credit_balance_added,
                    st.invoice_number, st.otp_verified, st.otp_skipped, st.otp_skip_photo,
                    st.vat_rate, st.vat_amount, st.discount_type, st.discount_value,
                    st.previous_due, st.due_payment, st.closing_due,
                    st.created_at, st.updated_at,
                    u.name_bn AS worker_name,
                    CASE
                        WHEN st.otp_verified = true THEN 'verified'
                        WHEN st.otp_skipped  = true THEN 'skipped'
                        ELSE                             'pending'
                    END AS sale_status
             FROM sales_transactions st
             JOIN users u ON st.worker_id = u.id
             WHERE st.customer_id = $1
             AND st.tenant_id = $2
             ORDER BY st.created_at DESC
             LIMIT 50`,
            [id, req.tenantId]
        );

        // বাকি পরিশোধ ইতিহাস
        const creditPayments = await query(
            `SELECT cp.*, u.name_bn AS collected_by_name
             FROM credit_payments cp
             JOIN users u ON cp.worker_id = u.id
             WHERE cp.customer_id = $1
             AND cp.tenant_id = $2
             ORDER BY cp.created_at DESC`,
            [id, req.tenantId]
        );

        // ভিজিট ইতিহাস
        const visits = await query(
            `SELECT v.*, u.name_bn AS worker_name
             FROM visits v
             JOIN users u ON v.worker_id = u.id
             WHERE v.customer_id = $1
             AND v.tenant_id = $2
             ORDER BY v.visit_time DESC
             LIMIT 30`,
            [id, req.tenantId]
        );

        // কাস্টমারের বর্তমান তথ্য
        const customer = await query(
            'SELECT shop_name, credit_limit, current_credit, credit_balance FROM customers WHERE id = $1 AND tenant_id = $2',
            [id, req.tenantId]
        );

        // রিটার্ন/রিপ্লেসমেন্ট ইতিহাস (১): কাস্টমার নিজে পোর্টাল থেকে যা চেয়েছে —
        // সব status (pending/approved/rejected/completed)
        const customerReturnRequests = await query(
            `SELECT crr.id, crr.type, crr.invoice_number, crr.items,
                    crr.total_return_value, crr.note, crr.status,
                    crr.admin_note, crr.reviewed_at, crr.created_at,
                    CASE crr.type
                        WHEN 'replacement' THEN 'রিপ্লেসমেন্ট'
                        ELSE 'পণ্য ফেরত'
                    END AS type_bn
             FROM customer_return_requests crr
             WHERE crr.customer_id = $1
             AND crr.tenant_id = $2
             ORDER BY crr.created_at DESC
             LIMIT 30`,
            [id, req.tenantId]
        );

        // রিটার্ন/রিপ্লেসমেন্ট ইতিহাস (২): SR যা জমা দিয়েছে (কোন SR দিয়েছে সহ)
        const srReturnRequests = await query(
            `SELECT rr.id, rr.type, rr.sale_id, rr.items, rr.reason, rr.note,
                    rr.total_value, rr.status, rr.review_note, rr.reviewed_at,
                    rr.created_at, u.name_bn AS sr_name
             FROM return_requests rr
             JOIN users u ON u.id = rr.sr_id
             WHERE rr.customer_id = $1
             AND rr.tenant_id = $2
             ORDER BY rr.created_at DESC
             LIMIT 30`,
            [id, req.tenantId]
        );

        const extras = await loadHistoryExtras(id, req.tenantId, sales.rows.map(r => r.id));

        return res.status(200).json({
            success: true,
            data: {
                customer:       customer.rows[0],
                purchase_summary: extras.purchase_summary,
                offer_summary:    extras.offer_summary,
                sales:          sales.rows.map(r => ({ ...stripCostFields(r), offers: extras.offersBySale[r.id] || [] })),
                credit_payments: creditPayments.rows,
                visits:         visits.rows,
                customer_return_requests: customerReturnRequests.rows,
                sr_return_requests:       srReturnRequests.rows
            }
        });

    } catch (error) {
        logger.error('❌ Customer History Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// SET CREDIT LIMIT
// PUT /api/customers/:id/credit-limit
// ============================================================

const setCreditLimit = async (req, res) => {
    try {
        const { credit_limit } = req.body;

        if (credit_limit === undefined || credit_limit < 0) {
            return res.status(400).json({
                success: false,
                message: 'সঠিক ক্রেডিট লিমিট দিন।'
            });
        }

        const result = await query(
            `UPDATE customers
             SET credit_limit = $1, updated_at = NOW()
             WHERE id = $2
             AND tenant_id = $3
             RETURNING shop_name, credit_limit`,
            [credit_limit, req.params.id, req.tenantId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কাস্টমার পাওয়া যায়নি।' });
        }

        await query(
            `INSERT INTO audit_logs (user_id, action, table_name, record_id, new_value, tenant_id) VALUES ($1, 'SET_CREDIT_LIMIT', 'customers', $2, $3, $4)`,
            [req.user.id, req.params.id, JSON.stringify({ credit_limit }), req.tenantId]
        );

        return res.status(200).json({
            success: true,
            message: `${result.rows[0].shop_name} এর ক্রেডিট লিমিট ৳${credit_limit} সেট করা হয়েছে।`,
            data: result.rows[0]
        });

    } catch (error) {
        logger.error('❌ Set Credit Limit Error:', error.message);
        return res.status(500).json({ success: false, message: 'লিমিট সেটে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// COLLECT CREDIT (বাকি আদায়)
// POST /api/customers/:id/collect-credit
// ============================================================

const collectCredit = async (req, res) => {
    try {
        const { amount, notes, idempotency_key } = req.body;
        const customerId = req.params.id;

        if (!amount || amount <= 0) {
            return res.status(400).json({
                success: false,
                message: 'সঠিক পরিমাণ দিন।'
            });
        }

        // idempotency_key — double submission বা network retry-তে duplicate collection রোধ
        // Frontend প্রতিটি submit-এ crypto.randomUUID() পাঠাবে।
        if (!idempotency_key) {
            return res.status(400).json({
                success: false,
                message: 'idempotency_key প্রয়োজন।'
            });
        }

        // idempotency_key আগে ব্যবহার হয়েছে কিনা যাচাই
        const existing = await query(
            'SELECT id FROM credit_payments WHERE idempotency_key = $1',
            [idempotency_key]
        );
        if (existing.rows.length > 0) {
            // একই key-তে আগে payment হয়েছে — duplicate, 200 দাও (idempotent response)
            return res.status(200).json({
                success: true,
                message: `৳${amount} বাকি আদায় সফল। (পূর্বে সম্পন্ন হয়েছিল)`
            });
        }

        // ✅ FIX #2: Manager শুধু নিজের route-এর customer থেকে credit collect করতে পারবে
        // Transaction-এর বাইরে check করো — FOR UPDATE lock নেওয়ার আগেই reject হোক।
        if (req.user.role === 'manager') {
            const routeCheck = await query(
                `SELECT c.id FROM customers c
                 JOIN routes r ON c.route_id = r.id
                 WHERE c.id = $1 AND r.manager_id = $2
             AND c.tenant_id = $3`,
                [customerId, req.user.id, req.tenantId]
            );
            if (routeCheck.rows.length === 0) {
                return res.status(403).json({
                    success: false,
                    message: 'এই কাস্টমার আপনার টিমে নেই।'
                });
            }
        }

        // SR: শুধু নিজের ম্যানেজারের টিমের কাস্টমার থেকে আদায় করতে পারবে (assignment বাধ্যতামূলক নয়)।
        // আগে worker-এর কোনো চেকই ছিল না। FOR UPDATE lock নেওয়ার আগেই reject হোক।
        if (await denyWorkerOutsideTeam(req, res, customerId)) return;

        // ঐচ্ছিক: SR নির্দিষ্ট ইনভয়েস বেছে দিলে সেগুলো আগে শোধ হবে (বাকিটা FIFO)।
        // অন্যের/শোধ-যোগ্য-নয় এমন ইনভয়েস হলে 400 — নিচের catch statusCode ধরে।
        const preferredSaleIds = await assertSaleIdsBelongToCustomer(query, {
            saleIds:    parseSaleIds(req.body.sale_ids),
            customerId,
            tenantId:   req.tenantId,
        });

        let remainingCredit;
        let receiptCtx = null; // রসিদ পাঠানোর জন্য (transaction শেষে ব্যবহার হবে)

        // ─── Transaction: READ + INSERT একসাথে, race condition সম্ভব নয় ────────────
        // SELECT ... FOR UPDATE — row lock নেয়, concurrent request queue-এ পড়ে।
        // trigger অটো current_credit কমাবে INSERT-এর পরে।
        await withTransaction(async (client) => {

            // FOR UPDATE: একই customer-এ concurrent request একসাথে ঢুকতে পারবে না
            const customer = await client.query(
                'SELECT shop_name, current_credit FROM customers WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
                [customerId, req.tenantId]
            );

            if (customer.rows.length === 0) {
                const err = new Error('কাস্টমার পাওয়া যায়নি।');
                err.statusCode = 404;
                throw err;
            }

            const currentCredit = parseFloat(customer.rows[0].current_credit);

            if (parseFloat(amount) > currentCredit) {
                const err = new Error(`বাকির পরিমাণ ৳${currentCredit} এর বেশি দেওয়া যাবে না।`);
                err.statusCode = 400;
                throw err;
            }

            // INSERT — trigger অটো current_credit কমাবে
            const paymentInsert = await client.query(
                `INSERT INTO credit_payments (customer_id, worker_id, amount, notes, idempotency_key, tenant_id) VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING id, payment_date, payment_method`,
                [customerId, req.user.id, amount, notes || null, idempotency_key, req.tenantId]
            );

            // ক্যাশ লেজার: সরাসরি বাকি পরিশোধ। তারিখ/পদ্ধতি সারি থেকেই নেওয়া, যাতে মূল টেবিলের সাথে মেলে
            await postCashByMethod(client, {
                tenantId: req.tenantId, method: paymentInsert.rows[0].payment_method,
                entryDate: toYmd(paymentInsert.rows[0].payment_date),
                direction: 'in', amount: parseFloat(amount), category: 'credit_payment',
                sourceTable: 'credit_payments', sourceId: paymentInsert.rows[0].id,
                note: 'বাকি পরিশোধ', createdBy: req.user.id, srWorkerId: srWorkerOf(req.user),
            });

            // এই আদায় কোন ইনভয়েসগুলোর বাকি শোধ করল তা রেকর্ড (FIFO)। best-effort (SAVEPOINT) —
            // ফেল করলেও আদায়/ট্রিগার-কমানো আটকায় না। দেখো services/paymentAllocation.service.js
            const allocPlan = await allocatePaymentSafe(client, {
                tenantId:   req.tenantId,
                customerId,
                paymentId:  paymentInsert.rows[0].id,
                source:     'credit_payment',
                amount,
                preferredSaleIds,
            });

            remainingCredit = Math.max(0, currentCredit - parseFloat(amount));
            await saveReceiptSnapshotSafe(client, {
                table: 'credit_payments', id: paymentInsert.rows[0].id, tenantId: req.tenantId,
                dueBefore: currentCredit, dueAfter: remainingCredit,
            });
            receiptCtx = {
                paymentId:   paymentInsert.rows[0].id,
                previousDue: currentCredit,
                allocations: allocPlan?.allocations || [],
            };
        });

        // ✅ FIX: বাকি আদায় হলো (এই পথেও) — commission-যোগ্য।
        // শুধু worker (SR) নিজে collect করলে commission পাবে — admin/manager/
        // supervisor এই একই endpoint দিয়ে collect করলে SR commission পাবে না,
        // যেহেতু তারা field-এ বিক্রি/আদায়ের জন্য কমিশনভুক্ত নয়।
        // Non-blocking — fail করলেও collection সফলই থাকবে, রাতের
        // commission.job.js reconciliation করে দেবে।
        if (req.user.role === 'worker') {
            setImmediate(async () => {
                try {
                    const bdToday = getBDToday();
                    const { rate, amount: commAmount, totalSales } = await updateCommissionRealtime(req.user.id, bdToday, req.tenantId);
                    await firebaseNotify(`live/commission/${req.user.id}`, {
                        date: bdToday, totalSales, rate, amount: commAmount,
                        reason: 'credit_payment_collected',
                    });
                } catch (commErr) {
                    logger.error('collectCredit → commission update failed:', commErr.message);
                }
            });
        }

        // ✅ কাস্টমারকে payment confirmation notification দাও (transaction-এর বাইরে)
        sendCustomerNotification(customerId, {
            title: '💳 পেমেন্ট নিশ্চিত হয়েছে',
            body:  `আপনার ৳${parseFloat(amount).toLocaleString('bn-BD')} পেমেন্ট গ্রহণ করা হয়েছে। বর্তমান বাকি: ৳${remainingCredit.toLocaleString('bn-BD')}`,
            type:  'payment_received',
        }).catch(e => logger.error('[CollectCredit] Notification error:', e.message));

        // ✅ পণ্য ছাড়া শুধু বাকি দিলেও কাস্টমার এখন রসিদ (PDF) পায় — WhatsApp, না হলে ইমেইল।
        // transaction-এর বাইরে, fire-and-forget: ব্যর্থ হলেও আদায় আটকায় না।
        let receiptNo = null;
        if (receiptCtx) {
            const { buildReceiptNo } = require('../services/collectionReceipt.service');
            receiptNo = buildReceiptNo(receiptCtx.paymentId);
            sendCollectionReceipt({
                tenantId:     req.tenantId,
                customerId,
                paymentId:    receiptCtx.paymentId,
                amount,
                paymentMode:  'cash',
                previousDue:  receiptCtx.previousDue,
                remainingDue: remainingCredit,
                allocations:  receiptCtx.allocations,
                collector:    req.user,
            }).catch(e => logger.error('[CollectCredit] Receipt error:', e.message));
        }

        return res.status(200).json({
            success: true,
            message: `৳${amount} বাকি আদায় সফল।`,
            receipt_no: receiptNo,
        });

    } catch (error) {
        // transaction-এর ভেতর থেকে throw করা known error
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        // idempotency_key-তে unique constraint violation — concurrent duplicate request
        if (error.code === '23505' && error.constraint?.includes('idempotency')) {
            // ✅ FIX: try ব্লকে destructure করা `amount` এখানে scope-এর বাইরে (try/catch
            // আলাদা block scope) — আগে এখানে সরাসরি `amount` রেফারেন্স করলে
            // ঠিক এই race-condition-এর মুহূর্তেই "amount is not defined" ছুঁড়ে
            // দিত, বন্ধুত্বপূর্ণ মেসেজের বদলে। `req` পুরো function জুড়েই সহজলভ্য,
            // তাই সরাসরি req.body.amount পড়া — একই মান, কিন্তু scope-নিরাপদ।
            return res.status(200).json({
                success: true,
                message: `৳${req.body.amount} বাকি আদায় সফল। (পূর্বে সম্পন্ন হয়েছিল)`
            });
        }
        logger.error('❌ Collect Credit Error:', error.message);
        return res.status(500).json({ success: false, message: 'বাকি আদায়ে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET MY CUSTOMER COUNT
// GET /api/customers/my-count
// Worker এর মোট assigned কাস্টমার সংখ্যা
// ============================================================

const getMyCustomerCount = async (req, res) => {
    try {
        const result = await query(
            `SELECT COUNT(*) AS total
             FROM customer_assignments
             WHERE worker_id = $1
               AND is_active = true
               AND customer_id IS NOT NULL
             AND tenant_id = $2`,
            [req.user.id, req.tenantId]
        );

        return res.status(200).json({
            success: true,
            data: parseInt(result.rows[0]?.total || 0)
        });

    } catch (error) {
        logger.error('❌ My Customer Count Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};
// ============================================================
// REQUEST CUSTOMER EDIT (Worker করবে)
// POST /api/customers/:id/edit-request
// ============================================================

const requestCustomerEdit = async (req, res) => {
    try {
        const { id } = req.params;
        const current = await query('SELECT * FROM customers WHERE id = $1', [id]);
        if (current.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কাস্টমার পাওয়া যায়নি।' });
        }
        if (['admin', 'manager'].includes(req.user.role)) {
            const { shop_name, owner_name, business_type, whatsapp, sms_phone, email, route_id } = req.body;
            await query(
                `UPDATE customers SET
                    shop_name = COALESCE($1, shop_name),
                    owner_name = COALESCE($2, owner_name),
                    business_type = COALESCE($3, business_type),
                    whatsapp = COALESCE($4, whatsapp),
                    sms_phone = COALESCE($5, sms_phone),
                    email = COALESCE($6, email),
                    route_id = COALESCE($7, route_id),
                    updated_at = NOW()
                 WHERE id = $8
             AND tenant_id = $9`,
                [shop_name, owner_name, business_type, whatsapp, sms_phone, email || null, route_id, id, req.tenantId]
            );
            return res.status(200).json({ success: true, message: 'কাস্টমার আপডেট সফল।' });
        }
        const existingPending = await query(
            `SELECT id FROM customer_edit_requests WHERE customer_id = $1 AND status = 'pending'
             AND tenant_id = $2`,
            [id, req.tenantId]
        );
        if (existingPending.rows.length > 0) {
            return res.status(400).json({ success: false, message: 'আগের এডিট রিকোয়েস্ট এখনো অপেক্ষায় আছে।' });
        }
        const { shop_name, owner_name, business_type, whatsapp, sms_phone } = req.body;
        const previousData = {
            shop_name: current.rows[0].shop_name,
            owner_name: current.rows[0].owner_name,
            business_type: current.rows[0].business_type,
            whatsapp: current.rows[0].whatsapp,
            sms_phone: current.rows[0].sms_phone
        };
        const newData = {};
        if (shop_name && shop_name !== previousData.shop_name) newData.shop_name = shop_name;
        if (owner_name && owner_name !== previousData.owner_name) newData.owner_name = owner_name;
        if (business_type !== undefined && business_type !== previousData.business_type) newData.business_type = business_type;
        if (whatsapp !== undefined && whatsapp !== previousData.whatsapp) newData.whatsapp = whatsapp;
        if (sms_phone !== undefined && sms_phone !== previousData.sms_phone) newData.sms_phone = sms_phone;
        if (Object.keys(newData).length === 0) {
            return res.status(400).json({ success: false, message: 'কোনো পরিবর্তন নেই।' });
        }
        const request = await query(
            `INSERT INTO customer_edit_requests (customer_id, requested_by, new_data, previous_data, status, tenant_id) VALUES ($1, $2, $3, $4, 'pending', $5) RETURNING id`,
            [id, req.user.id, JSON.stringify(newData), JSON.stringify(previousData), req.tenantId]
        );
        await query(`UPDATE customers SET has_pending_edit = true WHERE id = $1
             AND tenant_id = $2`, [id, req.tenantId]);
        const updateFields = [];
        const updateParams = [];
        let paramCount = 0;
        if (newData.shop_name) { paramCount++; updateFields.push(`shop_name = $${paramCount}`); updateParams.push(newData.shop_name); }
        if (newData.owner_name) { paramCount++; updateFields.push(`owner_name = $${paramCount}`); updateParams.push(newData.owner_name); }
        if (newData.business_type !== undefined) { paramCount++; updateFields.push(`business_type = $${paramCount}`); updateParams.push(newData.business_type); }
        if (newData.whatsapp !== undefined) { paramCount++; updateFields.push(`whatsapp = $${paramCount}`); updateParams.push(newData.whatsapp); }
        if (newData.sms_phone !== undefined) { paramCount++; updateFields.push(`sms_phone = $${paramCount}`); updateParams.push(newData.sms_phone); }
        if (updateFields.length > 0) {
            paramCount++;
            updateParams.push(id);
            await query(`UPDATE customers SET ${updateFields.join(', ')}, updated_at = NOW() WHERE id = $${paramCount}`, updateParams);
        }
        return res.status(200).json({ success: true, message: 'এডিট রিকোয়েস্ট পাঠানো হয়েছে। ম্যানেজার অনুমোদন দিলে চূড়ান্ত হবে।', data: { request_id: request.rows[0].id } });
    } catch (error) {
        logger.error('❌ Request Customer Edit Error:', error.message);
        return res.status(500).json({ success: false, message: 'এডিট রিকোয়েস্টে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET PENDING CUSTOMER EDITS (Manager দেখবে)
// GET /api/customers/edit-requests/pending
// ============================================================

const getPendingCustomerEdits = async (req, res) => {
    try {
        let whereClause = `cer.status = 'pending' AND cer.tenant_id = $1`;
        const params = [req.tenantId];
        if (req.user.role === 'manager') {
            params.push(req.user.id);
            whereClause += ` AND c.route_id IN (SELECT id FROM routes WHERE manager_id = $${params.length})`;
        }
        const result = await query(
            `SELECT cer.id, cer.customer_id, cer.new_data, cer.previous_data, cer.created_at,
                    c.shop_name, c.owner_name, c.customer_code,
                    u.name_bn AS requested_by_name, u.phone AS requested_by_phone
             FROM customer_edit_requests cer
             JOIN customers c ON cer.customer_id = c.id
             JOIN users u ON cer.requested_by = u.id
             WHERE ${whereClause}
             ORDER BY cer.created_at DESC`,
            params
        );
        return res.status(200).json({ success: true, data: result.rows });
    } catch (error) {
        logger.error('❌ Get Pending Customer Edits Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// APPROVE CUSTOMER EDIT
// PUT /api/customers/edit-requests/:requestId/approve
// ============================================================

const approveCustomerEdit = async (req, res) => {
    try {
        const { requestId } = req.params;
        const reqData = await query(`SELECT * FROM customer_edit_requests WHERE id = $1 AND status = 'pending'
             AND tenant_id = $2`, [requestId, req.tenantId]);
        if (reqData.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'রিকোয়েস্ট পাওয়া যায়নি।' });
        }
        const editReq = reqData.rows[0];
        await query(`UPDATE customer_edit_requests SET status = 'approved', reviewed_by = $1, reviewed_at = NOW() WHERE id = $2
             AND tenant_id = $3`, [req.user.id, requestId, req.tenantId]);
        await query(`UPDATE customers SET has_pending_edit = false WHERE id = $1
             AND tenant_id = $2`, [editReq.customer_id, req.tenantId]);
        await query(`INSERT INTO audit_logs (user_id, action, table_name, record_id, new_value, tenant_id) VALUES ($1, 'APPROVE_CUSTOMER_EDIT', 'customers', $2, $3, $4)`, [req.user.id, editReq.customer_id, JSON.stringify(editReq.new_data), req.tenantId]);
        return res.status(200).json({ success: true, message: 'কাস্টমার এডিট অনুমোদন সফল।' });
    } catch (error) {
        logger.error('❌ Approve Customer Edit Error:', error.message);
        return res.status(500).json({ success: false, message: 'অনুমোদনে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// REJECT CUSTOMER EDIT — আগের data ফিরে আসবে
// PUT /api/customers/edit-requests/:requestId/reject
// ============================================================

const rejectCustomerEdit = async (req, res) => {
    try {
        const { requestId } = req.params;
        const { reason } = req.body;
        const reqData = await query(`SELECT * FROM customer_edit_requests WHERE id = $1 AND status = 'pending'
             AND tenant_id = $2`, [requestId, req.tenantId]);
        if (reqData.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'রিকোয়েস্ট পাওয়া যায়নি।' });
        }
        const editReq = reqData.rows[0];
        const previousData = editReq.previous_data;
        const rollbackFields = [];
        const rollbackParams = [];
        let paramCount = 0;
        for (const field of ['shop_name', 'owner_name', 'business_type', 'whatsapp', 'sms_phone']) {
            if (previousData[field] !== undefined) {
                paramCount++;
                rollbackFields.push(`${field} = $${paramCount}`);
                rollbackParams.push(previousData[field]);
            }
        }
        if (rollbackFields.length > 0) {
            paramCount++;
            rollbackParams.push(editReq.customer_id);
            await query(`UPDATE customers SET ${rollbackFields.join(', ')}, updated_at = NOW() WHERE id = $${paramCount}`, rollbackParams);
        } else {
            // কোনো rollback field না থাকলেও updated_at রিফ্রেশ (query order consistent)
            await query(`UPDATE customers SET updated_at = NOW() WHERE id = $1
             AND tenant_id = $2`, [editReq.customer_id, req.tenantId]);
        }
        await query(`UPDATE customer_edit_requests SET status = 'rejected', reviewed_by = $1, reviewed_at = NOW(), review_note = $2 WHERE id = $3
             AND tenant_id = $4`, [req.user.id, reason || 'ম্যানেজার কর্তৃক বাতিল', requestId, req.tenantId]);
        await query(`UPDATE customers SET has_pending_edit = false WHERE id = $1
             AND tenant_id = $2`, [editReq.customer_id, req.tenantId]);
        return res.status(200).json({ success: true, message: 'এডিট বাতিল। আগের তথ্য পুনরুদ্ধার হয়েছে।', rollback: previousData });
    } catch (error) {
        logger.error('❌ Reject Customer Edit Error:', error.message);
        return res.status(500).json({ success: false, message: 'বাতিলে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// EMAIL OTP — কাস্টমার তৈরির আগে Email যাচাই
// POST /api/customers/verify-email/send
// POST /api/customers/verify-email/confirm
// ⚠️ In-Memory Map বাদ — এখন PostgreSQL DB-তে সেভ হয়
//    (Render free tier spin-down এ data হারায় না)
// ============================================================

const sendEmailVerifyOTP = async (req, res) => {
    try {
        const { email } = req.body;
        if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
            return res.status(400).json({ success: false, message: 'সঠিক Email দিন।' });
        }


        const otp        = generateOTP(6);
        const expiresAt  = new Date(Date.now() + 10 * 60 * 1000); // 10 মিনিট
        const emailLower = email.toLowerCase();

        // DB-তে upsert — আগেরটা থাকলে replace করো
        await query(
            `INSERT INTO email_otps (email, otp, expires_at, created_at)
             VALUES ($1, $2, $3, NOW())
             ON CONFLICT (email)
             DO UPDATE SET otp = $2, expires_at = $3, created_at = NOW()`,
            [emailLower, otp, expiresAt]
        );

        const result = await sendOTPEmail(email, otp, 'নতুন কাস্টমার নিবন্ধন', 10, null, { tenant_id: req.tenantId });

        if (!result.success && !result.dev) {
            return res.status(500).json({ success: false, message: 'Email পাঠানো যায়নি। পরে চেষ্টা করুন।' });
        }

        return res.status(200).json({ success: true, message: `OTP পাঠানো হয়েছে ${email}-এ।` });

    } catch (error) {
        logger.error('❌ sendEmailVerifyOTP:', error.message);
        return res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
    }
};

const confirmEmailVerifyOTP = async (req, res) => {
    try {
        const { email, otp } = req.body;
        if (!email || !otp) {
            return res.status(400).json({ success: false, message: 'Email ও OTP দিন।' });
        }

        const emailLower = email.toLowerCase();

        // DB থেকে OTP পড়ো
        const result = await query(
            `SELECT otp, expires_at FROM email_otps WHERE email = $1`,
            [emailLower]
        );

        if (result.rows.length === 0) {
            return res.status(400).json({ success: false, message: 'OTP পাঠানো হয়নি। আবার চেষ্টা করুন।' });
        }

        const record = result.rows[0];

        if (new Date() > new Date(record.expires_at)) {
            await query(`DELETE FROM email_otps WHERE email = $1`, [emailLower]);
            return res.status(400).json({ success: false, message: 'OTP মেয়াদ শেষ। নতুন OTP নিন।' });
        }

        if (record.otp !== otp.trim()) {
            return res.status(400).json({ success: false, message: 'OTP ভুল।' });
        }

        // যাচাই সফল — রেকর্ড মুছো
        await query(`DELETE FROM email_otps WHERE email = $1`, [emailLower]);

        return res.status(200).json({ success: true, message: 'Email যাচাই সফল ✅' });

    } catch (error) {
        logger.error('❌ confirmEmailVerifyOTP:', error.message);
        return res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
    }
};

// ============================================================
// UPDATE VISIT ORDER
// PUT /api/customers/visit-order
// Manager/Admin → route-র কাস্টমারদের visit ক্রম সেট করবেন
// Body: { route_id, orders: [{ customer_id, visit_order }] }
// ============================================================

const updateVisitOrder = async (req, res) => {
    try {
        const { route_id, orders } = req.body;

        if (!route_id || !Array.isArray(orders) || orders.length === 0) {
            return res.status(400).json({ success: false, message: 'route_id এবং orders দরকার।' });
        }

        // ── FIX: N+1 loop বাদ → একটি bulk UPDATE ──────────────────────
        // আগে: N জন customer → N টি আলাদা UPDATE query (serial round-trip)
        // এখন: একটি VALUES list → PostgreSQL একটি pass-এই সব row আপডেট করে
        //
        // Query গঠন:
        //   UPDATE customer_assignments AS ca
        //   SET visit_order = v.visit_order
        //   FROM (VALUES ($1::uuid, $2::int), ($3::uuid, $4::int), ...) AS v(customer_id, visit_order)
        //   WHERE ca.customer_id = v.customer_id
        //     AND ca.route_id   = $N
        //     AND ca.is_active  = true
        //
        // params: [cid1, ord1, cid2, ord2, ..., route_id]

        const values  = [];   // flat param list
        const tuples  = [];   // ($1::uuid, $2::int), ($3::uuid, $4::int) ...
        let   i       = 1;

        for (const { customer_id, visit_order } of orders) {
            tuples.push(`($${i}::uuid, $${i + 1}::int)`);
            values.push(customer_id, visit_order ?? null);
            i += 2;
        }

        // route_id শেষ param
        values.push(route_id);
        const routeParam = i;

        await query(
            `UPDATE customer_assignments AS ca
             SET visit_order = v.visit_order
             FROM (VALUES ${tuples.join(', ')}) AS v(customer_id, visit_order)
             WHERE ca.customer_id = v.customer_id
               AND ca.route_id   = $${routeParam}::uuid
               AND ca.is_active  = true`,
            values
        );

        return res.status(200).json({ success: true, message: 'Visit ক্রম সেভ হয়েছে ✅' });

    } catch (error) {
        logger.error('❌ updateVisitOrder Error:', error.message);
        return res.status(500).json({ success: false, message: 'ক্রম সেভ করতে সমস্যা হয়েছে।' });
    }
};


// ============================================================
// GET /api/customers/my-return-requests
// SR নিজের ম্যানেজারের টিমের সব কাস্টমারের approved return/replacement দেখবে
// (একই টিমের সব SR সব কাস্টমার দেখে — assignment access-control নয়)।
// নিজের নামে assigned কাস্টমারও (টিমের বাইরে হলেও) থাকবে।
// ============================================================
const getMyPendingReturnRequests = async (req, res) => {
    try {
        const workerId = req.user.id;
        const type     = req.query.type; // 'return' | 'replacement' | undefined = সব

        const typeFilter = (type && ['return','replacement'].includes(type))
            ? `AND crr.type = '${type}'` : '';

        const { rows } = await query(
            `SELECT
                crr.id,
                crr.type,
                crr.invoice_number,
                crr.items,
                crr.note,
                crr.status,
                crr.admin_note,
                crr.reviewed_at,
                crr.created_at,
                c.id           AS customer_id,
                c.shop_name,
                c.owner_name,
                c.customer_code,
                c.whatsapp,
                r.name         AS route_name,
                CASE crr.type
                    WHEN 'replacement' THEN 'রিপ্লেসমেন্ট'
                    ELSE 'পণ্য ফেরত'
                END AS type_bn
             FROM customer_return_requests crr
             JOIN customers c ON c.id = crr.customer_id
             LEFT JOIN routes r ON r.id = c.route_id
             WHERE crr.status = 'approved'
               ${typeFilter}
               AND (
                   c.id IN (
                       SELECT customer_id FROM customer_assignments
                       WHERE worker_id = $1 AND is_active = true
                   )
                   OR r.manager_id = (
                       SELECT manager_id FROM users WHERE id = $1 AND tenant_id = $2
                   )
               )
             AND crr.tenant_id = $2
             ORDER BY crr.reviewed_at DESC`,
            [workerId, req.tenantId]
        );

        return res.json({
            success: true,
            data: rows,
            total: rows.length
        });

    } catch (error) {
        logger.error('❌ getMyPendingReturnRequests Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// CREDIT ALERT — Sales Form-এ বাকির সতর্কতা
// GET /api/customers/:id/credit-alert
// ============================================================
const getCustomerCreditAlert = async (req, res) => {
    try {
        const { id } = req.params;
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!uuidRegex.test(id)) {
            return res.status(400).json({ success: false, message: 'অবৈধ ID।' });
        }

        // SR: টিমের বাইরের কাস্টমার নয়
        if (await denyWorkerOutsideTeam(req, res, id)) return;

        const custResult = await query(
            `SELECT id, shop_name, owner_name, current_credit, credit_limit, credit_balance
             FROM customers WHERE id = $1
             AND tenant_id = $2`,
            [id, req.tenantId]
        );
        if (custResult.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কাস্টমার পাওয়া যায়নি।' });
        }

        const customer = custResult.rows[0];
        const currentCredit = parseFloat(customer.current_credit || 0);

        if (currentCredit <= 0) {
            return res.status(200).json({
                success: true, has_due: false,
                customer: { shop_name: customer.shop_name, owner_name: customer.owner_name,
                    current_credit: 0, credit_limit: parseFloat(customer.credit_limit || 0),
                    credit_balance: parseFloat(customer.credit_balance || 0) },
                due_sales: []
            });
        }

        const salesResult = await query(
            // paid_amount/remaining_amount: payment_allocations থেকে computed (migration_payment_allocations.sql)।
            // আদায় হওয়া ইনভয়েসও তালিকায় থাকে (payment_status = 'paid'), যাতে SR দেখতে পারে কোনটা শোধ হলো।
            `SELECT st.id AS sale_id, st.invoice_number, st.created_at,
                    st.net_amount, st.credit_used, st.payment_method,
                    COALESCE(pa.allocated, 0)                    AS paid_amount,
                    GREATEST(st.credit_used - COALESCE(pa.allocated, 0), 0) AS remaining_amount,
                    CASE
                        WHEN st.credit_used - COALESCE(pa.allocated, 0) <= 0 THEN 'paid'
                        WHEN COALESCE(pa.allocated, 0) > 0                  THEN 'partial'
                        ELSE 'unpaid'
                    END                                          AS payment_status,
                    u.name_bn AS sr_name, u.id AS sr_id
             FROM sales_transactions st
             JOIN users u ON st.worker_id = u.id
             LEFT JOIN (
                 SELECT sale_id, SUM(amount) AS allocated
                 FROM payment_allocations
                 WHERE customer_id = $1
                 GROUP BY sale_id
             ) pa ON pa.sale_id = st.id
             WHERE st.customer_id = $1 AND st.payment_method = 'credit' AND st.credit_used > 0
             AND st.tenant_id = $2
             ORDER BY st.created_at DESC LIMIT 20`,
            [id, req.tenantId]
        );

        return res.status(200).json({
            success: true, has_due: true,
            customer: { shop_name: customer.shop_name, owner_name: customer.owner_name,
                current_credit: currentCredit, credit_limit: parseFloat(customer.credit_limit || 0),
                credit_balance: parseFloat(customer.credit_balance || 0) },
            due_sales: salesResult.rows
        });
    } catch (error) {
        logger.error('❌ Credit Alert Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

module.exports = {
    getCustomers,
    getCustomer,
    createCustomer,
    updateCustomer,
    getCustomerHistory,
    setCreditLimit,
    collectCredit,
    getMyCustomerCount,
    requestCustomerEdit,
    getPendingCustomerEdits,
    approveCustomerEdit,
    rejectCustomerEdit,
    sendEmailVerifyOTP,
    confirmEmailVerifyOTP,
    updateVisitOrder,
    getMyPendingReturnRequests,
    getCustomerCreditAlert
};
