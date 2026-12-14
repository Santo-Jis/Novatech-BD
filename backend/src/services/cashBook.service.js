// ক্যাশ-বুক: লেজারের এন্ট্রির তালিকা, চলতি ব্যালেন্স ও CSV।
// শুধু পড়ে — লেখা হয় cashLedger.service-এর postCash/reverseCash দিয়ে।
const { query } = require('../config/db');
const { ACCOUNTS, CATEGORIES } = require('./cashLedger.service');

const round2 = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const fail = (message, code) => Object.assign(new Error(message), { code });
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())
    && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const CATEGORY_LABELS = {
    cash_sale: 'নগদ বিক্রি', collection: 'বাকি আদায় (SR)', credit_payment: 'বাকি পরিশোধ',
    shortage_payment: 'SR ঘাটতি পরিশোধ', expense: 'খরচ', supplier_payment: 'সাপ্লায়ার পেমেন্ট',
    salary: 'বেতন', salary_advance: 'অগ্রিম বেতন', opening: 'শুরুর ব্যালেন্স', adjustment: 'ম্যানুয়াল অ্যাডজাস্টমেন্ট', sr_settlement: 'SR সেটেলমেন্ট',
    person_lend: 'ব্যক্তিকে ধার', person_repay: 'ব্যক্তির ফেরত',
    sales_refund: 'বিক্রয় ফেরত (নগদ)',
    person_borrow: 'ব্যক্তির কাছ থেকে ধার', person_payback: 'ধার ফেরত দেওয়া',
};

const MAX_CSV_ROWS = 20000;

/**
 * @returns {{opening, total_in, total_out, closing, rows, total}}
 *  opening = from-এর আগের সব এন্ট্রির নেট; closing = opening + in − out + স্থানান্তর ঢোকা − স্থানান্তর বেরোনো (to পর্যন্ত, ক্যাটাগরি ফিল্টার ছাড়া); in/out-এ SR সেটেলমেন্ট স্থানান্তর (sr_settlement) নেই, সেটা transfer_in/out-এ
 *  চলতি ব্যালেন্স (balance_after) সবসময় পুরো অ্যাকাউন্টের — ক্যাটাগরি ফিল্টার দিলেও সঠিক থাকে।
 */
const listEntries = async (tenantId, { account = 'cash', from, to, category = null, limit = 50, offset = 0 } = {}) => {
    if (!tenantId) throw fail('tenantId দরকার', 'CASH_BOOK_INVALID');
    if (!ACCOUNTS.includes(account)) throw fail('অ্যাকাউন্ট সঠিক নয়', 'CASH_BOOK_INVALID');
    if (!isYmd(from) || !isYmd(to)) throw fail('তারিখ সঠিক নয়', 'CASH_BOOK_INVALID');
    if (from > to) throw fail('শুরুর তারিখ শেষের তারিখের পরে হতে পারে না', 'CASH_BOOK_INVALID');
    if (category && !CATEGORIES.includes(category)) throw fail('ক্যাটাগরি সঠিক নয়', 'CASH_BOOK_INVALID');

    const sum = await query(
        `SELECT
            COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END) FILTER (WHERE entry_date < $3::date), 0) AS opening,
            COALESCE(SUM(amount) FILTER (WHERE direction='in'  AND category <> 'sr_settlement' AND entry_date >= $3::date AND entry_date <= $4::date), 0) AS total_in,
            COALESCE(SUM(amount) FILTER (WHERE direction='out' AND category <> 'sr_settlement' AND entry_date >= $3::date AND entry_date <= $4::date), 0) AS total_out,
            COALESCE(SUM(amount) FILTER (WHERE direction='in'  AND category = 'sr_settlement' AND entry_date >= $3::date AND entry_date <= $4::date), 0) AS transfer_in,
            COALESCE(SUM(amount) FILTER (WHERE direction='out' AND category = 'sr_settlement' AND entry_date >= $3::date AND entry_date <= $4::date), 0) AS transfer_out
           FROM cash_ledger WHERE tenant_id = $1 AND account = $2 AND entry_date <= $4::date`,
        [tenantId, account, from, to]
    );
    const opening  = round2(sum.rows[0].opening);
    const totalIn  = round2(sum.rows[0].total_in);
    const totalOut = round2(sum.rows[0].total_out);
    // SR সেটেলমেন্টের স্থানান্তর (নগদ ↔ SR-এর হাতে) আসল আয়-ব্যয় নয় — আলাদা দেখানো হয়
    const transferIn  = round2(sum.rows[0].transfer_in);
    const transferOut = round2(sum.rows[0].transfer_out);

    // চলতি ব্যালেন্স: from থেকে to-র সব এন্ট্রির ওপর window, তারপর ক্যাটাগরি/পাতা ছাঁকা
    const rowsRes = await query(
        `WITH ranged AS (
            SELECT l.*, $5::numeric + SUM(CASE WHEN l.direction='in' THEN l.amount ELSE -l.amount END)
                        OVER (ORDER BY l.entry_date, l.created_at, l.id) AS balance_after
              FROM cash_ledger l
             WHERE l.tenant_id = $1 AND l.account = $2 AND l.entry_date >= $3::date AND l.entry_date <= $4::date
         )
         SELECT r.id, r.entry_date, r.created_at, r.account, r.direction, r.amount, r.category, r.source_table, r.source_id,
                r.revision, r.reverses_id, r.note, r.balance_after,
                COALESCE(u.name_bn, u.name_en) AS created_by_name,
                COALESCE(w.name_bn, w.name_en) AS worker_name,
                (r.category = 'adjustment' AND r.reverses_id IS NULL
                   AND NOT EXISTS (SELECT 1 FROM cash_ledger x WHERE x.reverses_id = r.id)) AS can_reverse,
                COUNT(*) OVER () AS total_rows
           FROM ranged r
           LEFT JOIN users u ON u.id = r.created_by
           LEFT JOIN users w ON w.id = r.worker_id
          WHERE ($6::text IS NULL OR r.category = $6)
          ORDER BY r.entry_date DESC, r.created_at DESC, r.id DESC
          LIMIT $7 OFFSET $8`,
        [tenantId, account, from, to, opening, category, limit, offset]
    );

    return {
        opening, total_in: totalIn, total_out: totalOut, transfer_in: transferIn, transfer_out: transferOut,
        closing: round2(opening + totalIn - totalOut + transferIn - transferOut),
        rows: rowsRes.rows.map(r => ({
            ...r,
            amount: round2(r.amount), balance_after: round2(r.balance_after),
            entry_date: String(r.entry_date).slice(0, 10),
            category_label: CATEGORY_LABELS[r.category] || r.category,
            is_reversal: !!r.reverses_id,
            total_rows: undefined,
        })),
        total: rowsRes.rows.length ? parseInt(rowsRes.rows[0].total_rows, 10) : 0,
    };
};

// Excel-এ সূত্র হিসেবে চলে এমন ঘর (=, +, -, @) আটকাতে সামনে ' বসে
const csvCell = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** পুরো সময়কাল (ক্যাটাগরি সহ/ছাড়া) পুরনো→নতুন ক্রমে CSV টেক্সট; Excel-এ বাংলা ঠিক রাখতে BOM */
const buildCsv = async (tenantId, opts) => {
    const r = await listEntries(tenantId, { ...opts, limit: MAX_CSV_ROWS, offset: 0 });
    const head = ['তারিখ', 'সময়', 'অ্যাকাউন্ট', 'ধরন', 'বিবরণ', 'ঢোকা', 'বেরোনো', 'ব্যালেন্স', 'এন্ট্রি করেছেন'];
    const lines = [head.map(csvCell).join(',')];
    lines.push(['', '', opts.account || 'cash', 'শুরুর ব্যালেন্স (পিছনের তারিখ পর্যন্ত)', '', '', '', r.opening, ''].map(csvCell).join(','));
    [...r.rows].reverse().forEach(x => {
        const time = new Date(x.created_at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dhaka', hour: '2-digit', minute: '2-digit' });
        const label = x.is_reversal ? `${x.category_label} (উল্টো এন্ট্রি)` : x.category_label;
        lines.push([
            x.entry_date, time, x.account, label, [x.worker_name ? `SR: ${x.worker_name}` : '', x.note || ''].filter(Boolean).join(' — '),
            x.direction === 'in' ? x.amount : '', x.direction === 'out' ? x.amount : '', x.balance_after, x.created_by_name || '',
        ].map(csvCell).join(','));
    });
    lines.push(['', '', '', 'মোট (স্থানান্তর বাদে)', '', r.total_in, r.total_out, '', ''].map(csvCell).join(','));
    lines.push(['', '', '', 'SR সেটেলমেন্ট স্থানান্তর', '', r.transfer_in, r.transfer_out, r.closing, ''].map(csvCell).join(','));
    return { csv: '﻿' + lines.join('\r\n') + '\r\n', truncated: r.total > MAX_CSV_ROWS };
};

module.exports = { listEntries, buildCsv, csvCell, CATEGORY_LABELS, MAX_CSV_ROWS };
