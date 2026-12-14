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

// ============================================================
// ঝুঁকিপূর্ণ পণ্যের তালিকা — অ্যাডমিনের অনুমান বনাম সিস্টেমের হিসাব
//   ⚠️ শুধু তথ্য/সতর্কতা: কিছু লেখে না, লাভের হিসাবও বদলায় না।
// ============================================================
const UNDERESTIMATE_GAP_PP = 2;   // আসল হার অনুমানের চেয়ে এত শতাংশ-পয়েন্ট বেশি হলে "অনুমান কম"

const _n = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const _pct = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
};

// ছাড়ের পর দাম − কেনা দাম − (কেনা দাম × রিপ্লেস% × (১ − সাপ্লায়ার ফেরত%))  (ফ্রন্টএন্ডের সূত্রের সাথে একই)
function riskAdjustedMargin({ price, discount, discountType, cost, replacePct, refundPct }) {
    const p = _n(price), c = _n(cost), d = _n(discount);
    const sell = Math.max(0, p - (discountType === 'percent' ? (p * d) / 100 : d));
    const nominal = sell - c;
    const rp = _pct(replacePct);
    if (rp === null) return { sell, nominal, loss: null, adjusted: null };
    const rf = _pct(refundPct) ?? 0;                      // সেট না থাকলে ০% ফেরত = পুরো ক্ষতি
    const loss = (c * rp / 100) * (1 - rf / 100);
    return { sell, nominal, loss, adjusted: nominal - loss };
}

// বিশুদ্ধ: একটা পণ্যের সারি + আসল পরিসংখ্যান → ঝুঁকি-সারি
function buildRiskRow(prod, stats) {
    const expected = _pct(prod.expected_replace_pct);
    const common = { price: prod.price, discount: prod.discount, discountType: prod.discount_type, cost: prod.cost_price, refundPct: prod.supplier_refund_pct };
    const withExpected = riskAdjustedMargin({ ...common, replacePct: expected });
    const actual = stats.enough_data ? stats.rate_pct : null;
    const withActual = actual === null ? null : riskAdjustedMargin({ ...common, replacePct: actual });

    const flags = [];
    if (withExpected.adjusted !== null && withExpected.adjusted < 0) flags.push('loss_at_estimate');
    if (withActual && withActual.adjusted < 0) flags.push('loss_at_actual');
    if (actual !== null && expected !== null && actual - expected >= UNDERESTIMATE_GAP_PP) flags.push('underestimated');
    if (actual !== null && expected === null && actual >= UNDERESTIMATE_GAP_PP) flags.push('no_estimate');

    return {
        id: prod.id, name: prod.name, sku: prod.sku,
        warranty_months: prod.warranty_months,
        expected_replace_pct: expected,
        supplier_refund_pct: _pct(prod.supplier_refund_pct),
        actual_rate_pct: actual,
        sold_qty: stats.sold_qty, replaced_qty: stats.replaced_qty, enough_data: stats.enough_data,
        gap_pp: actual !== null && expected !== null ? Math.round((actual - expected) * 100) / 100 : null,
        adjusted_margin_at_estimate: withExpected.adjusted,
        adjusted_margin_at_actual: withActual ? withActual.adjusted : null,
        nominal_margin: withExpected.nominal,
        flags,
    };
}

const _severity = (r) =>
    (r.flags.includes('loss_at_actual') ? 1000 : 0) +
    (r.flags.includes('loss_at_estimate') ? 500 : 0) +
    (r.flags.includes('underestimated') || r.flags.includes('no_estimate') ? 100 : 0) +
    Math.max(0, r.gap_pp ?? (r.actual_rate_pct ?? 0));

// সব সক্রিয় গ্যারান্টি-পণ্য এক ঝটকায় (২টা অ্যাগ্রিগেট কোয়েরি, পণ্য-প্রতি কোয়েরি নয়)
async function getReplaceRisk(runQuery, { tenantId, monthsWindow = WINDOW_MONTHS, onlyFlagged = true }) {
    const [prodRes, soldRes, replRes] = await Promise.all([
        runQuery(
            `SELECT id, name, sku, price, discount, discount_type, cost_price,
                    warranty_months, expected_replace_pct, supplier_refund_pct
             FROM products
             WHERE tenant_id = $1 AND is_active = true AND warranty_months > 0`,
            [tenantId]
        ),
        runQuery(
            `SELECT item->>'product_id' AS pid,
                    SUM(CASE WHEN item->>'qty' ~ '^[0-9]+$' THEN (item->>'qty')::int ELSE 0 END) AS qty
             FROM sales_transactions st,
                  jsonb_array_elements(CASE WHEN jsonb_typeof(st.items::jsonb) = 'array' THEN st.items::jsonb ELSE '[]'::jsonb END) AS item
             WHERE st.tenant_id = $1
               AND st.date >= (CURRENT_DATE - ($2::int * INTERVAL '1 month'))
             GROUP BY 1`,
            [tenantId, monthsWindow]
        ),
        runQuery(
            `SELECT item->>'product_id' AS pid,
                    SUM(CASE WHEN item->>'qty' ~ '^[0-9]+$' THEN (item->>'qty')::int ELSE 0 END) AS qty
             FROM return_requests rr,
                  jsonb_array_elements(CASE WHEN jsonb_typeof(rr.items::jsonb) = 'array' THEN rr.items::jsonb ELSE '[]'::jsonb END) AS item
             WHERE rr.tenant_id = $1 AND rr.type = 'replacement'
               AND rr.reason = ANY($2::text[]) AND rr.status = ANY($3::text[])
               AND rr.created_at >= (NOW() - ($4::int * INTERVAL '1 month'))
             GROUP BY 1`,
            [tenantId, WARRANTY_REASONS, CLAIM_STATUSES, monthsWindow]
        ),
    ]);
    const sold = new Map(soldRes.rows.map(r => [String(r.pid), Number(r.qty) || 0]));
    const repl = new Map(replRes.rows.map(r => [String(r.pid), Number(r.qty) || 0]));

    const rows = prodRes.rows.map(p => buildRiskRow(p, computeReplaceStats({
        soldQty: sold.get(String(p.id)) || 0, replacedQty: repl.get(String(p.id)) || 0, monthsWindow,
    })));
    const out = (onlyFlagged ? rows.filter(r => r.flags.length > 0) : rows).sort((a, b) => _severity(b) - _severity(a));
    return { window_months: monthsWindow, total_warranty_products: rows.length, flagged: rows.filter(r => r.flags.length > 0).length, items: out };
}

module.exports = {
    getReplaceStats, computeReplaceStats, sumQty, WINDOW_MONTHS, MIN_SOLD_QTY,
    riskAdjustedMargin, buildRiskRow, getReplaceRisk, UNDERESTIMATE_GAP_PP,
};
