const { query } = require('../config/db');
const logger    = require('../config/logger');
const { cacheGet, cacheSet } = require('../config/cache');

// ✅ PERF: এই middleware প্রতিটি GPS পিং (SR-প্রতি প্রতি ৩০ সেকেন্ড) এবং অর্ডার/বিক্রয় রুটে চলে — প্রতিবার
// `attendance` টেবিলে একটা কুয়েরি। চেক-ইন হয়ে গেলে সেটা সেদিন আর "না-হওয়া" হয় না, তাই *ইতিবাচক*
// ফল ৫ মিনিট ক্যাশ। নেতিবাচক ফল কখনো ক্যাশ হয় না — SR চেক-ইন করার মুহূর্ত থেকেই কাজ করতে পারে।
// (একমাত্র সূক্ষ্মতা: কেউ অ্যাডমিন-পক্ষ থেকে আজকের চেক-ইন মুছলে সর্বোচ্চ ৫ মিনিট পরে কার্যকর হবে।)
// ক্যাশ ব্যর্থ হলে (Redis ডাউন) cacheGet/cacheSet নিজেই null/no-op — সরাসরি DB-তে ফলব্যাক।
const CHECKIN_CACHE_TTL_SEC = 5 * 60;

// ============================================================
// requireCheckin Middleware
// ZovoriX Management System
// ============================================================
// Worker-কে অর্ডার / বিক্রয় / লোকেশন আপডেট করতে হলে
// আগে আজকের চেক-ইন করতে হবে।
// ============================================================

const requireCheckin = async (req, res, next) => {
    try {
        const userId = req.user?.id;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: 'লগইন করুন।'
            });
        }

        // আজকের তারিখ (UTC ISO string থেকে date অংশ)
        const today = new Date().toISOString().split('T')[0];

        const cacheKey = `checkin:${userId}:${today}`;
        if (await cacheGet(cacheKey)) return next();

        // আজকের চেক-ইন রেকর্ড আছে কিনা চেক করো
        const result = await query(
            `SELECT id
               FROM attendance
              WHERE user_id       = $1
                AND date          = $2
                AND check_in_time IS NOT NULL`,
            [userId, today]
        );

        if (result.rows.length === 0) {
            return res.status(403).json({
                success: false,
                message: 'আগে চেক-ইন করুন। চেক-ইন ছাড়া এই কাজ করা যাবে না।'
            });
        }

        await cacheSet(cacheKey, 1, CHECKIN_CACHE_TTL_SEC);   // শুধু ইতিবাচক ফল
        next();
    } catch (err) {
        logger.error('❌ requireCheckin Error:', err.message);
        return res.status(500).json({
            success: false,
            message: 'সার্ভারে সমস্যা হয়েছে।'
        });
    }
};

module.exports = requireCheckin;
