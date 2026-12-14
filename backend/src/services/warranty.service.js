/**
 * warranty.service.js — গ্যারান্টি-ভিত্তিক রিপ্লেসমেন্ট নীতি
 * ─────────────────────────────────────────────────────────────
 * ব্যবসার বাস্তবতা: গ্যারান্টির মেয়াদ গোনা হয় **দোকানদারের** গ্রাহকের কাছে বিক্রির তারিখ থেকে।
 * সেই তারিখ আমাদের সিস্টেমে নেই (আমরা শুধু SR → দোকান বিক্রি জানি) এবং বেশিরভাগ ক্ষেত্রে মুখের কথা।
 * তাই এই সার্ভিস তারিখ "প্রমাণ" করার ভান করে না — বদলে:
 *   ১. সিস্টেম যা নিজে জানে তা কঠোরভাবে যাচাই করে: নন-গ্যারান্টি পণ্য, কেনা-পরিমাণের সীমা,
 *      আমাদের বিক্রির তারিখ থেকে সর্বোচ্চ সম্ভাব্য সময়-জানালা;
 *   ২. কার্ডে তারিখ থাকলে সেটা দিয়ে মেয়াদ যাচাই করে;
 *   ৩. মুখের কথা হলে "মৌখিক দাবি" চিহ্নিত করে ম্যানেজারের হাতে ছাড়ে (স্বয়ংক্রিয় অনুমোদন নেই);
 *   ৪. যা রেকর্ড হয় (প্রমাণের মান, কী যাচাই হলো) তা return_requests.warranty_check-এ থাকে।
 *
 * প্রযোজ্য: type = 'replacement' এবং reason ∈ {damaged, other}।
 *   (wrong_item/expired/customer_reject আমাদের বা গ্রাহকের পছন্দের ব্যাপার — গ্যারান্টি অপ্রাসঙ্গিক;
 *    type = 'return'-ও আগের মতো।)
 *
 * products.warranty_months:  NULL = নীতি সেট নেই | 0 = নন-গ্যারান্টি (রিপ্লেস নয়) | N = N মাস
 * ─────────────────────────────────────────────────────────────
 */

const WARRANTY_REASONS = ['damaged', 'other'];
const DEFAULT_SHELF_MONTHS = 6;
const MAX_SHELF_MONTHS = 36;
const CLAIM_STATUSES = ['pending', 'approved', 'completed'];   // rejected গণনায় ধরা হয় না

// ─── তারিখ-হেল্পার (UTC-ভিত্তিক, YYYY-MM-DD স্ট্রিং; টাইমজোন-ঝামেলা এড়াতে) ───
const todayBD = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);

const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    !Number.isNaN(Date.parse(s + 'T00:00:00Z')) &&
    new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;   // ২০২৬-০২-৩০ ধরনের অবৈধ তারিখ বাদ

// n মাস যোগ; দিন মাসের শেষ দিনে ছাঁটা (৩১ জানুয়ারি + ১ মাস = ২৮/২৯ ফেব্রুয়ারি)
const addMonths = (ymd, n) => {
    const [y, m, d] = ymd.split('-').map(Number);
    const total = (m - 1) + n;
    const ny = y + Math.floor(total / 12);
    const nm = ((total % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
    const nd = Math.min(d, lastDay);
    return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
};

const appliesTo = (type, reason) => type === 'replacement' && WARRANTY_REASONS.includes(reason);

// ─────────────────────────────────────────────────────────────
// বিশুদ্ধ যুক্তি: একটি পণ্যের মূল্যায়ন (DB-মুক্ত, সরাসরি টেস্টযোগ্য)
//   status: 'ok' | 'review' | 'blocked'
//   exception_allowed: blocked হলে ব্যতিক্রম চাওয়া যাবে কিনা (নন-গ্যারান্টি ও অবৈধ তারিখে যাবে না)
// ─────────────────────────────────────────────────────────────
function evaluateItem({
    productId, productName, warrantyMonths, qty,
    boughtQty, claimedQty, ourSaleDate,
    proofType, shopSaleDate, today, shelfMonths,
}) {
    const base = {
        product_id: productId, product_name: productName,
        warranty_months: warrantyMonths, qty,
        bought_qty: boughtQty, claimed_qty: claimedQty,
        remaining_qty: Math.max(0, boughtQty - claimedQty),
        our_sale_date: ourSaleDate || null,
        flags: [], deadline: null, window_end: null,
    };
    const block = (code, message, exceptionAllowed) =>
        ({ ...base, status: 'blocked', code, message, exception_allowed: exceptionAllowed });

    // ১. নন-গ্যারান্টি → রিপ্লেস চলবে না (ব্যতিক্রমও না — নীতি বদলাতে হলে পণ্যের গ্যারান্টি বদলান)
    if (warrantyMonths === 0) {
        return block('non_guarantee', `"${productName}" নন-গ্যারান্টি পণ্য — রিপ্লেস করা যায় না।`, false);
    }

    // ২. কেনা-পরিমাণের সীমা: কাস্টমার আমাদের কাছ থেকে যত কিনেছে (আগের রিপ্লেস বাদে) তার বেশি নয়
    if (boughtQty === 0) {
        return block('not_purchased', `এই কাস্টমার আমাদের কাছ থেকে "${productName}" কেনেনি।`, true);
    }
    if (qty > base.remaining_qty) {
        return block('qty_exceeded',
            `"${productName}": ${qty} পিস চেয়েছেন, কিন্তু রিপ্লেসযোগ্য আছে মাত্র ${base.remaining_qty} পিস ` +
            `(কেনা ${boughtQty}, আগে রিপ্লেস ${claimedQty})।`, true);
    }

    const flags = [];
    let deadline = null;
    let windowEnd = null;

    if (proofType === 'card') {
        // ৩. কার্ডে তারিখ: যুক্তিসঙ্গত কিনা, তারপর মেয়াদ
        if (!isYmd(shopSaleDate)) {
            return block('bad_date', 'গ্যারান্টি কার্ডের তারিখ সঠিক নয়।', false);
        }
        if (shopSaleDate > today) {
            return block('bad_date', 'গ্যারান্টি কার্ডের তারিখ আজকের পরে হতে পারে না।', false);
        }
        if (ourSaleDate && shopSaleDate < ourSaleDate) {
            return block('bad_date',
                `কার্ডের তারিখ (${shopSaleDate}) আমাদের বিক্রির তারিখের (${ourSaleDate}) আগে হতে পারে না।`, false);
        }
        if (warrantyMonths !== null) {
            deadline = addMonths(shopSaleDate, warrantyMonths);
            if (today > deadline) {
                return { ...block('expired',
                    `"${productName}": গ্যারান্টির মেয়াদ ${deadline} তারিখে শেষ হয়েছে।`, true), deadline };
            }
        }
    } else {
        // ৪. মুখের কথা: তারিখ যাচাই অসম্ভব → সর্বোচ্চ সম্ভাব্য সময়-জানালা (আমাদের বিক্রি + মেয়াদ + শেলফ-সময়)
        flags.push('verbal');
        if (warrantyMonths !== null && ourSaleDate) {
            windowEnd = addMonths(ourSaleDate, warrantyMonths + shelfMonths);
            if (today > windowEnd) {
                return { ...block('beyond_window',
                    `"${productName}": আমাদের বিক্রির (${ourSaleDate}) পর এত দিন পার — মেয়াদ ${warrantyMonths} ` +
                    `মাস + দোকানের শেলফ-সময় ${shelfMonths} মাস (${windowEnd}) পার হয়ে গেছে।`, true), window_end: windowEnd };
            }
        }
    }

    // ৫. নীতি সেট না থাকলে (NULL): মেয়াদ যাচাই করা যায়নি — ম্যানেজারকে জানানো
    if (warrantyMonths === null) flags.push('policy_not_set');

    const needsReview = flags.length > 0;
    return {
        ...base, flags, deadline, window_end: windowEnd,
        status: needsReview ? 'review' : 'ok', code: null, message: null, exception_allowed: false,
    };
}

// ─────────────────────────────────────────────────────────────
// পুরো রিকোয়েস্টের মূল্যায়ন
//   items  : [{ product_id, product_name, qty }]
//   facts  : loadFacts()-এর ফল
//   ফেরত: { status, items, blocked, can_request_exception, ... }
// ─────────────────────────────────────────────────────────────
function evaluateRequest({ items, facts, proofType, shopSaleDate, today = todayBD(), shelfMonths = DEFAULT_SHELF_MONTHS }) {
    const pt = proofType === 'card' ? 'card' : 'verbal';
    const evaluated = items.map((it) => {
        const pid = String(it.product_id);
        const f = facts.byProduct[pid] || {};
        return evaluateItem({
            productId: pid, productName: it.product_name,
            warrantyMonths: (f.warranty_months === undefined || f.warranty_months === null) ? null : Number(f.warranty_months),
            qty: Number(it.qty),
            boughtQty: f.bought_qty || 0, claimedQty: f.claimed_qty || 0,
            ourSaleDate: f.our_sale_date || null,
            proofType: pt, shopSaleDate, today, shelfMonths,
        });
    });
    const blocked = evaluated.filter(e => e.status === 'blocked');
    const status = blocked.length ? 'blocked'
        : evaluated.some(e => e.status === 'review') ? 'review' : 'ok';
    return {
        v: 1, applies: true, status,
        proof_type: pt, shop_sale_date: pt === 'card' ? shopSaleDate : null,
        shelf_months: shelfMonths, evaluated_at: new Date().toISOString(),
        items: evaluated,
        blocked: blocked.map(b => ({ product_id: b.product_id, code: b.code, message: b.message, exception_allowed: b.exception_allowed })),
        can_request_exception: blocked.length > 0 && blocked.every(b => b.exception_allowed),
    };
}

// ─────────────────────────────────────────────────────────────
// ডেটা-লোড: কাস্টমারের কেনা/আগের রিপ্লেস/আমাদের বিক্রির তারিখ/পণ্যের নীতি
//   runQuery(sql, params) → { rows }  (টেস্টে মক করা যায়)
//   saleId: SR বিক্রি চিহ্নিত করে দিলে সেই বিক্রির তারিখই ভিত্তি (নইলে সর্বশেষ বিক্রি — গ্রাহকের পক্ষে নমনীয়)
// ─────────────────────────────────────────────────────────────
const _items = (v) => {
    let a = v;
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = []; } }
    return Array.isArray(a) ? a : [];
};

async function loadFacts(runQuery, { tenantId, customerId, productIds, saleId = null }) {
    const [prodRes, salesRes, claimsRes, shelfRes] = await Promise.all([
        runQuery(
            `SELECT id, warranty_months FROM products WHERE id = ANY($1::uuid[]) AND tenant_id = $2`,
            [productIds, tenantId]
        ),
        runQuery(
            `SELECT id, date::text AS sale_date, items FROM sales_transactions
             WHERE tenant_id = $1 AND customer_id = $2`,
            [tenantId, customerId]
        ),
        runQuery(
            `SELECT items FROM return_requests
             WHERE tenant_id = $1 AND customer_id = $2 AND type = 'replacement'
               AND reason = ANY($3::text[]) AND status = ANY($4::text[])`,
            [tenantId, customerId, WARRANTY_REASONS, CLAIM_STATUSES]
        ),
        runQuery(
            `SELECT value FROM system_settings WHERE tenant_id = $1 AND key = 'warranty_shelf_months' LIMIT 1`,
            [tenantId]
        ).catch(() => ({ rows: [] })),
    ]);

    const want = new Set(productIds.map(String));
    const byProduct = {};
    for (const pid of want) byProduct[pid] = { warranty_months: null, bought_qty: 0, claimed_qty: 0, our_sale_date: null };

    for (const p of prodRes.rows) {
        byProduct[String(p.id)].warranty_months = (p.warranty_months === null || p.warranty_months === undefined)
            ? null : Number(p.warranty_months);
    }

    let anchorFromSale = {};   // saleId দেওয়া থাকলে সেই বিক্রির তারিখ
    for (const s of salesRes.rows) {
        for (const it of _items(s.items)) {
            const pid = it && it.product_id != null ? String(it.product_id) : null;
            if (!pid || !want.has(pid)) continue;
            const q = parseInt(it.qty, 10);
            if (!(q > 0)) continue;
            byProduct[pid].bought_qty += q;
            const cur = byProduct[pid].our_sale_date;
            if (!cur || s.sale_date > cur) byProduct[pid].our_sale_date = s.sale_date;   // সর্বশেষ
            if (saleId && String(s.id) === String(saleId)) anchorFromSale[pid] = s.sale_date;
        }
    }
    for (const [pid, d] of Object.entries(anchorFromSale)) byProduct[pid].our_sale_date = d;

    for (const c of claimsRes.rows) {
        for (const it of _items(c.items)) {
            const pid = it && it.product_id != null ? String(it.product_id) : null;
            if (!pid || !want.has(pid)) continue;
            const q = parseInt(it.qty, 10);
            if (q > 0) byProduct[pid].claimed_qty += q;
        }
    }

    let shelfMonths = DEFAULT_SHELF_MONTHS;
    const raw = shelfRes.rows?.[0]?.value;
    const n = parseInt(raw, 10);
    if (Number.isInteger(n) && n >= 0 && n <= MAX_SHELF_MONTHS) shelfMonths = n;

    return { byProduct, shelfMonths };
}

module.exports = {
    WARRANTY_REASONS, DEFAULT_SHELF_MONTHS,
    appliesTo, evaluateItem, evaluateRequest, loadFacts,
    addMonths, isYmd, todayBD,
};
