// বছরশেষ বকেয়া নোটিশ — WhatsApp, সকাল ৯:৩০ (ঢাকা)
const cron   = require('node-cron');
const logger = require('../config/logger');
const { query } = require('../config/db');
const { sendPortalWhatsAppMessage, isWhatsAppLikelyDown } = require('../services/portalWhatsapp.service');

const DEADLINE_TEXT = '২৮ ডিসেম্বর ২০২৬';

const SEND_DATES = (process.env.YEAR_END_NOTICE_DATES || '2026-12-22')
    .split(',').map((s) => s.trim()).filter(Boolean);

const bn = (n) => parseFloat(n || 0).toLocaleString('bn-BD');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const todayDhaka = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });

const buildMessage = (c) =>
    `আসসালামু আলাইকুম, সম্মানিত ${c.shop_name || 'গ্রাহক'}।\n\n` +
    `বছর ও মাস শেষ হওয়ায় কোম্পানির ক্লোজিং সময় চলছে। এ কারণে আপনার নিকট কোম্পানির পাওনা ` +
    `বকেয়া *৳${bn(c.current_credit)}* আগামী *${DEADLINE_TEXT}* এর মধ্যে *১০০% পরিশোধ* করা আবশ্যক।\n\n` +
    `অনুগ্রহ করে নির্ধারিত সময়ের মধ্যে সম্পূর্ণ বকেয়া পরিশোধ করে আমাদের সহযোগিতা করুন। ` +
    `পরিশোধ সংক্রান্ত যেকোনো প্রয়োজনে আপনার SR-এর সাথে যোগাযোগ করুন।\n\n` +
    `ধন্যবাদান্তে,\nম্যানেজমেন্ট`;

let running = false;
const sentOn = new Map();

const runYearEndDueNotice = async ({ force = false } = {}) => {
    const date = todayDhaka();
    if (!force && !SEND_DATES.includes(date)) return;
    if (running) return;
    running = true;
    try {
        if (!sentOn.has(date)) sentOn.set(date, new Set());
        const done = sentOn.get(date);
        const { rows } = await query(
            `SELECT id, tenant_id, shop_name, owner_name, whatsapp, current_credit
               FROM customers
              WHERE is_active = true AND current_credit > 0
                AND COALESCE(TRIM(whatsapp), '') <> ''
              ORDER BY current_credit DESC`
        );
        logger.info(`📣 [YearEndNotice] ${rows.length} জনকে বার্তা পাঠানো হবে (${date})`);
        let ok = 0, fail = 0;
        for (const c of rows) {
            if (done.has(c.id)) continue;
            if (isWhatsAppLikelyDown()) {
                logger.warn('⚠️ [YearEndNotice] WhatsApp গেটওয়ে ডাউন — বাকিগুলো বাদ');
                break;
            }
            try {
                const r = await sendPortalWhatsAppMessage(
                    c.whatsapp, buildMessage(c), 'year_end_notice', { tenantId: c.tenant_id });
                if (r && r.success) { ok++; done.add(c.id); } else { fail++; }
            } catch (e) {
                fail++;
                logger.error(`❌ [YearEndNotice] ${c.shop_name}: ${e.message}`);
            }
            await sleep(8000 + Math.floor(Math.random() * 7000));
        }
        logger.info(`✅ [YearEndNotice] সফল: ${ok}, ব্যর্থ: ${fail}`);
    } catch (err) {
        logger.error('❌ [YearEndNotice] Job Error:', err.message);
    } finally {
        running = false;
    }
};

const scheduleYearEndDueNoticeJob = () => {
    cron.schedule('30 9 * * *', () => runYearEndDueNotice(), { timezone: 'Asia/Dhaka' });
    logger.info(`⏰ Year-End Due Notice: সকাল ৯:৩০ (ঢাকা) — তারিখ: ${SEND_DATES.join(', ')}`);
};

module.exports = { scheduleYearEndDueNoticeJob, runYearEndDueNotice };
