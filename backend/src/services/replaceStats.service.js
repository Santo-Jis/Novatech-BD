// ============================================================
// replaceStats.service.js — সিস্টেমের হিসাব করা "আসল" রিপ্লেসমেন্ট হার
//
// ⚠️ এটা শুধু তথ্য। লাভ/মার্জিনের হিসাবে ঢোকে না — সেখানে অ্যাডমিনের বসানো
//    products.expected_replace_pct-ই ব্যবহার হয়। এখান থেকে কিছু লেখাও হয় না।
//
// হার = গত N মাসে গ্যারান্টি-রিপ্লেসের পিস ÷ গত N মাসে বিক্রিত পিস × ১০০
//   • বিক্রি: sales_transactions.items (jsonb) — product_id ও qty
//   • রিপ্লেস: return_requests (type=replacement, কারণ damaged/other,
//     স্ট্যাটাস pending/approved/completed — rejected ধরা হয় না; warranty.service-এর নিয়মের সাথে মিল)
//
// সীমাবদ্ধতা (ইচ্ছাকৃতভাবে মেনে নেওয়া): রিপ্লেস অনেক সময় আগের বিক্রির পণ্যের হয়
// এবং দোকানদারের বিক্রি সিস্টেমে নেই — তাই এটা নিখুঁত নয়, মোটামুটি নির্দেশক।
// ============================================================

const WINDOW_MONTHS = 12;
const MIN_SOLD_QTY  = 100;                         // এর কম বিক্রিতে হার দেখানো হয় না
const WARRANTY_REASONS = ['damaged', 'other'];
const CLAIM_STATUSES   = ['pending', 'approved', 'completed'];

const _items = (v) => {
    let a = v;
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = []; } }
    return Array.isArray(a) ? a : [];
};

// নির্দিষ্ট পণ্যের মোট পিস (একাধিক সারি/লাইন যোগ করে)
function sumQty(rows, productId) {
    const want = String(productId);
    let total = 0;
    for (const r of rows) {
        for (const it of _items(r.items)) {
            if (!it || it.product_id == null || String(it.product_id) !== want) continue;
            const q = parseInt(it.qty, 10);
            if (q > 0) total += q;
        }
    }
    return total;
}

// বিশুদ্ধ হিসাব — DB ছাড়া টেস্ট করা যায়
function computeReplaceStats({ soldQty, replacedQty, monthsWindow = WINDOW_MONTHS, minSold = MIN_SOLD_QTY }) {
    const sold = Number(soldQty) || 0;
    const repl = Number(replacedQty) || 0;
    const base = { window_months: monthsWindow, sold_qty: sold, replaced_qty: repl, min_sold_qty: minSold };
    if (sold < minSold) return { ...base, enough_data: false, rate_pct: null };
    return { ...base, enough_data: true, rate_pct: Math.round((repl / sold) * 10000) / 100 };   // ২ দশমিক
}

// runQuery(sql, params) → { rows }  (টেস্টে মক করা যায়)
async function getReplaceStats(runQuery, { tenantId, productId, monthsWindow = WINDOW_MONTHS }) {
    const [salesRes, replRes] = await Promise.all([
        runQuery(
            `SELECT items FROM sales_transactions
             WHERE tenant_id = $1
               AND date >= (CURRENT_DATE - ($2::int * INTERVAL '1 month'))
               AND items::text LIKE '%' || $3::text || '%'`,
            [tenantId, monthsWindow, String(productId)]
        ),
        runQuery(
            `SELECT items FROM return_requests
             WHERE tenant_id = $1 AND type = 'replacement'
               AND reason = ANY($2::text[]) AND status = ANY($3::text[])
               AND created_at >= (NOW() - ($4::int * INTERVAL '1 month'))
               AND items::text LIKE '%' || $5::text || '%'`,
            [tenantId, WARRANTY_REASONS, CLAIM_STATUSES, monthsWindow, String(productId)]
        ),
    ]);
    return computeReplaceStats({
        soldQty: sumQty(salesRes.rows, productId),
        replacedQty: sumQty(replRes.rows, productId),
        monthsWindow,
    });
}

module.exports = { getReplaceStats, computeReplaceStats, sumQty, WINDOW_MONTHS, MIN_SOLD_QTY };
