// ============================================================
// REFERENCE CONTROLLER — বিভাগ/জেলা/বিজনেস ফিল্ড (স্ট্যাটিক লুকআপ ডেটা)
// Base: /api/reference   (auth লাগে না — non-sensitive dropdown ডেটা)
// ============================================================

const { query } = require('../config/db');
const logger    = require('../config/logger');
const { withCache } = require('../config/cache');

// ✅ P1-6: বিভাগ/জেলা/বিজনেস ফিল্ড প্রায় কখনো বদলায় না, auth লাগে না, সব tenant-এ এক।
// Redis-এ ২৪ ঘণ্টা + ব্রাউজার/CDN-এ ১ ঘণ্টা — প্রতিটি dropdown খোলায় আর DB hit হবে না।
const REF_TTL_SEC = 24 * 60 * 60;
const setPublicCache = (res) => res.set('Cache-Control', 'public, max-age=3600');

const getDivisions = async (req, res) => {
    try {
        const { data } = await withCache('ref:divisions', REF_TTL_SEC, async () =>
            (await query(`SELECT id, name_bn, name_en FROM bd_divisions ORDER BY id`)).rows);
        setPublicCache(res);
        res.json({ success: true, data });
    } catch (err) {
        logger.error('❌ getDivisions error:', err.message);
        res.status(500).json({ success: false, message: 'বিভাগ লিস্ট আনতে সমস্যা হয়েছে।' });
    }
};

const getDistricts = async (req, res) => {
    try {
        const { division_id } = req.query;
        const params = [];
        let where = '';
        if (division_id) {
            params.push(division_id);
            where = 'WHERE division_id = $1';
        }
        const load = async () => (await query(
            `SELECT id, division_id, name_bn, name_en FROM bd_districts ${where} ORDER BY id`,
            params
        )).rows;
        // ⚠️ endpoint public — অনিয়ন্ত্রিত query মান দিয়ে cache key বানানো যাবে না (Redis ভরে দেওয়া যেত)।
        // শুধু খালি বা ১–৩ অঙ্কের division_id হলে cache; অন্য কিছু হলে সরাসরি DB (ফল আগের মতোই)।
        const cacheable = division_id === undefined || /^\d{1,3}$/.test(String(division_id));
        const data = cacheable
            ? (await withCache(`ref:districts:${division_id || 'all'}`, REF_TTL_SEC, load)).data
            : await load();
        setPublicCache(res);
        res.json({ success: true, data });
    } catch (err) {
        logger.error('❌ getDistricts error:', err.message);
        res.status(500).json({ success: false, message: 'জেলা লিস্ট আনতে সমস্যা হয়েছে।' });
    }
};

const getBusinessFields = async (req, res) => {
    try {
        const { data } = await withCache('ref:business_fields', REF_TTL_SEC, async () =>
            (await query(`SELECT id, name_bn, name_en, sort_order FROM business_fields ORDER BY sort_order`)).rows);
        setPublicCache(res);
        res.json({ success: true, data });
    } catch (err) {
        logger.error('❌ getBusinessFields error:', err.message);
        res.status(500).json({ success: false, message: 'বিজনেস ফিল্ড লিস্ট আনতে সমস্যা হয়েছে।' });
    }
};

module.exports = { getDivisions, getDistricts, getBusinessFields };
