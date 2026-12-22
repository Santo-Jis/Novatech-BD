// সাইনআপের WhatsApp OTP — প্ল্যাটফর্মের গেটওয়ে থেকে যায় (কোম্পানি তখনো তৈরি হয়নি, তাই wallet চার্জ নেই)
const crypto = require('crypto');
const { getRedisClient } = require('../config/redis');
const whatsapp = require('./whatsappGateway.service');

const TTL = 10 * 60;      // OTP-র মেয়াদ (সেকেন্ড)
const COOLDOWN = 60;      // আবার পাঠানোর বিরতি
const MAX_PER_HOUR = 5;
const MAX_ATTEMPTS = 5;
const busy = new Set();   // একই নম্বরে একসাথে অনেক অনুমান আটকায় (একটি instance)

const isRequired = () => process.env.SIGNUP_OTP_REQUIRED !== 'false';
const isBdMobile = (p) => /^01[3-9]\d{8}$/.test(p);
const hash = (phone, otp) => crypto.createHash('sha256').update(`${phone}:${otp}`).digest('hex');
const fail = (status, message) => ({ ok: false, status, message });

const read = async (redis, key) => {
    const v = await redis.get(key);
    return v ? JSON.parse(v) : null;
};

const sendSignupOtp = async (phone) => {
    if (busy.has(phone)) return fail(429, 'একটু অপেক্ষা করুন।');
    busy.add(phone);
    try {
        const redis = await getRedisClient();
        const now = Date.now();
        const log = (await read(redis, `signup_otp_log:${phone}`) || []).filter((t) => now - t < 3600_000);
        if (log.length && now - log[log.length - 1] < COOLDOWN * 1000) return fail(429, '১ মিনিট পরে আবার চেষ্টা করুন।');
        if (log.length >= MAX_PER_HOUR) return fail(429, 'অনেকবার চেষ্টা হয়েছে। ১ ঘণ্টা পরে আবার করুন।');

        const otp = String(crypto.randomInt(100000, 1000000));
        const sent = await whatsapp.sendText({
            to: `88${phone}`,
            body: `ZovoriX সাইনআপ কোড: ${otp}\n১০ মিনিট পর্যন্ত কাজ করবে। কাউকে জানাবেন না।`,
            type: 'signup_otp',
        });
        if (!sent?.success) return fail(503, 'WhatsApp-এ কোড পাঠানো যায়নি। নম্বরটি দেখে আবার চেষ্টা করুন।');

        await redis.set(`signup_otp:${phone}`, JSON.stringify({ h: hash(phone, otp), tries: 0, exp: now + TTL * 1000 }), { EX: TTL });
        await redis.set(`signup_otp_log:${phone}`, JSON.stringify([...log, now]), { EX: 3600 });
        return { ok: true };
    } finally {
        busy.delete(phone);
    }
};

const verifySignupOtp = async (phone, otp) => {
    if (busy.has(phone)) return fail(429, 'একটু অপেক্ষা করুন।');
    busy.add(phone);
    try {
        const redis = await getRedisClient();
        const key = `signup_otp:${phone}`;
        const rec = await read(redis, key);
        if (!rec || Date.now() > rec.exp) return fail(400, 'কোডের মেয়াদ শেষ বা পাঠানো হয়নি। নতুন কোড নিন।');
        if (rec.tries >= MAX_ATTEMPTS) return fail(429, 'অনেকবার ভুল হয়েছে। নতুন কোড নিন।');
        if (hash(phone, String(otp || '').trim()) !== rec.h) {
            rec.tries += 1;
            await redis.set(key, JSON.stringify(rec), { EX: Math.max(1, Math.ceil((rec.exp - Date.now()) / 1000)) });
            return fail(400, 'ভুল কোড।');
        }
        return { ok: true };
    } finally {
        busy.delete(phone);
    }
};

const clearSignupOtp = async (phone) => (await getRedisClient()).del(`signup_otp:${phone}`);

module.exports = { sendSignupOtp, verifySignupOtp, clearSignupOtp, isRequired, isBdMobile };
