// আদায়ের অগ্রাধিকার। ক্রম: ১) ৬০ দিনের বেশি পুরনো ২) ক্রেডিট সীমায়/ছাড়িয়ে ৩) ৩১–৬০ দিন ৪) বাকিরা।
// একই ধাপে বড় অঙ্ক আগে।
const { query } = require('../config/db');
const { todayBD } = require('./cashLedger.service');

const rankCustomers = (rows, today) => rows.map((r) => {
    const amount = Number(r.current_credit);
    const limit = Number(r.credit_limit);
    const age = r.oldest ? Math.floor((Date.parse(today) - Date.parse(r.oldest)) / 86400000) : null;
    let tier = 4, reason = age === null ? 'বয়স অজানা' : `${age} দিন পুরনো`;
    if (age > 60) tier = 1;
    else if (limit > 0 && amount >= limit) { tier = 2; reason = 'ক্রেডিট সীমা পূর্ণ'; }
    else if (age > 30) tier = 3;
    return { id: r.id, name: r.shop_name, phone: r.phone || null, amount, tier, reason, last_paid: r.last_paid || null };
}).sort((a, b) => a.tier - b.tier || b.amount - a.amount);

const getCollectionPriority = async (tenantId) => {
    const { rows } = await query(
        `SELECT c.id, c.shop_name, COALESCE(NULLIF(c.sms_phone, ''), c.whatsapp) AS phone,
                c.current_credit, c.credit_limit,
                (SELECT to_char(MIN(st.date), 'YYYY-MM-DD') FROM sales_transactions st
                  WHERE st.tenant_id = c.tenant_id AND st.customer_id = c.id
                    AND st.credit_used > COALESCE((SELECT SUM(pa.amount) FROM payment_allocations pa
                                                    WHERE pa.sale_id = st.id AND pa.tenant_id = c.tenant_id), 0)) AS oldest,
                to_char(GREATEST(
                    (SELECT MAX(p.payment_date) FROM credit_payments p WHERE p.customer_id = c.id AND p.tenant_id = c.tenant_id),
                    (SELECT MAX((x.created_at AT TIME ZONE 'Asia/Dhaka')::date) FROM collections x
                      WHERE x.customer_id = c.id AND x.tenant_id = c.tenant_id AND x.status <> 'rejected')
                ), 'YYYY-MM-DD') AS last_paid
           FROM customers c
          WHERE c.tenant_id = $1 AND c.is_active IS NOT FALSE AND c.current_credit > 0`,
        [tenantId]);
    return rankCustomers(rows, todayBD());
};

module.exports = { getCollectionPriority, rankCustomers };
