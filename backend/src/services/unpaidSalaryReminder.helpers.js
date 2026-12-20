// ============================================================
// অপরিশোধিত বেতনের রিমাইন্ডার — হিসাব ও বার্তা তৈরির pure helper
// (কোনো DB/নেটওয়ার্ক নির্ভরতা নেই, তাই সহজে টেস্ট করা যায়)
// ============================================================

const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
const BN_MONTHS = [
    'জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন',
    'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'
];

const MAX_NAMES = 10;

const toBn = (value) => String(value).replace(/\d/g, d => BN_DIGITS[d]);

const formatMoney = (n) => `৳${toBn(Math.round(Number(n) || 0).toLocaleString('en-US'))}`;

// Asia/Dhaka অনুযায়ী এখনকার বছর, মাস, দিন, ঘণ্টা
const dhakaParts = (now = new Date()) => {
    const s = now.toLocaleString('en-CA', {
        timeZone: 'Asia/Dhaka', hour12: false,
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit'
    });
    // "2026-12-19, 22"
    const [datePart, hourPart] = s.split(', ');
    const [year, month, day] = datePart.split('-').map(Number);
    return { year, month, day, hour: parseInt(hourPart, 10) % 24 };
};

// গত মাস (যে মাসের বেতন এখন পাওনা)
const previousMonth = (year, month) =>
    month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };

// বেতনের তারিখ সেটিং পড়া: ১–২৮-এর বাইরে বা ভুল হলে ১০
const parseDueDay = (value) => {
    const n = parseInt(value, 10);
    return Number.isInteger(n) && n >= 1 && n <= 28 ? n : 10;
};

// আজ রিমাইন্ডার পাঠানোর সময় হয়েছে কিনা: বেতনের তারিখ এসেছে এবং সকাল ১০টা পার হয়েছে
const shouldRemind = ({ day, hour }, dueDay) => day >= dueDay && hour >= 10;

// বেতনের তারিখের ৫ দিন পরেও বাকি থাকলে জরুরি
const isUrgent = (day, dueDay) => day >= dueDay + 5;

const monthLabel = (year, month) => `${BN_MONTHS[month - 1]} ${toBn(year)}`;

// rows: [{ name, net }] — বার্তার শিরোনাম ও বডি
const buildMessage = ({ year, month, rows }) => {
    const label = monthLabel(year, month);
    const total = rows.reduce((sum, r) => sum + (Number(r.net) || 0), 0);
    const shown = rows.slice(0, MAX_NAMES).map(r => `${r.name} (${formatMoney(r.net)})`);
    const extra = rows.length - shown.length;

    const names = shown.join(', ') + (extra > 0 ? ` এবং আরও ${toBn(extra)} জন` : '');
    return {
        title: `💰 বেতন বাকি — ${label}`,
        body: `${label} মাসের বেতন এখনো পরিশোধ হয়নি: ${names}। মোট ${toBn(rows.length)} জন, আনুমানিক ${formatMoney(total)}। বেতন শীট থেকে পরিশোধ করুন।`
    };
};

module.exports = {
    dhakaParts, previousMonth, parseDueDay, shouldRemind, isUrgent,
    monthLabel, buildMessage, formatMoney, toBn
};
