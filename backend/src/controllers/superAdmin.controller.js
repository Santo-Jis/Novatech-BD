/**
 * superAdmin.controller.js — নতুন ফাইল
 * Copy করো: backend/src/controllers/superAdmin.controller.js
 *
 * Super Admin = তুমি নিজে। সব tenant manage করো।
 * Route prefix: /superadmin/api/...
 * আলাদা SUPER_ADMIN_SECRET_KEY দিয়ে protect করা (routes ফাইল দেখো)।
 *
 * ✅ Adapted: users টেবিলের actual column অনুযায়ী
 *   (name → name_bn/name_en, is_active → status='active' + join_date)
 */

const { query, withTransaction } = require('../config/db');
const { grantPlanCredit } = require('../services/planCredit.service');
const { syncSeats } = require('../services/seatRates.service');
const { seedTenantSettings } = require('../services/tenantSettingsSeed');
const bcrypt    = require('bcryptjs');
const { clearTenantCache } = require('../middlewares/tenantResolver');
const { maskApiKey, decrypt } = require('../config/encryption');

// ✅ ৪-টায়ার প্ল্যান — frontend/src/constants/planPricing.js-এর PLANS-এর
// সাথে মিলিয়ে (স্ট্যান্ডার্ড/প্রো/ম্যাক্স/ERP)। createTenant ও
// updateTenantPlan দুটোতেই ব্যবহৃত হয়, তাই একবারই এখানে সংজ্ঞায়িত —
// আগে updateTenantPlan-এর ভেতরে আলাদাভাবে (পুরনো basic/pro/enterprise
// নাম দিয়ে) ছিল, আর createTenant প্ল্যান-নাম উপেক্ষা করে flat ডিফল্ট
// (১০ কর্মী/২০০ কাস্টমার) বসাতো — dropdown-এ যা-ই বেছে নেওয়া হোক না কেন।
//
// max_employees: null মানে সীমাহীন — নতুন প্রাইসিং মডেলে ইউজার সংখ্যার
// কোনো cap নেই, শুধু per-seat বিল হয় (planPricing.js-এর PRICING_FAQ-এর
// প্রথম প্রশ্ন দেখো)। max_customers null হলেও সীমাহীন (ERP টায়ার) —
// services/tenantLimits.service.js-এর assertCustomerLimitAvailable এটা
// আগে থেকেই null-safe হ্যান্ডেল করে।
//
// ⚠️ প্রথমবার এই নতুন নাম দিয়ে কল করার আগে migration_tenants_plan_tiers.sql
// Supabase-এ রান করে নিতে হবে — নাহলে tenants.plan-এর DB-লেভেল CHECK
// constraint-এ ফেইল করবে (পুরনো constraint শুধু basic/pro/enterprise মানে)।
const { PLAN_TIER_DEFAULTS } = require('../constants/planRates');

// ✅ Phase 2 (Security Hardening, 19 July 2026): Audit logging।
// "Novatech BD - Support Role & Panel" প্রজেক্টের বানানো
// platform_audit_log টেবিল পুনঃব্যবহার করা হচ্ছে (নতুন টেবিল না,
// coordinate করেই এই সিদ্ধান্ত — দেখো Technical Architecture Doc §২)।
// staff_id = null, staff_email = 'super-admin-key' — placeholder,
// যতক্ষণ না key-based auth individual platform_staff login-এ migrate হয়।
// লগ ব্যর্থ হলেও মূল action (tenant create/suspend/delete) যেন আটকে না
// যায় সেজন্য try/catch দিয়ে wrap করা (fail-open, শুধু console এ warn)।
const logAudit = async (req, action, targetId, details) => {
  try {
    await query(
      `INSERT INTO platform_audit_log (staff_id, staff_email, action, target_type, target_id, details, ip_address)
       VALUES (NULL, 'super-admin-key', $1, 'tenant', $2, $3, $4)`,
      [action, targetId, JSON.stringify(details || {}), req.ip || null]
    );
  } catch (err) {
    console.error('[superAdmin.logAudit] audit log ব্যর্থ (মূল action অব্যাহত):', err.message);
  }
};

// ─── সব Tenant দেখো (✅ Phase 3 TICKET-05: pagination + search) ──
const getAllTenants = async (req, res) => {
  try {
    // page/limit — ইউজার ভুল/malicious value দিলেও safe default-এ পড়ে
    let page  = parseInt(req.query.page, 10);
    let limit = parseInt(req.query.limit, 10);
    if (!Number.isInteger(page)  || page  < 1) page  = 1;
    if (!Number.isInteger(limit) || limit < 1) limit = 20;
    if (limit > 100) limit = 100; // অতিরিক্ত বড় limit দিয়ে DB-তে চাপ দেওয়া রোধ

    const offset = (page - 1) * limit;
    const search = (req.query.search || '').trim();
    const status = (req.query.status || '').trim();

    const conditions = [];
    const params     = [];

    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(t.slug ILIKE $${params.length} OR t.company_name ILIKE $${params.length} OR t.company_name_bn ILIKE $${params.length})`);
    }
    if (status) {
      params.push(status);
      conditions.push(`t.status = $${params.length}`);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await query(
      `SELECT COUNT(*) AS total FROM tenants t ${whereClause}`,
      params
    );
    const total = parseInt(countResult.rows[0].total, 10);

    params.push(limit);
    params.push(offset);
    const result = await query(`
      SELECT
        t.*,
        (SELECT COUNT(*) FROM users u WHERE u.tenant_id = t.id)     AS employee_count,
        (SELECT COUNT(*) FROM customers c WHERE c.tenant_id = t.id) AS customer_count,
        (SELECT balance_paisa FROM tenant_wallets w WHERE w.tenant_id = t.id) AS wallet_balance_paisa
      FROM tenants t
      ${whereClause}
      ORDER BY t.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);

    return res.json({
      success: true,
      data: result.rows,
      pagination: {
        page, limit, total,
        total_pages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    console.error('[superAdmin.getAllTenants]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─── নতুন Tenant তৈরি করো (admin সরাসরি, trial ছাড়া) ───────
const createTenant = async (req, res) => {
  const {
    slug, company_name, company_name_bn,
    plan = 'standard', admin_phone, admin_name, admin_email, admin_password,
    max_employees, max_customers, ai_tokens_monthly,
  } = req.body;

  if (!slug || !company_name || !admin_phone || !admin_password) {
    return res.status(400).json({ success: false, message: 'slug, company_name, admin_phone, admin_password আবশ্যক' });
  }

  // ✅ আগে plan যা-ই পাঠানো হোক, max_employees/max_customers সবসময় flat
  // ডিফল্ট (১০/২০০) বসতো — dropdown-এ "Enterprise" বেছে নিলেও আসলে ১০
  // কর্মী/২০০ কাস্টমারের tenant তৈরি হতো। এখন plan অনুযায়ী সঠিক লিমিট
  // বসবে (PLAN_TIER_DEFAULTS, ফাইলের শুরুতে দেখো), request body-তে
  // explicit override দিলে সেটাই প্রাধান্য পাবে।
  const tierDefaults = PLAN_TIER_DEFAULTS[plan];
  if (!tierDefaults) {
    return res.status(400).json({
      success: false,
      message: `Invalid plan "${plan}". Valid options: ${Object.keys(PLAN_TIER_DEFAULTS).join(', ')}`,
    });
  }
  const finalMaxEmployees = max_employees     ?? tierDefaults.max_employees;
  const finalMaxCustomers = max_customers     ?? tierDefaults.max_customers;
  const finalAiTokens     = ai_tokens_monthly ?? tierDefaults.ai_tokens_monthly;

  try {
    // ১. Tenant তৈরি
    const tenantResult = await query(
      `INSERT INTO tenants (slug, company_name, company_name_bn, plan, max_employees, max_customers, ai_tokens_monthly, status, first_activated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', NOW())
       RETURNING *`,
      [slug, company_name, company_name_bn || null, plan, finalMaxEmployees, finalMaxCustomers, finalAiTokens]
    );
    const tenant = tenantResult.rows[0];

    // ২. First admin user তৈরি — users টেবিলের actual column অনুযায়ী
    const hashedPass = await bcrypt.hash(admin_password, 10);
    await query(
      `INSERT INTO users
         (tenant_id, role, name_bn, name_en, email, phone, password_hash, status, join_date)
       VALUES ($1, 'admin', $2, $3, $4, $5, $6, 'active', CURRENT_DATE)`,
      [
        tenant.id,
        admin_name || company_name,
        admin_name || null,
        admin_email || null,
        admin_phone,
        hashedPass,
      ]
    );

    // ৩. Default system_settings copy করো (default tenant থেকে)
    await seedTenantSettings(query, tenant.id);

    // ৪. Log
    await query(
      `INSERT INTO tenant_subscription_logs (tenant_id, action, new_plan, notes)
       VALUES ($1, 'subscribed', $2, 'Created by super admin')`,
      [tenant.id, plan]
    );

    // ৫. Audit log (Phase 2)
    await logAudit(req, 'tenant.create', tenant.id, { slug, company_name, plan });

    return res.status(201).json({
      success: true,
      message: `Tenant "${company_name}" created!`,
      data: { tenant },
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ success: false, message: 'Slug অথবা phone/email আগেই ব্যবহার হয়েছে' });
    }
    console.error('[superAdmin.createTenant]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─── Tenant status পরিবর্তন (active/suspended/cancelled/trial) ──
const updateTenantStatus = async (req, res) => {
  const { tenantId } = req.params;
  const { status, reason } = req.body;

  const valid = ['trial', 'active', 'suspended', 'cancelled'];
  if (!valid.includes(status)) {
    return res.status(400).json({ success: false, message: `status must be one of: ${valid.join(', ')}` });
  }

  try {
    const before = await query(`SELECT status FROM tenants WHERE id = $1`, [tenantId]);
    const oldStatus = before.rows[0]?.status || null;

    await query(
      `UPDATE tenants SET status = $1, updated_at = NOW() WHERE id = $2`,
      [status, tenantId]
    );

    await query(
      `INSERT INTO tenant_subscription_logs (tenant_id, action, notes)
       VALUES ($1, $2, $3)`,
      [tenantId, status === 'suspended' ? 'suspended' : 'status_changed', reason || null]
    );

    clearTenantCache();

    // Audit log (Phase 2) — reason সহ, কেন suspend/cancel করা হলো সেটা ধরা থাকে
    await logAudit(req, 'tenant.status_change', tenantId, { old_status: oldStatus, new_status: status, reason: reason || null });

    return res.json({ success: true, message: `Tenant status updated to ${status}` });
  } catch (err) {
    console.error('[superAdmin.updateTenantStatus]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─── Tenant plan পরিবর্তন ────────────────────────────────────
const updateTenantPlan = async (req, res) => {
  const { tenantId } = req.params;
  const { plan, max_employees, max_customers, ai_tokens_monthly, payment_reference, force_no_payment } = req.body;

  // ✅ Phase 3 TICKET-07: blind ৩০-দিন extension বন্ধ — হয় payment_reference
  // দিতে হবে, নাহলে সচেতনভাবে force_no_payment:true (যেমন: বিনামূল্যে upgrade/
  // discount দেওয়ার সিদ্ধান্ত) পাঠাতে হবে। কোনোটাই না দিলে 400।
  if (!payment_reference && force_no_payment !== true) {
    return res.status(400).json({
      success: false,
      message: 'payment_reference দিন, অথবা সচেতনভাবে বিনামূল্যে extend করতে চাইলে force_no_payment: true পাঠান',
    });
  }
  const paymentCheck = payment_reference
    ? await verifyPlanPayment(payment_reference)
    : { verified: false, reason: 'force_no_payment override — payment_reference দেওয়া হয়নি' };

  // ✅ প্ল্যান ডিফল্ট এখন module-এর টপে PLAN_TIER_DEFAULTS-এ (createTenant-ও
  // একই জিনিস ব্যবহার করে, দেখো ফাইলের শুরুতে কমেন্ট)। ভুল/অচেনা plan নাম
  // দিলে আগে চুপচাপ 'basic'-এর ডিফল্ট বসিয়ে দিত (silent wrong-tier bug —
  // "standard"/"max"/"erp" পাঠালে ধরা পড়তো না, ভুল লিমিট বসে যেত)। এখন
  // স্পষ্ট 400 দিয়ে জানানো হচ্ছে।
  const defaults = PLAN_TIER_DEFAULTS[plan];
  if (!defaults) {
    return res.status(400).json({
      success: false,
      message: `Invalid plan "${plan}". Valid options: ${Object.keys(PLAN_TIER_DEFAULTS).join(', ')}`,
    });
  }

  try {
    const before = await query(`SELECT plan FROM tenants WHERE id = $1`, [tenantId]);
    const oldPlan = before.rows[0]?.plan || null;

    // ✅ `||` এর বদলে `??` — আগে explicit 0 পাঠালেও (যেমন ইচ্ছাকৃতভাবে
    // max_customers 0 করে দেওয়া) সেটা falsy বলে ignore হয়ে tier-এর
    // ডিফল্ট বসে যেত। `??` শুধু null/undefined হলেই ডিফল্টে যায়।
    const finalMaxEmployees = max_employees     ?? defaults.max_employees;
    const finalMaxCustomers = max_customers     ?? defaults.max_customers;
    const finalAiTokens     = ai_tokens_monthly ?? defaults.ai_tokens_monthly;

    await query(
      `UPDATE tenants SET
         plan = $1,
         max_employees = $2,
         max_customers = $3,
         ai_tokens_monthly = $4,
         subscription_ends_at = CASE
                                 WHEN status = 'active' AND plan::text = $6::text
                                   THEN GREATEST(COALESCE(subscription_ends_at, NOW()), NOW()) + INTERVAL '30 days'
                                 WHEN status = 'active'
                                   THEN GREATEST(COALESCE(subscription_ends_at, NOW()), NOW() + INTERVAL '30 days')
                                 ELSE NOW() + INTERVAL '30 days' END,
         status = CASE WHEN status IN ('trial', 'trial_expired') THEN 'active' ELSE status END,
         first_activated_at = COALESCE(first_activated_at, NOW()),
         updated_at = NOW()
       WHERE id = $5`,
      [plan, finalMaxEmployees, finalMaxCustomers, finalAiTokens, tenantId, plan]
    );

    // সিট-রেট নতুন প্ল্যানে মেলানো — না হলে ইনভয়েস পুরনো রেটে হবে
    try {
      await withTransaction((client) => syncSeats(client, tenantId, plan, null, { keepLowerRate: oldPlan === plan }));
    } catch (seatErr) {
      console.error('⚠️ সিট-রেট আপডেট হয়নি:', seatErr.message);
    }

    // প্ল্যানের ফ্রি ক্রেডিট (একবারই) — ব্যর্থ হলেও প্ল্যান বদল আটকাবে না
    try {
      await withTransaction((client) => grantPlanCredit(client, tenantId, plan));
    } catch (creditErr) {
      console.error('⚠️ Plan free credit দেওয়া যায়নি:', creditErr.message);
    }

    await query(
      `INSERT INTO tenant_subscription_logs (tenant_id, action, old_plan, new_plan)
       VALUES ($1, 'upgraded', $2, $3)`,
      [tenantId, oldPlan, plan]
    );

    clearTenantCache();

    // Audit log (Phase 2) + payment verification result (Phase 3 TICKET-07)
    await logAudit(req, 'tenant.plan_change', tenantId, {
      old_plan: oldPlan,
      new_plan: plan,
      max_employees: finalMaxEmployees,
      max_customers: finalMaxCustomers,
      ai_tokens_monthly: finalAiTokens,
      payment_reference: payment_reference || null,
      payment_verified: paymentCheck.verified,
      payment_verification_note: paymentCheck.reason,
    });

    return res.json({
      success: true,
      message: `Plan updated to ${plan}`,
      payment_verification: paymentCheck,
    });
  } catch (err) {
    console.error('[superAdmin.updateTenantPlan]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─── Tenant details (dashboard card) ───────────────────────
const getTenantDetails = async (req, res) => {
  const { tenantId } = req.params;

  try {
    const [tenantRes, statsRes] = await Promise.all([
      query(`SELECT * FROM tenants WHERE id = $1`, [tenantId]),
      query(`
        SELECT
          (SELECT COUNT(*) FROM users       WHERE tenant_id = $1) AS employees,
          (SELECT COUNT(*) FROM customers   WHERE tenant_id = $1) AS customers,
          (SELECT COUNT(*) FROM sales_transactions WHERE tenant_id = $1) AS total_sales,
          (SELECT COALESCE(SUM(net_amount),0) FROM sales_transactions WHERE tenant_id = $1) AS total_revenue,
          (SELECT balance_paisa FROM tenant_wallets WHERE tenant_id = $1) AS wallet_balance_paisa
      `, [tenantId]),
    ]);

    if (tenantRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tenant not found' });
    }

    return res.json({
      success: true,
      data: {
        tenant: tenantRes.rows[0],
        stats:  statsRes.rows[0],
      },
    });
  } catch (err) {
    console.error('[superAdmin.getTenantDetails]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─── Tenant delete (সাবধানে!) ────────────────────────────────
const deleteTenant = async (req, res) => {
  const { tenantId } = req.params;
  const { confirm } = req.body;

  if (confirm !== 'DELETE') {
    return res.status(400).json({ success: false, message: 'Confirm করতে { confirm: "DELETE" } পাঠাও' });
  }

  // Default tenant delete করা যাবে না
  if (tenantId === '00000000-0000-0000-0000-000000000001') {
    return res.status(403).json({ success: false, message: 'Default tenant ডিলিট করা যাবে না' });
  }

  try {
    // Delete-এর আগে snapshot নেওয়া — row চলে গেলেও audit log-এ কী ডিলিট হলো সেটা থাকবে
    const before = await query(`SELECT slug, company_name, plan, status FROM tenants WHERE id = $1`, [tenantId]);
    const tenantSnapshot = before.rows[0] || null;

    // CASCADE delete হবে (সব related data চলে যাবে)
    await query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    clearTenantCache();

    // Audit log (Phase 2) — response পাঠানোর আগে synchronously commit,
    // যাতে delete হয়ে গেলেও log commit না হওয়ার race condition না ঘটে
    await logAudit(req, 'tenant.delete', tenantId, tenantSnapshot);

    return res.json({ success: true, message: 'Tenant and all data deleted' });
  } catch (err) {
    console.error('[superAdmin.deleteTenant]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─── Phase 3 TICKET-06: Tenant admin password reset ──────────
// Direct email/SMS পাঠানোর infra এই ফাইলে নেই বলে (existing forgot-password
// flow user নিজে ট্রিগার করে, এখানে super admin অন্য কারো হয়ে করছে),
// একটা নিরাপদ, সাময়িক random password জেনারেট করে দেওয়া হচ্ছে —
// super admin সেটা তারপর client-কে (ফোন/হোয়াটসঅ্যাপে) জানাবে,
// client প্রথম লগইনের পরই normal change-password ফিচার দিয়ে বদলে নেবে।
const crypto = require('crypto');

const resetTenantAdminPassword = async (req, res) => {
  const { tenantId } = req.params;
  const { admin_email } = req.body; // একাধিক admin থাকলে নির্দিষ্ট করে দিতে পারবে, না দিলে প্রথম active admin

  try {
    const tenantCheck = await query(`SELECT id, company_name FROM tenants WHERE id = $1`, [tenantId]);
    if (tenantCheck.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tenant পাওয়া যায়নি' });
    }

    const params = admin_email
      ? [tenantId, admin_email]
      : [tenantId];

    const adminQuery = admin_email
      ? `SELECT id, name_bn, email, phone FROM users WHERE tenant_id = $1 AND email = $2 AND role = 'admin' AND status = 'active' LIMIT 1`
      : `SELECT id, name_bn, email, phone FROM users WHERE tenant_id = $1 AND role = 'admin' AND status = 'active' ORDER BY created_at ASC LIMIT 1`;

    const adminResult = await query(adminQuery, params);
    if (adminResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'এই tenant-এ কোনো active admin ইউজার পাওয়া যায়নি' });
    }
    const admin = adminResult.rows[0];

    // ১২-ক্যারেক্টার cryptographically-random সাময়িক পাসওয়ার্ড
    const tempPassword = crypto.randomBytes(16).toString('base64').replace(/[+/=]/g, '').slice(0, 12);
    const hashedPass   = await bcrypt.hash(tempPassword, 10);

    await query(`UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, [hashedPass, admin.id]);

    // Audit log — পাসওয়ার্ড নিজেই log-এ যাবে না, শুধু কার জন্য reset হলো সেটা
    await logAudit(req, 'tenant.admin_password_reset', tenantId, { admin_user_id: admin.id, admin_email: admin.email });

    return res.json({
      success: true,
      message: 'সাময়িক পাসওয়ার্ড তৈরি হয়েছে — client-কে জানিয়ে দিন, প্রথম লগইনের পরই এটা বদলে ফেলার পরামর্শ দিন',
      data: {
        admin_name:     admin.name_bn,
        admin_email:    admin.email,
        admin_phone:    admin.phone,
        temp_password:  tempPassword, // ⚠️ শুধু এই একবারই response-এ আসবে, DB-তে plaintext সংরক্ষণ হয় না
      },
    });
  } catch (err) {
    console.error('[superAdmin.resetTenantAdminPassword]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─── Phase 3 TICKET-07: Plan-upgrade payment verification hook ──
// আসল payment gateway integration আলাদা প্রজেক্ট — এখানে শুধু একটা
// verification placeholder, যাতে blind ৩০-দিন extension বন্ধ হয় এবং
// অন্তত manual verification ট্র্যাক করা যায়।
const verifyPlanPayment = async (paymentReference) => {
  if (!paymentReference || typeof paymentReference !== 'string' || paymentReference.trim().length < 4) {
    return { verified: false, reason: 'payment_reference missing/invalid — manual verification প্রয়োজন' };
  }
  // TODO: আসল payment gateway (bKash/Nagad/Stripe ইত্যাদি) API দিয়ে যাচাই এখানে বসবে
  return { verified: true, reason: 'placeholder — manual verification assumed OK, real gateway যুক্ত হলে বদলাবে' };
};

// ============================================================
// ✅ Phase 4 (Super Admin Frontend follow-up): Dashboard aggregate stats
// — একটামাত্র query, tenant সংখ্যা যতই বাড়ুক না কেন cost একই থাকে।
// আগে Dashboard.jsx client-side এ limit=100 টেন্যান্ট টেনে aggregate
// করত, যেটা ১০০+ টেন্যান্ট হলে ভুল সংখ্যা দেখাত — এই endpoint সেটা
// প্রতিস্থাপন করে।
// ============================================================
const getDashboardStats = async (req, res) => {
  try {
    const [tenantStats, usageStats] = await Promise.all([
      query(`
        SELECT
          COUNT(*)                                     AS total_tenants,
          COUNT(*) FILTER (WHERE status = 'active')    AS active,
          COUNT(*) FILTER (WHERE status = 'trial')     AS trial,
          COUNT(*) FILTER (WHERE status = 'suspended') AS suspended,
          COUNT(*) FILTER (WHERE status = 'cancelled') AS cancelled
        FROM tenants
      `),
      query(`
        SELECT
          (SELECT COUNT(*) FROM users)              AS total_employees,
          (SELECT COUNT(*) FROM customers)          AS total_customers,
          (SELECT COUNT(*) FROM sales_transactions) AS total_sales,
          (SELECT COALESCE(SUM(net_amount), 0) FROM sales_transactions) AS total_revenue
      `),
    ]);

    return res.json({
      success: true,
      data: { ...tenantStats.rows[0], ...usageStats.rows[0] },
    });
  } catch (err) {
    console.error('[superAdmin.getDashboardStats]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ============================================================
// ✅ NEW (Phase 6 — কোড অডিট): প্ল্যাটফর্ম-ওয়াইড connection analytics।
// getDashboardStats-এর মতোই flat Promise.all প্যাটার্ন।
//
// ⚠️ সততার নোট — "conversion rate": status IN ('connected','disconnected')
// ধরা হয়েছে "কখনো connect হয়েছিল" হিসেবে (disconnect শুধু connected থেকেই
// সম্ভব, connection.controller.js-এর disconnectConnection দেখুন)। 'blocked'
// রো-গুলো ইচ্ছাকৃতভাবে বাদ — ওগুলো pending বা connected যেকোনো state থেকেই
// block হতে পারত (Phase 3), তাই নিশ্চিতভাবে বলা যায় না ওরা কখনো connect
// হয়েছিল কিনা। ফলে conversion rate কিছুটা কম দেখাতে পারে বাস্তবের চেয়ে
// (undercounting), কখনো বেশি না (overcounting এড়ানো ইচ্ছাকৃত পছন্দ)।
//
// ⚠️ "discovery→connection funnel" পুরোপুরি এখনো সম্ভব না — discovery_views
// logging Phase 6-এই শুরু হয়েছে (migration_discovery_views.sql), তাই
// এই এন্ডপয়েন্ট শুধু view-count/tenant-engagement দেখায়, view-থেকে-connect
// conversion না (পুরনো ডেটা নেই বলে)। কয়েক সপ্তাহ ডেটা জমার পর এই ফাংশন
// এক্সটেন্ড করে আসল funnel যোগ করা যাবে (discovery_views.shown_person_ids
// GIN ইনডেক্স ঠিক এই ভবিষ্যৎ ব্যবহারের জন্যই রাখা হয়েছে)।
// ============================================================
const getConnectionAnalytics = async (req, res) => {
  try {
    const [statusBreakdown, channelBreakdown, monthlyTrend, responseTime, tenantLeaderboard, discoveryEngagement] = await Promise.all([
      // ১. স্ট্যাটাস ব্রেকডাউন (প্ল্যাটফর্ম-ওয়াইড)
      query(`
        SELECT status, COUNT(*) AS count
        FROM customer_company_connections
        GROUP BY status
      `),

      // ২. চ্যানেল-ভিত্তিক ব্রেকডাউন + conversion rate
      query(`
        SELECT
          initiated_by,
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE status IN ('connected','disconnected')) AS converted
        FROM customer_company_connections
        GROUP BY initiated_by
        ORDER BY total DESC
      `),

      // ৩. মাসিক ট্রেন্ড (গত ১২ মাস, নতুন connection request তৈরির হার)
      query(`
        SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
               COUNT(*) AS total_requests,
               COUNT(*) FILTER (WHERE status IN ('connected','disconnected')) AS converted
        FROM customer_company_connections
        WHERE created_at > NOW() - INTERVAL '12 months'
        GROUP BY 1
        ORDER BY 1 ASC
      `),

      // ৪. রেসপন্স টাইম (created_at → responded_at, ঘণ্টায়) — accept/reject দুটোই
      query(`
        SELECT
          ROUND(AVG(EXTRACT(EPOCH FROM (responded_at - created_at)) / 3600)::numeric, 1) AS avg_hours,
          ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (responded_at - created_at)))::numeric / 3600, 1) AS median_hours,
          COUNT(*) AS responded_count
        FROM customer_company_connections
        WHERE responded_at IS NOT NULL
      `),

      // ৫. Per-tenant লিডারবোর্ড — সবচেয়ে সক্রিয়/দ্রুত-রেসপন্স কোম্পানি
      query(`
        SELECT
          t.id AS tenant_id, t.company_name, t.company_name_bn,
          COUNT(*) FILTER (WHERE ccc.status = 'connected')  AS connected_count,
          COUNT(*) FILTER (WHERE ccc.status = 'pending')    AS pending_count,
          ROUND(AVG(EXTRACT(EPOCH FROM (ccc.responded_at - ccc.created_at)) / 3600)
                FILTER (WHERE ccc.responded_at IS NOT NULL)::numeric, 1) AS avg_response_hours
        FROM customer_company_connections ccc
        JOIN tenants t ON t.id = ccc.tenant_id
        GROUP BY t.id, t.company_name, t.company_name_bn
        HAVING COUNT(*) > 0
        ORDER BY connected_count DESC
        LIMIT 20
      `),

      // ৬. Discovery engagement (Phase 6-এ শুরু হওয়া logging থেকে)
      query(`
        SELECT
          COUNT(*) AS total_views,
          COUNT(DISTINCT tenant_id) AS tenants_engaged,
          COALESCE(SUM(shown_count), 0) AS total_shop_impressions
        FROM discovery_views
        WHERE created_at > NOW() - INTERVAL '30 days'
      `),
    ]);

    return res.json({
      success: true,
      data: {
        status_breakdown:  statusBreakdown.rows,
        channel_breakdown: channelBreakdown.rows,
        monthly_trend:     monthlyTrend.rows,
        response_time:     responseTime.rows[0] || { avg_hours: null, median_hours: null, responded_count: 0 },
        tenant_leaderboard: tenantLeaderboard.rows,
        discovery_engagement_30d: discoveryEngagement.rows[0] || { total_views: 0, tenants_engaged: 0, total_shop_impressions: 0 },
      },
    });
  } catch (err) {
    console.error('[superAdmin.getConnectionAnalytics]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ============================================================
// ✅ Phase 4: প্ল্যাটফর্ম-ওয়াইড Audit Log viewer
// platform_audit_log-এ platform_staff (Support Panel) আর super-admin
// (staff_email='super-admin-key') দুই ধরনের action-ই একসাথে থাকে —
// এই endpoint দুটোই একসাথে দেখায়, filter দিয়ে আলাদা করা যায়।
// ============================================================
const getAuditLog = async (req, res) => {
  try {
    let page  = parseInt(req.query.page, 10);
    let limit = parseInt(req.query.limit, 10);
    if (!Number.isInteger(page)  || page  < 1) page  = 1;
    if (!Number.isInteger(limit) || limit < 1) limit = 30;
    if (limit > 100) limit = 100;
    const offset = (page - 1) * limit;

    const conditions = [];
    const params = [];
    if (req.query.action) {
      params.push(`%${req.query.action.trim()}%`);
      conditions.push(`action ILIKE $${params.length}`);
    }
    if (req.query.staff_email) {
      params.push(`%${req.query.staff_email.trim()}%`);
      conditions.push(`staff_email ILIKE $${params.length}`);
    }
    if (req.query.target_type) {
      params.push(req.query.target_type.trim());
      conditions.push(`target_type = $${params.length}`);
    }
    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await query(`SELECT COUNT(*) AS total FROM platform_audit_log ${whereClause}`, params);
    const total = parseInt(countResult.rows[0].total, 10);

    params.push(limit);
    params.push(offset);
    const result = await query(`
      SELECT id, staff_id, staff_email, action, target_type, target_id, details, ip_address, created_at
      FROM platform_audit_log
      ${whereClause}
      ORDER BY created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);

    return res.json({
      success: true,
      data: result.rows,
      pagination: { page, limit, total, total_pages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    console.error('[superAdmin.getAuditLog]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ============================================================
// ✅ Phase 4: Platform Staff (Support Panel-এর মানুষ) ম্যানেজমেন্ট।
// ⚠️ এটা tenant-এর নিজস্ব ইউজার/কাস্টমার থেকে সম্পূর্ণ আলাদা বিষয় —
// প্ল্যাটফর্মের নিজস্ব সাপোর্ট স্টাফ অ্যাকাউন্ট, platform_staff টেবিলে
// কোনো self-registration নেই, তাই এদের তৈরি/পরিবর্তনের একমাত্র বৈধ
// জায়গা এটাই (Super Admin)। Tenant-এর ভেতরের user/customer কখনোই এখান
// থেকে touch করা হয় না।
// ============================================================
const VALID_STAFF_SCOPES = ['full', 'support'];

const getAllStaff = async (req, res) => {
  try {
    const result = await query(`
      SELECT id, name, email, scope, status, last_login_at, created_at
      FROM platform_staff
      ORDER BY created_at DESC
    `);
    return res.json({ success: true, data: result.rows });
  } catch (err) {
    console.error('[superAdmin.getAllStaff]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

const createStaff = async (req, res) => {
  try {
    const { name, email, password, scope } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'name, email, password আবশ্যক' });
    }
    if (password.length < 8) {
      return res.status(400).json({ success: false, message: 'পাসওয়ার্ড কমপক্ষে ৮ ক্যারেক্টার হতে হবে' });
    }
    const finalScope = VALID_STAFF_SCOPES.includes(scope) ? scope : 'support';

    const existing = await query(`SELECT id FROM platform_staff WHERE email = $1`, [email]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ success: false, message: 'এই email দিয়ে আগেই একটা স্টাফ অ্যাকাউন্ট আছে' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const result = await query(`
      INSERT INTO platform_staff (name, email, password_hash, scope, status)
      VALUES ($1, $2, $3, $4, 'active')
      RETURNING id, name, email, scope, status, created_at
    `, [name, email, passwordHash, finalScope]);

    await logAudit(req, 'staff.create', result.rows[0].id, { name, email, scope: finalScope });

    return res.status(201).json({ success: true, data: result.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ success: false, message: 'এই email দিয়ে আগেই একটা স্টাফ অ্যাকাউন্ট আছে' });
    }
    console.error('[superAdmin.createStaff]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

const updateStaff = async (req, res) => {
  try {
    const { staffId } = req.params;
    const { name, scope, status } = req.body;

    if (scope && !VALID_STAFF_SCOPES.includes(scope)) {
      return res.status(400).json({ success: false, message: `scope অবশ্যই এইগুলোর একটা হতে হবে: ${VALID_STAFF_SCOPES.join(', ')}` });
    }
    if (status && !['active', 'suspended'].includes(status)) {
      return res.status(400).json({ success: false, message: 'status অবশ্যই active বা suspended হতে হবে' });
    }
    if (!name && !scope && !status) {
      return res.status(400).json({ success: false, message: 'name, scope, বা status — অন্তত একটা দিন' });
    }

    const existing = await query(`SELECT id, name, scope, status FROM platform_staff WHERE id = $1`, [staffId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'স্টাফ পাওয়া যায়নি' });
    }
    const before = existing.rows[0];

    const result = await query(`
      UPDATE platform_staff
      SET name = $1, scope = $2, status = $3, updated_at = NOW()
      WHERE id = $4
      RETURNING id, name, email, scope, status, updated_at
    `, [name || before.name, scope || before.scope, status || before.status, staffId]);

    await logAudit(req, 'staff.update', staffId, { before, after: result.rows[0] });

    return res.json({ success: true, data: result.rows[0] });
  } catch (err) {
    console.error('[superAdmin.updateStaff]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

const resetStaffPassword = async (req, res) => {
  try {
    const { staffId } = req.params;
    const existing = await query(`SELECT id, name, email FROM platform_staff WHERE id = $1`, [staffId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'স্টাফ পাওয়া যায়নি' });
    }
    const staff = existing.rows[0];

    // resetTenantAdminPassword-এ ধরা পড়া bug-fix pattern পুনঃব্যবহার:
    // বেশি বাইট নিয়ে strip-এর পরও ঠিক ১২ ক্যারেক্টার নিশ্চিত করা।
    const tempPassword = crypto.randomBytes(16).toString('base64').replace(/[+/=]/g, '').slice(0, 12);
    const passwordHash = await bcrypt.hash(tempPassword, 10);

    await query(`UPDATE platform_staff SET password_hash = $1, updated_at = NOW() WHERE id = $2`, [passwordHash, staffId]);
    await logAudit(req, 'staff.reset_password', staffId, { staff_email: staff.email }); // প্লেইনটেক্সট পাসওয়ার্ড কখনো লগ হয় না

    return res.json({
      success: true,
      data: { staff_name: staff.name, staff_email: staff.email, temp_password: tempPassword },
    });
  } catch (err) {
    console.error('[superAdmin.resetStaffPassword]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ============================================================
// ✅ Phase 4: Tenant System Settings (view/edit)
// ⚠️ ইচ্ছাকৃতভাবে "company" গ্রুপ (company_name/address/phone/email)
// বাদ দেওয়া হয়েছে — এগুলো tenant-এর নিজস্ব ব্যবসায়িক পরিচয়/যোগাযোগ
// তথ্য, শুধু তাদের নিজের local admin panel থেকেই বদলানো উচিত।
// বাকি অপারেশনাল সেটিংস (attendance/expense/credit/sales/vat/notice/sms)
// support প্রয়োজনে Super Admin থেকে বদলানো যুক্তিসঙ্গত।
// ============================================================
const SETTINGS_EXCLUDED_KEYS = ['company_name', 'company_address', 'company_phone', 'company_email'];
const SETTINGS_MASKED_KEYS   = ['sms_api_key'];

const getTenantSettings = async (req, res) => {
  try {
    const { tenantId } = req.params;
    const tenantCheck = await query(`SELECT id FROM tenants WHERE id = $1`, [tenantId]);
    if (tenantCheck.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tenant পাওয়া যায়নি' });
    }

    const result = await query(
      `SELECT id, key, value, description, updated_at FROM system_settings WHERE tenant_id = $1 ORDER BY key`,
      [tenantId]
    );

    const data = result.rows
      .filter((s) => !SETTINGS_EXCLUDED_KEYS.includes(s.key))
      .map((s) => ({
        ...s,
        value: SETTINGS_MASKED_KEYS.includes(s.key) && s.value ? s.value.slice(0, 4) + '****' : s.value,
      }));

    return res.json({ success: true, data });
  } catch (err) {
    console.error('[superAdmin.getTenantSettings]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

const updateTenantSettings = async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { settings } = req.body;

    if (!settings || !Array.isArray(settings) || settings.length === 0) {
      return res.status(400).json({ success: false, message: 'settings array দিন: [{key, value}]' });
    }

    const blocked = settings.filter((s) => SETTINGS_EXCLUDED_KEYS.includes(s.key));
    if (blocked.length > 0) {
      return res.status(403).json({
        success: false,
        message: `কোম্পানির তথ্য (${blocked.map((b) => b.key).join(', ')}) Super Admin থেকে বদলানো যাবে না — এটা tenant-এর নিজস্ব admin panel থেকে করতে হবে।`,
      });
    }

    const tenantCheck = await query(`SELECT id FROM tenants WHERE id = $1`, [tenantId]);
    if (tenantCheck.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tenant পাওয়া যায়নি' });
    }

    for (const s of settings) {
      if (!s.key || s.value === undefined) continue;
      await query(
        `UPDATE system_settings SET value = $1, updated_at = NOW() WHERE tenant_id = $2 AND key = $3`,
        [String(s.value), tenantId, s.key]
      );
    }

    await logAudit(req, 'tenant.settings_update', tenantId, {
      settings: settings.map((s) => ({ key: s.key, value: SETTINGS_MASKED_KEYS.includes(s.key) ? '***' : s.value })),
    });

    return res.json({ success: true, message: 'সেটিংস আপডেট হয়েছে' });
  } catch (err) {
    console.error('[superAdmin.updateTenantSettings]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ============================================================
// ✅ Tenant AI Settings — BYOK (Bring Your Own Key) + Token Billing
// ৩০ জুলাই ২০২৬। SaaS-এ platform-এর নিজের AI key দিয়ে সব tenant না
// চালিয়ে, প্রতি tenant হয় নিজের key ব্যবহার করবে, নয়তো platform-এর
// shared key ব্যবহার করবে (wallet থেকে token-ভিত্তিক চার্জ কেটে)।
// key_source *শুধু* Super Admin বদলাতে পারবে — tenant নিজের key জমা
// দিতে পারে (ai.controller.js: updateOwnAIKey) কিন্তু সেটা আসলে
// ব্যবহার হবে কিনা তা এখান থেকেই approve করতে হয়।
// ============================================================
const getTenantAISettings = async (req, res) => {
  try {
    const { tenantId } = req.params;
    const tenantCheck = await query(`SELECT id FROM tenants WHERE id = $1`, [tenantId]);
    if (tenantCheck.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tenant পাওয়া যায়নি' });
    }

    const result = await query(`SELECT * FROM tenant_ai_settings WHERE tenant_id = $1`, [tenantId]);
    const row = result.rows[0] || null;

    let maskedKey = null;
    if (row?.api_key_encrypted) {
      try { maskedKey = maskApiKey(decrypt(row.api_key_encrypted)); }
      catch { maskedKey = maskApiKey(row.api_key_encrypted); }
    }

    const usage = await query(
      `SELECT COUNT(*) AS calls, COALESCE(SUM(total_tokens),0) AS tokens, COALESCE(SUM(charge_paisa),0) AS charge_paisa
       FROM ai_usage_logs WHERE tenant_id = $1 AND created_at > NOW() - INTERVAL '30 days'`,
      [tenantId]
    );

    return res.json({
      success: true,
      data: {
        key_source:            row?.key_source || 'platform',
        provider:              row?.provider || null,
        has_own_key:           !!row?.api_key_encrypted,
        masked_key:            maskedKey,
        model_override:        row?.model_override || null,
        pricing_mode:          row?.pricing_mode || null,   // null = global default ব্যবহার হচ্ছে
        flat_rate_paisa_per_1k: row?.flat_rate_paisa_per_1k ?? null,
        markup_percent:        row?.markup_percent ?? null,
        updated_at:            row?.updated_at || null,
        last_30d: {
          calls:       parseInt(usage.rows[0].calls, 10),
          tokens:       parseInt(usage.rows[0].tokens, 10),
          charge_paisa: parseInt(usage.rows[0].charge_paisa, 10),
        },
      },
    });
  } catch (err) {
    console.error('[superAdmin.getTenantAISettings]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// Body (সবগুলোই optional — যা পাঠানো হবে শুধু সেটাই বদলাবে):
// { key_source: 'own'|'platform'|'blocked', pricing_mode: 'flat'|'percent'|null,
//   flat_rate_paisa_per_1k: number|null, markup_percent: number|null }
// pricing_mode/rate-এ null পাঠালে সেই tenant-এর জন্য override মুছে
// global platform_settings ডিফল্টে ফিরে যাবে।
const updateTenantAISettings = async (req, res) => {
  try {
    const { tenantId } = req.params;
    const body = req.body || {};

    const tenantCheck = await query(`SELECT id FROM tenants WHERE id = $1`, [tenantId]);
    if (tenantCheck.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tenant পাওয়া যায়নি' });
    }

    if ('key_source' in body && !['own', 'platform', 'blocked'].includes(body.key_source)) {
      return res.status(400).json({ success: false, message: "key_source শুধু 'own' | 'platform' | 'blocked' হতে পারে।" });
    }
    if ('pricing_mode' in body && body.pricing_mode !== null && !['flat', 'percent'].includes(body.pricing_mode)) {
      return res.status(400).json({ success: false, message: "pricing_mode শুধু 'flat' | 'percent' অথবা null হতে পারে।" });
    }

    // row নিশ্চিত করো (না থাকলে ডিফল্ট দিয়ে বানাও), তারপর যা পাঠানো হয়েছে শুধু তাই আপডেট করো
    await query(
      `INSERT INTO tenant_ai_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`,
      [tenantId]
    );

    const castMap = {
      key_source:             (v) => v,
      pricing_mode:           (v) => v,
      flat_rate_paisa_per_1k: (v) => (v === null || v === undefined ? null : parseInt(v, 10)),
      markup_percent:         (v) => (v === null || v === undefined ? null : parseFloat(v)),
    };

    const sets   = [];
    const params = [tenantId];
    for (const [field, cast] of Object.entries(castMap)) {
      if (field in body) {
        params.push(cast(body[field]));
        sets.push(`${field} = $${params.length}`);
      }
    }

    if (sets.length > 0) {
      sets.push(`updated_at = NOW()`);
      await query(`UPDATE tenant_ai_settings SET ${sets.join(', ')} WHERE tenant_id = $1`, params);
    }

    await logAudit(req, 'tenant.ai_settings_update', tenantId, body);

    return res.json({ success: true, message: 'AI সেটিংস আপডেট হয়েছে।' });
  } catch (err) {
    console.error('[superAdmin.updateTenantAISettings]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ============================================================
// ✅ Phase 1 (26 July 2026): PLATFORM SETTINGS — SMS/Email গেটওয়ে
// এখন প্রতি-tenant নয়, পুরো প্ল্যাটফর্মের জন্য একটাই শেয়ার্ড কনফিগ
// (platform_settings টেবিল, tenant_id নেই)। শুধু Super Admin (owner)
// এখান থেকে বদলাতে পারবে — tenant admin panel থেকে সরিয়ে ফেলা হয়েছে।
// ============================================================
const PLATFORM_SETTINGS_MASKED_KEYS = ['sms_api_key', 'email_pass'];

const getPlatformSettings = async (req, res) => {
  try {
    const result = await query(
      `SELECT id, key, value, description, updated_at FROM platform_settings ORDER BY key`
    );

    const data = result.rows.map((s) => ({
      ...s,
      value: PLATFORM_SETTINGS_MASKED_KEYS.includes(s.key) && s.value
        ? s.value.slice(0, 4) + '****'
        : s.value,
    }));

    return res.json({ success: true, data });
  } catch (err) {
    console.error('[superAdmin.getPlatformSettings]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

const updatePlatformSettings = async (req, res) => {
  try {
    const { settings } = req.body;

    if (!settings || !Array.isArray(settings) || settings.length === 0) {
      return res.status(400).json({ success: false, message: 'settings array দিন: [{key, value}]' });
    }

    for (const s of settings) {
      if (!s.key || s.value === undefined) continue;
      // masked value (****) এলে সেটা আসল secret না — skip করো, পুরনোটাই থাকুক
      if (PLATFORM_SETTINGS_MASKED_KEYS.includes(s.key) && String(s.value).includes('****')) continue;

      await query(
        `INSERT INTO platform_settings (key, value, updated_by, updated_at)
         VALUES ($1, $2, NULL, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [s.key, String(s.value)]
      );
    }

    // SMS/Email config cache বাতিল — পরের send থেকেই নতুন মান কাজে লাগবে
    require('../services/sms.service').clearSmsConfigCache();

    await query(
      `INSERT INTO platform_audit_log (staff_id, staff_email, action, target_type, target_id, details, ip_address)
       VALUES (NULL, 'super-admin-key', 'platform_settings.update', 'platform_settings', NULL, $1, $2)`,
      [
        JSON.stringify(settings.map((s) => ({
          key: s.key,
          value: PLATFORM_SETTINGS_MASKED_KEYS.includes(s.key) ? '***' : s.value,
        }))),
        req.ip || null,
      ]
    );

    return res.json({ success: true, message: 'প্ল্যাটফর্ম সেটিংস আপডেট হয়েছে' });
  } catch (err) {
    console.error('[superAdmin.updatePlatformSettings]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ============================================================
// SMS STATUS / TEST — admin.controller.js থেকে Phase 1-এ সরানো হলো,
// যেহেতু SMS gateway এখন tenant-নির্ভর না, পুরো প্ল্যাটফর্মের জন্য একটাই।
// ============================================================
const getSmsStatus = async (req, res) => {
  try {
    const smsService = require('../services/sms.service');
    const config = await smsService.getSmsConfig();

    const REQUIRED = {
      softbarta:    ['apiKey'],
      ssl_wireless: ['apiKey', 'senderId'],
      twilio:       ['apiKey', 'senderId'],
      textbee:      ['apiKey', 'deviceId'],
      custom:       ['apiKey', 'customUrl'],
    };

    const required  = REQUIRED[config.provider] || ['apiKey'];
    const missing   = required.filter((f) => !config[f]);
    const isHealthy = config.enabled && missing.length === 0;

    const todayStats = await query(`
        SELECT
            COUNT(*)                                   AS total_today,
            COUNT(*) FILTER (WHERE status = 'sent')   AS sent_today,
            COUNT(*) FILTER (WHERE status = 'failed') AS failed_today
        FROM sms_logs WHERE sent_at::date = CURRENT_DATE
    `);

    return res.json({
      success: true,
      data: {
        provider:       config.provider,
        enabled:        config.enabled,
        healthy:        isHealthy,
        has_api_key:    !!config.apiKey,
        has_device_id:  !!config.deviceId,
        has_sender_id:  !!config.senderId,
        has_custom_url: !!config.customUrl,
        missing_fields: missing,
        today:          todayStats.rows[0],
      },
    });
  } catch (err) {
    console.error('[superAdmin.getSmsStatus]', err);
    return res.status(500).json({ success: false, message: 'SMS অবস্থা আনতে সমস্যা হয়েছে।' });
  }
};

// Body: { phone, type?: test|otp|invoice|login, provider? }
const testSmsGateway = async (req, res) => {
  try {
    const smsService = require('../services/sms.service');
    const { phone, type = 'test', provider } = req.body;

    if (!phone) {
      return res.status(400).json({ success: false, message: 'phone নম্বর দিন।' });
    }

    // provider override হলে global platform_settings-এ বসিয়ে cache বাতিল
    if (provider) {
      await query(
        `INSERT INTO platform_settings (key, value, updated_at) VALUES ('sms_provider', $1, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [provider]
      );
      smsService.clearSmsConfigCache();
    }

    const meta = { type: `test_${type}`, sent_by: 'super-admin' };
    let result;

    switch (type) {
      case 'otp':
        result = await smsService.sendOTP(phone, '123456', 'টেস্ট দোকান', meta);
        break;
      case 'invoice':
        result = await smsService.sendInvoice(phone, 'INV-TEST-001', 5000, 'টেস্ট দোকান', meta);
        break;
      case 'login':
        result = await smsService.sendLoginCredentials(phone, 'SR-0001', 'Pass@123', 'পরীক্ষার্থী', meta);
        break;
      default:
        result = await smsService.sendSMS(
          phone,
          `ZovoriX\nটেস্ট SMS সফল!\nSMS গেটওয়ে সঠিকভাবে কাজ করছে।\nসময়: ${new Date().toLocaleTimeString('bn-BD')}`,
          meta
        );
    }

    const config = await smsService.getSmsConfig();

    return res.status(result.success ? 200 : 502).json({
      success:       result.success,
      message:       result.success ? 'SMS পাঠানো সফল।' : 'SMS পাঠানো ব্যর্থ।',
      provider_used: config.provider,
      type_sent:     type,
      disabled:      result.disabled || false,
      dev_mode:      result.dev      || false,
      error:         result.error    || null,
    });
  } catch (err) {
    console.error('[superAdmin.testSmsGateway]', err);
    return res.status(500).json({ success: false, message: 'সার্ভার সমস্যা।' });
  }
};

// ============================================================
// ✅ Phase 4 (26 July 2026): WALLET — Super Admin ম্যানুয়ালি কোনো
// tenant-কে রিচার্জ করতে পারবে, আর ব্যালেন্স/লেনদেনের হিস্টরি দেখতে পারবে।
// ============================================================
const getTenantWallet = async (req, res) => {
  try {
    const { tenantId } = req.params;
    const page  = parseInt(req.query.page, 10)  || 1;
    const limit = parseInt(req.query.limit, 10) || 20;

    const walletService = require('../services/wallet.service');
    const [wallet, history] = await Promise.all([
      walletService.getWallet(tenantId),
      walletService.getHistory(tenantId, { page, limit }),
    ]);

    return res.json({
      success: true,
      data: {
        balance_paisa: Number(wallet.balance_paisa),
        transactions:  history.rows,
        pagination:    history.pagination,
      },
    });
  } catch (err) {
    console.error('[superAdmin.getTenantWallet]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

const rechargeTenantWallet = async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { amount_paisa, description, reference } = req.body;

    const amountPaisa = parseInt(amount_paisa, 10);
    if (!Number.isInteger(amountPaisa) || amountPaisa <= 0) {
      return res.status(400).json({ success: false, message: 'amount_paisa একটা positive সংখ্যা হতে হবে।' });
    }

    const tenantRes = await query(`SELECT id, company_name FROM tenants WHERE id = $1`, [tenantId]);
    if (tenantRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Tenant পাওয়া যায়নি।' });
    }

    const walletService = require('../services/wallet.service');
    const result = await walletService.recharge(tenantId, amountPaisa, {
      type: 'recharge',
      reference: reference || null,
      description: description || 'Super Admin ম্যানুয়াল রিচার্জ',
    });

    await logAudit(req, 'wallet.recharge', tenantId, {
      company_name: tenantRes.rows[0].company_name,
      amount_paisa: amountPaisa,
      new_balance_paisa: result.balance_paisa,
      description: description || null,
    });

    return res.json({ success: true, message: 'রিচার্জ সফল হয়েছে।', data: { balance_paisa: result.balance_paisa } });
  } catch (err) {
    console.error('[superAdmin.rechargeTenantWallet]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─── Plan Booking রিকোয়েস্ট রিভিউ — নতুন কাস্টমার-facing "প্ল্যান বুক
// করুন" পেজ থেকে জমা হওয়া রিকোয়েস্ট এখানে দেখা/approve/reject করা হয়।
// আসল create/update লজিক planBooking.service.js-এ (createTenant/
// updateTenantPlan-এর মতোই, কিন্তু TrxID pending থাকা অবস্থায় কিছু
// activate হয় না — শুধু approve করলেই)।
const planBookingService = require('../services/planBooking.service');

const listPlanBookings = async (req, res) => {
  const { status, page = 1, limit = 20 } = req.query;
  try {
    const result = await planBookingService.listBookings({ status: status || null, page: Number(page), limit: Number(limit) });
    return res.json({ success: true, data: result.rows, pagination: {
      page: result.page, limit: result.limit, total: result.total, total_pages: result.total_pages,
    } });
  } catch (err) {
    console.error('[superAdmin.listPlanBookings]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

const approvePlanBooking = async (req, res) => {
  const { bookingId } = req.params;
  const { admin_note } = req.body;
  try {
    const result = await planBookingService.approveBooking(bookingId, {
      reviewerLabel: 'super-admin-key',
      adminNote: admin_note || null,
      ip: req.ip || null,
    });
    return res.json({
      success: true,
      message: result.isNewTenant
        ? `নতুন Tenant "${result.tenant.company_name}" তৈরি হয়েছে ও activate হয়েছে।`
        : `Tenant "${result.tenant.company_name}" আপগ্রেড হয়েছে।`,
      data: {
        tenant: result.tenant,
        temp_password: result.tempPassword, // null হলে existing tenant upgrade — নতুন পাসওয়ার্ড লাগেনি
        is_new_tenant: result.isNewTenant,
      },
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[superAdmin.approvePlanBooking]', err);
    return res.status(status).json({ success: false, message: err.message || 'সার্ভারে সমস্যা হয়েছে।' });
  }
};

const rejectPlanBooking = async (req, res) => {
  const { bookingId } = req.params;
  const { admin_note } = req.body;
  try {
    const result = await planBookingService.rejectBooking(bookingId, {
      reviewerLabel: 'super-admin-key',
      adminNote: admin_note || null,
      ip: req.ip || null,
    });
    return res.json({ success: true, message: 'রিকোয়েস্ট বাতিল করা হয়েছে।', data: result });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[superAdmin.rejectPlanBooking]', err);
    return res.status(status).json({ success: false, message: err.message || 'সার্ভারে সমস্যা হয়েছে।' });
  }
};

module.exports = {
  getAllTenants,
  createTenant,
  updateTenantStatus,
  updateTenantPlan,
  getTenantDetails,
  deleteTenant,
  resetTenantAdminPassword,
  verifyPlanPayment,
  getDashboardStats,
  getConnectionAnalytics, // ✅ NEW (Phase 6)
  getAuditLog,
  getAllStaff,
  createStaff,
  updateStaff,
  resetStaffPassword,
  getTenantSettings,
  updateTenantSettings,
  getTenantAISettings,
  updateTenantAISettings,
  getPlatformSettings,
  updatePlatformSettings,
  getSmsStatus,
  testSmsGateway,
  getTenantWallet,
  rechargeTenantWallet,
  listPlanBookings,
  approvePlanBooking,
  rejectPlanBooking,
};
