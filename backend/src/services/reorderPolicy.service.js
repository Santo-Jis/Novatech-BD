// ============================================================
// পুনঃঅর্ডার নীতি (Reorder Policy) — প্রতিটি Admin নিজের মতো করে "N দিনের স্টক" ঠিক করেন
//
// দুটি মোড (tenant-ভিত্তিক, system_settings-এ):
//   manual (ডিফল্ট) : সীমা = পণ্যে হাতে লেখা reorder_point            (আগের আচরণ, কোনো বদল নেই)
//   auto            : সীমা = ⌈দৈনিক গড় বিক্রি × N দিন⌉
//                     বিক্রি-ইতিহাস নেই এমন পণ্যে হাতে লেখা reorder_point-ই চলে (fallback)
//
// সেটিংস keys:
//   reorder_mode        'manual' | 'auto'
//   reorder_cover_days  N (১–৩৬৫); সেট না থাকলে = সাপ্লাইয়ার ডেলিভারি + নিরাপত্তা দিন (purchase_*), তাও না থাকলে ১৪
//
// দৈনিক গড় = গত VELOCITY_WINDOW দিনের বিক্রি ÷ (ডেটার বয়স, সর্বোচ্চ VELOCITY_WINDOW দিন)
// এই ফাইলই একমাত্র "সত্যের উৎস" — ড্যাশবোর্ড কার্ড, বিস্তারিত পপআপ ও কেনার পরামর্শ সবাই এখান থেকে নেয়।
// ============================================================

const { query } = require('../config/db');

const VELOCITY_WINDOW = 60;
const MODES = ['manual', 'auto'];
const MIN_DAYS = 1, MAX_DAYS = 365, FALLBACK_DAYS = 14;

const num = (v) => parseFloat(v || 0) || 0;
const todayBD = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

// ── PURE ──

/** ডেটার বয়স (দিন) থেকে গতি-জানালা: কমপক্ষে ১, সর্বোচ্চ VELOCITY_WINDOW */
const velocityDaysFor = (dataStart, today) => {
    if (!dataStart) return VELOCITY_WINDOW;
    return Math.min(Math.max(daysBetween(dataStart, today) + 1, 1), VELOCITY_WINDOW);
};

const sanitizeDays = (v, fallback = FALLBACK_DAYS) => {
    const n = parseInt(v, 10);
    return Number.isInteger(n) && n >= MIN_DAYS && n <= MAX_DAYS ? n : fallback;
};

/** একটি পণ্যের কার্যকর পুনঃঅর্ডার সীমা */
const effectiveReorderPoint = ({ manual, sold, policy }) => {
    const m = Math.max(Math.floor(num(manual)), 0);
    if (!policy || policy.mode !== 'auto') return m;
    const velocity = policy.velocity_days > 0 ? num(sold) / policy.velocity_days : 0;
    return velocity > 0 ? Math.ceil(velocity * policy.cover_days) : m;
};

/**
 * SQL ফ্র্যাগমেন্ট (প্যারামিটার ছাড়া — মোড whitelist-করা, দিন পূর্ণসংখ্যায় যাচাই-করা, তাই ইনজেকশন-নিরাপদ)।
 * manualCol: 'p.reorder_point', soldExpr: 'COALESCE(s.q60,0)' — পণ্যের গত VELOCITY_WINDOW দিনের বিক্রি
 * ⚠️ সূচক: soldExpr-এর জানালা অবশ্যই VELOCITY_WINDOW (৬০) দিন হতে হবে।
 */
const reorderPointSql = (policy, manualCol, soldExpr) => {
    const manual = `COALESCE(${manualCol},0)`;
    if (!policy || policy.mode !== 'auto') return manual;
    const days = sanitizeDays(policy.cover_days), vd = Math.max(parseInt(policy.velocity_days, 10) || VELOCITY_WINDOW, 1);
    return `(CASE WHEN ${soldExpr} > 0 THEN CEIL(${soldExpr}::numeric / ${vd} * ${days}) ELSE ${manual} END)`;
};

// ── DB ──

const getReorderPolicy = async (tenant) => {
    const [st, ds] = await Promise.all([
        query(`SELECT key, value FROM system_settings
                WHERE tenant_id = $1 AND key IN ('reorder_mode','reorder_cover_days','purchase_lead_days','purchase_buffer_days')`, [tenant]),
        query(`SELECT to_char(MIN(date),'YYYY-MM-DD') AS d FROM sales_transactions WHERE tenant_id = $1`, [tenant]),
    ]);
    const m = {}; st.rows.forEach(r => { m[r.key] = r.value; });
    const lead = parseInt(m.purchase_lead_days, 10), buf = parseInt(m.purchase_buffer_days, 10);
    const derived = Number.isInteger(lead) && lead > 0 ? lead + (Number.isInteger(buf) && buf > 0 ? buf : 0) : FALLBACK_DAYS;
    const explicit = parseInt(m.reorder_cover_days, 10);
    return {
        mode: MODES.includes(m.reorder_mode) ? m.reorder_mode : 'manual',
        cover_days: sanitizeDays(explicit, sanitizeDays(derived)),
        cover_days_is_default: !(Number.isInteger(explicit) && explicit >= MIN_DAYS && explicit <= MAX_DAYS),
        velocity_days: velocityDaysFor(ds.rows[0] && ds.rows[0].d, todayBD()),
    };
};

/** শুধু অ্যাডমিন: { mode, cover_days } সেভ */
const saveReorderPolicy = async (req) => {
    const mode = req.body && req.body.mode;
    const days = parseInt(req.body && req.body.cover_days, 10);
    if (!MODES.includes(mode) || !Number.isInteger(days) || days < MIN_DAYS || days > MAX_DAYS) {
        const e = new Error('invalid'); e.status = 400; throw e;
    }
    for (const [k, v] of [['reorder_mode', mode], ['reorder_cover_days', days]]) {
        await query(`INSERT INTO system_settings (key, value, updated_by, updated_at, tenant_id) VALUES ($1, $2, $3, NOW(), $4)
                     ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
            [k, String(v), req.user && req.user.id, req.tenantId]);
    }
    await query(`INSERT INTO audit_logs (user_id, action, table_name, new_value, tenant_id) VALUES ($1, 'UPDATE_SETTINGS', 'system_settings', $2, $3)`,
        [req.user && req.user.id, JSON.stringify([{ key: 'reorder_mode', value: mode }, { key: 'reorder_cover_days', value: days }]), req.tenantId]);
    return getReorderPolicy(req.tenantId);
};

module.exports = { VELOCITY_WINDOW, MIN_DAYS, MAX_DAYS, FALLBACK_DAYS, velocityDaysFor, sanitizeDays, effectiveReorderPoint, reorderPointSql, getReorderPolicy, saveReorderPolicy };
