// বছরশেষ বকেয়া নোটিশ — WhatsApp, ২২–৩১ ডিসেম্বর প্রতিদিন
// শুধু বাকি > MIN_DUE এবং WhatsApp নম্বর আছে এমন কাস্টমার।
// সবাইকে একসাথে নয় — ৯:৩০ থেকে WINDOW_MIN মিনিটের জানালায় আলাদা আলাদা এলোমেলো সময়ে।
const cron   = require('node-cron');
const logger = require('../config/logger');
const { query } = require('../config/db');
const { sendPortalWhatsAppMessage, isWhatsAppLikelyDown } = require('../services/portalWhatsapp.service');

const START_DATE    = process.env.YEAR_END_NOTICE_START || '2026-12-22';
const END_DATE      = process.env.YEAR_END_NOTICE_END   || '2026-12-31';
const MIN_DUE       = Number(process.env.YEAR_END_NOTICE_MIN_DUE || 200);
const WINDOW_MIN    = Number(process.env.YEAR_END_NOTICE_WINDOW_MIN || 180);
const MIN_GAP_MS    = 90 * 1000;
const DEADLINE_DATE = '2026-12-25';
const DEADLINE_TEXT = '২৫ ডিসেম্বর ২০২৬';

const bn = (n) => parseFloat(n || 0).toLocaleString('bn-BD');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const todayDhaka = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const buildMessage = (c, date) => {
    if (date <= DEADLINE_DATE) {
        return `আসসালামু আলাইকুম, সম্মানিত ${c.shop_name || 'গ্রাহক'}।\n\n` +
            `বছর ও মাস শেষ হওয়ায় কোম্পানির ক্লোজিং সময় চলছে। এ কারণে আপনার নিকট কোম্পানির পাওনা ` +
            `বকেয়া *৳${bn(c.current_credit)}* আগামী *${DEADLINE_TEXT}* এর মধ্যে *১০০% পরিশোধ* করা আবশ্যক।\n\n` +
            `অনুগ্রহ করে নির্ধারিত সময়ের মধ্যে সম্পূর্ণ বকেয়া পরিশোধ করে আমাদের সহযোগিতা করুন। ` +
            `পরিশোধ সংক্রান্ত যেকোনো প্রয়োজনে আপনার SR-এর সাথে যোগাযোগ করুন।\n\n` +
            `ধন্যবাদান্তে,\nম্যানেজমেন্ট`;
    }
    return `আসসালামু আলাইকুম, সম্মানিত ${c.shop_name || 'গ্রাহক'}।\n\n` +
        `কোম্পানির ক্লোজিং সময় চলমান থাকায় বকেয়া পরিশোধের জন্য নির্ধারিত সময় (${DEADLINE_TEXT}) অতিক্রান্ত হয়েছে, ` +
        `কিন্তু আপনার নিকট কোম্পানির পাওনা বকেয়া *৳${bn(c.current_credit)}* এখনো অপরিশোধিত রয়েছে।\n\n` +
        `অনুগ্রহ করে *আজই সম্পূর্ণ বকেয়া ১০০% পরিশোধ* করে আমাদের সহযোগিতা করুন। ` +
        `পরিশোধ সংক্রান্ত যেকোনো প্রয়োজনে আপনার SR-এর সাথে যোগাযোগ করুন।\n\n` +
        `ধন্যবাদান্তে,\nম্যানেজমেন্ট`;
};

let running = false;
const sentOn = new Map();

const runYearEndDueNotice = async ({ force = false, windowMin = WINDOW_MIN } = {}) => {
    const date = todayDhaka();
    if (!force && (date < START_DATE || date > END_DATE)) return;
    if (running) return;
    running = true;
    try {
        if (!sentOn.has(date)) sentOn.set(date, new Set());
        const done = sentOn.get(date);

        const { rows } = await query(
            `SELECT id FROM customers
              WHERE is_active = true AND current_credit > $1
                AND COALESCE(TRIM(whatsapp), '') <> ''`, [MIN_DUE]
        );
        const ids = shuffle(rows.map((r) => r.id)).filter((id) => !done.has(id));

        // প্রত্যেকের জন্য আলাদা এলোমেলো সময় (জানালার ভেতরে), পরপর ন্যূনতম ফাঁক বজায় রেখে
        const windowMs = windowMin * 60 * 1000;
        const offsets = ids.map(() => Math.random() * windowMs).sort((a, b) => a - b);
        for (let i = 1; i < offsets.length; i++) offsets[i] = Math.max(offsets[i], offsets[i - 1] + MIN_GAP_MS);

        logger.info(`📣 [YearEndNotice] ${ids.length} জন, জানালা ${windowMin} মিনিট (${date})`);
        const t0 = Date.now();
        let ok = 0, fail = 0, skipped = 0, streak = 0;

        for (let i = 0; i < ids.length; i++) {
            const wait = t0 + offsets[i] - Date.now();
            if (wait > 0) await sleep(wait);

            if (streak >= 4) {
                logger.warn('⚠️ [YearEndNotice] WhatsApp গেটওয়ে ডাউন — বাকিগুলো বাদ');
                break;
            }
            try {
                // পাঠানোর ঠিক আগে নতুন করে বাকি যাচাই — ইতিমধ্যে পরিশোধ করলে বাদ
                const { rows: cur } = await query(
                    `SELECT id, tenant_id, shop_name, owner_name, whatsapp, current_credit
                       FROM customers
                      WHERE id = $1 AND is_active = true AND current_credit > $2
                        AND COALESCE(TRIM(whatsapp), '') <> ''`, [ids[i], MIN_DUE]);
                if (!cur.length) { skipped++; continue; }
                const c = cur[0];
                const r = await sendPortalWhatsAppMessage(
                    c.whatsapp, buildMessage(c, date), 'year_end_notice', { tenantId: c.tenant_id });
                if (r && r.success) { ok++; streak = 0; done.add(c.id); } else { fail++; streak++; }
            } catch (e) {
                fail++; streak++;
                logger.error(`❌ [YearEndNotice] ${ids[i]}: ${e.message}`);
            }
        }
        logger.info(`✅ [YearEndNotice] সফল: ${ok}, ব্যর্থ: ${fail}, বাদ (পরিশোধিত): ${skipped}`);
    } catch (err) {
        logger.error('❌ [YearEndNotice] Job Error:', err.message);
    } finally {
        running = false;
    }
};

const scheduleYearEndDueNoticeJob = () => {
    cron.schedule('30 9 * * *', () => runYearEndDueNotice(), { timezone: 'Asia/Dhaka' });
    if (process.env.YEAR_END_NOTICE_RUN_NOW === todayDhaka()) setTimeout(() => runYearEndDueNotice({ force: true, windowMin: Number(process.env.YEAR_END_NOTICE_RUN_NOW_WINDOW_MIN || 60) }), 60000);
    logger.info(`⏰ Year-End Due Notice: প্রতিদিন ৯:৩০ থেকে ${WINDOW_MIN} মিনিটের জানালায় (ঢাকা) — ${START_DATE} থেকে ${END_DATE}, বাকি > ৳${MIN_DUE}`);
};

module.exports = { scheduleYearEndDueNoticeJob, runYearEndDueNotice };
