// ============================================================
// Accounting Phase 4e — আদায় যাচাই তালিকা (শুধু পড়া)
//   submitted = SR হিসাব জমা দিয়েছে, admin/accountant-এর যাচাই বাকি
//   pending   = SR এখনো দিনশেষের হিসাব (settlement) জমা দেয়নি
//   যাচাই/বাতিল নিজে করে আগের API: PATCH /api/collections/:id/verify
// ============================================================
const fail = (message, code = 'COLLECTION_REVIEW_ERROR', status = 400) => Object.assign(new Error(message), { code, status });

const listForReview = async (client, tenantId, status = 'submitted') => {
    if (!['submitted', 'pending'].includes(status)) throw fail('status হতে হবে submitted বা pending।', 'BAD_STATUS');
    const r = await client.query(
        `SELECT c.id, c.amount::float AS amount, c.payment_mode, c.status, c.settlement_id, c.note,
                to_char((c.created_at AT TIME ZONE 'Asia/Dhaka')::date, 'YYYY-MM-DD') AS date,
                c.sr_id, COALESCE(u.name_bn, u.name_en) AS sr_name,
                cu.shop_name, cu.owner_name,
                (CURRENT_DATE - (c.created_at AT TIME ZONE 'Asia/Dhaka')::date) AS age_days
           FROM collections c
           LEFT JOIN users u ON u.id = c.sr_id
           LEFT JOIN customers cu ON cu.id = c.customer_id
          WHERE c.tenant_id = $1 AND c.status = $2
          ORDER BY c.created_at ASC`, [tenantId, status]);
    const total = r.rows.reduce((s, x) => s + x.amount, 0);
    return { status, count: r.rows.length, total: Math.round(total * 100) / 100, rows: r.rows };
};

const counts = async (client, tenantId) => {
    const r = await client.query(
        `SELECT status, COUNT(*)::int AS n, COALESCE(SUM(amount),0)::float AS amt
           FROM collections WHERE tenant_id = $1 AND status IN ('submitted','pending') GROUP BY status`, [tenantId]);
    const out = { submitted: { n: 0, amt: 0 }, pending: { n: 0, amt: 0 } };
    r.rows.forEach(x => { out[x.status] = { n: x.n, amt: x.amt }; });
    return out;
};

module.exports = { listForReview, counts };
