const logger = require('./logger');
const { getRedisClient } = require('./redis');

// ============================================================
// Generic read-through cache — redis.js-এর existing client/fallback
// পুনর্ব্যবহার করে (নতুন connection বানায় না)। blocklist-এর মতোই:
// Redis না থাকলে in-memory fallback (single-instance-এ কাজ করে,
// multi-instance-এ প্রতিটা instance নিজের মতো cache করবে -- এখনো ঠিক
// আছে, কারণ এটা শুধু READ optimization, correctness cache-এর উপর
// নির্ভর করে না)।
//
// ⚠️ কখন cache করবে না: যেখানে সামান্য staleness-ও ব্যবসায়িক ক্ষতি করতে
// পারে (payment status, credit approval, live stock hold) -- সেখানে
// TTL যতই ছোট হোক, ঝুঁকি না নেওয়াই ভালো। এই cache শুধু "browsing/listing"
// টাইপ read-এর জন্য, actual write/commit path সবসময় live DB read করবে।
// ============================================================

// ── Hit/miss counter (P0-4) ───────────────────────────────────
// process-local; /api/health বা লগে দেখার জন্য getCacheStats() ব্যবহার করো।
const stats = { hits: 0, misses: 0, errors: 0, sets: 0, bumps: 0 };

const getCacheStats = () => {
    const total = stats.hits + stats.misses;
    return { ...stats, hitRatio: total ? Number((stats.hits / total).toFixed(3)) : null };
};

const cacheGet = async (key) => {
    try {
        const client = await getRedisClient();
        const raw = await client.get(key);
        if (raw === null || raw === undefined) return null;
        return JSON.parse(raw);
    } catch (err) {
        stats.errors++;
        logger.warn(`⚠️  cacheGet(${key}) ব্যর্থ, DB থেকেই পড়া হবে:`, err.message);
        return null; // cache miss হিসেবে treat করো, কখনো crash না
    }
};

const cacheSet = async (key, value, ttlSeconds) => {
    try {
        const client = await getRedisClient();
        await client.set(key, JSON.stringify(value), { EX: ttlSeconds });
        stats.sets++;
    } catch (err) {
        stats.errors++;
        logger.warn(`⚠️  cacheSet(${key}) ব্যর্থ (non-fatal):`, err.message);
    }
};

const cacheDel = async (keyOrPrefix) => {
    try {
        const client = await getRedisClient();
        await client.del(keyOrPrefix);
        // ✅ cross-check fix: আগে এখানে client.isMemoryFallback চেক করে দুটো
        // আলাদা branch ছিল, কিন্তু দুটোই একই কাজ করতো (await client.del(...))
        // — কমেন্টে prefix-scan bulk-delete-এর কথা বলা হয়েছিল যেটা আসলে
        // কখনো implement হয়নি। এখনকার একমাত্র caller (product-list cache
        // invalidation) সবসময় exact key দিয়েই ডাকে, তাই simple রাখাই honest।
        // prefix-based bulk invalidation সত্যিই দরকার হলে তখন আলাদাভাবে
        // scanIterator (real redis) বনাম Map.keys().filter() (fallback)
        // দিয়ে ঠিকভাবে implement করা উচিত, এই ভাঙা placeholder দিয়ে না।
    } catch (err) {
        logger.warn(`⚠️  cacheDel(${keyOrPrefix}) ব্যর্থ (non-fatal):`, err.message);
    }
};

/**
 * Read-through wrapper: cache-এ থাকলে সেটাই দাও, না থাকলে fn() চালিয়ে
 * cache করে দাও।
 * @param {string} key
 * @param {number} ttlSeconds
 * @param {() => Promise<any>} fn — cache miss হলে যা চালাবে
 */
const withCache = async (key, ttlSeconds, fn) => {
    const cached = await cacheGet(key);
    if (cached !== null) { stats.hits++; return { data: cached, fromCache: true }; }
    stats.misses++;
    const fresh = await fn();
    await cacheSet(key, fresh, ttlSeconds);
    return { data: fresh, fromCache: false };
};

// ============================================================
// Version-based invalidation (P1-5)
//
// সমস্যা: cacheDel শুধু exact key মোছে, prefix মোছা যায় না — তাই filtered/
// paginated key-গুলো পুরনো থেকে যায়। সমাধান: প্রতিটি scope-এর একটা "version"
// (যেমন products:<tenantId>) থাকে; cache key-তে সেই version বসে। লিখলে
// bumpVersion() ডাকো — পুরনো key আর কখনো পড়া হবে না, TTL-এ নিজে মরবে।
// Redis-এর INCR লাগে না (memory fallback-এ নেই) — timestamp-ই version।
// ============================================================
const VERSION_TTL_SEC = 30 * 24 * 60 * 60;

const getVersion = async (scope) => {
    try {
        const client = await getRedisClient();
        const raw = await client.get(`cachever:${scope}`);
        return raw || '0';
    } catch {
        return '0';
    }
};

const bumpVersion = async (scope) => {
    try {
        const client = await getRedisClient();
        await client.set(`cachever:${scope}`, String(Date.now()), { EX: VERSION_TTL_SEC });
        stats.bumps++;
    } catch (err) {
        stats.errors++;
        logger.warn(`⚠️  bumpVersion(${scope}) ব্যর্থ (non-fatal):`, err.message);
    }
};

/**
 * Versioned read-through: key = <name>:v<version>
 * @param {string} scope  invalidation scope, যেমন `products:${tenantId}`
 * @param {string} name   scope-এর ভেতরে key (যেমন `list` বা `list:page2`)
 */
const withVersionedCache = async (scope, name, ttlSeconds, fn) => {
    const version = await getVersion(scope);
    return withCache(`${scope}:${name}:v${version}`, ttlSeconds, fn);
};

module.exports = {
    cacheGet, cacheSet, cacheDel, withCache,
    getVersion, bumpVersion, withVersionedCache, getCacheStats,
};
