const logger = require('../config/logger');
const { query, withTransaction } = require('../config/db');
const { sendOrderNotificationEmail } = require('../services/email.service');
const { sendPushNotification } = require('../services/fcm.service');
const { addLedgerEntry } = require('./ledger.controller');
const { getDB } = require('../config/firebase');
const { consumeBatchesFEFO } = require('../services/batchFefo.utils'); // ← নতুন (Step ৪: Batch/Expiry FEFO)

// ============================================================
// Firebase নোটিফিকেশন Helper
// ✅ FIX: axios REST API (unauthenticated) → Admin SDK (getDB())
// আগে Firebase REST API call হতো auth token ছাড়া, তাই DB rules
// auth != null থাকলে write নীরবে fail হত।
// এখন Admin SDK ব্যবহার করা হচ্ছে — কোনো auth token লাগে না।
// ============================================================

const { firebaseNotify } = require('../services/firebase.notify');

// ============================================================
// 🔒 status-বদল "একবারই" ঘটতে দেওয়ার গার্ড
//
// সমস্যা: approve/reject/cancel আগে pending আছে কিনা লেনদেনের *বাইরে* দেখত, আর শেষের
// UPDATE-এ `status='pending'` শর্ত ছিল না। দুজন একসাথে (বা ডাবল-ক্লিকে) চাপলে দুটো
// অনুরোধই চেক পেরোত →
//   • approve ×২ : stock ও ledger দুবার বাদ যেত (আসল স্টক নষ্ট)
//   • reject/cancel ×২ : reserved_stock দুবার কমত (drift)
// সমাধান: লেনদেনের ভেতরে অর্ডার row `FOR UPDATE` লক করে status আবার যাচাই। দ্বিতীয়জন লকে
// অপেক্ষা করে, প্রথমজন commit করলে status আর pending নেই → null → OrderNotPendingError।
// ============================================================
class OrderNotPendingError extends Error {
    constructor() { super('ORDER_NOT_PENDING'); this.code = 'ORDER_NOT_PENDING'; }
}

const lockPendingOrder = async (client, orderId, tenantId) => {
    const r = await client.query(
        `SELECT id, worker_id, items, warehouse_id
         FROM orders
         WHERE id = $1 AND tenant_id = $2 AND status = 'pending'
         FOR UPDATE`,
        [orderId, tenantId]
    );
    if (r.rows.length === 0) throw new OrderNotPendingError();
    return r.rows[0];
};

const parseItems = (items) =>
    typeof items === 'string' ? JSON.parse(items) : (Array.isArray(items) ? items : []);

const NOT_PENDING_RESPONSE = {
    success: false,
    message: 'অর্ডারটি আর পেন্ডিং নেই — অন্য কেউ ইতিমধ্যে এটি প্রক্রিয়া করেছে।',
};

// ============================================================
// CREATE ORDER
// POST /api/orders
// SR সকালে পণ্য নেওয়ার আবেদন
// ============================================================

const createOrder = async (req, res) => {
    try {
        const { items, note } = req.body;
        const workerId        = req.user.id;

        if (!items || items.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'কমপক্ষে একটি পণ্য সিলেক্ট করুন।'
            });
        }

        // আজকে কতটি অর্ডার আছে (সর্বোচ্চ ৩টি)
        // ✅ FIX: rejected ও cancelled উভয় বাদ দেওয়া হচ্ছে।
        // আগে শুধু rejected বাদ ছিল — cancelled order count-এ পড়ত,
        // ফলে SR ৩টির কম order দিতে পারত।
        const today    = new Date().toISOString().split('T')[0];
        const existing = await query(
            `SELECT COUNT(*) AS count FROM orders
             WHERE worker_id = $1
               AND DATE(requested_at) = $2
               AND status NOT IN ('rejected', 'cancelled')
             AND tenant_id = $3`,
            [workerId, today, req.tenantId]
        );

        const todayCount = parseInt(existing.rows[0].count);
        if (todayCount >= 3) {
            return res.status(400).json({
                success: false,
                message: 'আজকে ইতোমধ্যে ৩টি অর্ডার দেওয়া হয়েছে। আর অর্ডার দেওয়া যাবে না।'
            });
        }

        // পণ্যের দাম যাচাই ও মোট হিসাব
        let totalAmount  = 0;
        const orderItems = [];

        // ─── FIX: N+1 সমস্যা সমাধান ─────────────────────────────
        // আগে প্রতিটি item-এর জন্য আলাদা SELECT query ছিল।
        // এখন একটিমাত্র WHERE id = ANY($1) query দিয়ে সব পণ্য একবারে আনা হচ্ছে।
        const productIds   = items.map(i => i.product_id);
        const productsRes  = await query(
            `SELECT id, name, price, stock, reserved_stock, vat, tax
             FROM products
             WHERE id = ANY($1) AND is_active = true
             AND tenant_id = $2`,
            [productIds, req.tenantId]
        );
        const productMap = {};
        productsRes.rows.forEach(p => { productMap[p.id] = p; });

        for (const item of items) {
            const p = productMap[item.product_id];

            if (!p) {
                return res.status(400).json({
                    success: false,
                    message: `পণ্য পাওয়া যায়নি: ${item.product_id}`
                });
            }

            const availableStock = p.stock - (p.reserved_stock || 0);
            const itemQty = item.qty || item.requested_qty || 0;

            if (itemQty > availableStock) {
                return res.status(400).json({
                    success: false,
                    message: `${p.name} এর পর্যাপ্ত স্টক নেই। পাওয়া যাচ্ছে: ${availableStock}`
                });
            }

            // frontend থেকে আসা final price (discount/VAT/tax সহ), না থাকলে DB price
            const basePrice  = Number(item.price) || Number(p.price) || 0;
            const vatRate    = parseFloat(p.vat  || 0);
            const taxRate    = parseFloat(p.tax  || 0);
            const vatAmount  = parseFloat((basePrice * vatRate / 100).toFixed(2));
            const taxAmount  = parseFloat((basePrice * taxRate / 100).toFixed(2));
            const finalPrice = parseFloat((basePrice + vatAmount + taxAmount).toFixed(2));

            orderItems.push({
                product_id:   p.id,
                product_name: p.name,
                requested_qty: itemQty,
                approved_qty:  itemQty,
                price:         basePrice,
                vat_rate:      vatRate,
                tax_rate:      taxRate,
                vat_amount:    vatAmount,
                tax_amount:    taxAmount,
                final_price:   finalPrice   // VAT+Tax সহ দাম — settlement-এ ব্যবহার হবে
            });

            totalAmount += finalPrice * itemQty;
        }

        // Transaction এর মধ্যে সব করো - যেকোনো error হলে rollback
        let orderId;
        await withTransaction(async (client) => {
            // ✅ per-warehouse স্টক গ্যাপ-ফিক্স: নতুন অর্ডারে warehouse_id সেট না
            // থাকলে approveOrder()-এ warehouse_stock ডেবিট বাদ পড়ে যেত (products.stock
            // ঠিকই কমত, কিন্তু warehouse_stock stale থেকে যেত)। SR এখনো গুদাম বাছে না,
            // তাই ডিফল্ট গুদাম ধরা হচ্ছে।
            const defaultWarehouse = await client.query(
                `SELECT id FROM warehouses WHERE tenant_id = $1 AND is_default = true LIMIT 1`,
                [req.tenantId]
            );
            const warehouseId = defaultWarehouse.rows[0]?.id || null;

            // অর্ডার সেভ
            const result = await client.query(
                `INSERT INTO orders (worker_id, items, total_amount, note, tenant_id, warehouse_id) VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING id`,
                [workerId, JSON.stringify(orderItems), totalAmount, note || null, req.tenantId, warehouseId]
            );

            orderId = result.rows[0].id;

            // পণ্য রিজার্ভ করো
            for (const item of orderItems) {
                await client.query(
                    `UPDATE products
                     SET reserved_stock = COALESCE(reserved_stock, 0) + $1, updated_at = NOW()
                     WHERE id = $2
             AND tenant_id = $3`,
                    [item.requested_qty, item.product_id, req.tenantId]
                );
            }
        });

        // Manager কে Firebase নোটিফিকেশন (transaction এর বাইরে)
        if (req.user.manager_id) {
            await firebaseNotify(
                `notifications/${req.user.manager_id}/orders`,
                {
                    orderId,
                    workerName: req.user.name_bn,
                    totalAmount,
                    message:   `📦 ${req.user.name_bn} অর্ডার দিয়েছে। মোট: ৳${totalAmount}`
                }
            );
            // FCM Push
            sendPushNotification(req.user.manager_id, {
                title: '📦 নতুন অর্ডার',
                body:  `${req.user.name_bn} অর্ডার দিয়েছে। মোট: ৳${totalAmount}`,
                type:  'order',
                data:  { orderId: String(orderId) }
            }).catch(() => {});
        }

        // ============================================================
        // Admin ও Manager কে Email নোটিফিকেশন
        // ============================================================
        try {
            // ⚠️ আগে এখানে tenant_id filter ছিল না — মানে এক tenant-এর অর্ডার
            // নোটিফিকেশন অন্য সব tenant-এর admin-এর কাছেও চলে যেত। ফিক্স করা হলো।
            const adminResult = await query(
                `SELECT email, name_bn FROM users
                 WHERE role = 'admin' AND status = 'active'
                   AND email IS NOT NULL AND email != ''
                   AND tenant_id = $1`,
                [req.tenantId]
            );

            let managerName  = null;
            let managerEmail = null;
            if (req.user.manager_id) {
                const managerResult = await query(
                    `SELECT email, name_bn FROM users
                     WHERE id = $1 AND email IS NOT NULL AND email != ''
             AND tenant_id = $2`,
                    [req.user.manager_id, req.tenantId]
                );
                if (managerResult.rows.length > 0) {
                    managerEmail = managerResult.rows[0].email;
                    managerName  = managerResult.rows[0].name_bn;
                }
            }

            const adminEmails = adminResult.rows.map(r => r.email);
            const allEmails   = [...new Set([...adminEmails, ...(managerEmail ? [managerEmail] : [])])];

            if (allEmails.length > 0) {
                const emailResults = await sendOrderNotificationEmail(allEmails, {
                    orderId,
                    workerName:  req.user.name_bn || req.user.name,
                    workerCode:  req.user.employee_code || 'N/A',
                    workerPhone: req.user.phone || null,
                    managerName,
                    items:       orderItems,
                    totalAmount,
                    note:        note || null,
                    requestedAt: new Date().toISOString()
                }, { tenant_id: req.tenantId });

                // ⚠️ আগে ফলাফল না দেখেই সবসময় একই "পাঠানো হয়েছে" লগ হতো —
                // ব্লকড/ফেইলড হলেও কোথাও ধরা পড়ত না। এখন প্রকৃত ফলাফল লগ হয়।
                const okEmails      = emailResults.filter(r => r.success).map(r => r.email);
                const blockedEmails = emailResults.filter(r => r.blocked).map(r => r.email);
                const failedEmails  = emailResults.filter(r => !r.success && !r.blocked).map(r => r.email);

                if (okEmails.length > 0) logger.info(`📧 Order Email → ${okEmails.join(', ')}`);
                if (blockedEmails.length > 0) logger.warn(`⚠️ Order Email ব্লকড (ব্যালেন্স কম) → ${blockedEmails.join(', ')}`);
                if (failedEmails.length > 0)  logger.warn(`⚠️ Order Email ব্যর্থ → ${failedEmails.join(', ')}`);
            } else {
                logger.info('⚠️ কোনো Admin/Manager এর email পাওয়া যায়নি।');
            }
        } catch (emailErr) {
            logger.error('⚠️ Order Email Error', { err: emailErr });
        }

        return res.status(201).json({
            success: true,
            message: 'অর্ডার পাঠানো হয়েছে। Manager এর অনুমোদনের অপেক্ষায়।',
            data: { order_id: orderId, total_amount: totalAmount }
        });

    } catch (error) {
        logger.error('❌ Create Order Error', { err: error });
        return res.status(500).json({ success: false, message: 'অর্ডার তৈরিতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET MY ORDERS
// GET /api/orders/my
// ============================================================

const getMyOrders = async (req, res) => {
    try {
        const result = await query(
            `SELECT o.*, m.name_bn AS manager_name
             FROM orders o
             LEFT JOIN users m ON o.manager_id = m.id
             WHERE o.worker_id = $1
             AND o.tenant_id = $2
             ORDER BY o.requested_at DESC
             LIMIT 30`,
            [req.user.id, req.tenantId]
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ My Orders Error', { err: error });
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET TODAY ORDER
// GET /api/orders/today
// ============================================================

const getTodayOrder = async (req, res) => {
    try {
        const today  = new Date().toISOString().split('T')[0];

        // আজকের সব অর্ডার আনো (rejected বাদে)
        const result = await query(
            `SELECT * FROM orders
             WHERE worker_id = $1
               AND DATE(requested_at) = $2
             AND tenant_id = $3
             ORDER BY requested_at DESC`,
            [req.user.id, today, req.tenantId]
        );

        // rejected ও cancelled বাদে কতটি অর্ডার দেওয়া হয়েছে
        // ✅ FIX: createOrder-এর মতো একই condition — NOT IN ('rejected', 'cancelled')
        const countResult = await query(
            `SELECT COUNT(*) AS count FROM orders
             WHERE worker_id = $1
               AND DATE(requested_at) = $2
               AND status NOT IN ('rejected', 'cancelled')
             AND tenant_id = $3`,
            [req.user.id, today, req.tenantId]
        );

        const usedCount     = parseInt(countResult.rows[0].count);
        const remainingSlots = Math.max(0, 3 - usedCount);

        return res.status(200).json({
            success: true,
            // সর্বশেষ অর্ডার (backward compatibility)
            data: result.rows[0] || null,
            // সব অর্ডার
            all_orders:      result.rows,
            used_count:      usedCount,
            remaining_slots: remainingSlots,
            can_order_again: remainingSlots > 0
        });

    } catch (error) {
        logger.error('❌ Today Order Error', { err: error });
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET PENDING ORDERS
// GET /api/orders/pending
// ============================================================

const getPendingOrders = async (req, res) => {
    try {
        let conditions = ["o.status = 'pending'", 'o.tenant_id = $1'];
        let params = [req.tenantId];
        let paramCount = 1;

        // Manager শুধু নিজের টিমের অর্ডার
        if (req.user.role !== 'admin') {
            paramCount++;
            conditions.push(`w.manager_id = $${paramCount}`);
            params.push(req.user.id);
        }

        const result = await query(
            `SELECT o.*, w.name_bn AS worker_name, w.employee_code
             FROM orders o
             JOIN users w ON o.worker_id = w.id
             WHERE ${conditions.join(' AND ')}
             ORDER BY o.requested_at ASC`,
            params
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ Pending Orders Error', { err: error });
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// APPROVE ORDER
// PUT /api/orders/:id/approve
// Manager পরিমাণ কমাতে/বাড়াতে পারবে
// ============================================================

const approveOrder = async (req, res) => {
    try {
        const { id }           = req.params;
        const { items, note }  = req.body;

        const order = await query(
            `SELECT o.*
             FROM orders o
             JOIN users w ON o.worker_id = w.id
             WHERE o.id = $1 AND o.status = 'pending'
             AND o.tenant_id = $2`,
            [id, req.tenantId]
        );

        if (order.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'পেন্ডিং অর্ডার পাওয়া যায়নি।'
            });
        }

        // ✅ FIX: Manager শুধু নিজের টিমের order approve করতে পারবে।
        // আগে কোনো team check ছিল না — যেকোনো manager যেকোনো order approve করতে পারত।
        if (req.user.role === 'manager') {
            const workerCheck = await query(
                'SELECT manager_id FROM users WHERE id = $1',
                [order.rows[0].worker_id]
            );
            if (workerCheck.rows[0]?.manager_id !== req.user.id) {
                return res.status(403).json({
                    success: false,
                    message: 'এই অর্ডার আপনার টিমের নয়।'
                });
            }
        }

        // items কলাম TEXT হলে parse করো, JSONB হলে already object
        let originalItems = order.rows[0].items;
        if (typeof originalItems === 'string') {
            try { originalItems = JSON.parse(originalItems); } catch { originalItems = []; }
        }
        if (!Array.isArray(originalItems)) originalItems = [];

        // Manager এর approved items অথবা original
        let approvedItems = items || originalItems;
        if (typeof approvedItems === 'string') {
            try { approvedItems = JSON.parse(approvedItems); } catch { approvedItems = originalItems; }
        }
        if (!Array.isArray(approvedItems)) approvedItems = originalItems;

        let totalAmount = 0;

        // প্রতিটি item এ price ও qty নিশ্চিত করো
        const safeItems = approvedItems.map(item => {
            const original    = originalItems.find(o => o.product_id === item.product_id);
            const approvedQty = Math.max(0, parseInt(item.approved_qty)  >= 0 ? parseInt(item.approved_qty)  :
                                            parseInt(item.requested_qty) >= 0 ? parseInt(item.requested_qty) :
                                            parseInt(original?.approved_qty)  >= 0 ? parseInt(original?.approved_qty) :
                                            parseInt(original?.requested_qty) >= 0 ? parseInt(original?.requested_qty) : 0);
            const itemPrice   = parseFloat(item.price) > 0 ? parseFloat(item.price) :
                                parseFloat(original?.price) > 0 ? parseFloat(original?.price) : 0;

            totalAmount += itemPrice * approvedQty;

            return {
                ...item,
                approved_qty: approvedQty,
                requested_qty: parseInt(original?.requested_qty) || approvedQty,
                price: itemPrice
            };
        });

        // NaN guard — ০ টাকায় approve হলে inventory loss হবে, তাই reject করো
        // কারণ: itemPrice ও approvedQty উভয়ই valid হলে NaN হওয়া উচিত নয়।
        // যদি হয়, এটা data corruption — fallback নয়, hard stop দরকার।
        if (isNaN(totalAmount) || !isFinite(totalAmount)) {
            logger.error('❌ totalAmount is NaN/Infinity — order rejected.', { items: safeItems });
            return res.status(422).json({
                success: false,
                message: 'অর্ডারের মূল্য হিসাব করা যাচ্ছে না — পণ্যের price data ঠিক করুন।',
                debug_items: process.env.NODE_ENV !== 'production' ? safeItems : undefined,
            });
        }
        totalAmount = Math.round(totalAmount * 100) / 100; // 2 decimal

        logger.info(`✅ Approve Order ${id}: totalAmount=${totalAmount}, items=${safeItems.length}`);

        await withTransaction(async (client) => {
            // 🔒 একই অর্ডার দুবার approve হয়ে stock দুবার কমা ঠেকাতে: লক + pending পুনর্যাচাই
            await lockPendingOrder(client, id, req.tenantId);

            // stock কমাও এবং reserved_stock মুক্ত করো
            for (const item of safeItems) {
                const original = originalItems.find(o => o.product_id === item.product_id);
                const origQty  = parseInt(original?.requested_qty) || parseInt(original?.approved_qty) || 0;

                // মূল stock থেকে approved_qty বাদ দাও
                // reserved_stock থেকে পুরো original qty মুক্ত করো
                await client.query(
                    `UPDATE products
                     SET stock          = GREATEST(0, stock - $1),
                         reserved_stock = GREATEST(0, COALESCE(reserved_stock, 0) - $2),
                         updated_at     = NOW()
                     WHERE id = $3
             AND tenant_id = $4`,
                    [item.approved_qty, origQty, item.product_id, req.tenantId]
                );

                // ✅ per-warehouse স্টক ধাপ ৩: এটাই আসল ওয়্যারহাউজ-আউট ঘটনা (উপরের কমেন্ট
                // দ্রষ্টব্য — sales.controller.js আর stock টাচ করে না)। products.stock-এর
                // পাশাপাশি এই অর্ডারের গুদাম থেকেও সমান পরিমাণ বিয়োগ হচ্ছে।
                if (order.rows[0].warehouse_id && item.approved_qty > 0) {
                    await client.query(
                        `INSERT INTO warehouse_stock (tenant_id, warehouse_id, product_id, quantity, updated_at)
                         VALUES ($1, $2, $3, 0, NOW())
                         ON CONFLICT (warehouse_id, product_id)
                         DO UPDATE SET quantity = GREATEST(0, warehouse_stock.quantity - $4), updated_at = NOW()`,
                        [req.tenantId, order.rows[0].warehouse_id, item.product_id, item.approved_qty]
                    );
                }

                // ─── Step ৪: FEFO ব্যাচ কনজাম্পশন ──────────────
                // এখানেই আসল ওয়্যারহাউজ স্টক SR-কে ইস্যু হচ্ছে (sales.controller.js
                // এই স্টক আবার টাচ করে না — শুধু audit রাখে)। তাই batch deduction-ও
                // এখানেই হওয়া উচিত — নিকটতম মেয়াদের ব্যাচ আগে বের হবে।
                if (item.approved_qty > 0) {
                    await consumeBatchesFEFO(client, {
                        tenantId:      req.tenantId,
                        productId:     item.product_id,
                        qty:           item.approved_qty,
                        referenceId:   id,
                        referenceType: 'order',
                        createdBy:     req.user.id,
                        note:          `অর্ডার অনুমোদন — SR-কে ইস্যু`,
                        warehouseId:   order.rows[0].warehouse_id // ✅ মাল্টি-ওয়্যারহাউজ: সঠিক গুদামের ব্যাচ থেকেই কমবে
                    });
                }
            }

            // অর্ডার আপডেট
            await client.query(
                `UPDATE orders
                 SET status       = 'approved',
                     manager_id   = $1,
                     items        = $2,
                     total_amount = $3,
                     approved_at  = NOW(),
                     updated_at   = NOW()
                 WHERE id = $4
             AND tenant_id = $5`,
                [req.user.id, JSON.stringify(safeItems), totalAmount, id, req.tenantId]
            );

            // ─── Ledger: প্রতিটি পণ্য IN হিসেবে রেকর্ড ─────
            for (const item of safeItems) {
                if (item.approved_qty > 0) {
                    await addLedgerEntry(client, {
                        worker_id:      order.rows[0].worker_id,
                        product_id:     item.product_id,
                        product_name:   item.product_name,
                        txn_type:       'order_in',
                        direction:      1,
                        qty:            item.approved_qty,
                        reference_id:   id,
                        reference_type: 'order',
                        note:           `অর্ডার #${id} অনুমোদন`,
                        created_by:     req.user.id,
                        tenantId:       req.tenantId,
                    });
                }
            }
        });

        // SR কে Firebase নোটিফিকেশন
        await firebaseNotify(
            `notifications/${order.rows[0].worker_id}/approvals`,
            {
                orderId:  id,
                status:   'approved',
                message: '✅ আপনার অর্ডার অনুমোদিত হয়েছে। মাল নিন এবং রুটে বের হন।'
            }
        );
        // FCM Push
        sendPushNotification(order.rows[0].worker_id, {
            title: '✅ অর্ডার অনুমোদিত',
            body:  'আপনার অর্ডার অনুমোদিত হয়েছে। মাল নিন এবং রুটে বের হন।',
            type:  'approval',
            data:  { orderId: String(id) }
        }).catch(() => {});

        return res.status(200).json({
            success: true,
            message: 'অর্ডার অনুমোদন সফল।',
            data: { total_amount: totalAmount }
        });

    } catch (error) {
        if (error instanceof OrderNotPendingError) {
            return res.status(409).json(NOT_PENDING_RESPONSE);
        }
        logger.error('❌ Approve Order Error', { err: error });
        return res.status(500).json({ success: false, message: 'অনুমোদনে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// REJECT ORDER
// PUT /api/orders/:id/reject
// ============================================================

const rejectOrder = async (req, res) => {
    try {
        const { id }     = req.params;
        const { reason } = req.body;

        const order = await query(
            "SELECT * FROM orders WHERE id = $1 AND status = 'pending' AND tenant_id = $2",
            [id, req.tenantId]
        );

        if (order.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'অর্ডার পাওয়া যায়নি।' });
        }

        // ─── FIX #4: Team Check — approveOrder-এর মতো ──────────
        // আগে কোনো team check ছিল না — যেকোনো manager যেকোনো SR-এর
        // order reject করতে পারত। এখন manager শুধু নিজের টিমের order
        // reject করতে পারবে।
        if (req.user.role === 'manager') {
            const workerCheck = await query(
                'SELECT manager_id FROM users WHERE id = $1',
                [order.rows[0].worker_id]
            );
            if (workerCheck.rows[0]?.manager_id !== req.user.id) {
                return res.status(403).json({
                    success: false,
                    message: 'এই অর্ডার আপনার টিমের নয়।'
                });
            }
        }

        // ✅ আগে: প্রতি আইটেমে আলাদা UPDATE (লেনদেন ছাড়া), তারপর status — মাঝপথে ব্যর্থ হলে
        // রিজার্ভ কমে যেত অথচ অর্ডার pending থাকত, আর দুই reject একসাথে এলে রিজার্ভ দুবার কমত।
        // এখন একটাই লেনদেন: অর্ডার লক → রিজার্ভ মুক্ত → status 'rejected' (সব নয়তো কিছুই নয়)।
        await withTransaction(async (client) => {
            const locked = await lockPendingOrder(client, id, req.tenantId);
            for (const item of parseItems(locked.items)) {
                await client.query(
                    `UPDATE products
                     SET reserved_stock = GREATEST(0, COALESCE(reserved_stock, 0) - $1), updated_at = NOW()
                     WHERE id = $2
                       AND tenant_id = $3`,
                    [item.requested_qty || item.approved_qty || 0, item.product_id, req.tenantId]
                );
            }
            await client.query(
                `UPDATE orders
                 SET status = 'rejected', reject_reason = $1,
                     manager_id = $2, updated_at = NOW()
                 WHERE id = $3
                   AND tenant_id = $4
                   AND status = 'pending'`,
                [reason || null, req.user.id, id, req.tenantId]
            );
        });

        // SR কে নোটিফিকেশন
        await firebaseNotify(
            `notifications/${order.rows[0].worker_id}/approvals`,
            {
                orderId: id,
                status:  'rejected',
                reason,
                message: `❌ আপনার অর্ডার বাতিল হয়েছে। কারণ: ${reason || 'উল্লেখ নেই'}`
            }
        );
        // FCM Push
        sendPushNotification(order.rows[0].worker_id, {
            title: '❌ অর্ডার বাতিল',
            body:  `আপনার অর্ডার বাতিল হয়েছে। কারণ: ${reason || 'উল্লেখ নেই'}`,
            type:  'approval',
            data:  { orderId: String(id), status: 'rejected' }
        }).catch(() => {});

        return res.status(200).json({ success: true, message: 'অর্ডার বাতিল করা হয়েছে।' });

    } catch (error) {
        if (error instanceof OrderNotPendingError) {
            return res.status(409).json(NOT_PENDING_RESPONSE);
        }
        logger.error('❌ Reject Order Error', { err: error });
        return res.status(500).json({ success: false, message: 'বাতিলে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET SR STOCK STATUS (অর্ডার vs বিক্রয় vs হাতে থাকা)
// GET /api/orders/stock-status
// ============================================================

const getStockStatus = async (req, res) => {
    try {
        const workerId = req.user.id;

        // ─── Ledger থেকে হাতে থাকা স্টক (একাধিক দিনের সমন্বয়) ──
        // SUM(qty * direction): +1=IN (order_in), -1=OUT (sale_out, return_out)
        const ledgerResult = await query(
            `SELECT
                l.product_id,
                l.product_name,
                SUM(l.qty * l.direction)                        AS in_hand_qty,
                SUM(CASE WHEN l.direction =  1 THEN l.qty ELSE 0 END) AS total_in,
                SUM(CASE WHEN l.direction = -1 AND l.txn_type = 'sale_out'
                         THEN l.qty ELSE 0 END)                AS total_sold,
                SUM(CASE WHEN l.direction = -1 AND l.txn_type = 'return_out'
                         THEN l.qty ELSE 0 END)                AS total_returned,
                -- পণ্যের দাম orders টেবিল থেকে নেবো
                (SELECT (item->>'price')::numeric
                 FROM orders o,
                      jsonb_array_elements(
                          CASE WHEN jsonb_typeof(o.items::jsonb) = 'array'
                               THEN o.items::jsonb
                               ELSE '[]'::jsonb END
                      ) AS item
                 WHERE o.worker_id = $1::uuid
                   AND (item->>'product_id')::uuid = l.product_id
                   AND o.status = 'approved'
                 ORDER BY o.approved_at DESC
                 LIMIT 1
                )                                               AS price
             FROM sr_stock_ledger l
             WHERE l.worker_id = $1::uuid
             AND o.tenant_id = $2
             GROUP BY l.product_id, l.product_name
             HAVING SUM(l.qty * l.direction) > 0
             ORDER BY l.product_name`,
            [workerId, req.tenantId]
        );

        if (ledgerResult.rows.length === 0) {
            return res.status(200).json({
                success: true,
                has_stock: false,
                message: 'হাতে কোনো পণ্য নেই।',
                items: [],
                summary: {
                    total_in_hand: 0,
                    total_sold: 0,
                    in_hand_amount: 0,
                    sold_amount: 0,
                }
            });
        }

        const statusItems = ledgerResult.rows.map(row => {
            const inHand  = parseInt(row.in_hand_qty)   || 0;
            const totalIn = parseInt(row.total_in)       || 0;
            const sold    = parseInt(row.total_sold)     || 0;
            const price   = parseFloat(row.price)        || 0;

            return {
                product_id:   row.product_id,
                product_name: row.product_name || 'অজানা পণ্য',
                price,
                total_in_qty:  totalIn,   // মোট নেওয়া (সব দিন)
                sold_qty:      sold,       // মোট বিক্রয়
                in_hand_qty:   inHand,     // এখন হাতে
                sell_percent:  totalIn > 0 ? Math.round((sold / totalIn) * 100) : 0,
            };
        });

        const totalInHand  = statusItems.reduce((s, i) => s + i.in_hand_qty, 0);
        const totalSold    = statusItems.reduce((s, i) => s + i.sold_qty, 0);
        const totalHandAmt = statusItems.reduce((s, i) => s + (i.in_hand_qty * i.price), 0);
        const totalSoldAmt = statusItems.reduce((s, i) => s + (i.sold_qty    * i.price), 0);

        return res.status(200).json({
            success:   true,
            has_stock: true,
            summary: {
                total_in_hand:  totalInHand,
                total_sold:     totalSold,
                in_hand_amount: totalHandAmt,
                sold_amount:    totalSoldAmt,
            },
            items: statusItems,
        });

    } catch (error) {
        logger.error('❌ Stock Status Error', { err: error });
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// CANCEL ORDER
// PUT /api/orders/:id/cancel
// SR নিজেই pending অর্ডার বাতিল করতে পারবে
// বাতিল হলে slot ফেরত আসবে (count থেকে বাদ যাবে)
// ============================================================

const cancelOrder = async (req, res) => {
    try {
        const { id }     = req.params;
        const workerId   = req.user.id;

        // শুধু নিজের pending অর্ডার cancel করা যাবে
        const order = await query(
            `SELECT * FROM orders
             WHERE id = $1 AND worker_id = $2 AND status = 'pending'
             AND tenant_id = $3`,
            [id, workerId, req.tenantId]
        );

        if (order.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'পেন্ডিং অর্ডার পাওয়া যায়নি অথবা আপনার অর্ডার নয়।'
            });
        }

        await withTransaction(async (client) => {
            // 🔒 লক + pending পুনর্যাচাই — ডাবল-ক্লিকে রিজার্ভ দুবার কমা ঠেকায়
            const locked = await lockPendingOrder(client, id, req.tenantId);
            const parsedItems = parseItems(locked.items);

            // reserved_stock মুক্ত করো
            for (const item of parsedItems) {
                await client.query(
                    `UPDATE products
                     SET reserved_stock = GREATEST(0, COALESCE(reserved_stock, 0) - $1),
                         updated_at     = NOW()
                     WHERE id = $2
             AND tenant_id = $3`,
                    [item.requested_qty || item.approved_qty || 0, item.product_id, req.tenantId]
                );
            }

            // অর্ডার cancelled করো
            await client.query(
                `UPDATE orders
                 SET status = 'cancelled', updated_at = NOW()
                 WHERE id = $1
             AND tenant_id = $2
             AND status = 'pending'`,
                [id, req.tenantId]
            );
        });

        return res.status(200).json({
            success: true,
            message: 'অর্ডার বাতিল হয়েছে। একটি slot ফেরত পেয়েছেন।'
        });

    } catch (error) {
        if (error instanceof OrderNotPendingError) {
            return res.status(409).json(NOT_PENDING_RESPONSE);
        }
        logger.error('❌ Cancel Order Error', { err: error });
        return res.status(500).json({ success: false, message: 'বাতিলে সমস্যা হয়েছে।' });
    }
};

module.exports = {
    createOrder,
    getMyOrders,
    getTodayOrder,
    getPendingOrders,
    approveOrder,
    rejectOrder,
    cancelOrder,
    getStockStatus,
};
