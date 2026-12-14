const logger = require('../config/logger');
const { query, withTransaction } = require('../config/db');
const { calcFromProduct } = require('../services/price.utils');
const { addLedgerEntry } = require('./ledger.controller');
const { appliesTo, evaluateRequest, loadFacts } = require('../services/warranty.service');

// ============================================================
// POST /api/return/submit
// SR নতুন return/replacement রিকোয়েস্ট জমা দেবে
// ============================================================
const submitReturn = async (req, res) => {
    try {
        const srId = req.user.id;
        const {
            customer_id, sale_id,
            type = 'return',
            items = [],
            reason, note,
            photos = [],
            // গ্যারান্টি-রিপ্লেসের জন্য (শুধু type='replacement' ও reason damaged/other-এ কাজে লাগে)
            proof_type, shop_sale_date, request_exception, exception_note,
            settle_preference = null   // Phase 3b: টাকার ভাগের প্রস্তাব
        } = req.body;

        if (!customer_id || !reason || items.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'কাস্টমার, কারণ এবং কমপক্ষে একটি পণ্য আবশ্যক।'
            });
        }

        // কাস্টমার SR-এর কিনা যাচাই
        const custCheck = await query(
            `SELECT id FROM customers WHERE id = $1 AND created_by = $2
             AND tenant_id = $3`,
            [customer_id, srId, req.tenantId]
        );
        if (custCheck.rows.length === 0) {
            return res.status(403).json({
                success: false,
                message: 'এই কাস্টমার আপনার তালিকায় নেই।'
            });
        }

        // sale_id দেওয়া থাকলে যাচাই করো —
        // অন্য SR-এর sale-এর বিরুদ্ধে return করা ঠেকাতে।
        if (sale_id) {
            const saleCheck = await query(
                `SELECT id FROM sales_transactions
                 WHERE id = $1 AND worker_id = $2 AND customer_id = $3
             AND tenant_id = $4`,
                [sale_id, srId, customer_id, req.tenantId]
            );
            if (saleCheck.rows.length === 0) {
                return res.status(403).json({
                    success: false,
                    message: 'এই sale আপনার নয় অথবা এই কাস্টমারের সাথে সম্পর্কিত নয়।'
                });
            }
        }

        // পণ্য তথ্য ও মূল্য হিসাব
        // ✅ N+1 query বন্ধ — সব product_id একবারে WHERE id = ANY($1) দিয়ে আনা হচ্ছে।
        // ✅ Set দিয়ে duplicate product_id সরানো হচ্ছে।
        // ✅ filter(Boolean) দিয়ে null/undefined product_id বাদ দেওয়া হচ্ছে।
        const productIds = [...new Set(items.map(i => i.product_id).filter(Boolean))];

        if (productIds.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'সকল পণ্যের ID অবৈধ।'
            });
        }

        const productsRes = await query(
            `SELECT id, name, price, vat, tax, unit FROM products
             WHERE id = ANY($1) AND is_active = true
             AND tenant_id = $2`,
            [productIds, req.tenantId]
        );
        const productMap = {};
        productsRes.rows.forEach(p => { productMap[p.id] = p; });

        let totalValue = 0;
        const processedItems = [];
        const invalidItems = [];

        for (const item of items) {
            const prod = productMap[item.product_id];
            if (!prod) {
                invalidItems.push(item.product_id);
                continue;
            }

            const { finalPrice, subtotal } = calcFromProduct(prod, item.qty);
            totalValue += subtotal;

            processedItems.push({
                product_id:   item.product_id,
                product_name: prod.name,
                unit:         prod.unit,
                qty:          parseInt(item.qty),
                unit_price:   finalPrice,
                subtotal,
                // ✅ হিসাবের snapshot: মূল্য (unit_price/subtotal) যে হার দিয়ে বানানো হলো
                // সেই VAT/ট্যাক্স হার ও ভ্যাট-বাদে মূল্য সংরক্ষণ — পরে পণ্যের হার বদলালেও
                // P&L-এ রিটার্নের ভ্যাট-বাদ ঠিক থাকবে।
                vat_rate:        parseFloat(prod.vat) || 0,
                tax_rate:        parseFloat(prod.tax) || 0,
                subtotal_ex_vat: parseFloat(((parseFloat(prod.price) || 0) * parseInt(item.qty)).toFixed(2)),
                reason:       item.reason || reason
            });
        }

        // ✅ বৈধ কোনো item না থাকলে INSERT করা যাবে না
        if (processedItems.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'কোনো বৈধ পণ্য পাওয়া যায়নি।',
                invalid_ids: invalidItems
            });
        }

        // ─── গ্যারান্টি-নীতি (শুধু রিপ্লেস + নষ্ট/অন্য কারণ; বাকি সবকিছু আগের মতো) ───
        let warrantyCheck = null;
        if (appliesTo(type, reason)) {
            // পরিমাণ অবশ্যই ধনাত্মক পূর্ণসংখ্যা — নইলে কেনা-পরিমাণের সীমা ফাঁকি দেওয়া যায়
            if (processedItems.some(i => !Number.isInteger(i.qty) || i.qty <= 0)) {
                return res.status(400).json({ success: false, message: 'পরিমাণ অবশ্যই ১ বা তার বেশি পূর্ণসংখ্যা হতে হবে।' });
            }
            // একই পণ্য একাধিক লাইনে দিয়ে সীমা এড়ানো ঠেকাতে পণ্যভিত্তিক যোগফল ধরা হয়
            const qtyByProduct = new Map();
            for (const i of processedItems) {
                const k = String(i.product_id);
                const cur = qtyByProduct.get(k) || { product_id: i.product_id, product_name: i.product_name, qty: 0 };
                cur.qty += i.qty;
                qtyByProduct.set(k, cur);
            }
            const facts = await loadFacts(query, {
                tenantId: req.tenantId, customerId: customer_id,
                productIds: [...qtyByProduct.keys()], saleId: sale_id || null,
            });
            const check = evaluateRequest({
                items: [...qtyByProduct.values()], facts,
                proofType: proof_type, shopSaleDate: shop_sale_date, shelfMonths: facts.shelfMonths,
            });

            if (check.status === 'blocked') {
                const wantsException = request_exception === true || request_exception === 'true';
                const exNote = String(exception_note || '').trim();
                if (check.can_request_exception && wantsException) {
                    if (exNote.length < 5) {
                        return res.status(400).json({ success: false, message: 'ব্যতিক্রমের কারণ লিখুন (কমপক্ষে ৫ অক্ষর)।' });
                    }
                    check.status = 'exception_requested';
                    check.exception = { requested_by: srId, note: exNote };
                } else {
                    return res.status(422).json({
                        success: false,
                        code: 'WARRANTY_BLOCKED',
                        message: check.blocked.map(b => b.message).join(' '),
                        data: { blocked: check.blocked, items: check.items, can_request_exception: check.can_request_exception },
                    });
                }
            }
            warrantyCheck = check;
        }

        // ✅ Phase 3b: টাকা কীভাবে মেটানো হবে — SR-এর প্রস্তাব (ঐচ্ছিক)
        let proposedSplit = null;
        if (settle_preference && type === 'return') {
            try { proposedSplit = require('../services/salesReturn.service').resolveSplit(totalValue, settle_preference, 'sr'); }
            catch (e) { return res.status(400).json({ success: false, message: e.message }); }
        }
        const result = await query(
            `INSERT INTO return_requests (sr_id, customer_id, sale_id, type, items,
                 reason, note, photos, total_value, tenant_id,
                 proof_type, shop_sale_date, warranty_check, proposed_split)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             RETURNING *`,
            [
                srId, customer_id, sale_id || null, type,
                JSON.stringify(processedItems),
                reason, note || null,
                JSON.stringify(photos),
                totalValue,
                req.tenantId,  // $10 tenant_id
                warrantyCheck ? warrantyCheck.proof_type : null,
                warrantyCheck ? warrantyCheck.shop_sale_date : null,
                warrantyCheck ? JSON.stringify(warrantyCheck) : null,
                proposedSplit ? JSON.stringify(proposedSplit) : null,  // $14 proposed_split (Phase 3b)
            ]
        );

        return res.status(201).json({
            success: true,
            message: type === 'return'
                ? 'রিটার্ন রিকোয়েস্ট পাঠানো হয়েছে। ম্যানেজার শীঘ্রই রিভিউ করবেন।'
                : 'রিপ্লেসমেন্ট রিকোয়েস্ট পাঠানো হয়েছে।',
            data: result.rows[0],
            ...(invalidItems.length > 0 && { skipped_ids: invalidItems })
        });

    } catch (error) {
        logger.error('❌ submitReturn Error:', error.message);
        return res.status(500).json({ success: false, message: 'সার্ভারে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET /api/return/my?year=&month=&status=
// SR নিজের ইতিহাস দেখবে
// ============================================================
const getMyReturns = async (req, res) => {
    try {
        const { year, month, status } = req.query;
        const y = parseInt(year  || new Date().getFullYear());
        const m = parseInt(month || new Date().getMonth() + 1);

        const params  = [req.user.id, y, m];
        const filters = [
            `rr.sr_id = $1`,
            `EXTRACT(YEAR  FROM rr.created_at) = $2`,
            `EXTRACT(MONTH FROM rr.created_at) = $3`
        ];

        if (status) {
            params.push(status);
            filters.push(`rr.status = $${params.length}`);
        }

        const result = await query(
            `SELECT
                rr.*,
                c.owner_name AS customer_name,
                c.shop_name,
                rv.name_bn AS reviewed_by_name
             FROM return_requests rr
             JOIN customers c ON c.id = rr.customer_id
             LEFT JOIN users rv ON rv.id = rr.reviewed_by
             WHERE ${filters.join(' AND ')}
             ORDER BY rr.created_at DESC`,
            params
        );

        const summary = {
            total:     result.rows.length,
            pending:   result.rows.filter(r => r.status === 'pending').length,
            approved:  result.rows.filter(r => r.status === 'approved').length,
            rejected:  result.rows.filter(r => r.status === 'rejected').length,
            completed: result.rows.filter(r => r.status === 'completed').length,
            total_value: result.rows.reduce((s, r) => s + parseFloat(r.total_value || 0), 0)
        };

        return res.json({ success: true, data: result.rows, summary, meta: { year: y, month: m } });

    } catch (error) {
        logger.error('❌ getMyReturns Error:', error.message);
        return res.status(500).json({ success: false, message: 'সার্ভারে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET /api/return/team?status=&sr_id=&date_from=&date_to=
// Manager দলের সব রিকোয়েস্ট দেখবে
// ============================================================
const getTeamReturns = async (req, res) => {
    try {
        const managerId   = req.user.id;
        const role        = req.user.role;
        const { status, sr_id, date_from, date_to, type } = req.query;

        const params  = [];
        const filters = [];

        if (!['admin', 'accountant'].includes(role)) {
            params.push(managerId);
            filters.push(`u.manager_id = $${params.length}`);
        }
        if (status)    { params.push(status);    filters.push(`rr.status = $${params.length}`); }
        if (sr_id)     { params.push(sr_id);     filters.push(`rr.sr_id = $${params.length}`); }
        if (type)      { params.push(type);      filters.push(`rr.type = $${params.length}`); }
        if (date_from) { params.push(date_from); filters.push(`rr.created_at >= $${params.length}`); }
        if (date_to)   { params.push(date_to);   filters.push(`rr.created_at <= $${params.length}::date + 1`); }

        const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';

        const result = await query(
            `SELECT
                rr.*,
                u.name_bn      AS sr_name,
                u.employee_code,
                c.owner_name AS customer_name,
                c.shop_name,
                rv.name_bn     AS reviewed_by_name
             FROM return_requests rr
             JOIN users u     ON u.id  = rr.sr_id
             JOIN customers c ON c.id  = rr.customer_id
             LEFT JOIN users rv ON rv.id = rr.reviewed_by
             ${where}
             ORDER BY rr.created_at DESC`,
            params
        );

        return res.json({ success: true, data: result.rows, count: result.rows.length });

    } catch (error) {
        logger.error('❌ getTeamReturns Error:', error.message);
        return res.status(500).json({ success: false, message: 'সার্ভারে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// PATCH /api/return/:id/review
// Manager approve অথবা reject করবে
// ============================================================
const reviewReturn = async (req, res) => {
    try {
        const { id }          = req.params;
        const { status, review_note, settle_preference } = req.body;
        const reviewerId      = req.user.id;
        const reviewerRole    = req.user.role;

        if (!['approved', 'rejected'].includes(status)) {
            return res.status(400).json({
                success: false,
                message: 'status হতে হবে: approved অথবা rejected'
            });
        }

        const existing = await query(
            `SELECT rr.*, u.manager_id
             FROM return_requests rr
             JOIN users u ON u.id = rr.sr_id
             WHERE rr.id = $1
             AND rr.tenant_id = $2`,
            [id, req.tenantId]
        );
        if (existing.rows.length === 0)
            return res.status(404).json({ success: false, message: 'রিকোয়েস্ট পাওয়া যায়নি।' });

        const rr = existing.rows[0];

        // ✅ Phase 3b: ম্যানেজার অনুমোদনের সময় টাকার ভাগ বদলাতে পারবেন
        let splitJson = null;
        if (settle_preference && status === 'approved' && rr.type === 'return') {
            try {
                const sp = require('../services/salesReturn.service').resolveSplit(rr.total_value, settle_preference, 'manager');
                splitJson = sp ? JSON.stringify(sp) : null;
            } catch (e) { return res.status(400).json({ success: false, message: e.message }); }
        }

        if (!['admin', 'accountant'].includes(reviewerRole) && rr.manager_id !== reviewerId) {
            return res.status(403).json({ success: false, message: 'এই রিকোয়েস্ট review করার অনুমতি নেই।' });
        }
        if (rr.status !== 'pending') {
            return res.status(400).json({
                success: false,
                message: `এই রিকোয়েস্ট আগেই ${rr.status === 'approved' ? 'অনুমোদিত' : 'বাতিল'} হয়েছে।`
            });
        }

        // ব্যতিক্রম (গ্যারান্টি-নিয়ম ভেঙে) অনুমোদন করতে কারণ লিখতে হবে
        const isException = rr.warranty_check && rr.warranty_check.status === 'exception_requested';
        if (isException && status === 'approved' && String(review_note || '').trim().length < 5) {
            return res.status(400).json({
                success: false,
                message: 'এটি গ্যারান্টি-নিয়মের ব্যতিক্রম অনুরোধ — অনুমোদনের কারণ লিখুন (কমপক্ষে ৫ অক্ষর)।'
            });
        }

        const result = await query(
            `UPDATE return_requests SET
                status      = $1,
                reviewed_by = $2,
                review_note = $3,
                reviewed_at = NOW(),
                warranty_check = CASE
                    WHEN warranty_check->>'status' = 'exception_requested'
                    THEN warranty_check || jsonb_build_object('exception_decision',
                         jsonb_build_object('decision', $1::text, 'by', $2::text, 'at', NOW()))
                    ELSE warranty_check END,
                proposed_split = COALESCE($6::jsonb, proposed_split)
             WHERE id = $4
             AND tenant_id = $5
             RETURNING *`,
            [status, reviewerId, review_note || null, id, req.tenantId, splitJson]
        );

        return res.json({
            success: true,
            message: status === 'approved' ? 'রিকোয়েস্ট অনুমোদিত হয়েছে।' : 'রিকোয়েস্ট বাতিল করা হয়েছে।',
            data: result.rows[0]
        });

    } catch (error) {
        logger.error('❌ reviewReturn Error:', error.message);
        return res.status(500).json({ success: false, message: 'সার্ভারে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// PATCH /api/return/:id/complete
// SR approved রিকোয়েস্ট সম্পন্ন করবে (পণ্য ফেরত নিয়েছে)
// ============================================================
const completeReturn = async (req, res) => {
    try {
        const { id } = req.params;
        const srId   = req.user.id;

        const existing = await query(
            `SELECT * FROM return_requests WHERE id = $1 AND sr_id = $2
             AND tenant_id = $3`,
            [id, srId, req.tenantId]
        );
        if (existing.rows.length === 0)
            return res.status(404).json({ success: false, message: 'রিকোয়েস্ট পাওয়া যায়নি।' });

        if (existing.rows[0].status !== 'approved')
            return res.status(400).json({ success: false, message: 'শুধুমাত্র approved রিকোয়েস্ট complete করা যাবে।' });

        const rr    = existing.rows[0];
        const items = Array.isArray(rr.items)
            ? rr.items
            : (typeof rr.items === 'string' ? JSON.parse(rr.items) : []);

        // ✅ FIX (rev2): status update + ledger — global আর per-warehouse
        // stock দুটোই বাদ দেওয়া হলো। আগের ভার্সনে একই qty তিন জায়গায় যোগ
        // হচ্ছিলো: SR-এর personal ledger-এ (+qty, in-hand), central
        // products.stock-এ (+qty), আর warehouse_stock-এও (+qty)। বাস্তবে
        // পণ্যটা তখনও SR-এর হাতে (কাস্টমার থেকে সদ্য নেওয়া) — কোনো
        // warehouse-এ (global বা নির্দিষ্ট কোনোটাতেই) পৌঁছায়নি। তাই এখন
        // শুধু SR-এর ledger আপডেট হয়; warehouse stock (global +
        // per-warehouse দুটোই) তখনই বাড়বে যখন SR এই পণ্যটা settlement-এর
        // মাধ্যমে সত্যিকারের ফেরত/জমা দেবে এবং গুদাম physically receive
        // confirm করবে (দেখুন settlementReturns.controller.js -> receiveReturn)।
        const result = await withTransaction(async (client) => {
            // ১. status update
            const updated = await client.query(
                `UPDATE return_requests SET
                    status       = 'completed',
                    completed_at = NOW()
                 WHERE id = $1
             AND tenant_id = $2
             RETURNING *`,
                [id, req.tenantId]
            );

            for (const item of items) {
                const qty = parseInt(item.qty) || 0;
                if (qty <= 0) continue;

                // ২. SR-এর stock ledger-এ পণ্য ফেরত IN করো (কাস্টমার থেকে
                // SR-এর হাতে — কোনো warehouse-এ না, তাই products.stock বা
                // warehouse_stock কোনোটাই touch হয় না)
                await addLedgerEntry(client, {
                    worker_id:      srId,
                    product_id:     item.product_id,
                    product_name:   item.product_name,
                    txn_type:       'order_in',
                    direction:      1,
                    qty,
                    reference_id:   id,
                    reference_type: 'return',
                    note:           `কাস্টমার রিটার্ন — ${rr.customer_id}`,
                    created_by:     srId,
                    tenantId:       req.tenantId,
                });
            }

            return updated;
        });

        return res.json({
            success: true,
            message: 'রিটার্ন সম্পন্ন হয়েছে। পণ্য আপনার stock-এ যোগ হয়েছে।',
            data: result.rows[0]
        });

    } catch (error) {
        logger.error('❌ completeReturn Error:', error.message);
        return res.status(500).json({ success: false, message: 'সার্ভারে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET /api/reports/return?year=&month=
// Admin মাসিক রিপোর্ট
// ============================================================
const getReturnReport = async (req, res) => {
    try {
        const { year, month } = req.query;
        const y = parseInt(year  || new Date().getFullYear());
        const m = parseInt(month || new Date().getMonth() + 1);

        const result = await query(
            `SELECT
                rr.*,
                u.name_bn       AS sr_name,
                u.employee_code,
                mgr.name_bn     AS manager_name,
                c.owner_name AS customer_name,
                c.shop_name,
                rv.name_bn      AS reviewed_by_name
             FROM return_requests rr
             JOIN users u     ON u.id   = rr.sr_id
             LEFT JOIN users mgr ON mgr.id = u.manager_id
             JOIN customers c ON c.id   = rr.customer_id
             LEFT JOIN users rv  ON rv.id  = rr.reviewed_by
             WHERE EXTRACT(YEAR  FROM rr.created_at) = $1
               AND EXTRACT(MONTH FROM rr.created_at) = $2
             AND rr.tenant_id = $3
             ORDER BY rr.created_at DESC`,
            [y, m, req.tenantId]
        );

        const summary = {
            total_count:     result.rows.length,
            approved_count:  result.rows.filter(r => r.status === 'approved').length,
            rejected_count:  result.rows.filter(r => r.status === 'rejected').length,
            completed_count: result.rows.filter(r => r.status === 'completed').length,
            return_count:     result.rows.filter(r => r.type === 'return').length,
            replacement_count:result.rows.filter(r => r.type === 'replacement').length,
            total_value:     result.rows.reduce((s, r) => s + parseFloat(r.total_value || 0), 0),
            approved_value:  result.rows.filter(r => ['approved','completed'].includes(r.status))
                                .reduce((s, r) => s + parseFloat(r.total_value || 0), 0),
        };

        return res.json({ success: true, data: result.rows, summary, meta: { year: y, month: m } });

    } catch (error) {
        logger.error('❌ getReturnReport Error:', error.message);
        return res.status(500).json({ success: false, message: 'সার্ভারে সমস্যা হয়েছে।' });
    }
};

module.exports = {
    submitReturn,
    getMyReturns,
    getTeamReturns,
    reviewReturn,
    completeReturn,
    getReturnReport
};
