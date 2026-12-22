/**
 * onboarding.controller.js — নতুন ফাইল
 * Copy করো: backend/src/controllers/onboarding.controller.js
 *
 * Public route — নতুন কোম্পানি (tenant) register করার জন্য
 * Route: POST /api/register (tenant middleware ছাড়া — দরকার নেই,
 * কারণ এটা নতুন tenant *তৈরি* করছে, কোনো existing tenant-এর data
 * access করছে না)
 *
 * ✅ Adapted: users টেবিলের actual column অনুযায়ী
 *   (name → name_bn/name_en, is_active → status='active', + join_date)
 * ✅ subdomain-based loginUrl বাদ দেওয়া হলো — এই app subdomain
 *   routing ব্যবহার করছে না। নতুন admin existing app/login screen-এ
 *   গিয়ে phone + password দিয়ে লগইন করবে।
 * ⚠️ users.phone/email এখন আর globally unique না (tenant-scoped composite
 *   unique — migration: tenant_scoped_phone_email_uniqueness)। Login-এ তাই
 *   এখন Company ID (slug) লাগবে tenant resolve করার জন্য — দেখো
 *   routes/auth.routes.js ও middlewares/tenantResolver.js। ফ্রি ট্রায়াল
 *   "এক ব্যক্তি একবার" নিয়মটা এখন trial_signups টেবিল দিয়ে ট্র্যাক হয়
 *   (users টেবিলের uniqueness দিয়ে না)।
 */

const bcrypt   = require('bcryptjs');
const { seedTenantSettings } = require('../services/tenantSettingsSeed');
const { query, withTransaction } = require('../config/db');
const signupOtp = require('../services/signupOtp.service');

// Slug valid কিনা চেক করো (company identifier, future branding/reporting-এ কাজে লাগবে)
const isValidSlug = (slug) => /^[a-z0-9-]{3,30}$/.test(slug);

// ─── Per-seat rate (৳/মাস) — NovaTechBD_Pricing_Policy.docx সংস্করণ ১.০ ───
// ⚠️ Draft/internal নীতিমালা — বাজার-যাচাই সাপেক্ষে বদলাতে পারে (docx §১০)।
//    বদলালে frontend/src/constants/pricing.js-ও একসাথে আপডেট করতে হবে,
//    কারণ দুই জায়গায় আলাদাভাবে রাখা আছে (ভবিষ্যতে একটা shared config/API
//    এন্ডপয়েন্ট দিয়ে একীভূত করা উচিত)।
const SEAT_RATES = {
  admin:        1699,
  manager:      1299,
  worker:       899,   // SR
  shop_keeper:  799,   // এখনো live না (roleCheck.js-এ নেই) — সিট বুক করা যায়, ব্যবহার এখনো না
  stock_keeper: 499,   // এখনো live না
};

// ============================================================
// ✅ ফ্রি ট্রায়াল প্যাকেজ (৩ মাস) — ফিক্সড সীমা, role অনুযায়ী আলাদা।
// আগে সব role-এ ফ্ল্যাট ৫০ পর্যন্ত (কার্যত সীমাহীন) সিট নেওয়া যেত।
// এখন নির্দিষ্ট, generous প্যাকেজ: সর্বোচ্চ ৪ SR + ১ Manager + ১ Admin +
// ২ Shop Keeper + ২ Stock Keeper + সর্বোচ্চ ২,০০০ কাস্টমার। ফুল ফিচার —
// কোনো ফিচার লক করা নেই, শুধু সংখ্যা সীমিত। এর বেশি লাগলে sales-এর
// সাথে কথা বলে paid প্ল্যানে upgrade করতে হবে।
//
// shop_keeper/stock_keeper সিট এখানে আর জোর করে ০ করা হচ্ছে না — client
// এই দুই role-এ সিট বুক/reserve করতে পারবে (২ পর্যন্ত), যদিও role দুটো
// এখনো ফিচার-হিসেবে লাইভ না (roleCheck.js-এ নেই, users.role ENUM-এও
// ভ্যালু নেই)। বাস্তবে এই role দিয়ে employee তৈরি এখনো আটকানো থাকছে
// employee.controller.js-এর assertSeatAvailable-এ (ROLE_NOT_LIVE guard) —
// সিট শুধু রিজার্ভ থাকবে, ফিচার আসলে চালু হলে ব্যবহারযোগ্য হবে।
//
// ⚠️ frontend/src/constants/pricing.js-এর TRIAL_SEAT_LIMITS-এর সাথে
//    মিলিয়ে রাখতে হবে (duplicate — এখানেই আসল enforcement হয়, frontend
//    শুধু UI-তে বাটন disable করে)।
// ============================================================
const TRIAL_SEAT_LIMITS = {
  manager:      1,
  worker:       4,   // SR
  shop_keeper:  0, // চালু হলে ২
  stock_keeper: 0, // চালু হলে ২
};

// ট্রায়াল তৈরি হওয়া মোট admin/employee সিটের যোগফল (tenants.max_employees-এ যাবে)
const MAX_TRIAL_EMPLOYEES = 1 /* admin */ + Object.values(TRIAL_SEAT_LIMITS).reduce((a, b) => a + b, 0);

// ট্রায়ালে সর্বোচ্চ কতজন কাস্টমার যোগ করা যাবে (tenants.max_customers-এ যাবে;
// আসল enforcement হয় services/tenantLimits.service.js-এর assertCustomerLimitAvailable-এ)
const MAX_TRIAL_CUSTOMERS = 2000;

// ট্রায়ালের "এক নম্বরে একবার" যাচাইয়ের জন্য ফোন নম্বরের একটাই রূপ:
// 01712…, +88017 12-…, 008801712… সবই 01712… হয়।
// users.phone বদলানো হয় না (লগইনে ইউজার যেভাবে লিখেছিল সেভাবেই মেলে)।
const normalizeTrialPhone = (phone) => {
  let d = String(phone ?? '').replace(/\D/g, '').replace(/^00/, '');
  if (/^8801\d{9}$/.test(d)) d = d.slice(2);
  else if (/^1\d{9}$/.test(d)) d = `0${d}`;
  return d;
};

// trial_signups.phone-এর পুরনো row-গুলোর ওপরও একই নিয়ম (SQL সংস্করণ)
const TRIAL_PHONE_SQL = `
  regexp_replace(
    regexp_replace(
      regexp_replace(regexp_replace(phone, '[^0-9]', '', 'g'), '^00', ''),
      '^880(1[0-9]{9})$', '0\\1'),
    '^(1[0-9]{9})$', '0\\1')`;

// ইনকামিং seats object normalize + validate করো
// ইনপুট: { manager: 1, worker: 4, shop_keeper: 2, stock_keeper: 2 } (admin বাদে, কারণ admin সবসময় ১ — যে সাইনআপ করছে সে নিজেই)
// আউটপুট: প্রতিটা role-এর জন্য একটা safe non-negative integer, নিজের role-এর TRIAL_SEAT_LIMITS cap সহ
const normalizeSeats = (seatsInput = {}) => {
  const normalized = {};
  for (const role of Object.keys(SEAT_RATES)) {
    if (role === 'admin') continue; // admin আলাদাভাবে হ্যান্ডেল হয়, নিচে দেখো
    const raw = Number(seatsInput?.[role]);
    const safe = Number.isFinite(raw) ? Math.trunc(raw) : 0;
    const cap  = TRIAL_SEAT_LIMITS[role] ?? 0; // অচেনা role থাকলে নিরাপদে ০
    normalized[role] = Math.min(Math.max(safe, 0), cap);
  }
  return normalized;
};

// ─── নতুন Company Register ──────────────────────────────────
const registerCompany = async (req, res) => {
  const {
    company_name,
    company_name_bn,
    slug,            // company identifier, e.g. "acmebd"
    admin_name,
    admin_phone,
    admin_email,
    password,
    seats,           // { manager, worker, shop_keeper, stock_keeper } — ঐচ্ছিক, না দিলে সব ০ ধরা হয় (শুধু admin seat = ১)
    // ─── কোম্পানি প্রোফাইল (সাইনআপ ফর্মের ধাপ ২) — সবগুলো ঐচ্ছিক, missing হলে NULL ───
    industry,
    company_size,
    country,
    division,        // বাংলাদেশের বিভাগ (Dhaka, Chattogram, ...)
    city,            // নির্বাচিত জেলা (district) — কলামের নাম city রাখা হয়েছে backward-compat-এর জন্য
    timezone,
    website,
    // ─── রেফারেল (সাইনআপ ফর্মের ধাপ ৩) — ঐচ্ছিক ───
    referral_source,
    // ─── বিলিং তথ্য (ঐচ্ছিক) — ট্রায়ালে বিল হয় না, কিন্তু এখনই নিয়ে
    // রাখলে পরে paid প্ল্যানে upgrade করার সময় (/book-plan) আবার নতুন
    // করে চাইতে হয় না, আগে থেকেই ভরা থাকবে ───
    company_address,
    company_phone,
    company_email,
    billing_name,
    billing_email,
  } = req.body;

  const normalizedSeats = normalizeSeats(seats);

  // Validation
  if (!company_name || !slug || !admin_phone || !password) {
    return res.status(400).json({
      success: false,
      message: 'company_name, slug, admin_phone, password আবশ্যক',
    });
  }

  if (!isValidSlug(slug)) {
    return res.status(400).json({
      success: false,
      message: 'Slug শুধু 3-30 character (lowercase letters, numbers, hyphen) হতে পারবে',
    });
  }

  if (String(password).length < 6) {
    return res.status(400).json({
      success: false,
      message: 'Password কমপক্ষে 6 character হতে হবে',
    });
  }

  const trialPhone = normalizeTrialPhone(admin_phone);
  if (trialPhone.length < 6) {
    return res.status(400).json({ success: false, message: 'সঠিক ফোন নম্বর দিন' });
  }

  try {
    // Slug আগে নেওয়া হয়েছে কিনা চেক
    const existingSlug = await query(`SELECT id FROM tenants WHERE slug = $1`, [slug]);
    if (existingSlug.rows.length > 0) {
      return res.status(409).json({ success: false, message: 'এই Company ID (slug) আগেই ব্যবহার হয়েছে' });
    }

    // ✅ trial_signups চেক — এক ব্যক্তি (phone/email দিয়ে চেনা যায়) জীবনে
    // একবারই ফ্রি ট্রায়াল নিতে পারবে, তিনি ইতিমধ্যে অন্য কোনো কোম্পানিতে
    // owner/employee থাকুন বা না থাকুন তাতে কিছু যায় আসে না (users টেবিল
    // এখন tenant-scoped unique — সেই check এখানে ইচ্ছাকৃতভাবে করা হচ্ছে না)।
    const existingTrialPhone = await query(
      `SELECT id FROM trial_signups WHERE ${TRIAL_PHONE_SQL} = $1`, [trialPhone]);
    if (existingTrialPhone.rows.length > 0) {
      return res.status(409).json({ success: false, message: 'এই Phone Number দিয়ে ইতিমধ্যে একটি ফ্রি ট্রায়াল ব্যবহার করা হয়েছে' });
    }

    if (admin_email) {
      const existingTrialEmail = await query(`SELECT id FROM trial_signups WHERE LOWER(email) = LOWER($1)`, [admin_email]);
      if (existingTrialEmail.rows.length > 0) {
        return res.status(409).json({ success: false, message: 'এই Email দিয়ে ইতিমধ্যে একটি ফ্রি ট্রায়াল ব্যবহার করা হয়েছে' });
      }
    }

    // WhatsApp OTP — সব যাচাই পাস করার পরে, তৈরি করার ঠিক আগে
    if (signupOtp.isRequired()) {
      const check = await signupOtp.verifySignupOtp(trialPhone, req.body.otp);
      if (!check.ok) return res.status(check.status).json({ success: false, message: check.message });
    }

    // ⚠️ নিচের ৩টা INSERT একটা transaction-এ wrap করা — কোনো একটা fail করলে
    //    সব rollback হবে, তাই কখনো "orphaned" tenant (admin user ছাড়া)
    //    তৈরি হবে না, আর সেই slug আটকে থাকবে না।
    const tenant = await withTransaction(async (client) => {
      // ১. Tenant তৈরি (৩ মাসের trial)
      const tenantResult = await client.query(
        `INSERT INTO tenants
           (slug, company_name, company_name_bn, status, plan,
            trial_ends_at, max_employees, max_customers,
            industry, company_size, country, division, city, timezone, website, referral_source,
            company_address, company_phone, company_email, billing_name, billing_email)
         VALUES ($1, $2, $3, 'trial', 'basic',
                 NOW() + INTERVAL '3 months', $4, $5,
                 $6, $7, $8, $9, $10, $11, $12, $13,
                 $14, $15, $16, $17, $18)
         RETURNING *`,
        [
          slug, company_name, company_name_bn || null,
          MAX_TRIAL_EMPLOYEES, MAX_TRIAL_CUSTOMERS,
          industry || null, company_size || null, country || null, division || null,
          city || null, timezone || null, website || null, referral_source || null,
          company_address || null, company_phone || null, company_email || null,
          billing_name || null, billing_email || null,
        ]
      );
      const newTenant = tenantResult.rows[0];

      // ২. Admin user তৈরি — users টেবিলের actual column অনুযায়ী
      // emergency_contact explicit NULL — column-এর DB-level check
      // constraint (chk_emergency_contact_not_object) default ভ্যালুতে
      // fail করে, তাই বাকি user-creation flow-গুলোর মতোই explicit NULL।
      const hashedPass = await bcrypt.hash(password, 10);
      await client.query(
        `INSERT INTO users
           (tenant_id, role, name_bn, name_en, email, phone, password_hash, status, join_date, emergency_contact)
         VALUES ($1, 'admin', $2, $3, $4, $5, $6, 'active', CURRENT_DATE, $7)`,
        [
          newTenant.id,
          admin_name || company_name,   // name_bn — null হতে পারবে না
          admin_name || null,           // name_en
          admin_email || null,
          admin_phone,
          hashedPass,
          null,                        // emergency_contact
        ]
      );

      // ২.৫ trial_signups-এ রেকর্ড করা — এই phone/email দিয়ে ভবিষ্যতে
      // আর কোনো নতুন কোম্পানি ফ্রি ট্রায়াল নিতে পারবে না।
      await client.query(
        `INSERT INTO trial_signups (phone, email, tenant_id)
         VALUES ($1, $2, $3)`,
        [trialPhone, admin_email || null, newTenant.id]
      );

      // ৩. Seat allocation সেভ করো — trial সাইনআপে গ্রাহক নিজে যে role-মিক্স
      //    বেছে নিয়েছে সেটা রেকর্ড থাকলো (policy doc §৮: "সিট নির্বাচন")।
      //    rate_locked = সাইনআপের দিনের rate, পরে policy বদলালেও এই
      //    tenant-এর জন্য এই rate-ই থাকবে।
      const seatRows = [['admin', 1], ...Object.entries(normalizedSeats)];
      for (const [role, count] of seatRows) {
        await client.query(
          `INSERT INTO tenant_seats (tenant_id, role, seat_count, rate_locked)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, role) DO UPDATE SET seat_count = EXCLUDED.seat_count`,
          [newTenant.id, role, count, SEAT_RATES[role]]
        );
        // নতুন: seat history লগ — jobs/tenantInvoice.job.js-এর arrears/prorated
        // বিলিং-এর জন্য (migration_tenant_seat_history.sql)। একই ট্রানজেকশনে
        // (client.query), atomic থাকার জন্য।
        await client.query(
          `INSERT INTO tenant_seat_history (tenant_id, role, seat_count, rate_locked, changed_reason)
           VALUES ($1, $2, $3, $4, 'onboarding')`,
          [newTenant.id, role, count, SEAT_RATES[role]]
        );
      }

      // ৪. Default system_settings copy (default tenant থেকে)
      await seedTenantSettings((sql, p) => client.query(sql, p), newTenant.id);

      // ৫. ওয়ালেট তৈরি (Phase 2, 26 July 2026) — ০ ব্যালেন্সে শুরু,
      // পরে Super Admin ম্যানুয়ালি রিচার্জ করে দেবে।
      await client.query(
        `INSERT INTO tenant_wallets (tenant_id, balance_paisa) VALUES ($1, 0)
         ON CONFLICT (tenant_id) DO NOTHING`,
        [newTenant.id]
      );

      return newTenant;
    });

    // কোম্পানি তৈরি হয়ে গেছে — কোড মুছতে না পারলেও সাইনআপ সফল
    await signupOtp.clearSignupOtp(trialPhone).catch(() => {});

    return res.status(201).json({
      success: true,
      message: `৩ মাসের free trial শুরু হয়েছে! এখন App-এর login screen থেকে Company ID (${tenant.slug}), phone ও password দিয়ে লগইন করো।`,
      data: {
        tenantId:  tenant.id,
        slug:      tenant.slug,
        trialEnds: tenant.trial_ends_at,
        seats:     { admin: 1, ...normalizedSeats },
      },
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ success: false, message: 'এই তথ্য আগেই ব্যবহার হয়েছে (slug/phone/email)' });
    }
    console.error('[onboarding.registerCompany]', err);
    return res.status(500).json({ success: false, message: 'Server error — পরে আবার চেষ্টা করো।' });
  }
};

// ─── সাইনআপের WhatsApp কোড পাঠাও ───────────────────────────
const sendRegisterOtp = async (req, res) => {
  try {
    const phone = normalizeTrialPhone(req.body?.admin_phone);
    if (!signupOtp.isBdMobile(phone)) {
      return res.status(400).json({ success: false, message: 'সঠিক বাংলাদেশি WhatsApp নম্বর দিন (01XXXXXXXXX)' });
    }
    const used = await query(`SELECT id FROM trial_signups WHERE ${TRIAL_PHONE_SQL} = $1`, [phone]);
    if (used.rows.length > 0) {
      return res.status(409).json({ success: false, message: 'এই নম্বর দিয়ে ইতিমধ্যে ফ্রি ট্রায়াল ব্যবহার করা হয়েছে' });
    }
    const sent = await signupOtp.sendSignupOtp(phone);
    if (!sent.ok) return res.status(sent.status).json({ success: false, message: sent.message });
    return res.json({ success: true, message: 'WhatsApp-এ কোড পাঠানো হয়েছে।' });
  } catch (err) {
    console.error('[onboarding.sendRegisterOtp]', err);
    return res.status(500).json({ success: false, message: 'Server error — পরে আবার চেষ্টা করো।' });
  }
};

// ─── Slug available কিনা check ──────────────────────────────
const checkSlugAvailability = async (req, res) => {
  const { slug } = req.params;

  if (!isValidSlug(slug)) {
    return res.json({ available: false, reason: 'Invalid format' });
  }

  const result = await query(`SELECT id FROM tenants WHERE slug = $1`, [slug]);
  return res.json({ available: result.rows.length === 0 });
};

module.exports = { sendRegisterOtp, registerCompany, checkSlugAvailability, SEAT_RATES, TRIAL_SEAT_LIMITS, MAX_TRIAL_CUSTOMERS, normalizeTrialPhone };
