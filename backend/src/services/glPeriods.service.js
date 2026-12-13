// ============================================================
// Accounting Phase 4d — মাস বন্ধ (Period Close)
//   বন্ধ মাসে কোনো জার্নাল পোস্ট/উল্টানো যায় না (postJournal আগে থেকেই 'open' ছাড়া আটকায়)।
//   নিয়ম: মাস শেষ হতে হবে · ড্রাফট জার্নাল থাকবে না · আগের মাসগুলো আগে বন্ধ · খোলার সময় সবচেয়ে পরের বন্ধ মাস আগে।
//   অটো-পোস্টিং বন্ধ মাসে পড়লে ব্যর্থতা-তালিকায় জমে; মাস খুলে "আবার চেষ্টা" করা যায়।
// ============================================================
const accounting = require('./accounting.service');

const fail = (message, code = 'PERIOD_ERROR', status = 400) => Object.assign(new Error(message), { code, status });

const overview = async (client, tenantId) => {
    const r = await client.query(
        `SELECT p.id, p.name, p.fiscal_year, to_char(p.start_date,'YYYY-MM-DD') AS start_date,
                to_char(p.end_date,'YYYY-MM-DD') AS end_date, p.status, p.closed_at,
                COUNT(j.id) FILTER (WHERE j.status = 'posted')::int AS posted_count,
                COUNT(j.id) FILTER (WHERE j.status = 'draft')::int  AS draft_count
           FROM gl_periods p LEFT JOIN gl_journals j ON j.period_id = p.id AND j.tenant_id = p.tenant_id
          WHERE p.tenant_id = $1
          GROUP BY p.id ORDER BY p.start_date DESC`, [tenantId]);
    return r.rows;
};

const lockPeriod = async (client, tenantId, id) => {
    const r = await client.query(
        `SELECT id, name, status, to_char(start_date,'YYYY-MM-DD') AS start_date, to_char(end_date,'YYYY-MM-DD') AS end_date
           FROM gl_periods WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id]);
    if (!r.rows[0]) throw fail('পিরিয়ড পাওয়া যায়নি।', 'NOT_FOUND', 404);
    return r.rows[0];
};

const closePeriod = async (client, tenantId, id, userId) => {
    const p = await lockPeriod(client, tenantId, id);
    if (p.status !== 'open') throw fail(`${p.name} আগেই বন্ধ।`, 'ALREADY_CLOSED', 409);
    if (p.end_date >= accounting.todayBD()) throw fail(`${p.name} এখনো শেষ হয়নি — মাস শেষ হলে বন্ধ করুন।`, 'PERIOD_NOT_ENDED', 409);
    const earlier = (await client.query(
        `SELECT name FROM gl_periods WHERE tenant_id = $1 AND start_date < $2 AND status = 'open' ORDER BY start_date LIMIT 1`,
        [tenantId, p.start_date])).rows[0];
    if (earlier) throw fail(`আগের মাস ${earlier.name} এখনো খোলা — আগে সেটি বন্ধ করুন।`, 'EARLIER_OPEN', 409);
    const drafts = (await client.query(
        `SELECT COUNT(*)::int AS n FROM gl_journals WHERE tenant_id = $1 AND period_id = $2 AND status = 'draft'`, [tenantId, id])).rows[0].n;
    if (drafts > 0) throw fail(`${p.name}-এ ${drafts}টি ড্রাফট জার্নাল আছে — আগে পোস্ট বা মুছে দিন।`, 'HAS_DRAFTS', 409);
    await client.query(`UPDATE gl_periods SET status = 'closed', closed_by = $3, closed_at = NOW() WHERE tenant_id = $1 AND id = $2`, [tenantId, id, userId || null]);
    return { id, name: p.name, status: 'closed' };
};

const reopenPeriod = async (client, tenantId, id, userId, reason) => {
    const p = await lockPeriod(client, tenantId, id);
    if (p.status !== 'closed') throw fail(`${p.name} বন্ধ নয়।`, 'NOT_CLOSED', 409);
    if (!reason || String(reason).trim().length < 3) throw fail('মাস খোলার কারণ লিখুন।', 'REASON_REQUIRED');
    const later = (await client.query(
        `SELECT name FROM gl_periods WHERE tenant_id = $1 AND start_date > $2 AND status = 'closed' ORDER BY start_date DESC LIMIT 1`,
        [tenantId, p.start_date])).rows[0];
    if (later) throw fail(`পরের মাস ${later.name} বন্ধ আছে — আগে সেটি খুলুন (সবচেয়ে নতুন বন্ধ মাস আগে)।`, 'LATER_CLOSED', 409);
    await client.query(`UPDATE gl_periods SET status = 'open', closed_by = NULL, closed_at = NULL WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    return { id, name: p.name, status: 'open', reason: String(reason).trim().slice(0, 300) };
};

module.exports = { overview, closePeriod, reopenPeriod };
