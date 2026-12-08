// দিন বন্ধ (day close): ওই দিন শেষের ব্যালেন্স জমাট করা। বন্ধ দিনে নতুন এন্ট্রি এলে
// ডাটাবেস ট্রিগার (cash_ledger_lock_closed_days) সেটা আজকের তারিখে বসায় — তাই বন্ধ দিনের অংক আর বদলায় না।
const { query, withTransaction } = require('../config/db');
const { ACCOUNTS, todayBD, ledgerStart } = require('./cashLedger.service');

const round2 = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const fail = (message, code) => Object.assign(new Error(message), { code });
const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
    && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const addDays = (ymd, n) => new Date(new Date(`${ymd}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);

const lastClosedDate = async (runner, tenantId) => {
    const r = await runner.query('SELECT max(close_date) AS d FROM cash_day_closes WHERE tenant_id = $1', [tenantId]);
    return r.rows[0]?.d ? String(r.rows[0].d).slice(0, 10) : null;
};

/** date পর্যন্ত (সহ) প্রতিটি অ্যাকাউন্টের ব্যালেন্স */
const expectedBalances = async (runner, tenantId, date) => {
    const r = await runner.query(
        `SELECT account, COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END), 0) AS bal
           FROM cash_ledger WHERE tenant_id = $1 AND entry_date <= $2::date GROUP BY account`,
        [tenantId, date]
    );
    const out = Object.fromEntries(ACCOUNTS.map(a => [a, 0]));
    r.rows.forEach(x => { out[x.account] = round2(x.bal); });
    return out;
};

/** বন্ধ হয়নি এমন দিন (গতকাল পর্যন্ত, সর্বোচ্চ ৩১টি) + সাম্প্রতিক বন্ধের তালিকা */
const getStatus = async (tenantId) => {
    const last = await lastClosedDate({ query }, tenantId);
    const today = todayBD();
    const start = last ? addDays(last, 1) : ledgerStart();
    const yesterday = addDays(today, -1);
    const pending = [];
    for (let d = start; d <= yesterday && pending.length < 31; d = addDays(d, 1)) pending.push(d);
    const recent = await query(
        `SELECT c.close_date, c.account, c.expected_balance, c.counted_balance, c.difference, c.note,
                c.closed_by_role, c.closed_at, COALESCE(u.name_bn, u.name_en) AS closed_by_name
           FROM cash_day_closes c LEFT JOIN users u ON u.id = c.closed_by
          WHERE c.tenant_id = $1 AND c.close_date >= (SELECT COALESCE(max(close_date), $2::date) - 13 FROM cash_day_closes WHERE tenant_id = $1)
          ORDER BY c.close_date DESC, c.account`,
        [tenantId, today]
    );
    const byDate = {};
    recent.rows.forEach(r => {
        const d = String(r.close_date).slice(0, 10);
        (byDate[d] = byDate[d] || { date: d, closed_at: r.closed_at, closed_by_name: r.closed_by_name, closed_by_role: r.closed_by_role, accounts: {} });
        byDate[d].accounts[r.account] = {
            expected: round2(r.expected_balance),
            counted: r.counted_balance === null ? null : round2(r.counted_balance),
            difference: r.difference === null ? null : round2(r.difference),
            note: r.note,
        };
    });
    return { last_closed: last, pending_dates: pending, next_closable: pending.length ? pending[0] : null, recent: Object.values(byDate) };
};

const preview = async (tenantId, date) => {
    if (!isYmd(date)) throw fail('তারিখ সঠিক নয়', 'CASH_CLOSE_INVALID');
    return { date, balances: await expectedBalances({ query }, tenantId, date) };
};

/**
 * date পর্যন্ত সব বন্ধ করে। শর্ত: ledgerStart ≤ date < আজ, এবং আগের বন্ধ দিনের পরে।
 * counts = { cash: 1234.5, ... } (ঐচ্ছিক). ফারাক থাকলে নোট বাধ্যতামূলক।
 * লেজার SHARE লকে রেখে ব্যালেন্স গোনা হয় — যাতে গোনার মাঝখানে নতুন এন্ট্রি না ঢোকে।
 */
const closeDay = async (tenantId, { date, counts = {}, note = null, userId = null, role = null }) => {
    if (!isYmd(date)) throw fail('তারিখ সঠিক নয়', 'CASH_CLOSE_INVALID');
    if (date >= todayBD()) throw fail('আজকের দিন শেষ না হওয়া পর্যন্ত বন্ধ করা যাবে না। শুধু আগের দিন বন্ধ করা যায়।', 'CASH_CLOSE_INVALID');
    if (date < ledgerStart()) throw fail(`হিসাব শুরুর (${ledgerStart()}) আগের তারিখ বন্ধ করা যায় না।`, 'CASH_CLOSE_INVALID');
    const cleanNote = note ? String(note).trim().slice(0, 500) : null;

    const parsed = {};
    for (const [acc, v] of Object.entries(counts || {})) {
        if (!ACCOUNTS.includes(acc)) throw fail('অ্যাকাউন্ট সঠিক নয়', 'CASH_CLOSE_INVALID');
        if (v === '' || v === null || v === undefined) continue;
        const n = parseFloat(v);
        if (!Number.isFinite(n) || Math.abs(n) > 1e9) throw fail('গোনা টাকার অংক সঠিক নয়', 'CASH_CLOSE_INVALID');
        parsed[acc] = round2(n);
    }

    return withTransaction(async (client) => {
        await client.query('LOCK TABLE cash_ledger IN SHARE MODE');
        const last = await lastClosedDate(client, tenantId);
        if (last && date <= last) throw fail(`${last} পর্যন্ত আগেই বন্ধ করা আছে।`, 'CASH_CLOSE_CONFLICT');

        const expected = await expectedBalances(client, tenantId, date);
        const rowsOut = [];
        let hasDiff = false;
        for (const acc of ACCOUNTS) {
            const counted = acc in parsed ? parsed[acc] : null;
            const diff = counted === null ? null : round2(counted - expected[acc]);
            if (diff !== null && diff !== 0) hasDiff = true;
            rowsOut.push({ acc, expected: expected[acc], counted, diff });
        }
        if (hasDiff && (!cleanNote || cleanNote.length < 5)) {
            throw fail('গোনা টাকা আর খাতার ব্যালেন্সে ফারাক আছে — কারণ লিখুন (কমপক্ষে ৫ অক্ষর)।', 'CASH_CLOSE_INVALID');
        }
        for (const r of rowsOut) {
            await client.query(
                `INSERT INTO cash_day_closes (tenant_id, close_date, account, expected_balance, counted_balance, difference, note, closed_by, closed_by_role)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
                [tenantId, date, r.acc, r.expected, r.counted, r.diff, cleanNote, userId, role]
            );
        }
        return { date, accounts: rowsOut, has_difference: hasDiff };
    });
};

module.exports = { getStatus, preview, closeDay, expectedBalances, lastClosedDate, addDays };
