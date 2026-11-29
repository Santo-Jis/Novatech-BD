const logger = require('../config/logger');
const { withTransaction, pool } = require('../config/db');

// ============================================================
// RESERVED STOCK SYNC JOB
// products.reserved_stock recalculate করে যাতে stale data থেকে
// available_stock ভুল না দেখায়।
//
// ✅ রাতের লোড কমানো (DB overload fix):
//   আগে: প্রতি ৫ মিনিটে, সবসময়, ৬০ সেকেন্ড timeout-সহ পুরো orders স্ক্যান +
//        products UPDATE। রাতে DB ধীর হলে প্রতিটা রান ৬০ সেকেন্ড করে কানেকশন
//        আটকে রেখে (57014 / ECHECKOUTTIMEOUT) DB-কে আরও চাপে ফেলত —
//        লগইনের user_sessions INSERT পর্যন্ত timeout খেত।
//   এখন:
//     ১. প্রতি ১৫ মিনিটে শুধু একটা হালকা "fingerprint" চেক (active order-এর
//        সংখ্যা + সর্বশেষ updated_at) — ৫ সেকেন্ড timeout।
//     ২. fingerprint বদলালে তবেই ভারী সিঙ্ক চলে (২০ সেকেন্ড timeout)।
//        কিছু না বদলালে UPDATE-ই হয় না।
//     ৩. নিরাপত্তা জাল: যাই হোক, প্রতি ১ ঘণ্টায় একবার পুরো সিঙ্ক জোর করে চলে।
//     ৪. DB busy থাকলে (pool-এ অপেক্ষমাণ request) রান বাদ — সর্বোচ্চ ৪ বার পরপর।
//     ৫. ব্যর্থ হলে exponential backoff (৫→১০→২০→৪০→৬০ মিনিট) — সংগ্রামরত
//        DB-কে আর ঠুকরানো হয় না। সফল হলেই backoff শূন্য।
// ============================================================

const CHECK_INTERVAL_MS      = 15 * 60 * 1000; // হালকা চেকের ব্যবধান
const FORCE_FULL_SYNC_MS     = 60 * 60 * 1000; // যাই হোক, ১ ঘণ্টায় অন্তত একবার পুরো সিঙ্ক
const FINGERPRINT_TIMEOUT_MS = 5 * 1000;       // হালকা চেক সর্বোচ্চ ৫ সেকেন্ড
const SYNC_TIMEOUT_MS        = 20 * 1000;      // ভারী সিঙ্ক সর্বোচ্চ ২০ সেকেন্ড (আগে ৬০)
const LOCK_TIMEOUT_MS        = 5 * 1000;       // products row-lock-এর জন্য ৫ সেকেন্ডের বেশি অপেক্ষা নয়
const FIRST_RUN_DELAY_MS     = 2 * 60 * 1000;  // boot-এর ভিড় এড়াতে প্রথম রান ২ মিনিট পরে
const MAX_BUSY_SKIPS         = 4;              // pool busy থাকলে পরপর সর্বোচ্চ এতবার বাদ
const BACKOFF_BASE_MS        = 5 * 60 * 1000;
const BACKOFF_MAX_MS         = 60 * 60 * 1000;

const UUID_RE = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

// active order-এর সংখ্যা + সর্বশেষ আপডেটের সময় — order আসা/বদলানো/বেরিয়ে যাওয়া সবই ধরা পড়ে
const FINGERPRINT_SQL = `
    SELECT COUNT(*)::int AS c,
           COALESCE(MAX(updated_at), 'epoch'::timestamptz) AS m
    FROM orders
    WHERE status IN ('pending', 'approved', 'processing')
`;

const SYNC_SQL = `
    WITH reserved AS (
        SELECT
            CASE WHEN item->>'product_id' ~ '${UUID_RE}'
                 THEN (item->>'product_id')::uuid END AS product_id,
            SUM(CASE WHEN item->>'quantity' ~ '^[0-9]+$'
                     THEN (item->>'quantity')::int ELSE 0 END) AS qty
        FROM orders o
        CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(o.items::jsonb) = 'array'
                 THEN o.items::jsonb
                 ELSE '[]'::jsonb
            END
        ) AS item
        WHERE o.status IN ('pending', 'approved', 'processing')
        GROUP BY 1
    ),
    target AS (
        SELECT p.id, COALESCE(r.qty, 0) AS qty
        FROM products p
        LEFT JOIN reserved r ON r.product_id = p.id
        WHERE p.is_active = true
    )
    UPDATE products p
    SET reserved_stock = t.qty,
        updated_at = NOW()
    FROM target t
    WHERE p.id = t.id
      AND p.reserved_stock IS DISTINCT FROM t.qty
`;

let running          = false; // আগের রান শেষ না হলে নতুন রান শুরু হবে না
let lastFingerprint  = null;  // সর্বশেষ সফলভাবে যাচাই করা অবস্থা
let lastFullSyncAt   = 0;     // সর্বশেষ ভারী সিঙ্কের সময়
let failures         = 0;     // পরপর ব্যর্থতা
let backoffUntil     = 0;     // এই সময়ের আগে স্বয়ংক্রিয় রান নয়
let busySkips        = 0;

/**
 * @param {{ force?: boolean }} [opts] force=true হলে backoff / busy / fingerprint সব উপেক্ষা করে সিঙ্ক চালায়
 */
const syncReservedStock = async ({ force = false } = {}) => {
    if (running) {
        logger.warn('⚠️ reserved_stock sync এখনো চলছে — এই রান বাদ দেওয়া হলো');
        return;
    }

    if (!force) {
        if (Date.now() < backoffUntil) return; // আগের ব্যর্থতার পর বিরতি চলছে

        // অ্যাপ নিজেই pool-এ আটকে থাকলে (লগইন/API অপেক্ষায়) এই রান ছেড়ে দিই
        if (pool.waitingCount > 0 && busySkips < MAX_BUSY_SKIPS) {
            busySkips++;
            logger.warn(`⏭️ reserved_stock sync বাদ — DB pool busy (${pool.waitingCount} অপেক্ষমাণ, বাদ ${busySkips}/${MAX_BUSY_SKIPS})`);
            return;
        }
    }
    busySkips = 0;

    running = true;
    try {
        const outcome = await withTransaction(async (client) => {
            // transaction-scoped — Supabase pooler-এও নিরাপদ
            await client.query(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);

            // ধাপ ১: হালকা চেক
            await client.query(`SET LOCAL statement_timeout = ${FINGERPRINT_TIMEOUT_MS}`);
            const fp = await client.query(FINGERPRINT_SQL);
            const fingerprint = `${fp.rows[0].c}|${new Date(fp.rows[0].m).getTime()}`;

            const fullSyncDue = force || (Date.now() - lastFullSyncAt) >= FORCE_FULL_SYNC_MS;
            if (!fullSyncDue && fingerprint === lastFingerprint) {
                return { skipped: true, fingerprint };
            }

            // ধাপ ২: কিছু বদলেছে (বা ১ ঘণ্টা পার) — ভারী সিঙ্ক
            await client.query(`SET LOCAL statement_timeout = ${SYNC_TIMEOUT_MS}`);
            const result = await client.query(SYNC_SQL);
            return { skipped: false, updated: result.rowCount, fingerprint };
        });

        // COMMIT সফল হওয়ার পরেই অবস্থা মনে রাখি
        lastFingerprint = outcome.fingerprint;
        failures = 0;
        backoffUntil = 0;

        if (!outcome.skipped) {
            lastFullSyncAt = Date.now();
            logger.info('✅ reserved_stock sync সম্পন্ন', { updated: outcome.updated });
        }
    } catch (error) {
        failures++;
        const delay = Math.min(BACKOFF_BASE_MS * Math.pow(2, failures - 1), BACKOFF_MAX_MS);
        backoffUntil = Date.now() + delay;
        logger.error(`❌ reserved_stock sync ব্যর্থ (পরপর ${failures}বার) — ${Math.round(delay / 60000)} মিনিট বিরতি`, { err: error });
    } finally {
        running = false;
    }
};

const startReservedStockJob = () => {
    // প্রথম রান কিছুক্ষণ পরে (startup contention এড়াতে), তারপর প্রতি ১৫ মিনিটে হালকা চেক
    const first = setTimeout(() => syncReservedStock({ force: true }), FIRST_RUN_DELAY_MS);
    first.unref?.();
    setInterval(() => syncReservedStock(), CHECK_INTERVAL_MS);
    logger.info('✅ Reserved Stock Sync Job চালু (প্রতি ১৫ মিনিটে হালকা চেক, বদলালে সিঙ্ক, ১ ঘণ্টায় জোর সিঙ্ক)');
};

// টেস্টের জন্য অভ্যন্তরীণ অবস্থা রিসেট (প্রোডাকশন কোডে ব্যবহার হয় না)
const __resetForTests = () => {
    running = false; lastFingerprint = null; lastFullSyncAt = 0;
    failures = 0; backoffUntil = 0; busySkips = 0;
};

module.exports = { startReservedStockJob, syncReservedStock, __resetForTests };
