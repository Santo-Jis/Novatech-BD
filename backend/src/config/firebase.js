const admin = require('firebase-admin');
const logger = require('../config/logger');

// ============================================================
// Firebase Admin SDK
// Realtime Database এর সাথে সংযোগ
// ============================================================

let firebaseApp;

const initializeFirebase = () => {
    if (firebaseApp) return firebaseApp;

    try {
        const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);

        firebaseApp = admin.initializeApp({
            credential: admin.credential.cert(serviceAccount),
            databaseURL: process.env.FIREBASE_DATABASE_URL
        });

        logger.info('✅ Firebase Admin SDK সংযোগ সফল');
    } catch (error) {
        logger.error('❌ Firebase Admin SDK সংযোগ ব্যর্থ:', error.message);
    }

    return firebaseApp;
};

// Firebase Realtime Database reference
const getDB = () => {
    if (!firebaseApp) initializeFirebase();
    // ⚠️ GUARD: Firebase init fail হলে (missing env vars) admin.database() crash করবে
    // এটা না থাকলে যেকোনো route যেখানে getDB() আছে সেটা 500 error দেবে
    if (!firebaseApp) {
        logger.warn('[Firebase] getDB() called but Firebase not initialized — skipping');
        return null;
    }
    return admin.database();
};

// ============================================================
// REALTIME DATA HELPERS
// ============================================================

// লাইভ লোকেশন সেট করো
const setLiveLocation = async (userId, locationData) => {
    await getDB().ref(`liveLocations/${userId}`).set({
        ...locationData,
        updatedAt: Date.now()
    });
};

// কর্মী status সেট করো
const setWorkerStatus = async (userId, status) => {
    await getDB().ref(`workerStatus/${userId}`).set({
        status,
        updatedAt: Date.now()
    });
};

// Online/Offline presence সেট করো
const setPresence = async (userId, isOnline) => {
    await getDB().ref(`presence/${userId}`).set({
        online: isOnline,
        lastSeen: Date.now()
    });
};

// Notification পাঠাও
const sendNotification = async (userId, notification) => {
    await getDB().ref(`notifications/${userId}/${Date.now()}`).set({
        ...notification,
        read: false,
        createdAt: Date.now()
    });
};

// Audit log লিখো
const writeAuditLog = async (userId, action, details) => {
    await getDB().ref(`auditLogs/${Date.now()}`).set({
        userId,
        action,
        details,
        createdAt: Date.now()
    });
};

// GPS trail যোগ করো
// ✅ FIX: একবার Date.now() call করে path ও object-এ একই timestamp ব্যবহার।
//         আগে দুটো আলাদা call ছিল — path-এর key আর timestamp মিলত না।
const addGpsTrail = async (userId, location) => {
    const ts = Date.now();
    await getDB().ref(`gpsTrail/${userId}/${ts}`).set({
        ...location,
        timestamp: ts
    });
};

// অফলাইনে জমা পয়েন্টগুলো তাদের আসল সময়ে (ts) trail-এ বসাও — একই ts আবার এলে overwrite, duplicate হয় না
const addGpsTrailBatch = async (userId, base, points) => {
    const updates = {};
    for (const p of points) {
        updates[p.ts] = { ...base, latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy, timestamp: p.ts };
    }
    await getDB().ref('gpsTrail/' + userId).update(updates);
};

// AI chat log লিখো
const writeAiChatLog = async (userId, message, reply) => {
    await getDB().ref(`aiChatLogs/${userId}/${Date.now()}`).set({
        message,
        reply,
        createdAt: Date.now()
    });
};

module.exports = {
    initializeFirebase,
    getDB,
    setLiveLocation,
    setWorkerStatus,
    setPresence,
    sendNotification,
    writeAuditLog,
    addGpsTrail,
    addGpsTrailBatch,
    writeAiChatLog
};
