const logger = require('../config/logger');
const { withTransaction, pool } = require('../config/db');
const { RESERVING_STATUS, itemQtySql, safeItemsSql } = require('../config/reservedStockSql');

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

// active order-এর সংখ্যা + সর্বশেষ আপডেটের সময় — order আসা/বদলানো/বেরিয়ে যাওয়া সবই ধরা পড়ে
const FINGERPRINT_SQL = `
    SELECT COUNT(*)::int AS c,
           COALESCE(MAX(updated_at), 'epoch'::timestamptz) AS m
    FROM orders
    WHERE status = '${RESERVING_STATUS}'
`;

// ধাপ ১: কোন পণ্যগুলো এই রানে ছোঁয়া যাবে তা লক করো (FOR UPDATE SKIP LOCKED)।
//   • SKIP LOCKED: যে পণ্য এই মুহূর্তে কোনো অর্ডার-লেনদেনের হাতে আছে তা বাদ — জব কখনো অ্যাপের জন্য
//     অপেক্ষা করে না, তাই deadlock-এর শিকার হয়ে ব্যবহারকারীর অর্ডার ব্যর্থ করার ঝুঁকি নেই।
//     বাদ পড়া পণ্য পরের রানে ঠিক হবে (লেনদেন নিজেই তখন ঠিক রাখে)।
//   • লক ধরার *পরে* আলাদা statement-এ হিসাব — তাই snapshot লকের পরে নেওয়া হয়; লকের আগে commit
//     হওয়া কোনো অর্ডার হিসাবে আসে, আর পরে commit হওয়া লেনদেন জবের commit-এর পর নিজের বদল বসায়।
const LOCK_SQL = `
    SELECT id FROM products WHERE is_active = true ORDER BY id FOR UPDATE SKIP LOCKED
`;

// ধাপ ২: লক করা পণ্যগুলোর রিজার্ভ পুনর্গণনা। RETURNING-এ আগের (old) ও পরের মান — বদলানো সারিগুলো
// সত্যিকারের drift, কারণ অ্যাপ লেনদেনের ভেতরেই রিজার্ভ ঠিক রাখে; তাই এগুলো লগ হয়।
const SYNC_SQL = `
    WITH reserved AS (
        SELECT o.tenant_id,
               item->>'product_id' AS product_id,
               SUM(${itemQtySql('item')}) AS qty
        FROM orders o
        CROSS JOIN LATERAL jsonb_array_elements(${safeItemsSql('o')}) AS item
        WHERE o.status = '${RESERVING_STATUS}'
        GROUP BY 1, 2
    ),
    target AS (
        SELECT p.id, COALESCE(r.qty, 0) AS qty
        FROM products p
        LEFT JOIN reserved r ON r.product_id = p.id::text AND r.tenant_id = p.tenant_id
        WHERE p.id = ANY($1::uuid[])
    )
    UPDATE products p
    SET reserved_stock = t.qty,
        updated_at = NOW()
    FROM target t
    JOIN products old ON old.id = t.id
    WHERE p.id = t.id
      AND p.reserved_stock IS DISTINCT FROM t.qty
    RETURNING p.id, p.tenant_id, p.name, old.reserved_stock AS before, p.reserved_stock AS after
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
            const locked = await client.query(LOCK_SQL);
            const ids = locked.rows.map((r) => r.id);
            const result = ids.length
                ? await client.query(SYNC_SQL, [ids])
                : { rows: [] };
            return { skipped: false, updated: result.rows.length, drift: result.rows, fingerprint };
        });

        // COMMIT সফল হওয়ার পরেই অবস্থা মনে রাখি
        lastFingerprint = outcome.fingerprint;
        failures = 0;
        backoffUntil = 0;

        if (!outcome.skipped) {
            lastFullSyncAt = Date.now();
            if (outcome.updated > 0) {
                // 🚨 অ্যাপ-লেনদেন রিজার্ভ ঠিক রাখে, তাই জবকে কিছু সংশোধন করতে হলে কোনো কোড-পথ
                // রিজার্ভ আপডেট বাদ দিচ্ছে (বা কেউ হাতে DB বদলেছে)। বারবার দেখলে কারণ খুঁজুন।
                logger.warn('⚠️ reserved_stock drift সংশোধিত — কোনো পথ রিজার্ভ আপডেট বাদ দিচ্ছে', {
                    corrected: outcome.updated,
                    sample: outcome.drift.slice(0, 10).map((r) => ({
                        product_id: r.id, name: r.name, before: r.before, after: r.after,
                    })),
                });
            } else {
                logger.info('✅ reserved_stock sync সম্পন্ন — কোনো drift নেই');
            }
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
