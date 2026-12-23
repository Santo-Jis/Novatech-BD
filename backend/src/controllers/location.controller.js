const logger = require('../config/logger');
const { setLiveLocation, setPresence, addGpsTrail, addGpsTrailBatch, getDB } = require('../config/firebase');
const { query } = require('../config/db');

// ============================================================
// 📍 GPS পিং-এর খরচ কমানোর হেল্পার
// ============================================================
const toRad = (deg) => deg * Math.PI / 180;
const haversineMeters = (p1, p2) => {
    const R    = 6371000; // পৃথিবীর radius মিটারে
    const dLat = toRad(p2.latitude  - p1.latitude);
    const dLon = toRad(p2.longitude - p1.longitude);
    const a    = Math.sin(dLat / 2) ** 2 +
                 Math.cos(toRad(p1.latitude)) * Math.cos(toRad(p2.latitude)) *
                 Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// ✅ PERF: SR দাঁড়িয়ে থাকলে (দোকানে, লাঞ্চে) প্রতি ৩০ সেকেন্ডে একই জায়গার নতুন trail নোড লেখা হতো —
// একই বিন্দুর স্তূপ, শুধু Firebase স্টোরেজ/ডাউনলোড বাড়ায়। এখন শেষ trail বিন্দু থেকে < ১৫ মিটার সরলে
// (GPS jitter সাধারণত ৫–১০ মি) trail লেখা বাদ, তবে প্রতি ৫ মিনিটে অন্তত একটা বিন্দু (হৃৎস্পন্দন) রাখা হয়
// যাতে "এইখানে এতক্ষণ ছিল" দেখা যায়। ⚠️ liveLocations (লাইভ ম্যাপ) সবসময় আপডেট হয় — তাতে হাত পড়েনি।
const TRAIL_MIN_MOVE_METERS = 15;
const TRAIL_HEARTBEAT_MS    = 5 * 60 * 1000;
const lastTrailPoint = new Map();   // userId → { latitude, longitude, ts } (process-local; একাধিক instance-এ বেশি লিখবে, কম নয়)
const LAST_POINT_MAX = 5000;

const shouldWriteTrail = (userId, loc, now = Date.now()) => {
    const last = lastTrailPoint.get(userId);
    if (last && (now - last.ts) < TRAIL_HEARTBEAT_MS &&
        haversineMeters(last, loc) < TRAIL_MIN_MOVE_METERS) {
        return false;
    }
    if (lastTrailPoint.size >= LAST_POINT_MAX) {   // মেমরি সীমা: পুরনো অর্ধেক ফেলো (Map insertion-order)
        let n = Math.floor(LAST_POINT_MAX / 2);
        for (const k of lastTrailPoint.keys()) { lastTrailPoint.delete(k); if (--n <= 0) break; }
    }
    lastTrailPoint.set(userId, { latitude: loc.latitude, longitude: loc.longitude, ts: now });
    return true;
};

// ============================================================
// লাইভ লোকেশন আপডেট (Worker → Firebase)
// POST /api/location/update
// ✅ FIX: addGpsTrail() এখন call হচ্ছে — movement history সংরক্ষিত হবে
// ============================================================
const updateLocation = async (req, res) => {
    try {
        const { latitude, longitude, accuracy } = req.body;
        const userId = req.user.id;
        const userName = req.user.name_bn || req.user.name_en;
        const employeeCode = req.user.employee_code;

        if (!latitude || !longitude) {
            return res.status(400).json({ success: false, message: 'GPS কোঅর্ডিনেট দেওয়া হয়নি।' });
        }

        const locationData = {
            latitude: parseFloat(latitude),
            longitude: parseFloat(longitude),
            accuracy: accuracy || null,
            name_bn: userName,
            employee_code: employeeCode,
            role: req.user.role,
        };

        // লাইভ লোকেশন আপডেট (সবসময় overwrite)
        await setLiveLocation(userId, locationData);

        // ✅ GPS trail সংরক্ষণ (movement history) — দাঁড়িয়ে থাকলে অকারণ বিন্দু নয় (উপরে ব্যাখ্যা)
        if (shouldWriteTrail(userId, locationData)) {
            await addGpsTrail(userId, locationData);
        }

        res.json({ success: true, message: 'লোকেশন আপডেট হয়েছে।' });
    } catch (error) {
        logger.error('Location update error:', error);
        res.status(500).json({ success: false, message: 'লোকেশন আপডেটে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// Worker অনলাইন/অফলাইন স্ট্যাটাস সেট করো
// POST /api/location/presence
// ============================================================
const updatePresence = async (req, res) => {
    try {
        const { online } = req.body;
        const userId = req.user.id;

        await setPresence(userId, !!online);

        if (!online) {
            const db = getDB();
            if (db) await db.ref(`liveLocations/${userId}`).remove();
        }

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Presence আপডেটে সমস্যা।' });
    }
};

// ============================================================
// Manager/Supervisor/ASM/RSM — শুধু নিজের team-এর লোকেশন দেখো
// GET /api/location/team
//
// ✅ FIX: আগে সব worker-এর লোকেশন দেখাতো — কোনো filter ছিল না।
// এখন role অনুযায়ী শুধু authorized worker-দের লোকেশন দেখাবে:
//
//   admin     → সবার লোকেশন দেখতে পারবে
//   manager   → শুধু নিজের team-এর worker (teams.manager_id = req.user.id)
//   supervisor/asm/rsm → নিজের manager_id-এর team-এর worker
//                        (users.manager_id = req.user.id)
// ============================================================
// ============================================================
// ⬇️ নতুন — Phase 4: Off-Route Alert
// SR-এর লাইভ অবস্থান থেকে তার assigned কাস্টমারদের মধ্যে সবচেয়ে কাছেরটার
// দূরত্ব বের করা। এই দূরত্ব একটা threshold-এর বেশি হলে ধরে নেওয়া হয় SR
// সম্ভবত তার route এলাকা থেকে দূরে আছে (লাঞ্চ/ব্যক্তিগত কাজ/দুটো cluster-এর
// মাঝে হতে পারে — তাই এটা "নিশ্চিত সমস্যা" না, "সম্ভাব্য" flag)।
//
// ⚠️ কোন "route" এখন active সেটা backend জানে না (selectedRoute শুধু
// frontend/localStorage-এ) — তাই "route থেকে দূরত্ব" বলতে এখানে বোঝানো
// হচ্ছে "তার নামে assigned যেকোনো কাস্টমার থেকে দূরত্ব" (customer_assignments
// টেবিল, is_active=true) — practically একই জিনিস বলে দেয়, কারণ SR সাধারণত
// তার নিজের এলাকার কাস্টমারদের কাছাকাছিই থাকে।
const OFF_ROUTE_THRESHOLD_METERS = 2000; // ⬅️ tunable — ব্যবসার বাস্তবতা অনুযায়ী বদলানো যায়

async function getNearestAssignedCustomerMeters(workerId, lat, lng, tenantId) {
    try {
        const result = await query(
            `SELECT MIN(
                ST_Distance(
                    c.location::geography,
                    ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography
                )
             ) AS nearest_meters
             FROM customer_assignments ca
             JOIN customers c ON c.id = ca.customer_id
             WHERE ca.worker_id = $1
               AND ca.is_active = true
               AND ca.tenant_id = $4
               AND c.location IS NOT NULL`,
            [workerId, lng, lat, tenantId]
        );
        const val = result.rows[0]?.nearest_meters;
        return val != null ? Math.round(parseFloat(val)) : null;
    } catch (error) {
        // ⚠️ off-route check ব্যর্থ হলেও মূল লোকেশন ডেটা যেন আটকে না যায় —
        // silent fail, শুধু লগ করা।
        logger.error('getNearestAssignedCustomerMeters error:', error.message);
        return null;
    }
}

const getTeamLocations = async (req, res) => {
    try {
        const { role, id: currentUserId } = req.user;

        // ── Step 1: Role অনুযায়ী authorized worker ID-গুলো DB থেকে আনো ──
        let authorizedWorkerIds;

        if (role === 'admin') {
            // Admin সব worker দেখতে পারবে — DB query দরকার নেই
            authorizedWorkerIds = null; // null = সবাই
        } else {
            // manager / supervisor / asm / rsm:
            // users table-এ manager_id field আছে।
            // Worker-দের manager_id = তাদের উপরের manager/supervisor-এর id।
            // তাই: যেসব worker-এর manager_id = আমার id, শুধু তারাই আমার team।
            const result = await query(
                `SELECT id
                 FROM users
                 WHERE manager_id = $1
                   AND role = 'worker'
                   AND status = 'active'
             AND tenant_id = $2`,
                [currentUserId, req.tenantId]
            );
            authorizedWorkerIds = new Set(result.rows.map(r => String(r.id)));
        }

        // ── Step 2: Firebase থেকে সব live location আনো ──
        const db = getDB();
        const snapshot = await db.ref('liveLocations').once('value');
        const data = snapshot.val() || {};

        // ── Step 3: Role অনুযায়ী filter করো ──
        const locations = Object.entries(data)
            .filter(([userId]) => authorizedWorkerIds === null || authorizedWorkerIds.has(userId))
            .map(([userId, loc]) => ({ userId, ...loc }));

        // ⬇️ নতুন — Phase 4: প্রতিটা eligible worker-এর জন্য (GPS error নেই,
        // valid lat/lng আছে) সমান্তরালে (Promise.all) off-route চেক করা।
        // Sequential না করে parallel করা হলো যাতে team বড় হলেও এই ঘন ঘন-পোল
        // হওয়া endpoint ধীর না হয়ে যায়।
        await Promise.all(locations.map(async (loc) => {
            if (loc.gpsError || typeof loc.latitude !== 'number' || typeof loc.longitude !== 'number') {
                loc.offRouteMeters = null;
                loc.isOffRoute = false;
                return;
            }
            const nearestMeters = await getNearestAssignedCustomerMeters(
                loc.userId, loc.latitude, loc.longitude, req.tenantId
            );
            loc.offRouteMeters = nearestMeters;
            // nearestMeters === null মানে হয় কোনো assigned কাস্টমার নেই, বা query fail
            // হয়েছে — সেক্ষেত্রে "off-route" বলাটা ভুল হবে (তুলনা করার কিছু নেই)
            loc.isOffRoute = nearestMeters != null && nearestMeters > OFF_ROUTE_THRESHOLD_METERS;
        }));

        res.json({ success: true, data: locations });
    } catch (error) {
        logger.error('getTeamLocations error:', error);
        res.status(500).json({ success: false, message: 'লোকেশন আনতে সমস্যা।' });
    }
};

// ============================================================
// Google Maps API Key — Frontend-এ secure ভাবে দাও
// GET /api/location/maps-key
// ============================================================
const getMapsKey = (req, res) => {
    const key = process.env.GOOGLE_MAPS_KEY;
    if (!key) {
        return res.status(500).json({ success: false, message: 'Maps key configured নেই।' });
    }
    res.json({ success: true, key });
};

// ============================================================
// GPS Trail History — একজন SR-এর নির্দিষ্ট দিনের movement
// GET /api/location/trail/:workerId?date=YYYY-MM-DD
//
// - Manager শুধু নিজের team-এর SR-এর trail দেখতে পারবে
// - Firebase থেকে সেই দিনের সব GPS point আনো
// - দূরত্ব calculate করে পাঠাও (Haversine formula)
// ============================================================
const getGpsTrail = async (req, res) => {
    try {
        const { workerId }          = req.params;
        const { date }              = req.query;   // YYYY-MM-DD
        const { role, id: currentUserId } = req.user;

        if (!workerId || !date) {
            return res.status(400).json({ success: false, message: 'workerId ও date দরকার।' });
        }

        // ── Authorization: Manager শুধু নিজের team-এর SR দেখবে ──
        if (role !== 'admin') {
            const authCheck = await query(
                `SELECT id FROM users
                 WHERE id = $1 AND manager_id = $2 AND role = 'worker'
             AND tenant_id = $3`,
                [workerId, currentUserId, req.tenantId]
            );
            if (authCheck.rows.length === 0) {
                return res.status(403).json({ success: false, message: 'এই SR আপনার team-এ নেই।' });
            }
        }

        // ── SR-এর নাম ও info আনো ──
        const workerInfo = await query(
            `SELECT name_bn, employee_code FROM users WHERE id = $1
             AND tenant_id = $2`,
            [workerId, req.tenantId]
        );
        if (workerInfo.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'SR পাওয়া যায়নি।' });
        }

        // ── Firebase থেকে সেই দিনের trail আনো ──
        // ✅ PERF: আগে `gpsTrail/{workerId}` পুরোটা (১ বছরের সব বিন্দু) নামিয়ে মেমরিতে এক দিন ছাঁটা হতো —
        // একদিনের রেখা দেখতেই ৩৬৫ দিনের ডেটা ডাউনলোড (Firebase ডাউনলোডে বিল হয়)। এখন কী (= ১৩-অঙ্কের
        // timestamp) দিয়ে রেঞ্জ কুয়েরি: শুধু ওই দিনের নোড নামে। সমান-দৈর্ঘ্যের সংখ্যা-স্ট্রিং বলে
        // lexicographic ক্রম = সংখ্যার ক্রম (এই ক্রম ২২৮৬ সাল পর্যন্ত ঠিক)।
        const dayStart = new Date(date + 'T00:00:00+06:00').getTime();
        const dayEnd   = new Date(date + 'T23:59:59+06:00').getTime();
        if (Number.isNaN(dayStart) || Number.isNaN(dayEnd)) {
            return res.status(400).json({ success: false, message: 'তারিখের ফরম্যাট ঠিক নয় (YYYY-MM-DD)।' });
        }

        const db       = getDB();
        const snapshot = await db.ref(`gpsTrail/${workerId}`)
            .orderByKey()
            .startAt(String(dayStart))
            .endAt(String(dayEnd))
            .once('value');
        const dayTrail = snapshot.val() || {};

        const points = Object.entries(dayTrail)
            .filter(([ts]) => {
                const t = parseInt(ts);
                return t >= dayStart && t <= dayEnd;     // নিরাপত্তা-জাল: রেঞ্জ-কুয়েরির পরেও যাচাই
            })
            .map(([ts, loc]) => ({ ...loc, timestamp: parseInt(ts) }))
            .sort((a, b) => a.timestamp - b.timestamp);  // সময় অনুযায়ী sort

        // ── Haversine formula দিয়ে মোট দূরত্ব calculate করো (ভাগাভাগি করা haversineMeters) ──
        let totalMeters = 0;
        for (let i = 1; i < points.length; i++) {
            totalMeters += haversineMeters(points[i-1], points[i]);
        }

        const totalKm = (totalMeters / 1000).toFixed(2);

        res.json({
            success:  true,
            worker:   workerInfo.rows[0],
            date,
            points,
            totalPoints: points.length,
            totalKm,
        });

    } catch (error) {
        logger.error('getGpsTrail error:', error);
        res.status(500).json({ success: false, message: 'Trail আনতে সমস্যা।' });
    }
};

// ============================================================
// অফলাইনে জমা GPS পয়েন্ট ব্যাচে গ্রহণ (Worker → Firebase trail)
// POST /api/location/batch   body: { points: [{ latitude, longitude, accuracy, ts }] }
// ts = ফোনে পয়েন্ট তোলার সময় (ms)। trail-এ আসল সময়েই বসে।
// লাইভ অবস্থান শুধু সবচেয়ে নতুন পয়েন্ট দিয়ে, এবং সেটা ২ মিনিটের মধ্যের হলে আপডেট হয়।
// ============================================================
const updateLocationBatch = async (req, res) => {
    try {
        const raw = req.body && req.body.points;
        if (!Array.isArray(raw) || raw.length === 0) {
            return res.status(400).json({ success: false, message: 'points দিন।' });
        }
        if (raw.length > 500) {
            return res.status(400).json({ success: false, message: 'একবারে সর্বোচ্চ ৫০০ পয়েন্ট।' });
        }

        const now    = Date.now();
        const MIN_TS = now - 48 * 3600 * 1000;   // ৪৮ ঘণ্টার বেশি পুরনো নয়
        const MAX_TS = now + 5 * 60 * 1000;      // ভবিষ্যতের নয় (৫ মিনিট ছাড়)
        const points = [];
        for (const p of raw) {
            if (!p || p.latitude == null || p.longitude == null || p.ts == null) continue;
            const lat = Number(p.latitude);
            const lng = Number(p.longitude);
            const ts  = Math.trunc(Number(p.ts));
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
            if (!Number.isFinite(ts) || ts < MIN_TS || ts > MAX_TS) continue;
            const acc = Number(p.accuracy);
            const bat = Number(p.battery);
            points.push({ latitude: lat, longitude: lng, accuracy: Number.isFinite(acc) ? acc : null, ts,
                battery: (p.battery != null && Number.isFinite(bat) && bat >= 0 && bat <= 100) ? Math.round(bat) : null,
                charging: typeof p.charging === 'boolean' ? p.charging : null });
        }
        if (points.length === 0) {
            return res.status(400).json({ success: false, message: 'বৈধ GPS পয়েন্ট নেই।' });
        }

        const base = {
            name_bn:       req.user.name_bn || req.user.name_en,
            employee_code: req.user.employee_code,
            role:          req.user.role,
        };

        // ✅ COST: অফলাইনে জমা বিন্দুও live-পথের মতোই ছাঁকা — স্থির থাকলে (< ১৫ মি) বাদ, ৫ মিনিটে ১টা হৃৎস্পন্দন রাখা
        points.sort((a, b) => a.ts - b.ts);
        const kept = [];
        for (const p of points) {
            const last = kept[kept.length - 1];
            if (!last || (p.ts - last.ts) >= TRAIL_HEARTBEAT_MS || haversineMeters(last, p) >= TRAIL_MIN_MOVE_METERS) kept.push(p);
        }

        await addGpsTrailBatch(req.user.id, base, kept);

        const newest = points[points.length - 1];
        if (now - newest.ts < 2 * 60 * 1000) {
            await setLiveLocation(req.user.id, { ...base, latitude: newest.latitude, longitude: newest.longitude, accuracy: newest.accuracy,
                ...(newest.battery != null ? { battery: newest.battery, charging: newest.charging === true } : {}) });
        }

        res.json({ success: true, saved: kept.length, received: points.length });
    } catch (error) {
        logger.error('Location batch error:', error);
        res.status(500).json({ success: false, message: 'লোকেশন ব্যাচ সংরক্ষণে সমস্যা হয়েছে।' });
    }
};

module.exports = { updateLocation, updateLocationBatch, updatePresence, getTeamLocations, getMapsKey, getGpsTrail,
    __test: { shouldWriteTrail, lastTrailPoint, haversineMeters, TRAIL_MIN_MOVE_METERS, TRAIL_HEARTBEAT_MS } };
