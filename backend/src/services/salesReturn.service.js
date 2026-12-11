const cashLedger = require('./cashLedger.service');
const glAutoPost = require('./glAutoPost.service');

// ============================================================
// Accounting Phase 3b — বিক্রয় ফেরতের নিষ্পত্তি
// SR-এর return রিকোয়েস্ট 'completed' হলে (মাল ফেরত এসেছে) এখানে টাকার ভাগ ঠিক হয়:
//   (ক) কাস্টমারের বাকি কমে   (খ) নগদ/বিকাশ ইত্যাদিতে ফেরত   (গ) কাস্টমারের ক্রেডিট ব্যালেন্সে জমা (পরের বিক্রয়ে সমন্বয়)
// তিনটি একসাথেও হতে পারে; যোগফল = ফেরতের মূল্য। ভালো/নষ্ট মাল আলাদা: শুধু ভালো মাল স্টকের মূল্যে ফেরে।
// অটো-পোস্টিং বন্ধ থাকলেও কাস্টমারের বাকি/ব্যালেন্স/ক্যাশ বুক ঠিক হয়; জার্নাল শুধু সুইচ চালু থাকলে।
// ============================================================

const fail = (message, code = 'RETURN_SETTLE_ERROR', status = 400) => Object.assign(new Error(message), { code, status });
const round2 = (v) => Math.round((parseFloat(v) || 0) * 100) / 100;
const asArray = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch (e) { return []; } }
    return [];
};
const nonNeg = (v, label) => {
    const n = v === undefined || v === null || v === '' ? 0 : Number(v);
    if (!Number.isFinite(n) || n < 0) throw fail(`${label}: অঙ্ক ঠিক নয়।`, 'BAD_AMOUNT');
    return round2(n);
};

const listReturns = async (client, tenantId, { settled = false, limit = 100 } = {}) => {
    const r = await client.query(
        `SELECT rr.id, rr.type, rr.status, rr.total_value, rr.items, rr.reason, rr.note, rr.completed_at,
                rr.settled_at, rr.settle_due, rr.settle_cash, rr.settle_credit, rr.settle_method, rr.settle_good_cost,
                rr.customer_id, c.shop_name, c.current_credit, c.credit_balance,
                COALESCE(u.name_bn, u.name_en) AS sr_name
           FROM return_requests rr
           JOIN customers c ON c.id = rr.customer_id
           LEFT JOIN users u ON u.id = rr.sr_id
          WHERE rr.tenant_id = $1 AND rr.type = 'return' AND rr.status = 'completed'
            AND ${settled ? 'rr.settled_at IS NOT NULL' : 'rr.settled_at IS NULL'}
          ORDER BY COALESCE(rr.settled_at, rr.completed_at) DESC
          LIMIT $2`, [tenantId, limit]);
    return r.rows.map(x => ({ ...x, items: asArray(x.items), total_value: round2(x.total_value),
        current_credit: round2(x.current_credit), credit_balance: round2(x.credit_balance) }));
};

/**
 * @param input { due, cash, credit, method, conditions: [{good_qty, defective_qty}] (পণ্যের ক্রমে), note }
 */
const settleReturn = async (client, tenantId, id, input, userId, todayYmd) => {
    const rr = (await client.query('SELECT * FROM return_requests WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [id, tenantId])).rows[0];
    if (!rr) throw fail('ফেরতের রিকোয়েস্ট পাওয়া যায়নি।', 'NOT_FOUND', 404);
    if (rr.type !== 'return') throw fail('এটি রিপ্লেসমেন্ট — এতে টাকার নিষ্পত্তি নেই।', 'NOT_A_RETURN');
    if (rr.status !== 'completed') throw fail('আগে ফেরত "সম্পন্ন" করতে হবে (মাল হাতে আসার পর)।', 'NOT_COMPLETED');
    if (rr.settled_at) throw fail('এই ফেরত আগেই নিষ্পত্তি হয়েছে।', 'ALREADY_SETTLED', 409);

    const items = asArray(rr.items);
    const total = round2(rr.total_value);
    if (!(total > 0)) throw fail('ফেরতের মূল্য শূন্য।', 'ZERO_TOTAL');

    // ভালো/নষ্ট
    const cond = Array.isArray(input.conditions) ? input.conditions : null;
    if (cond && cond.length !== items.length) throw fail('প্রতিটি পণ্যের ভালো/নষ্ট সংখ্যা দিন।', 'BAD_CONDITIONS');
    const conditions = items.map((it, i) => {
        const qty = parseInt(it.qty, 10) || 0;
        const good = cond ? Math.round(Number(cond[i].good_qty)) : qty;
        const bad = cond ? Math.round(Number(cond[i].defective_qty || 0)) : 0;
        if (!Number.isFinite(good) || !Number.isFinite(bad) || good < 0 || bad < 0 || good + bad !== qty) {
            throw fail(`${it.product_name || 'পণ্য'}: ভালো + নষ্ট = ${qty} হতে হবে।`, 'BAD_CONDITIONS');
        }
        return { product_id: it.product_id, good_qty: good, defective_qty: bad };
    });

    // ভাগ
    const due = nonNeg(input.due, 'বাকি কমানো');
    const cash = nonNeg(input.cash, 'নগদ ফেরত');
    const credit = nonNeg(input.credit, 'ক্রেডিট ব্যালেন্স');
    if (Math.abs(round2(due + cash + credit) - total) > 0.01) {
        throw fail(`তিন ভাগের যোগফল ${round2(due + cash + credit)}, কিন্তু ফেরতের মূল্য ${total} — মেলান।`, 'SPLIT_MISMATCH');
    }
    let account = null;
    if (cash > 0) {
        account = cashLedger.accountOf(input.method || 'cash');
        if (!account || account === 'sr_holding') throw fail('নগদ ফেরতের পদ্ধতি ঠিক নয়।', 'BAD_METHOD');
    }

    const cust = (await client.query(
        'SELECT id, shop_name, current_credit, credit_balance FROM customers WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [rr.customer_id, tenantId])).rows[0];
    if (!cust) throw fail('কাস্টমার পাওয়া যায়নি।', 'CUSTOMER_NOT_FOUND', 404);
    if (due > round2(cust.current_credit) + 0.005) {
        throw fail(`কাস্টমারের বাকি মাত্র ${round2(cust.current_credit)} — এর বেশি কাটা যায় না। বাকি অংশ নগদ বা ক্রেডিট ব্যালেন্সে দিন।`, 'DUE_EXCEEDS');
    }

    // ভালো মালের কেনা দাম (স্টকের মূল্য ফেরত)
    const ids = [...new Set(items.map(i => i.product_id).filter(Boolean))];
    const costs = {};
    if (ids.length) {
        const pr = await client.query('SELECT id, cost_price FROM products WHERE id = ANY($1::uuid[]) AND tenant_id = $2', [ids, tenantId]);
        pr.rows.forEach(p => { costs[p.id] = parseFloat(p.cost_price) || 0; });
    }
    const goodCost = round2(conditions.reduce((a, c) => a + c.good_qty * (costs[c.product_id] || 0), 0));

    // ১) কাস্টমারের বাকি / ক্রেডিট ব্যালেন্স
    if (due > 0 || credit > 0) {
        await client.query(
            `UPDATE customers SET current_credit = current_credit - $1, credit_balance = credit_balance + $2, updated_at = NOW()
              WHERE id = $3 AND tenant_id = $4`, [due, credit, cust.id, tenantId]);
    }
    // ২) নগদ ফেরত — ক্যাশ বুকে (অটো-পোস্টিং চালু থাকলে লেজারেও যায়)
    if (cash > 0) {
        await cashLedger.postCash(client, {
            tenantId, entryDate: todayYmd, direction: 'out', amount: cash, account,
            category: 'sales_refund', sourceTable: 'return_requests', sourceId: rr.id,
            note: `বিক্রয় ফেরত — ${cust.shop_name}`, createdBy: userId || null,
        });
    }
    // ৩) রেকর্ড
    const upd = (await client.query(
        `UPDATE return_requests SET settled_at = NOW(), settled_by = $1, settle_due = $2, settle_cash = $3, settle_credit = $4,
                settle_method = $5, settle_conditions = $6, settle_good_cost = $7, settle_note = $8
          WHERE id = $9 AND tenant_id = $10 RETURNING *`,
        [userId || null, due, cash, credit, cash > 0 ? (input.method || 'cash') : null, JSON.stringify(conditions), goodCost,
         input.note ? String(input.note).slice(0, 300) : null, rr.id, tenantId])).rows[0];
    // ৪) জেনারেল লেজার (সুইচ বন্ধ/ব্যর্থ হলে কিছুই আটকায় না)
    await glAutoPost.postSaleReturn(client, upd, { due, cash, credit }, goodCost, { userId, date: todayYmd });
    return { id: rr.id, total, due, cash, credit, good_cost: goodCost,
             customer: { id: cust.id, shop_name: cust.shop_name, current_credit: round2(cust.current_credit - due), credit_balance: round2(Number(cust.credit_balance) + credit) } };
};

module.exports = { listReturns, settleReturn };
