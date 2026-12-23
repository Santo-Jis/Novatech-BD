const cron    = require('node-cron');
const logger  = require('../config/logger');
const { getDB } = require('../config/firebase');
const { query } = require('../config/db');

// ============================================================
// GPS Trail Cleanup Job
// প্রতিদিন রাত ২টায় চলবে
// ৩৬৫ দিনের (১ বছর) পুরনো GPS trail Firebase থেকে মুছে দেবে
//
// ✅ PERF/স্থিতিশীলতা: আগে `db.ref('gpsTrail').once('value')` দিয়ে *সব ইউজারের সব ডেটা* একবারে
// সার্ভারের মেমরিতে নামানো হতো। trail প্রতি SR-এ দিনে শত শত নোড — মাসে লাখ লাখ নোড জমলে এই এক লাইনেই
// সার্ভার (Render ৫১২MB) মেমরিতে ধসে যেতে পারত, আর Firebase ডাউনলোডের বিল উঠত।
// এখন: ইউজার-আইডি আসে Postgres থেকে (Firebase থেকে কিছু নামে না), প্রতি ইউজারের শুধু *cutoff-এর আগের*
// নোড কী দিয়ে রেঞ্জ-কুয়েরিতে, পাতায় পাতায় (PAGE_SIZE) — মেমরি সীমিত, ডাউনলোড শুধু মোছার জিনিসটুকু।
// ============================================================

const KEEP_DAYS = 365   // ১ বছর
const PAGE_SIZE = 500   // একবারে সর্বোচ্চ এতগুলো নোড মেমরিতে/এক update-এ
const MAX_PAGES_PER_USER = 200  // অসীম লুপের বিরুদ্ধে সুরক্ষা (= ১ লাখ নোড/ইউজার/রান)

// একজন ইউজারের cutoff-এর আগের সব নোড মোছে; মোছা সংখ্যা ফেরত দেয়
const cleanUserTrail = async (db, userId, cutoff) => {
    let deleted = 0
    for (let page = 0; page < MAX_PAGES_PER_USER; page++) {
        // কী = ১৩-অঙ্কের timestamp; সমান দৈর্ঘ্য বলে lexicographic ক্রম = সংখ্যার ক্রম
        const snap = await db.ref(`gpsTrail/${userId}`)
            .orderByKey()
            .endAt(String(cutoff))
            .limitToFirst(PAGE_SIZE)
            .once('value')
        const val = snap.val()
        if (!val) break

        const keys = Object.keys(val).filter((k) => parseInt(k) < cutoff)
        if (keys.length === 0) break

        const updates = {}
        keys.forEach((key) => { updates[`gpsTrail/${userId}/${key}`] = null })
        await db.ref().update(updates)
        deleted += keys.length

        if (keys.length < PAGE_SIZE) break   // শেষ পাতা
    }
    return deleted
}

const cleanOldGpsTrails = async () => {
    logger.info('🗺️  GPS Trail Cleanup শুরু...')

    try {
        const db     = getDB()
        const cutoff = Date.now() - (KEEP_DAYS * 24 * 60 * 60 * 1000)  // ৩৬৫ দিন আগের timestamp

        // trail শুধু worker-দের জন্য লেখা হয় (location.routes: allowRoles('worker')); নিষ্ক্রিয়/মুছে-ফেলাদেরও
        // পুরনো trail থাকতে পারে, তাই status ছাড়াই সব worker।
        const users = await query(`SELECT id FROM users WHERE role = 'worker'`)

        let totalDeleted = 0
        let failed = 0
        // একসাথে সীমিত সংখ্যক ইউজার (Firebase/মেমরির উপর চাপ এড়াতে)
        const CONCURRENCY = 5
        const ids = users.rows.map((r) => r.id)
        for (let i = 0; i < ids.length; i += CONCURRENCY) {
            const results = await Promise.allSettled(
                ids.slice(i, i + CONCURRENCY).map((id) => cleanUserTrail(db, id, cutoff))
            )
            for (const r of results) {
                if (r.status === 'fulfilled') totalDeleted += r.value
                else { failed++; logger.warn('GPS Trail Cleanup — এক ইউজারে ব্যর্থ:', r.reason?.message) }
            }
        }

        logger.info(`✅ GPS Trail Cleanup সম্পন্ন — ${ids.length} জন worker যাচাই, মোট ${totalDeleted}টি entry মুছা হয়েছে${failed ? `, ${failed} জনে ব্যর্থ` : ''}।`)
        return { deleted: totalDeleted, users: ids.length, failed }

    } catch (error) {
        logger.error('❌ GPS Trail Cleanup ব্যর্থ:', error.message)
    }
}

const startGpsTrailCleanupJob = () => {
    // প্রতিদিন রাত ২:০০ তে চলবে
    cron.schedule('0 2 * * *', cleanOldGpsTrails, {
        timezone: 'Asia/Dhaka'
    })

    logger.info('✅ GPS Trail Cleanup Job চালু — প্রতিদিন রাত ২টায় চলবে (৩৬৫ দিনের পুরনো data মুছবে)')
}

module.exports = { startGpsTrailCleanupJob, cleanOldGpsTrails, cleanUserTrail }
