// ============================================================
// services/exportGuard.js — ভারী Excel/PDF এক্সপোর্ট থেকে সার্ভার বাঁচানোর গার্ড
//
// মাপা সমস্যা (আসল exportSales* ফাংশন, ১-কোর Node):
//   • PDF সম্পূর্ণ সিঙ্ক্রোনাস — ৫ হাজার সারিতে ০.৯ সে., ৩০ হাজারে ৩.৮ সে. পুরো সার্ভার স্তব্ধ
//     (লগইন, অর্ডার, GPS সব অপেক্ষা করে)।
//   • Excel (পুরো workbook মেমরিতে) ৩০ হাজার সারিতে ~৩০০MB — Render-এর ৫১২MB-এ OOM-এর ঝুঁকি।
//   • বিক্রয় এক্সপোর্টে কোনো সারি-সীমা নেই ("সব row লাগে"), তারিখ-পরিসর ব্যবহারকারীর হাতে।
//
// এখানে তিনটা সুরক্ষা: (১) সারি-সীমা, (২) একসাথে সীমিত সংখ্যক ভারী এক্সপোর্ট (বাকিরা অপেক্ষা করে),
// (৩) cooperative yield হেল্পার (লুপ ভেঙে অন্য request-কে জায়গা দিতে)।
// BullMQ কিউ ইচ্ছে করে ব্যবহার হয়নি: তাতে ফাইল রাখার জায়গা, আলাদা ডাউনলোড-UX ও Redis-নির্ভরতা লাগত;
// সীমা-সহ এক্সপোর্ট এখন কয়েক সেকেন্ডের মধ্যে শেষ হয়, মিনিটের নয়।
// ============================================================

const logger = require('../config/logger');

// env থেকে অ-ঋণাত্মক পূর্ণসংখ্যা পড়ো। ⚠️ `Number(x) || default` ব্যবহার করা যাবে না: `0` falsy, তাই
// EXPORT_MAX_WAITING=0 ("কেউ অপেক্ষা করবে না") নিঃশব্দে ডিফল্ট ৮ হয়ে যেত (আসল বাগ — পরীক্ষায় ধরা পড়েছে)।
const envInt = (name, def, min = 0) => {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return def;
    const n = Number(raw);
    return Number.isInteger(n) && n >= min ? n : def;
};

const config = {
    maxRows: {
        excel: envInt('EXPORT_MAX_ROWS_EXCEL', 100000, 1),
        pdf:   envInt('EXPORT_MAX_ROWS_PDF',   20000,  1),
    },
    maxConcurrent: envInt('EXPORT_MAX_CONCURRENT', 2, 1),     // একসাথে চলা ভারী এক্সপোর্ট (অন্তত ১)
    maxWaiting:    envInt('EXPORT_MAX_WAITING',    8, 0),     // অপেক্ষায় থাকা সর্বোচ্চ; ০ = কেউ অপেক্ষা করবে না
    waitTimeoutMs: envInt('EXPORT_WAIT_TIMEOUT_MS', 30000, 1),
};

let active = 0;
const waiters = [];

const acquire = () => new Promise((resolve, reject) => {
    if (active < config.maxConcurrent) { active++; return resolve(); }
    if (waiters.length >= config.maxWaiting) return reject(new Error('EXPORT_BUSY'));
    const w = { resolve, reject, timer: null };
    w.timer = setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error('EXPORT_BUSY'));
    }, config.waitTimeoutMs);
    waiters.push(w);
});

// অপেক্ষমাণ থাকলে "স্লট" সরাসরি তাকে হস্তান্তর (active অপরিবর্তিত), নইলে মুক্ত
const release = () => {
    const w = waiters.shift();
    if (w) { clearTimeout(w.timer); w.resolve(); }
    else active--;
};

/**
 * @param res       Express response
 * @param kind      'excel' | 'pdf'
 * @param rowCount  কতটা সারি (সীমা যাচাইয়ের জন্য)
 * @param fn        আসল এক্সপোর্ট কাজ
 */
const runExport = async (res, kind, rowCount, fn) => {
    const limit = config.maxRows[kind];
    if (rowCount > limit) {
        logger.warn(`⚠️ ${kind} export প্রত্যাখ্যাত — ${rowCount} সারি (সীমা ${limit})`);
        return res.status(413).json({
            success: false,
            message: `এই রিপোর্টে ${rowCount.toLocaleString('en-US')}টি সারি — ${kind === 'pdf' ? 'PDF' : 'Excel'}-এর সীমা ${limit.toLocaleString('en-US')}টি। তারিখের পরিসর ছোট করে আবার চেষ্টা করুন।`,
        });
    }
    try {
        await acquire();
    } catch {
        return res.status(429).json({
            success: false,
            message: 'এই মুহূর্তে অনেকগুলো রিপোর্ট তৈরি হচ্ছে। কয়েক সেকেন্ড পরে আবার চেষ্টা করুন।',
        });
    }
    try {
        return await fn();
    } finally {
        release();   // ব্যর্থ হলেও স্লট ফেরত — নইলে গেট ধীরে ধীরে বন্ধ হয়ে যেত
    }
};

// সারি-ভিত্তিক ভারী লুপে প্রতি N সারিতে event loop-কে একবার ছেড়ে দাও
const YIELD_EVERY_ROWS = 200;
const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

const stats = () => ({ active, waiting: waiters.length });

module.exports = { runExport, yieldToEventLoop, YIELD_EVERY_ROWS, config, stats };
