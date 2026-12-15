// ============================================================
// brand.service.js — ব্র্যান্ড নাম এক বানানে আনা (case/স্পেস-নিরপেক্ষ) ও খুঁজে-না-পেলে-বানানো
//
// "Cico Tech", "cico tech", " CiCo  Tech " → একই ব্র্যান্ড। অনন্যতা DB-র
// uq_brands_tenant_name ইনডেক্স দিয়েও নিশ্চিত (সার্ভার-সাইড, ফর্ম এড়ানো যায় না)।
// ⚠️ brandKey() আর ইনডেক্সের এক্সপ্রেশন হুবহু এক নিয়ম মানে।
// ============================================================
const MAX_NAME = 120;

const cleanBrandName = (raw) => String(raw ?? '').replace(/\s+/g, ' ').trim();
const brandKey = (raw) => cleanBrandName(raw).toLowerCase();

class BrandNameError extends Error {
    constructor(msg) { super(msg); this.name = 'BrandNameError'; this.code = 'BRAND_NAME_INVALID'; }
}

const KEY_SQL = `lower(regexp_replace(btrim(name), '\\s+', ' ', 'g'))`;

// runQuery(sql, params) → { rows }। raw ফাঁকা হলে null। নামের দৈর্ঘ্য বেশি হলে BrandNameError।
async function resolveBrand(runQuery, tenantId, raw) {
    const clean = cleanBrandName(raw);
    if (!clean) return null;
    if (clean.length > MAX_NAME) throw new BrandNameError(`ব্র্যান্ডের নাম সর্বোচ্চ ${MAX_NAME} অক্ষর।`);
    const key = clean.toLowerCase();

    const find = () => runQuery(
        `SELECT id, name, supplier_id FROM brands WHERE tenant_id = $1 AND ${KEY_SQL} = $2 LIMIT 1`,
        [tenantId, key]
    );
    let res = await find();
    if (res.rows[0]) return res.rows[0];

    const ins = await runQuery(
        `INSERT INTO brands (tenant_id, name) VALUES ($1, $2)
         ON CONFLICT (tenant_id, (lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')))) DO NOTHING
         RETURNING id, name, supplier_id`,
        [tenantId, clean]
    );
    if (ins.rows[0]) return ins.rows[0];
    res = await find();                                  // একসাথে দুজন বানালে (race) — যে জিতেছে সেটা নিই
    return res.rows[0] || { id: null, name: clean, supplier_id: null };   // শেষ ভরসা: অন্তত পরিষ্কার নামটা
}

module.exports = { resolveBrand, cleanBrandName, brandKey, BrandNameError, MAX_NAME, KEY_SQL };
