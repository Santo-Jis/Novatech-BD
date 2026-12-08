const { query, withTransaction } = require('../config/db');
const { submitCollectionsWithSettlement } = require('./collection.controller'); // ✅ collection auto-submit
const axios = require('axios');
const logger = require('../config/logger');
const { sendPushNotification } = require('../services/fcm.service');
const { addLedgerEntry } = require('./ledger.controller');
const { postCashByMethod, toYmd, dhakaYmd } = require('../services/cashLedger.service');
const { releaseSettlementCash } = require('../services/srHolding.service');
const { addDuesLedgerEntry } = require('../services/dues.service'); // ← নতুন: dues mutation-এর একমাত্র জায়গা
const { getTodayCashBreakdown, getStockSummary, getSettlementBreakdown } = require('../services/settlementCash.service'); // ✅ সিস্টেম নগদ হিসাবের একমাত্র উৎস

// ─── নগদ পার্থক্যের সীমা ─────────────────────────────────────────────────────
// ⚠️  SYNC: এই মান frontend/src/pages/worker/Settlement.jsx-এর
//           CASH_BLOCK_LIMIT ও CASH_WARN_LIMIT-এর সাথে সবসময় একই রাখতে হবে।
//           একটা বদলালে অপরটাও বদলান।
const CASH_BLOCK_LIMIT = 500;  // ৳৫০০ এর বেশি পার্থক্য হলে explanation বাধ্যতামূলক
const CASH_WARN_LIMIT  = 1;    // ৳১ এর বেশি হলে manager notification-এ flag হয়

// ─── Bangladesh Timezone Helper (UTC+6) ───────────────────────────────────────
// new Date().toISOString() সবসময় UTC ধরে। বাংলাদেশ UTC+6 হওয়ায়
// রাত ১২টার আগে (BD time) server-এ আগের দিনের date আসে।
// এই helper সরাসরি BD local date string (YYYY-MM-DD) রিটার্ন করে।
const getBDToday = () => {
    const now = new Date();
    // UTC milliseconds + 6 ঘণ্টা offset যোগ করলে BD local time পাওয়া যায়
    const bdOffset = 6 * 60 * 60 * 1000;
    const bdDate   = new Date(now.getTime() + bdOffset);
    return bdDate.toISOString().split('T')[0]; // YYYY-MM-DD
};

const getBDNow = () => {
    const bdOffset = 6 * 60 * 60 * 1000;
    return new Date(Date.now() + bdOffset);
};
// ─────────────────────────────────────────────────────────────────────────────

// Firebase নোটিফিকেশন
const { firebaseNotify } = require('../services/firebase.notify');

// ============================================================
// CREATE SETTLEMENT
// POST /api/settlements
// SR দিন শেষে হিসাব জমা দেবে
// ============================================================

const createSettlement = async (req, res) => {
    try {
        const workerId = req.user.id;
        const today    = getBDToday(); // ✅ UTC নয়, BD local date (UTC+6)

        // আজকে আগে settlement আছে কিনা
        const existing = await query(
            'SELECT id, status FROM daily_settlements WHERE worker_id = $1 AND settlement_date = $2',
            [workerId, today]
        );

        if (existing.rows.length > 0) {
            return res.status(400).json({
                success: false,
                message: 'আজকের হিসাব আগেই জমা দেওয়া হয়েছে।'
            });
        }

        // ─── Body থেকে SR-এর ইনপুট ─────────────────────────
        const {
            cash_collected: srCashInput,
            returned_items,             // [{ product_id, qty }] — আজকে ফেরত দিয়েছে
            carry_forward_items,        // [{ product_id, qty }] — ✅ NEW: আগামীকালের জন্য রেখেছে
            shortage_note,
            mismatch_explanation
        } = req.body;

        if (srCashInput === undefined || srCashInput === null) {
            return res.status(400).json({
                success: false,
                message: 'নগদ জমার পরিমাণ দিন।'
            });
        }

        // lastOrderId — settlement record-এর reference হিসেবে শুধু
        const ordersResult = await query(
            `SELECT id FROM orders
             WHERE worker_id = $1 AND DATE(approved_at) = $2 AND status = 'approved'
             AND tenant_id = $3
             ORDER BY approved_at DESC LIMIT 1`,
            [workerId, today, req.tenantId]
        );

        // ✅ FIX: taken_qty এখন orders থেকে নয়, ledger balance থেকে।
        // কারণ: SR একাধিক দিন পণ্য ধরে রাখতে পারে।
        // Ledger balance = সব দিনের order_in − sale_out − return_out − shortage_out
        //                = SR হাতে এই মুহূর্তে যা আছে (সব দিন মিলিয়ে)
        const ledgerRes = await query(
            `SELECT
                product_id,
                product_name,
                SUM(qty * direction) AS in_hand_qty
             FROM sr_stock_ledger
             WHERE worker_id = $1::uuid
             GROUP BY product_id, product_name
             HAVING SUM(qty * direction) > 0`,
            [workerId]
        );

        const allProductIds = ledgerRes.rows.map(r => String(r.product_id));
        const emptyGuard    = allProductIds.length > 0 ? allProductIds : ['00000000-0000-0000-0000-000000000000'];

        // ─── Price lookup — সর্বশেষ approved order থেকে bulk ────
        const priceRes = await query(
            `SELECT DISTINCT ON ((item->>'product_id')::uuid)
                    (item->>'product_id')::uuid AS product_id,
                    (item->>'product_name')::text AS product_name,
                    COALESCE(
                        (item->>'final_price')::numeric,
                        (item->>'price')::numeric, 0
                    ) AS effective_price
             FROM orders o,
                  jsonb_array_elements(
                      CASE WHEN jsonb_typeof(o.items::jsonb) = 'array'
                           THEN o.items::jsonb ELSE '[]'::jsonb END
                  ) AS item
             WHERE o.worker_id = $1::uuid
               AND (item->>'product_id')::uuid = ANY($2::uuid[])
               AND o.status = 'approved'
             AND o.tenant_id = $3
             ORDER BY (item->>'product_id')::uuid, o.approved_at DESC`,
            [workerId, emptyGuard, req.tenantId]
        );
        const priceMap = {};
        priceRes.rows.forEach(r => { priceMap[String(r.product_id)] = r; });

        // ─── আজকের বিক্রয় ও নগদ ডাটা ───────────────────────
        // সিস্টেম নগদ = বিক্রির নগদ + বাকি আদায়ের নগদ (collections + credit_payments)।
        // ✅ SR আগের দিন(গুলো)র হিসাব না দিলে সেগুলোও এই জমায় একসাথে আসে (carry-over)।
        // আগে শুধু sales_transactions.cash_received ধরা হতো — বাকি আদায় বাদ পড়ত।
        // রিপ্লেসমেন্ট/রিটার্নের মূল্য cash_received-এ আগেই বাদ গেছে (দেখো settlementCash.service.js)।
        const cashInfo   = await getTodayCashBreakdown({
            workerId, tenantId: req.tenantId, date: today
        });
        const sales      = {
            total_sales:          cashInfo.total_sales,
            credit_given:         cashInfo.credit_given,
            replacement_value:    cashInfo.replacement_value,
            old_credit_collected: cashInfo.old_credit_collected,
        };
        const systemCash = cashInfo.system_cash;
        // হিসাবের সময়সীমার শুরু (এই তারিখ বাদ) — আগের জমা না থাকলে সীমাহীন
        const windowFrom = cashInfo.window_from_at || '1900-01-01T00:00:00Z';
        const carriedCash = cashInfo.carried_cash || 0;
        const srCash     = parseFloat(srCashInput) || 0;
        if (srCash < 0) {
            return res.status(400).json({ success: false, message: 'নগদ জমার পরিমাণ ঋণাত্মক হতে পারে না।' });
        }
        const cashDifference = Math.round((srCash - systemCash) * 100) / 100;

        // ─── Bulk sold + replaced qty ────────────────────────
        const soldBulkRes = await query(
            `SELECT (item->>'product_id') AS product_id,
                    COALESCE(SUM((item->>'qty')::int), 0) AS qty
             FROM sales_transactions,
                  jsonb_array_elements(COALESCE(items, '[]'::jsonb)) AS item
             WHERE worker_id = $1 AND created_at > $2::timestamptz AND date <= $5::date
               AND (item->>'product_id') = ANY($3)
             AND tenant_id = $4
             GROUP BY (item->>'product_id')`,
            [workerId, windowFrom, allProductIds.length > 0 ? allProductIds : ['__none__'],
                req.tenantId, today]
        );

        const replacedBulkRes = await query(
            `SELECT (item->>'product_id') AS product_id,
                    COALESCE(SUM((item->>'qty')::int), 0) AS qty
             FROM sales_transactions,
                  jsonb_array_elements(COALESCE(replacement_items, '[]'::jsonb)) AS item
             WHERE worker_id = $1 AND created_at > $2::timestamptz AND date <= $5::date
               AND (item->>'product_id') = ANY($3)
               AND tenant_id = $4
             GROUP BY (item->>'product_id')`,
            [workerId, windowFrom, allProductIds.length > 0 ? allProductIds : ['__none__'],
                req.tenantId, today]
        );

        const soldMap     = {};
        const replacedMap = {};
        soldBulkRes.rows.forEach(r     => { soldMap[r.product_id]     = parseInt(r.qty) || 0; });
        replacedBulkRes.rows.forEach(r => { replacedMap[r.product_id] = parseInt(r.qty) || 0; });

        // ─── নগদ পার্থক্য সীমা যাচাই ────────────────────────
        const absDiff = Math.abs(srCash - systemCash);
        if (absDiff > CASH_BLOCK_LIMIT) {
            if (!mismatch_explanation || !String(mismatch_explanation).trim()) {
                return res.status(422).json({
                    success: false,
                    message: `নগদ পার্থক্য ৳${absDiff.toFixed(0)} — ৳${CASH_BLOCK_LIMIT} এর বেশি হলে কারণ লেখা বাধ্যতামূলক।`
                });
            }
        }

        // ─── পণ্যভিত্তিক হিসাব ──────────────────────────────
        const itemsReport      = [];
        let   totalShortageValue = 0;

        for (const ledgerRow of ledgerRes.rows) {
            const pid      = String(ledgerRow.product_id);
            // ✅ taken_qty = ledger balance (সব দিনের জমা হিসেব)
            const takenQty = parseInt(ledgerRow.in_hand_qty) || 0;

            const soldQty     = soldMap[pid]     || 0;
            const replacedQty = replacedMap[pid] || 0;

            const returnedItem = Array.isArray(returned_items)
                ? returned_items.find(r => String(r.product_id) === pid)
                : null;
            const returnedQty = parseInt(returnedItem?.qty) || 0;

            // ✅ carry_forward: SR আগামীকালের জন্য রাখছে — shortage নয়
            // Ledger-এ কোনো পরিবর্তন নেই, পণ্য SR-এর কাছেই থাকবে।
            // পরের দিন takenQty-তে এটা স্বয়ংক্রিয়ভাবে ধরা পড়বে।
            const carryItem = Array.isArray(carry_forward_items)
                ? carry_forward_items.find(r => String(r.product_id) === pid)
                : null;
            const carryQty = parseInt(carryItem?.qty) || 0;

            // ✅ যা ফেরত দেওয়া হয়নি তা SR-এর হাতেই থাকা স্টক — ঘাটতি নয়।
            //
            // takenQty = sr_stock_ledger-এর বর্তমান ব্যালেন্স (বিক্রি আগেই বাদ; রিপ্লেস/রিটার্নে
            // কাস্টমারের কাছ থেকে পাওয়া পণ্য যোগ)। SR ফেরত বা carry না লিখলেও পণ্যটা তার কাছেই
            // আছে, তাই বাকিটা স্বয়ংক্রিয়ভাবে carry forward ধরা হয় — লেজারে কোনো এন্ট্রি পড়ে না,
            // পরের দিন "হাতে" পরিমাণে আপনাআপনি আসে।
            //
            // ঘাটতি এখন শুধু যেখানে প্রমাণ আছে: গুদাম গুনে সংখ্যা কম পেলে
            // (settlement_return_receipts → discrepancy → manager charge/waive)।
            // আগে ফেরত/carry না লিখলেই পুরো হাতের পণ্য ঘাটতি হয়ে SR-এর বকেয়ায় যেত।
            const declaredQty  = returnedQty + carryQty;
            const autoCarryQty = Math.max(0, takenQty - declaredQty);
            const finalCarry   = carryQty + autoCarryQty;
            const shortageQty  = 0;

            const priceInfo      = priceMap[pid];
            const effectivePrice = parseFloat(priceInfo?.effective_price || 0);
            const shortageValue  = shortageQty * effectivePrice;
            totalShortageValue  += shortageValue;

            itemsReport.push({
                product_id:        ledgerRow.product_id,
                name:              priceInfo?.product_name || ledgerRow.product_name || 'অজানা',
                taken_qty:         takenQty,
                sold_qty:          soldQty,
                replacement_qty:   replacedQty,
                returned_qty:      returnedQty,
                carry_forward_qty: finalCarry,      // SR-এর ঘোষণা + স্বয়ংক্রিয় (ফেরত না দেওয়া অংশ)
                auto_carry_qty:    autoCarryQty,    // এর মধ্যে SR নিজে লেখেনি, সিস্টেম ধরেছে
                shortage_qty:      shortageQty,
                shortage_value:    shortageValue,
                price:             effectivePrice
            });
        }

                // ─── Settlement সেভ ──────────────────────────────────
        //   cash_collected = SR-এর দেওয়া নগদ (sr input)
        //   cash_difference = পার্থক্য (audit এর জন্য)
        //   order_id = শেষ অর্ডারের id (reference হিসেবে)
        const lastOrderId = ordersResult.rows.length > 0
            ? ordersResult.rows[ordersResult.rows.length - 1].id
            : null;

        // ─── FIX #2 — Settlement INSERT + Ledger একই Transaction-এ ────
        // আগে settlement INSERT আলাদা query()-এ এবং ledger entries null client দিয়ে
        // আলাদাভাবে করা হত। ফলে settlement save হলে কিন্তু ledger fail করলে
        // data inconsistent হত — ledger ছাড়া settlement থাকত।
        // এখন সবকিছু একটি withTransaction()-এ, যেকোনো failure-এ সব rollback হবে।
        const result = await withTransaction(async (client) => {
            const insertResult = await client.query(
                `INSERT INTO daily_settlements (worker_id, order_id, settlement_date,
                  items_taken, total_sales_amount,
                  cash_collected, cash_difference,
                  credit_given,
                  old_credit_collected, replacement_value,
                  shortage_qty_value, shortage_note, mismatch_explanation, tenant_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                 RETURNING id`,
                [
                    workerId,
                    lastOrderId,
                    today,
                    JSON.stringify(itemsReport),
                    sales.total_sales,
                    srCash,
                    cashDifference,
                    sales.credit_given,
                    sales.old_credit_collected,
                    sales.replacement_value,
                    totalShortageValue,
                    shortage_note || null,
                    mismatch_explanation?.trim() || null,
                    req.tenantId  // $14 tenant_id
                ]
            );

            const settlementId = insertResult.rows[0].id;

            // ✅ আজকের pending collections → submitted হিসেবে mark করো
            await submitCollectionsWithSettlement(client, workerId, settlementId, today);
            for (const item of itemsReport) {
                // ফেরত দেওয়া পণ্য
                if (item.returned_qty > 0) {
                    await addLedgerEntry(client, {
                        worker_id:      workerId,
                        product_id:     item.product_id,
                        product_name:   item.name,
                        txn_type:       'return_out',
                        direction:      -1,
                        qty:            item.returned_qty,
                        reference_id:   settlementId,
                        reference_type: 'settlement',
                        note:           `Settlement ফেরত — ${today}`,
                        created_by:     workerId,
                        tenantId:       req.tenantId,
                    });

                    // ✅ Phase 2: SR-এর ledger থেকে বাদ গেলেও এখনই
                    // products.stock বাড়বে না — শুধু SR "ফেরত দিচ্ছি" বলেছে,
                    // warehouse এখনো physically গুনে receive করেনি।
                    // এই row টা receiving queue-তে যোগ হলো; manager/warehouse
                    // /api/settlement-returns/:id/receive দিয়ে confirm করলে
                    // তখনই stock বাড়বে (দেখুন settlementReturns.controller.js)।
                    await client.query(
                        `INSERT INTO settlement_return_receipts
                            (settlement_id, worker_id, product_id, product_name,
                             qty_claimed, price, status, tenant_id)
                         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)`,
                        [
                            settlementId,
                            workerId,
                            item.product_id,
                            item.name,
                            item.returned_qty,
                            item.price || 0,
                            req.tenantId,
                        ]
                    );
                }
                // ঘাটতি পণ্যও OUT হিসেবে রেকর্ড (হারিয়ে গেছে বা দায় নেওয়া হয়েছে)
                if (item.shortage_qty > 0) {
                    await addLedgerEntry(client, {
                        worker_id:      workerId,
                        product_id:     item.product_id,
                        product_name:   item.name,
                        txn_type:       'return_out',
                        direction:      -1,
                        qty:            item.shortage_qty,
                        reference_id:   settlementId,
                        reference_type: 'settlement',
                        note:           `ঘাটতি — ${today}`,
                        created_by:     workerId,
                        tenantId:       req.tenantId,
                    });
                }
            }

            return insertResult;
        });

        // ─── Manager কে Firebase নোটিফিকেশন ────────────────
        if (req.user.manager_id) {
            const hasCashMismatch = Math.abs(cashDifference) > 1;
            const carryNote = carriedCash > 0
                ? ` (আগের ${cashInfo.carried_days.length} দিনের ৳${Math.round(carriedCash)} সহ)`
                : '';
            let message = `✅ ${req.user.name_bn} হিসাব জমা দিয়েছে।${carryNote}`;
            if (totalShortageValue > 0 && hasCashMismatch) {
                message = `⚠️ ${req.user.name_bn} — ৳${totalShortageValue} পণ্য ঘাটতি + ৳${Math.abs(cashDifference).toFixed(0)} নগদ পার্থক্য।`;
            } else if (totalShortageValue > 0) {
                message = `⚠️ ${req.user.name_bn} এর হিসাবে ৳${totalShortageValue} পণ্য ঘাটতি আছে।`;
            } else if (hasCashMismatch) {
                message = `⚠️ ${req.user.name_bn} এর নগদে ৳${Math.abs(cashDifference).toFixed(0)} পার্থক্য আছে।`;
            }

            await firebaseNotify(
                `notifications/${req.user.manager_id}/settlements`,
                {
                    settlementId:    result.rows[0].id,
                    workerName:      req.user.name_bn,
                    totalSales:      sales.total_sales,
                    shortageValue:   totalShortageValue,
                    cashDifference:  cashDifference,
                    hasShortage:     totalShortageValue > 0,
                    hasCashMismatch: hasCashMismatch,
                    message
                }
            );
            // FCM Push
            sendPushNotification(req.user.manager_id, {
                title: hasCashMismatch || totalShortageValue > 0 ? '⚠️ হিসাব জমা (ঘাটতি)' : '✅ হিসাব জমা',
                body:  message,
                type:  'settlement',
                data:  { settlementId: String(result.rows[0].id) }
            }).catch(() => {});
        }

        return res.status(201).json({
            success: true,
            message: 'হিসাব জমা দেওয়া হয়েছে। Manager এর অনুমোদনের অপেক্ষায়।',
            data: {
                settlement_id:   result.rows[0].id,
                items:           itemsReport,
                total_shortage:  totalShortageValue,
                total_sales:     sales.total_sales,
                cash_collected:  srCash,
                cash_difference: cashDifference,
                system_cash:     systemCash,
                carried_cash:    carriedCash,
                carried_days:    cashInfo.carried_days || []
            }
        });

    } catch (error) {
        logger.error('❌ Create Settlement Error:', error.message);
        return res.status(500).json({ success: false, message: 'হিসাব জমায় সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET MY SETTLEMENTS
// GET /api/settlements/my
// ============================================================

const getMySettlements = async (req, res) => {
    try {
        const { month, year } = req.query;
        const bdNow        = getBDNow(); // ✅ BD local time থেকে default year/month
        const currentYear  = year  || bdNow.getUTCFullYear();
        const currentMonth = month || bdNow.getUTCMonth() + 1;

        const result = await query(
            `SELECT ds.*,
                    m.name_bn AS manager_name
             FROM daily_settlements ds
             LEFT JOIN users m ON ds.manager_id = m.id
             WHERE ds.worker_id = $1
               AND EXTRACT(YEAR  FROM ds.settlement_date) = $2
               AND EXTRACT(MONTH FROM ds.settlement_date) = $3
             AND ds.tenant_id = $4
             ORDER BY ds.settlement_date DESC`,
            [req.user.id, currentYear, currentMonth, req.tenantId]
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ My Settlements Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET PENDING SETTLEMENTS
// GET /api/settlements/pending
// ============================================================

const getPendingSettlements = async (req, res) => {
    try {
        let conditions = ["ds.status = 'pending'", 'ds.tenant_id = $1'];
        let params = [req.tenantId];
        let paramCount = 1;

        if (req.user.role !== 'admin') {
            paramCount++;
            conditions.push(`u.manager_id = $${paramCount}`);
            params.push(req.user.id);
        }

        const result = await query(
            `SELECT ds.*,
                    u.name_bn AS worker_name,
                    u.employee_code
             FROM daily_settlements ds
             JOIN users u ON ds.worker_id = u.id
             WHERE ${conditions.join(' AND ')}
             ORDER BY ds.created_at ASC`,
            params
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ Pending Settlements Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// APPROVE SETTLEMENT
// PUT /api/settlements/:id/approve
// ============================================================

const approveSettlement = async (req, res) => {
    try {
        const { id }   = req.params;
        const { note } = req.body;

        const settlement = await query(
            "SELECT * FROM daily_settlements WHERE id = $1 AND status = 'pending'",
            [id]
        );

        if (settlement.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'পেন্ডিং হিসাব পাওয়া যায়নি।'
            });
        }

        const s              = settlement.rows[0];
        // DB schema:
        //   cash_collected  = SR-এর জমা দেওয়া নগদ (srCash)
        //   cash_difference = srCash − systemCash  (+ বেশি, − কম)
        const srCash         = parseFloat(s.cash_collected  || 0);
        const cashDiff       = parseFloat(s.cash_difference || 0);
        const systemCash     = srCash - cashDiff;   // সিস্টেমে বিক্রয় অনুযায়ী প্রত্যাশিত নগদ
        // cashDiff < 0 → SR কম জমা দিয়েছে → বকেয়া বাড়বে
        const cashShortfall  = cashDiff < 0 ? Math.abs(cashDiff) : 0;
        // ✅ FIX: DB থেকে shortage_qty_value নাও — approve path-এও dues যোগ হবে
        const productShortage = parseFloat(s.shortage_qty_value || 0);

        await withTransaction(async (client) => {
            await client.query(
                `UPDATE daily_settlements
                 SET status       = 'approved',
                     manager_id   = $1,
                     manager_note = $2,
                     approved_at  = NOW(),
                     updated_at   = NOW()
                 WHERE id = $3
             AND tenant_id = $4`,
                [req.user.id, note || null, id, req.tenantId]
            );

            await client.query(
                `UPDATE attendance
                 SET settlement_approved = true, updated_at = NOW()
                 WHERE user_id = $1 AND date = $2
             AND tenant_id = $3`,
                [s.worker_id, s.settlement_date, req.tenantId]
            );

            // ক্যাশ লেজার: SR-এর হাতের নগদ খালাস, জমা দেওয়া নগদ কোম্পানির নগদে — একই transaction
            await releaseSettlementCash(client, { tenantId: req.tenantId, settlement: s, userId: req.user.id, status: 'approved' });

            // ✅ FIX (rev2): dues_ledger insert + outstanding_dues update — এখন
            // একটাই shared function দিয়ে: addDuesLedgerEntry() (দেখুন
            // services/dues.service.js)। আগে এই SQL block settlement
            // controller-এর ৪ জায়গায় হাতে কপি করা ছিল — সেটাই আগের
            // trigger-double-count bug-এর মূল কারণ ছিল।
            if (cashShortfall > 0) {
                await addDuesLedgerEntry(client, {
                    workerId:     s.worker_id,
                    settlementId: id,
                    dueType:      'cash_mismatch',
                    amount:       cashShortfall,
                    cashAmount:   cashShortfall,
                    note:         `নগদ ঘাটতি: সিস্টেম ৳${systemCash.toFixed(0)} — SR জমা ৳${srCash.toFixed(0)}`,
                    createdBy:    req.user.id,
                    tenantId:     req.tenantId,
                });
            }
            if (productShortage > 0) {
                await addDuesLedgerEntry(client, {
                    workerId:     s.worker_id,
                    settlementId: id,
                    dueType:      'product_shortage',
                    amount:       productShortage,
                    note:         `পণ্য ঘাটতি ৳${productShortage.toFixed(0)} — অনুমোদন সময় রেকর্ড`,
                    createdBy:    req.user.id,
                    tenantId:     req.tenantId,
                });
            }
        });

        // ✅ FIX: notification-এ পণ্য ঘাটতিও দেখাও
        const parts = [];
        if (cashShortfall  > 0) parts.push(`৳${cashShortfall.toFixed(0)} নগদ ঘাটতি`);
        if (productShortage > 0) parts.push(`৳${productShortage.toFixed(0)} পণ্য ঘাটতি`);

        const notifyMsg = parts.length > 0
            ? `✅ হিসাব অনুমোদিত। তবে ${parts.join(' + ')} আপনার বকেয়ায় যোগ হয়েছে।`
            : '✅ Manager হিসাব অনুমোদন করেছেন। এখন চেক-আউট করুন।';

        await firebaseNotify(
            `notifications/${s.worker_id}/settlement`,
            { settlementId: id, status: 'approved', cashShortfall, productShortage, message: notifyMsg }
        );
        // FCM Push
        sendPushNotification(s.worker_id, {
            title: parts.length > 0 ? '✅ হিসাব অনুমোদিত (ঘাটতি)' : '✅ হিসাব অনুমোদিত',
            body:  notifyMsg,
            type:  'settlement_result',
            data:  { settlementId: String(id) }
        }).catch(() => {});

        const totalShortfallMsg = (cashShortfall + productShortage).toFixed(0);
        return res.status(200).json({
            success: true,
            cashShortfall,
            productShortage,
            message: parts.length > 0
                ? `হিসাব অনুমোদন সফল। মোট ৳${totalShortfallMsg} (${parts.join(' + ')}) SR এর বকেয়ায় যোগ হয়েছে।`
                : 'হিসাব অনুমোদন সফল। SR এখন চেক-আউট করতে পারবে।'
        });

    } catch (error) {
        logger.error('❌ Approve Settlement Error:', error.message);
        return res.status(500).json({ success: false, message: 'অনুমোদনে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// DISPUTE SETTLEMENT
// PUT /api/settlements/:id/dispute
// ============================================================

const disputeSettlement = async (req, res) => {
    try {
        const { id }                   = req.params;
        const { shortage_value, note } = req.body;

        const settlement = await query(
            'SELECT * FROM daily_settlements WHERE id = $1',
            [id]
        );

        if (settlement.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'হিসাব পাওয়া যায়নি।' });
        }

        const s             = settlement.rows[0];
        const finalShortage = parseFloat(shortage_value || s.shortage_qty_value || 0);
        const cashDiff      = parseFloat(s.cash_difference || 0);
        const cashShortfall = cashDiff < 0 ? Math.abs(cashDiff) : 0;
        // মোট বকেয়া = পণ্য ঘাটতি + নগদ ঘাটতি
        const totalDues     = finalShortage + cashShortfall;

        await withTransaction(async (client) => {
            await client.query(
                `UPDATE daily_settlements
                 SET status             = 'disputed',
                     manager_id         = $1,
                     manager_note       = $2,
                     shortage_qty_value = $3,
                     updated_at         = NOW()
                 WHERE id = $4
             AND tenant_id = $5`,
                [req.user.id, note || null, finalShortage, id, req.tenantId]
            );

            // ক্যাশ লেজার: বিতর্কিত হলেও SR যে নগদ জমা দিয়েছে তা কোম্পানির নগদে ঢোকে
            // (আগেই অনুমোদিত হয়ে থাকলে আবার খালাস নয় — নইলে SR-এর পরের দিনের জমা নগদ উঠে যেত)
            if (s.status === 'pending') {
                await releaseSettlementCash(client, { tenantId: req.tenantId, settlement: s, userId: req.user.id, status: 'disputed' });
            }

            // ✅ FIX (rev2): shared addDuesLedgerEntry() — approveSettlement-এর
            // মতো একই কারণে।
            if (finalShortage > 0) {
                await addDuesLedgerEntry(client, {
                    workerId:     s.worker_id,
                    settlementId: id,
                    dueType:      'product_shortage',
                    amount:       finalShortage,
                    note:         'পণ্য ঘাটতি — Manager নিশ্চিত',
                    createdBy:    req.user.id,
                    tenantId:     req.tenantId,
                });
            }
            if (cashShortfall > 0) {
                await addDuesLedgerEntry(client, {
                    workerId:     s.worker_id,
                    settlementId: id,
                    dueType:      'cash_mismatch',
                    amount:       cashShortfall,
                    cashAmount:   cashShortfall,
                    note:         `নগদ ঘাটতি ৳${cashShortfall} — dispute`,
                    createdBy:    req.user.id,
                    tenantId:     req.tenantId,
                });
            }
        });

        const notifyParts = [];
        if (finalShortage > 0) notifyParts.push(`৳${Math.round(finalShortage)} পণ্য ঘাটতি`);
        if (cashShortfall > 0) notifyParts.push(`৳${Math.round(cashShortfall)} নগদ ঘাটতি`);

        await firebaseNotify(
            `notifications/${s.worker_id}/settlement`,
            {
                settlementId:   id,
                status:         'disputed',
                shortageValue:  finalShortage,
                cashShortfall,
                totalDues,
                message: `⚠️ ${notifyParts.join(' + ')} — মোট ৳${Math.round(totalDues)} বকেয়ায় যোগ হয়েছে।`
            }
        );
        // FCM Push
        sendPushNotification(s.worker_id, {
            title: '⚠️ হিসাবে ঘাটতি',
            body:  `${notifyParts.join(' + ')} — মোট ৳${Math.round(totalDues)} বকেয়ায় যোগ হয়েছে।`,
            type:  'settlement_result',
            data:  { settlementId: String(id), status: 'disputed' }
        }).catch(() => {});

        return res.status(200).json({
            success: true,
            totalDues,
            message: `চিহ্নিত হয়েছে। মোট ৳${Math.round(totalDues)} SR এর বকেয়ায় যোগ হয়েছে।`
        });

    } catch (error) {
        logger.error('❌ Dispute Settlement Error:', error.message);
        return res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
    }
};

// ============================================================
// PAY SHORTAGE
// POST /api/settlements/:id/pay-shortage
// ============================================================

const payShortage = async (req, res) => {
    try {
        const { id }                         = req.params;
        const { amount, payment_method, note } = req.body;

        if (!amount || amount <= 0) {
            return res.status(400).json({ success: false, message: 'সঠিক পরিমাণ দিন।' });
        }

        const settlement = await query(
            'SELECT worker_id FROM daily_settlements WHERE id = $1',
            [id]
        );

        if (settlement.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'হিসাব পাওয়া যায়নি।' });
        }

        const workerId = settlement.rows[0].worker_id;

        // ✅ FIX: সব কাজ একটা transaction-এ করো
        // আগে শুধু shortage_payments-এ INSERT হত, outstanding_dues কখনো কমত না
        let settlementFullyPaid = false;
        let settlementDate      = null;

        await withTransaction(async (client) => {
            // ১. পরিশোধ রেকর্ড করো
            const method = payment_method || 'cash_paid';
            const paid = await client.query(
                `INSERT INTO shortage_payments (worker_id, settlement_id, amount, payment_method, note, created_by, tenant_id) VALUES ($1, $2, $3, $4, $5, $6, $7)
                 RETURNING id, payment_date, created_at`,
                [
                    workerId,
                    id, amount,
                    method,
                    note || null,
                    req.user.id, req.tenantId]
            );

            // ক্যাশ লেজার: শুধু নগদে (cash_paid) দিলেই কোম্পানির নগদ বাড়ে।
            // বেতন/কমিশন থেকে কাটলে (salary_deduction/commission_deduction) হাতে নগদ আসে না।
            if (method === 'cash_paid') {
                const row = paid.rows[0];
                await postCashByMethod(client, {
                    tenantId: req.tenantId, method: 'cash',
                    entryDate: toYmd(row.payment_date) || dhakaYmd(row.created_at),
                    direction: 'in', amount: parseFloat(amount), category: 'shortage_payment',
                    sourceTable: 'shortage_payments', sourceId: row.id,
                    note: note || 'SR ঘাটতি নগদে পরিশোধ', createdBy: req.user.id,
                });
            }

            // ✅ FIX: ২. outstanding_dues থেকে পরিশোধ করা amount বাদ দাও
            await client.query(
                `UPDATE users
                 SET outstanding_dues = GREATEST(0, outstanding_dues - $1),
                     updated_at       = NOW()
                 WHERE id = $2
             AND tenant_id = $3`,
                [parseFloat(amount), workerId, req.tenantId]
            );

            // ৩. বাকি dues চেক করো (update-এর পরে)
            const workerRes = await client.query(
                'SELECT outstanding_dues FROM users WHERE id = $1',
                [workerId]
            );
            const remainingDues = parseFloat(workerRes.rows[0].outstanding_dues);

            // ৪. বকেয়া শূন্য হলে settlement approve করো
            if (remainingDues <= 0) {
                settlementFullyPaid = true;

                const settlementRes = await client.query(
                    'SELECT settlement_date FROM daily_settlements WHERE id = $1',
                    [id]
                );
                settlementDate = settlementRes.rows[0].settlement_date;

                await client.query(
                    `UPDATE daily_settlements
                     SET status = 'approved', approved_at = NOW(), updated_at = NOW()
                     WHERE id = $1
             AND tenant_id = $2`,
                    [id, req.tenantId]
                );
                await client.query(
                    `UPDATE attendance
                     SET settlement_approved = true, updated_at = NOW()
                     WHERE user_id = $1 AND date = $2
             AND tenant_id = $3`,
                    [workerId, settlementDate, req.tenantId]
                );
            }
        });

        // ৫. Notification (transaction-এর বাইরে)
        if (settlementFullyPaid) {
            await firebaseNotify(
                `notifications/${workerId}/settlement`,
                {
                    settlementId: id,
                    status:       'approved',
                    message:      '✅ ঘাটতি পরিশোধ সম্পন্ন। এখন চেক-আউট করুন।'
                }
            );
            sendPushNotification(workerId, {
                title: '✅ ঘাটতি পরিশোধ সম্পন্ন',
                body:  'ঘাটতি পরিশোধ সম্পন্ন। এখন চেক-আউট করুন।',
                type:  'settlement_result',
                data:  { settlementId: String(id) }
            }).catch(() => {});
        }

        return res.status(200).json({
            success:            true,
            fully_paid:         settlementFullyPaid,
            message: settlementFullyPaid
                ? `৳${amount} পরিশোধ সম্পন্ন। বকেয়া শূন্য হয়েছে, settlement অনুমোদিত হয়েছে।`
                : `৳${amount} পরিশোধ রেকর্ড হয়েছে।`
        });

    } catch (error) {
        logger.error('❌ Pay Shortage Error:', error.message);
        return res.status(500).json({ success: false, message: 'পরিশোধ রেকর্ডে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET ALL SETTLEMENTS (Admin)
// GET /api/settlements/all
// ============================================================

const getAllSettlements = async (req, res) => {
    try {
        const { from, to, status, worker_id } = req.query;
        const today    = getBDToday(); // ✅ BD local date
        const fromDate = from || today;
        const toDate   = to   || today;

        // 🚨 CRITICAL FIX (31 July 2026): tenant_id filter ছিল না — অন্য
        // tenant-এর দৈনিক settlement (আর্থিক তথ্য) দেখা যেত।
        let conditions = ['ds.settlement_date BETWEEN $1 AND $2', 'u.tenant_id = $3'];
        let params     = [fromDate, toDate, req.tenantId];
        let paramCount = 3;

        if (status) {
            paramCount++;
            conditions.push(`ds.status = $${paramCount}`);
            params.push(status);
        }

        if (worker_id) {
            paramCount++;
            conditions.push(`ds.worker_id = $${paramCount}`);
            params.push(worker_id);
        }

        const result = await query(
            `SELECT ds.*,
                    u.name_bn AS worker_name, u.employee_code,
                    m.name_bn AS manager_name
             FROM daily_settlements ds
             JOIN users u  ON ds.worker_id  = u.id
             LEFT JOIN users m ON ds.manager_id = m.id
             WHERE ${conditions.join(' AND ')}
             ORDER BY ds.settlement_date DESC, ds.created_at DESC`,
            params
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ All Settlements Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET SETTLEMENT DETAIL
// GET /api/settlements/:id
// ============================================================

const getSettlementDetail = async (req, res) => {
    try {
        const result = await query(
            `SELECT ds.*,
                    u.name_bn AS worker_name, u.employee_code,
                    m.name_bn AS manager_name
             FROM daily_settlements ds
             JOIN users u  ON ds.worker_id  = u.id
             LEFT JOIN users m ON ds.manager_id = m.id
             WHERE ds.id = $1
             AND ds.tenant_id = $2`,
            [req.params.id, req.tenantId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'হিসাব পাওয়া যায়নি।' });
        }

        const settlement = result.rows[0];

        // ✅ SR (worker) শুধু নিজের হিসাব দেখতে পারবে — আগে একই tenant-এর যে কেউ যেকোনো id দিয়ে দেখতে পারত।
        if (req.user.role === 'worker' && settlement.worker_id !== req.user.id) {
            return res.status(403).json({ success: false, message: 'এই হিসাব আপনার নয়।' });
        }

        // Manager শুধু নিজের টিমের settlement দেখতে পারবে।
        // ✅ FIX: settlement.manager_id ব্যবহার করা ভুল — pending settlement-এ
        // manager_id = NULL, তাই সব manager 403 পেত।
        // সঠিক check: worker-এর users.manager_id দিয়ে টিম যাচাই করো।
        if (req.user.role === 'manager') {
            const workerCheck = await query(
                'SELECT manager_id FROM users WHERE id = $1',
                [settlement.worker_id]
            );
            const workerManagerId = workerCheck.rows[0]?.manager_id;
            if (workerManagerId !== req.user.id) {
                return res.status(403).json({ success: false, message: 'এই হিসাব আপনার টিমের নয়।' });
            }
        }

        const shortagePayments = await query(
            `SELECT sp.*, u.name_bn AS created_by_name
             FROM shortage_payments sp
             JOIN users u ON sp.created_by = u.id
             WHERE sp.settlement_id = $1
             AND sp.tenant_id = $2
             ORDER BY sp.created_at ASC`,
            [req.params.id, req.tenantId]
        );

        // বিস্তারিত ভাঙা (নগদের উৎস, দিনভিত্তিক, দোকানভিত্তিক, পণ্যের প্রবাহ…) — শুধু দেখানোর জন্য;
        // ব্যর্থ হলেও মূল বিস্তারিত আটকাবে না
        let breakdown = null;
        try {
            breakdown = await getSettlementBreakdown({ settlement, tenantId: req.tenantId });
        } catch (e) {
            logger.error('❌ Settlement Breakdown Error:', e.message);
        }

        return res.status(200).json({
            success: true,
            data: {
                settlement:        settlement,
                shortage_payments: shortagePayments.rows,
                breakdown
            }
        });

    } catch (error) {
        logger.error('❌ Settlement Detail Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET TODAY'S CASH BREAKDOWN (সিস্টেম নগদ হিসাব)
// GET /api/settlements/today-cash
// Settlement স্ক্রিনের "সিস্টেম হিসাব" — createSettlement যে মান দিয়ে মেলায়, হুবহু সেটাই।
// ============================================================

const getTodayCash = async (req, res) => {
    try {
        const data = await getTodayCashBreakdown({
            workerId: req.user.id,
            tenantId: req.tenantId,
            date:     getBDToday(),
        });
        // পণ্যের প্রবাহ (মূল্যসহ) — শুধু দেখানোর জন্য; ব্যর্থ হলেও নগদের হিসাব আটকাবে না
        let stock = null;
        try {
            stock = await getStockSummary({
                workerId: req.user.id, tenantId: req.tenantId, fromAt: data.window_from_at,
            });
        } catch (e) {
            logger.error('❌ Stock Summary Error:', e.message);
        }
        return res.status(200).json({ success: true, data: { ...data, stock } });
    } catch (error) {
        logger.error('❌ Today Cash Error:', error.message);
        return res.status(500).json({ success: false, message: 'নগদের হিসাব আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET TODAY'S SETTLEMENT PREVIEW (product-wise sold qty)
// GET /api/settlements/today-preview
// ============================================================

const getTodayPreview = async (req, res) => {
    try {
        const workerId = req.user.id;
        const today    = getBDToday(); // ✅ BD local date (UTC+6)

        // আজকের সব approved অর্ডার (একটা নয়, সব)
        const ordersResult2 = await query(
            `SELECT id, items FROM orders
             WHERE worker_id = $1 AND DATE(requested_at) = $2 AND status = 'approved'
             AND tenant_id = $3
             ORDER BY requested_at ASC`,
            [workerId, today, req.tenantId]
        );

        // সব অর্ডারের items মার্জ করো
        const mergedMap2 = {};
        for (const ord of ordersResult2.rows) {
            const oi = Array.isArray(ord.items) ? ord.items :
                (typeof ord.items === 'string' ? JSON.parse(ord.items) : []);
            for (const item of oi) {
                const pid = item.product_id;
                if (!mergedMap2[pid]) mergedMap2[pid] = { ...item, approved_qty: 0 };
                mergedMap2[pid].approved_qty += parseInt(item.approved_qty || item.requested_qty) || 0;
                if (item.final_price) mergedMap2[pid].final_price = parseFloat(item.final_price);
            }
        }
        const allOrderItems = Object.values(mergedMap2);

        if (allOrderItems.length === 0) {
            return res.status(200).json({ success: true, data: { items: [] } });
        }

        // একটা query-তে সব পণ্যের sold_qty
        const soldRes = await query(
            `SELECT item->>'product_id' AS product_id,
                    COALESCE(SUM((item->>'qty')::int), 0) AS qty
             FROM sales_transactions,
                  jsonb_array_elements(COALESCE(items, '[]'::jsonb)) AS item
             WHERE worker_id = $1 AND date = $2
             AND tenant_id = $3
             GROUP BY item->>'product_id'`,
            [workerId, today, req.tenantId]
        );

        // একটা query-তে সব পণ্যের replacement_qty
        const replRes = await query(
            `SELECT item->>'product_id' AS product_id,
                    COALESCE(SUM((item->>'qty')::int), 0) AS qty
             FROM sales_transactions,
                  jsonb_array_elements(COALESCE(replacement_items, '[]'::jsonb)) AS item
             WHERE worker_id = $1 AND date = $2
             AND tenant_id = $3
             GROUP BY item->>'product_id'`,
            [workerId, today, req.tenantId]
        );

        const soldMap = {};
        soldRes.rows.forEach(r => { soldMap[r.product_id] = parseInt(r.qty) || 0; });

        const replMap = {};
        replRes.rows.forEach(r => { replMap[r.product_id] = parseInt(r.qty) || 0; });

        const itemsData = allOrderItems.map(orderItem => ({
            product_id:      orderItem.product_id,
            name:            orderItem.product_name,
            taken_qty:       parseInt(orderItem.approved_qty || orderItem.requested_qty) || 0,
            sold_qty:        soldMap[orderItem.product_id]  || 0,
            replacement_qty: replMap[orderItem.product_id]  || 0,
            price:           parseFloat(orderItem.final_price || orderItem.price) || 0,
        }));

        return res.status(200).json({ success: true, data: { items: itemsData } });

    } catch (error) {
        logger.error('❌ Today Preview Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET MY STATEMENT — মাসিক সারসংক্ষেপ (কয়েক মাস একসাথে)
const getMyStatement = async (req, res) => {
    try {
        const workerId = req.user.id;
        const now      = getBDNow();

        const toYear  = parseInt(req.query.to_year  || now.getUTCFullYear());
        const toMonth = parseInt(req.query.to_month || now.getUTCMonth() + 1);

        // ✅ FIX: JavaScript Date দিয়ে ৫ মাস পিছিয়ে → inclusive ৬ মাস
        const fromDate  = new Date(Date.UTC(toYear, toMonth - 1 - 5, 1));
        const fromYear  = parseInt(req.query.from_year  || fromDate.getUTCFullYear());
        const fromMonth = parseInt(req.query.from_month || fromDate.getUTCMonth() + 1);

        const [settlementRes, commissionRes, salaryRes, duesHistRes, duesRes] = await Promise.all([

            query(`SELECT
                EXTRACT(YEAR  FROM settlement_date)::int AS year,
                EXTRACT(MONTH FROM settlement_date)::int AS month,
                COUNT(*)                                 AS total_days,
                COALESCE(SUM(total_sales_amount),  0)   AS total_sales,
                COALESCE(SUM(cash_collected),      0)   AS total_cash_collected,
                COALESCE(SUM(credit_given),        0)   AS total_credit_given,
                COALESCE(SUM(shortage_qty_value),  0)   AS total_shortage_value,
                COALESCE(SUM(replacement_value),   0)   AS total_replacement_value,
                COALESCE(SUM(old_credit_collected),0)   AS total_old_credit_collected,
                COUNT(*) FILTER (WHERE status='approved')  AS approved_days,
                COUNT(*) FILTER (WHERE status='disputed')  AS disputed_days,
                COUNT(*) FILTER (WHERE status='pending')   AS pending_days
             FROM daily_settlements
             WHERE worker_id=$1
               AND EXTRACT(YEAR FROM settlement_date)*12+EXTRACT(MONTH FROM settlement_date)
                   BETWEEN ($2*12+$3) AND ($4*12+$5)
             GROUP BY year,month ORDER BY year DESC,month DESC`,
            [workerId, fromYear, fromMonth, toYear, toMonth]),

            query(`SELECT
                EXTRACT(YEAR  FROM date)::int AS year,
                EXTRACT(MONTH FROM date)::int AS month,
                COALESCE(SUM(sales_amount),     0) AS total_sales,
                COALESCE(SUM(commission_amount),0) AS total_commission,
                COUNT(*) FILTER (WHERE paid=true)  AS paid_days,
                COUNT(*) FILTER (WHERE paid=false) AS unpaid_days
             FROM commission
             WHERE user_id=$1 AND type='daily'
               AND EXTRACT(YEAR FROM date)*12+EXTRACT(MONTH FROM date)
                   BETWEEN ($2*12+$3) AND ($4*12+$5)
             GROUP BY year,month ORDER BY year DESC,month DESC`,
            [workerId, fromYear, fromMonth, toYear, toMonth]),

            query(`SELECT sp.year, sp.month,
                sp.basic_salary, sp.total_commission,
                sp.attendance_deduction,
                sp.outstanding_dues_deducted AS dues_deducted,
                sp.net_payable, sp.paid_at, sp.status,
                u.name_bn AS approved_by_name
             FROM salary_payments sp
             LEFT JOIN users u ON sp.approved_by=u.id
             WHERE sp.worker_id=$1
               AND (sp.year*12+sp.month) BETWEEN ($2*12+$3) AND ($4*12+$5)
             ORDER BY sp.year DESC, sp.month DESC`,
            [workerId, fromYear, fromMonth, toYear, toMonth]),

            query(`SELECT
                EXTRACT(YEAR  FROM created_at)::int AS year,
                EXTRACT(MONTH FROM created_at)::int AS month,
                due_type,
                COALESCE(SUM(CASE WHEN amount>0 THEN amount  ELSE 0 END),0) AS dues_added,
                COALESCE(SUM(CASE WHEN amount<0 THEN ABS(amount) ELSE 0 END),0) AS dues_cleared
             FROM dues_ledger
             WHERE worker_id=$1
               AND EXTRACT(YEAR FROM created_at)*12+EXTRACT(MONTH FROM created_at)
                   BETWEEN ($2*12+$3) AND ($4*12+$5)
             GROUP BY year,month,due_type ORDER BY year DESC,month DESC`,
            [workerId, fromYear, fromMonth, toYear, toMonth]),

            query(`SELECT outstanding_dues, cash_dues, name_bn AS name FROM users WHERE id=$1`,
            [workerId]),
        ]);

        const currentDues = duesRes.rows[0] || {};

        const monthMap = {};
        const touch = (year, month) => {
            const k = `${year}-${String(month).padStart(2,'0')}`;
            if (!monthMap[k]) monthMap[k] = { year, month, settlement:null, commission:null, salary:null, dues:null };
            return k;
        };

        settlementRes.rows.forEach(r => {
            monthMap[touch(r.year, r.month)].settlement = {
                total_days:                 +r.total_days,
                approved_days:              +r.approved_days,
                disputed_days:              +r.disputed_days,
                pending_days:               +r.pending_days,
                total_sales:                +r.total_sales,
                total_cash_collected:       +r.total_cash_collected,
                total_credit_given:         +r.total_credit_given,
                total_shortage_value:       +r.total_shortage_value,
                total_replacement_value:    +r.total_replacement_value,
                total_old_credit_collected: +r.total_old_credit_collected,
            };
        });

        commissionRes.rows.forEach(r => {
            monthMap[touch(r.year, r.month)].commission = {
                total_sales:      +r.total_sales,
                total_commission: +r.total_commission,
                paid_days:        +r.paid_days,
                unpaid_days:      +r.unpaid_days,
            };
        });

        salaryRes.rows.forEach(r => {
            monthMap[touch(r.year, r.month)].salary = {
                basic_salary:         +(r.basic_salary      ||0),
                total_commission:     +(r.total_commission  ||0),
                dues_deducted:        +(r.dues_deducted     ||0),
                attendance_deduction: +(r.attendance_deduction||0),
                net_payable:          +(r.net_payable       ||0),
                status:    r.status,
                paid_at:   r.paid_at,
                approved_by: r.approved_by_name,
            };
        });

        const duesMonthMap = {};
        duesHistRes.rows.forEach(r => {
            const k = `${r.year}-${String(r.month).padStart(2,'0')}`;
            if (!duesMonthMap[k]) duesMonthMap[k] = { dues_added:0, dues_cleared:0, breakdown:[] };
            duesMonthMap[k].dues_added   += +r.dues_added;
            duesMonthMap[k].dues_cleared += +r.dues_cleared;
            duesMonthMap[k].breakdown.push({ type: r.due_type, added: +r.dues_added, cleared: +r.dues_cleared });
        });
        Object.entries(duesMonthMap).forEach(([k,d]) => {
            const [y,m] = k.split('-').map(Number);
            touch(y, m);
            monthMap[k].dues = d;
        });

        const months = Object.values(monthMap).sort((a,b)=>(b.year*12+b.month)-(a.year*12+a.month));

        return res.status(200).json({
            success: true,
            worker: {
                name:             currentDues.name,
                outstanding_dues: +(currentDues.outstanding_dues||0),
                cash_dues:        +(currentDues.cash_dues       ||0),
            },
            range: { from_year:fromYear, from_month:fromMonth, to_year:toYear, to_month:toMonth },
            months,
        });

    } catch (error) {
        logger.error('❌ My Statement Error:', error.message);
        return res.status(500).json({ success:false, message:'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

module.exports = {
    createSettlement,
    getMySettlements,
    getMyStatement,
    getPendingSettlements,
    approveSettlement,
    disputeSettlement,
    payShortage,
    getAllSettlements,
    getSettlementDetail,
    getTodayPreview,
    getTodayCash
};
