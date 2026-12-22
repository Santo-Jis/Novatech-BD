const { query, withTransaction } = require('../config/db');
const { calcFromProduct }        = require('../services/price.utils');
const { getResolvedPrices }      = require('../services/priceList.utils'); // ← নতুন (Step ৫: মাল্টিপল প্রাইস লিস্ট)
const {
    getEligiblePromotions, recordPromotionUsage, deductFreeGiftStock
} = require('../services/promotion.utils'); // ← নতুন (Promotions Phase ১: checkout-এ আসল apply)
const { generateOTP }            = require('../config/encryption');
const crypto                     = require('crypto');
const logger = require('../config/logger');
const { getPublicAppUrl }       = require('../config/publicAppUrl');
const { addLedgerEntry }         = require('./ledger.controller');
const {
    generateInvoiceNumber,
    sendInvoiceOTP,
    sendVerifyLinkOnly,
    sendInvoiceNotification,
    generateInvoicePDF,
    getInvoiceWhatsAppMessage
} = require('../services/invoice.service');
const { loadInvoiceBranding } = require('../services/invoiceBranding.service');
const { uploadToCloudinary } = require('../services/employee.service');
const { sendCustomerNotification } = require('./customerNotification.controller');
const { denyWorkerOutsideTeam } = require('../services/teamAccess.service');

// Firebase নোটিফিকেশন
const { firebaseNotify } = require('../services/firebase.notify');
const { effectiveMax } = require('../services/shortDiscountRules'); // কম-নগদে ছাড়ের সীমা

// ✅ Real-time commission
const { updateCommissionRealtime, getDailyCommissionableSales, getWorkerRateOverride, getDailyCommissionBreakdown, getSaleCommissionMap, getCommissionSnapshot } = require('../services/commission.service');

// WhatsApp Invoice Image
const { sendInvoiceWhatsApp } = require('../services/invoiceWhatsapp.service');
const { allocatePaymentSafe } = require('../services/paymentAllocation.service');
const { saveReceiptSnapshotSafe } = require('../services/collectionReceipt.service');
const { postCashByMethod, toYmd, dhakaYmd, srWorkerOf } = require('../services/cashLedger.service');
const glAutoPost = require('../services/glAutoPost.service');   // ✅ Accounting Phase 2 — অটো-পোস্টিং

// ─── Bangladesh Timezone Helper (UTC+6) ───────────────────────────────────────
// settlement.controller.js-এর মতোই এক helper।
// new Date().toISOString() সবসময় UTC ধরে (বাংলাদেশ UTC+6 পিছিয়ে)।
// রাত ১২টার পরে UTC date হয় আগের দিনের — DB-তে ভুল date সেভ হয়।
// এই helper সরাসরি BD local date string (YYYY-MM-DD) রিটার্ন করে।
const getBDToday = () => {
    const bdOffset = 6 * 60 * 60 * 1000; // UTC+6
    return new Date(Date.now() + bdOffset).toISOString().split('T')[0];
};

// ============================================================
// CREATE VISIT
// POST /api/sales/visit
// SR দোকানে গেলে রেকর্ড হবে
// ============================================================

const createVisit = async (req, res) => {
    try {
        const {
            customer_id, route_id,
            will_sell, no_sell_reason,
            latitude, longitude
        } = req.body;

        // ✅ FIX: will_sell normalize — string "false"/"0" সহ সব falsy value সঠিকভাবে handle করো
        const willSell = will_sell === false
            || will_sell === 'false'
            || will_sell === 0
            || will_sell === '0'
            ? false
            : true;

        if (!customer_id) {
            return res.status(400).json({ success: false, message: 'কাস্টমার সিলেক্ট করুন।' });
        }

        // কাস্টমারের GPS লোকেশন নাও
        const customer = await query(
            'SELECT id, shop_name, location, whatsapp, sms_phone, route_id FROM customers WHERE id = $1',
            [customer_id]
        );

        if (customer.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কাস্টমার পাওয়া যায়নি।' });
        }

        // ✅ FIX: অ্যাপ route_id না পাঠালেও দোকানের নিজের রুট ধরা হবে,
        // নাহলে রুটের ভিজিট কাউন্ট/শেষ ভিজিট সবসময় ০ দেখায়।
        const effectiveRouteId = route_id || customer.rows[0].route_id || null;

        // লোকেশন যাচাই (৫ মিটারের মধ্যে)
        let locationMatched = false;
        let distance        = null;

        // ✅ FIX: latitude/longitude validate করো, তারপর parameterized query-তে পাঠাও
        const rawLat = parseFloat(latitude);
        const rawLng = parseFloat(longitude);
        const hasLocation = isFinite(rawLat) && isFinite(rawLng)
                         && rawLat >= -90  && rawLat <= 90
                         && rawLng >= -180 && rawLng <= 180;

        if (hasLocation && customer.rows[0].location) {
            const distResult = await query(
                `SELECT ROUND(ST_Distance(
                    $1::geography,
                    ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography
                )::numeric, 0) AS distance`,
                [customer.rows[0].location, rawLng, rawLat]
            );
            distance        = distResult.rows[0]?.distance;
            locationMatched = distance <= 5; // ৫ মিটার
        }

        // বন্ধ দোকানের ছবি আপলোড
        let closedShopPhoto = null;
        if (!willSell && req.file) {
            closedShopPhoto = await uploadToCloudinary(
                req.file.buffer,
                'closed_shops',
                `closed_${customer_id}_${Date.now()}`
            );
        }

        // ভিজিট সেভ
        const result = await query(
            `INSERT INTO visits (worker_id, customer_id, route_id, will_sell,
              no_sell_reason, closed_shop_photo,
              worker_location, location_matched, location_distance, tenant_id, visit_date) VALUES ($1, $2, $3, $4, $5, $6,
              ${hasLocation ? 'ST_SetSRID(ST_MakePoint($7, $8), 4326)::geography' : 'NULL'},
              ${hasLocation ? '$9, $10, $11' : '$7, $8, $9'},
              (now() AT TIME ZONE 'Asia/Dhaka')::date)
             RETURNING id`,
            hasLocation
                ? [req.user.id, customer_id, effectiveRouteId,
                   willSell, no_sell_reason || null,
                   closedShopPhoto, rawLng, rawLat, locationMatched, distance, req.tenantId]
                : [req.user.id, customer_id, effectiveRouteId,
                   willSell, no_sell_reason || null,
                   closedShopPhoto, locationMatched, distance, req.tenantId]
        );

        // লোকেশন warning (৫ মিটারের বাইরে)
        const warning = !locationMatched && latitude
            ? `⚠️ আপনি দোকান থেকে ${distance} মিটার দূরে আছেন।`
            : null;

        return res.status(201).json({
            success:  true,
            message: 'ভিজিট রেকর্ড হয়েছে।',
            data: {
                visit_id:        result.rows[0].id,
                location_matched: locationMatched,
                distance,
                warning
            }
        });

    } catch (error) {
        logger.error('❌ Create Visit Error:', error.message);
        return res.status(500).json({ success: false, message: 'ভিজিট রেকর্ডে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// CREATE SALE
// POST /api/sales
// ============================================================

const createSale = async (req, res) => {
    try {
        let {
            customer_id, visit_id, order_id,
            items,
            payment_method,
            replacement_items,
            use_credit_balance,  // কাস্টমারের জমা ব্যালেন্স ব্যবহার
            cash_received: partialCashInput, // আংশিক পেমেন্ট: payment_method='credit' + এই অঙ্ক নগদ নেওয়া হলো, বাকিটা বাকি
            due_payment: duePaymentInput,    // নগদ বিক্রির সাথে বাড়তি টাকা: বিলের বেশি যা দিল, সেটা পুরনো বাকি থেকে কাটা হবে
            cash_given: cashGivenInput,      // বিকল্প: কাস্টমার মোট কত নগদ দিল — সার্ভার নিজেই (cash_given − বিল) বের করে বাকি থেকে কাটে
            idempotency_key,     // Offline duplicate প্রতিরোধ
            promo_code,          // ← নতুন (Phase ২): SR/কাস্টমার-এর দেওয়া কোড, থাকলে
            short_discount: shortDiscountInput,        // কাস্টমার বিলের চেয়ে যত টাকা কম দিল ও SR ছাড় চাইছে (ম্যানেজার অনুমোদন লাগবে)
            short_discount_reason: shortDiscountReason, // ছাড়ের কারণ (বাধ্যতামূলক)
        } = req.body;

        if (!customer_id || !items || !payment_method) {
            return res.status(400).json({
                success: false,
                message: 'কাস্টমার, পণ্য এবং পেমেন্ট পদ্ধতি আবশ্যক।'
            });
        }

        // ── Idempotency Check — Offline duplicate প্রতিরোধ ─────────────
        // Frontend প্রতিটি sale-এ একটি unique key পাঠাবে (যেমন: uuid বা timestamp+worker)
        // Network retry-তে একই key আসলে আগের সফল response ফিরিয়ে দাও
        // NOTE: query সবসময় চালানো হয় (idempotency_key না থাকলে NULL দিয়ে),
        // যাতে mock sequence সব test-এ একই থাকে।
        const existing = await query(
            `SELECT id, invoice_number, total_amount, net_amount,
                    payment_method, credit_balance_used, credit_balance_added,
                    cash_received, credit_used
             FROM sales_transactions
             WHERE worker_id = $1 AND idempotency_key = $2
             AND tenant_id = $3`,
            [req.user.id, idempotency_key ?? null, req.tenantId]
        );
        if (idempotency_key && existing.rows.length > 0) {
            const prev = existing.rows[0];
            return res.status(200).json({
                success:    true,
                duplicate:  true,
                message:    'এই বিক্রয় আগেই সম্পন্ন হয়েছে।',
                data: {
                    sale_id:              prev.id,
                    invoice_number:       prev.invoice_number,
                    total_amount:         prev.total_amount,
                    net_amount:           prev.net_amount,
                    payment_method:       prev.payment_method,
                    cash_received:        prev.cash_received,
                    credit_used:          prev.credit_used,
                    due_amount:           prev.credit_used,
                    credit_balance_used:  prev.credit_balance_used,
                    credit_balance_added: prev.credit_balance_added,
                }
            });
        }

        // ── অনুমোদিত অর্ডার যাচাই — Transaction-এর ভেতরে FOR UPDATE দিয়ে হবে ──────
        // ⚠️ Race Condition Fix:
        // আগে এখানে transaction-এর বাইরে SELECT করা হতো, তারপর transaction-এ INSERT।
        // ফলে একাধিক SR একই সময়ে একই approved order পেয়ে যেত।
        // Fix: order lock + validation এখন withTransaction-এর ভেতরে নামানো হয়েছে।
        // ✅ FIX Bug-1: UTC নয়, BD local date — settlement-এর getBDToday()-এর সাথে মিলবে
        const today = getBDToday();
        const requested_order_id = order_id; // user যা পাঠিয়েছে সেটা ধরে রাখো

        // কাস্টমার তথ্য
        const customer = await query(
            'SELECT * FROM customers WHERE id = $1',
            [customer_id]
        );

        if (customer.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'কাস্টমার পাওয়া যায়নি।' });
        }

        const cust = customer.rows[0];

        // ── Batch Product Fetch — N+1 Fix ────────────────────────────────
        // আগে items ও replacement_items-এর প্রতিটি product আলাদা DB query-তে
        // fetch হতো (N+1 pattern)। এখন সব product_id একটি SET-এ deduplicate
        // করে একটিমাত্র ANY($1::uuid[]) query-তে fetch করা হচ্ছে।
        const allProductIds = [...new Set([
            ...items.map(i => i.product_id),
            ...(replacement_items || []).map(i => i.product_id)
        ])];

        const prodResult = await query(
            'SELECT id, name, price, vat, tax, discount, discount_type FROM products WHERE id = ANY($1::uuid[])',
            [allProductIds]
        );
        const productMap = Object.fromEntries(prodResult.rows.map(p => [p.id, p]));

        // ─── Step ৫: মাল্টিপল প্রাইস লিস্ট (পাইকারি/খুচরা/এলাকাভিত্তিক) ───
        // এই কাস্টমারের জন্য van_sales চ্যানেলে কোনো override দাম থাকলে বসিয়ে দাও।
        // যেসব প্রোডাক্টের override নেই সেগুলো products.price-ই থাকবে (আগের মতো)।
        const { prices: resolvedPrices } = await getResolvedPrices(query, {
            tenantId:   req.tenantId,
            customerId: cust.id,
            routeId:    cust.route_id,
            channel:    'van_sales',
            productIds: items.map(i => i.product_id)
        });
        for (const pid of Object.keys(resolvedPrices)) {
            // প্রাইস-লিস্টের দাম স্পষ্ট নির্ধারিত দাম — তার উপর পণ্যের ছাড় আবার বসবে না
            if (productMap[pid]) productMap[pid] = { ...productMap[pid], price: resolvedPrices[pid], discount: 0 };
        }

        // মোট হিসাব
        let totalAmount       = 0;
        let replacementValue  = 0;
        const processedItems  = [];

        for (const item of items) {
            const product = productMap[item.product_id];
            if (!product) continue;

            const { unitPrice, listPrice, discountAmount, vatRate, taxRate,
                    vatAmount, taxAmount, finalPrice, subtotal } =
                calcFromProduct(product, item.qty);
            totalAmount += subtotal;

            processedItems.push({
                product_id:   item.product_id,
                product_name: product.name,
                qty:          item.qty,
                price:        unitPrice,          // ছাড়ের পরের (VAT-এর আগের) একক দাম
                list_price:   listPrice,          // ছাড়ের আগের দাম
                discount_per_unit: discountAmount, // প্রতি ইউনিটে ছাড়
                vat_rate:     vatRate,
                tax_rate:     taxRate,
                vat_amount:   vatAmount,
                tax_amount:   taxAmount,
                final_price:  finalPrice,
                subtotal
            });
        }

        // ── প্রমোশন যাচাই (Promotions Phase ১) ───────────────────────────
        // আগে এই মডিউলটা শুধু preview endpoint-এ কাজ করত, আসল বিক্রয়ে
        // কখনো প্রভাব ফেলত না। এখন SERVER নিজে items + customer_id দিয়ে
        // eligible promotion বের করে — client কোনো promotion_id পাঠায় না/
        // পাঠালেও বিশ্বাস করা হয় না, তাই manipulate করার সুযোগ নেই।
        //
        // ⚠️ ইচ্ছাকৃতভাবে try/catch দিয়ে আলাদা করা হয়েছে: এটা নতুন কোড,
        // এখানে কোনো bug/সমস্যা হলেও যেন পুরো বিক্রয়টাই ব্যর্থ না হয়ে
        // যায় — শুধু promotion apply না হয়ে sale চলুক (fail-safe, fail-open
        // নয়: কাস্টমার/ব্যবসা কারো ক্ষতি হয় না, শুধু promo miss হতে পারে)।
        let applicablePromotions = [];
        let promotionDiscount    = 0;
        try {
            const promoResult = await getEligiblePromotions({
                queryFn:    query,
                tenantId:   req.tenantId,
                items,
                customerId: customer_id,
                routeId:    cust.route_id,          // ← আগে থেকেই লোড আছে, এক্সট্রা query লাগছে না
                promoCode:  promo_code || null,      // ← Phase ২: কোড-ভিত্তিক promotion
            });
            applicablePromotions = promoResult.applicable;
            promotionDiscount    = promoResult.payableDiscount; // বিল কমায় এমন অংশ (buy_x_get_y বাদে)
        } catch (promoErr) {
            logger.error('[Sale] promotion lookup failed, continuing sale without promotion:', promoErr.message);
        }

        // Buy X Get Y-এর ফ্রি আইটেম থাকলে ৳০ মূল্যের invoice line হিসেবে
        // যোগ করো — এতে processedItems-এর existing stock_movements/ledger
        // loop (নিচে) এগুলোও স্বয়ংক্রিয়ভাবে ধরে নেবে, আলাদা কোড লাগবে না।
        for (const applied of applicablePromotions) {
            for (const fi of applied.freeItems) {
                processedItems.push({
                    product_id:   fi.product_id,
                    product_name: fi.name,
                    qty:          fi.qty,
                    price:        0,
                    vat_rate:     0,
                    tax_rate:     0,
                    vat_amount:   0,
                    tax_amount:   0,
                    final_price:  0,
                    subtotal:     0,
                    is_free_gift: true,
                    promotion_id: applied.promotion.id,
                });
            }
        }

        // রিপ্লেসমেন্ট হিসাব
        const processedReplacement = [];
        if (replacement_items?.length > 0) {
            for (const item of replacement_items) {
                const product = productMap[item.product_id];
                if (!product) continue;

                const { unitPrice, vatRate, taxRate,
                        vatAmount, taxAmount, finalPrice,
                        subtotal: total } =
                    calcFromProduct(product, item.qty);
                replacementValue += total;

                processedReplacement.push({
                    product_id:   item.product_id,
                    product_name: product.name,
                    qty:          item.qty,
                    unit_price:   unitPrice,
                    vat_rate:     vatRate,
                    tax_rate:     taxRate,
                    vat_amount:   vatAmount,
                    tax_amount:   taxAmount,
                    final_price:  finalPrice,
                    total
                });
            }
        }

        // ── COGS snapshot: বিক্রয়ের মুহূর্তের ক্রয়মূল্য ইনভয়েসে সংরক্ষণ ───
        // পরে products.cost_price বদলালেও পুরোনো বিক্রয়ের COGS (এবং মুনাফা) যেন
        // বদলে না যায়। ফ্রি গিফট লাইনও ধরা হয় (ওগুলোর খরচ কোম্পানিরই)।
        // এটা ব্যর্থ হলেও বিক্রয় আটকাবে না — তখন P&L পুরোনো fallback
        // (products.cost_price) ব্যবহার করবে।
        try {
            const costIds = [...new Set(processedItems.map(i => i.product_id).filter(Boolean))];
            if (costIds.length > 0) {
                const costRes = await query(
                    'SELECT id, cost_price FROM products WHERE id = ANY($1::uuid[]) AND tenant_id = $2',
                    [costIds, req.tenantId]
                );
                const costMap = Object.fromEntries(
                    costRes.rows.map(r => [r.id, parseFloat(r.cost_price) || 0])
                );
                for (const it of processedItems) {
                    it.unit_cost = costMap[it.product_id] ?? 0;
                }
            }
        } catch (costErr) {
            logger.error('[Sale] cost snapshot failed, continuing without unit_cost:', costErr.message);
        }

        // Credit Balance সমন্বয়
        // discountAmount এখন দুই উৎসের যোগফল: promotionDiscount (উপরে
        // হিসাব হয়েছে) + creditBalanceUsed। credit balance প্রয়োগ হয়
        // promo-discount বাদ দেওয়ার পরের অঙ্কের উপর, যাতে দুইবার count না হয়।
        let creditBalanceUsed  = 0;
        let discountAmount     = promotionDiscount;

        if (use_credit_balance && cust.credit_balance > 0) {
            const remainingAfterPromo = Math.max(0, totalAmount - promotionDiscount);
            creditBalanceUsed = Math.min(cust.credit_balance, remainingAfterPromo);
            discountAmount    += creditBalanceUsed;
        }

        // রিপ্লেসমেন্ট সমন্বয়
        const netBeforeReplacement = totalAmount - discountAmount;
        let   netAmount            = netBeforeReplacement - replacementValue;

        // Credit Balance যোগ (রিপ্লেসমেন্ট বেশি হলে)
        let creditBalanceAdded = 0;
        if (netAmount < 0) {
            creditBalanceAdded = Math.abs(netAmount);
            netAmount          = 0;
        }

        // পেমেন্ট লজিক — প্রাথমিক মান নির্ধারণ (credit চেক নিচে OTP-এর পরে)
        let cashReceived = 0;
        let creditUsed   = 0;

        if (payment_method === 'cash') {
            cashReceived = netAmount;
        } else if (payment_method === 'credit') {
            // ── আংশিক পেমেন্ট (নগদ + বাকি) ─────────────────────────────
            // উদাহরণ: বিল ৫০০০, নগদ ৪৫০০ → cash_received=4500, credit_used=500।
            // payment_method 'credit' থাকছে — DB ট্রিগার trg_sale_credit শুধু
            // credit_used পরিমাণ current_credit-এ যোগ করে, তাই বাকি ঠিকই বাড়বে।
            // cash_received না পাঠালে (বা ০) আগের মতোই পুরোটা বাকি।
            const hasPartialCash = partialCashInput !== undefined &&
                                   partialCashInput !== null && partialCashInput !== '';
            if (hasPartialCash) {
                const partialCash = Number(partialCashInput);
                if (!Number.isFinite(partialCash) || partialCash < 0) {
                    return res.status(400).json({
                        success: false,
                        message: 'নগদ প্রাপ্তির পরিমাণ সঠিক নয়।'
                    });
                }
                if (partialCash > 0) {
                    if (partialCash >= netAmount) {
                        return res.status(400).json({
                            success: false,
                            message: 'নগদ প্রাপ্তি মোট বিলের কম হতে হবে। সম্পূর্ণ নগদে নিলে "নগদ" পদ্ধতি বেছে নিন।'
                        });
                    }
                    cashReceived = Math.round(partialCash * 100) / 100;
                    creditUsed   = Math.round((netAmount - cashReceived) * 100) / 100;
                } else {
                    creditUsed = netAmount;
                }
            } else {
                creditUsed = netAmount;
            }
        } else if (payment_method === 'replacement') {
            cashReceived = netAmount;
        }

        // ── বিলের বেশি নগদ → পুরনো বাকি থেকে কাটা ──────────────────────
        // উদাহরণ: বাকি ৫০০০, ১০০০ টাকার পণ্য নিয়ে ১৫০০ নগদ দিল → ১০০০ বিল, বাকি ৫০০ আদায়,
        // নতুন বাকি ৪৫০০। বাড়তি অংশটা আলাদা `collections` এন্ট্রি হয় (SR-এর সাধারণ বাকি-আদায়ের
        // মতোই settlement/commission/ইনভয়েস-বরাদ্দে ঢোকে)।
        // শুধু 'cash' পদ্ধতিতে — বাকি/আংশিক বিক্রিতে "বিলের বেশি" ধারণাটাই অর্থহীন।
        let duePayment = 0;
        const hasCashGiven = cashGivenInput !== undefined && cashGivenInput !== null && cashGivenInput !== '';
        const hasDuePayInput = duePaymentInput !== undefined && duePaymentInput !== null && duePaymentInput !== '';

        // cash_given: SR শুধু "মোট কত নগদ পেলাম" লেখে; বিল সার্ভারেই চূড়ান্ত হয় (প্রমো/VAT সহ),
        // তাই বাড়তি অংশ সার্ভারে বের করাই নিরাপদ — ফ্রন্টএন্ডের হিসাবের সাথে পয়সার গরমিল হয় না।
        if (hasCashGiven && !hasDuePayInput && payment_method === 'cash') {
            const given = Number(cashGivenInput);
            if (!Number.isFinite(given) || given < 0) {
                return res.status(400).json({ success: false, message: 'নগদ প্রাপ্তির পরিমাণ সঠিক নয়।' });
            }
            if (given + 0.009 < netAmount) {
                return res.status(400).json({
                    success: false,
                    message: `নগদ ৳${given.toLocaleString()} মোট বিল ৳${netAmount.toLocaleString()} এর কম। কিছু বাকি রাখতে চাইলে "আংশিক" পদ্ধতি নিন।`
                });
            }
            duePayment = Math.round(Math.max(0, given - netAmount) * 100) / 100;
        } else if (hasDuePayInput) {
            const dp = Number(duePaymentInput);
            if (!Number.isFinite(dp) || dp < 0) {
                return res.status(400).json({ success: false, message: 'বাকি আদায়ের পরিমাণ সঠিক নয়।' });
            }
            if (dp > 0) {
                if (payment_method !== 'cash') {
                    return res.status(400).json({
                        success: false,
                        message: 'বাকি আদায় শুধু "নগদ" বিক্রির সাথে নেওয়া যায়।'
                    });
                }
                duePayment = Math.round(dp * 100) / 100;
            }
        }

        // ── কম নগদে "ছাড়" (ম্যানেজার অনুমোদন সাপেক্ষে) ─────────────────────
        // উদাহরণ: বিল ১৩৩৫, কাস্টমার ১৩০০ দিল → short_discount=৩৫, cash_received=১৩০০।
        // net_amount বিলই থাকে; cash_received হাতে পাওয়া আসল নগদ, তাই সেটলমেন্টে নগদ মেলে।
        // অ্যাডমিনের সেট করা সর্বোচ্চ সীমা (max_short_discount) পার হলে আটকায়।
        // ম্যানেজার অনুমোদন দিলে ছাড় বিলে বসে; বাতিল করলে অঙ্কটা SR-এর নগদ ঘাটতি হয়।
        // (বাকি রাখতে চাইলে এই পথ নয় — "আংশিক" পদ্ধতি, যেটা ক্রেডিট লিমিটের ভেতরে চলে।)
        let shortDiscount = 0;
        const hasShortDiscount = shortDiscountInput !== undefined && shortDiscountInput !== null && shortDiscountInput !== '';
        if (hasShortDiscount) {
            const sd = Math.round(Number(shortDiscountInput) * 100) / 100;
            if (!Number.isFinite(sd) || sd < 0) {
                return res.status(400).json({ success: false, message: 'ছাড়ের পরিমাণ সঠিক নয়।' });
            }
            if (sd > 0) {
                if (payment_method !== 'cash') {
                    return res.status(400).json({
                        success: false,
                        message: 'ছাড় শুধু \"নগদ\" বিক্রিতে দেওয়া যায়। বাকি রাখতে চাইলে \"আংশিক\" পদ্ধতি নিন।'
                    });
                }
                if (duePayment > 0) {
                    return res.status(400).json({
                        success: false,
                        message: 'একই বিক্রিতে ছাড় আর পুরনো বাকি আদায় একসাথে করা যায় না।'
                    });
                }
                // অফার/প্রমো কোড/ফ্রি গিফট থাকলে কম-নগদে ছাড় নয় — একই বিক্রিতে দুই ধরনের ছাড় জমা হতে দেওয়া হয় না
                if (applicablePromotions.length > 0 || (Number(promotionDiscount) || 0) > 0 ||
                    (promo_code && String(promo_code).trim())) {
                    return res.status(400).json({
                        success: false,
                        message: 'অফার বা প্রমো কোড লাগানো বিক্রিতে কম নগদের ছাড় দেওয়া যায় না।'
                    });
                }
                if (!shortDiscountReason || !String(shortDiscountReason).trim()) {
                    return res.status(400).json({ success: false, message: 'ছাড়ের কারণ লিখুন।' });
                }
                // ── সীমা: মাস্টার সুইচ + রাউন্ড-অঙ্ক নিয়ম + (ঐচ্ছিক) ফ্ল্যাট ৳ ও বিলের % ──
                const cfgRes = await query(
                    "SELECT key, value FROM system_settings WHERE tenant_id = $1 AND key = ANY($2::text[])",
                    [req.tenantId, ['short_discount_enabled', 'short_discount_round_step', 'max_short_discount', 'max_short_discount_pct']]
                );
                const cfg = Object.fromEntries(cfgRes.rows.map(r => [r.key, r.value]));
                if (cfg.short_discount_enabled !== 'true') {
                    return res.status(400).json({
                        success: false,
                        message: 'এই কোম্পানিতে কম নগদে ছাড় দেওয়ার সুবিধা চালু নেই। অ্যাডমিনকে বলুন।'
                    });
                }
                const stepRaw = parseFloat(cfg.short_discount_round_step ?? '50');
                const step    = Number.isFinite(stepRaw) ? Math.max(0, stepRaw) : 50;
                const maxShort = effectiveMax({
                    netAmount,
                    step,
                    flat: parseFloat(cfg.max_short_discount || '0') || 0,
                    pct:  Math.min(100, Math.max(0, parseFloat(cfg.max_short_discount_pct || '0') || 0)),
                });
                if (maxShort <= 0) {
                    return res.status(400).json({
                        success: false,
                        message: 'এই বিল ইতোমধ্যে রাউন্ড অঙ্কে — এখানে কোনো ছাড় দেওয়া যায় না।'
                    });
                }
                if (sd > maxShort + 0.009) {
                    return res.status(400).json({
                        success: false,
                        message: `এই বিলে সর্বোচ্চ ৳${maxShort.toLocaleString()} ছাড় দেওয়া যায়। আপনি ৳${sd.toLocaleString()} চেয়েছেন।`
                    });
                }
                if (sd >= netAmount) {
                    return res.status(400).json({
                        success: false,
                        message: 'ছাড় মোট বিলের কম হতে হবে।'
                    });
                }

                // ── লাভ-ভিত্তিক সীমা: ছাড় এই বিক্রির লাভের একটা অংশের বেশি হতে পারবে না ──
                // লাভ পুরো বিলের যোগফল (কোনো পণ্য ০% আর কোনোটা ৫০% লাভের হলেও মিলিয়ে গড়): Σ পরিমাণ × (দাম − ক্রয়মূল্য) − রিপ্লেসমেন্ট মূল্য
                // (রিপ্লেসমেন্টের ক্রয়মূল্য ফেরত ধরা হয়নি — ইচ্ছাকৃতভাবে কড়া দিকে)।
                // অংশের % অ্যাডমিন ঠিক করে (short_discount_profit_share_pct, ডিফল্ট ৫০)।
                // কোনো পণ্যের ক্রয়মূল্য ০/অজানা হলে লাভ বের করা যায় না — তখন শুধু ফ্ল্যাট সীমা খাটে।
                const costKnown = processedItems.length > 0 &&
                    processedItems.every(it => (Number(it.unit_cost) || 0) > 0);
                if (costKnown) {
                    const shareRes = await query(
                        "SELECT value FROM system_settings WHERE key = 'short_discount_profit_share_pct' AND tenant_id = $1",
                        [req.tenantId]
                    );
                    let sharePct = parseFloat(shareRes.rows[0]?.value ?? '50');
                    if (!Number.isFinite(sharePct)) sharePct = 50;
                    sharePct = Math.min(100, Math.max(0, sharePct));

                    const grossProfit = processedItems.reduce(
                        (sum, it) => sum + (Number(it.qty) || 0) * ((Number(it.price) || 0) - (Number(it.unit_cost) || 0)), 0
                    ) - (Number(promotionDiscount) || 0) - (Number(replacementValue) || 0);
                    const profitCap = Math.floor(Math.max(0, grossProfit) * sharePct) / 100;

                    if (sd > profitCap + 0.009) {
                        return res.status(400).json({
                            success: false,
                            // ইচ্ছাকৃতভাবে কোনো অঙ্ক/লাভের আভাস দেওয়া হয় না — লাভ কাউকে দেখানো যাবে না
                            message: 'এই বিলে এত ছাড় দেওয়া যাচ্ছে না। ছাড় কমিয়ে আবার চেষ্টা করুন, বা বাকি রাখুন।'
                        });
                    }
                }
                shortDiscount = sd;
                cashReceived  = Math.round((netAmount - sd) * 100) / 100;
            }
        }

        // Invoice নম্বর
        const invoiceNumber = await generateInvoiceNumber(req.tenantId);

        // OTP তৈরি
        // NOTE: OTP settings query দুটো credit চেকের আগে করা হচ্ছে
        // যাতে mock sequence সঠিক থাকে এবং early return-এ mock bleed না হয়।
        const settings  = await query("SELECT value FROM system_settings WHERE key = 'otp_required' AND tenant_id = $1", [req.tenantId]);
        const otpRequired = settings.rows[0]?.value === 'true';
        const otp        = otpRequired ? generateOTP(6) : null;

        const expiryMinutesResult = await query(
            "SELECT value FROM system_settings WHERE key = 'otp_expiry_minutes' AND tenant_id = $1",
            [req.tenantId]
        );
        const expiryMinutes = parseInt(expiryMinutesResult.rows[0]?.value || '10');
        const otpExpiresAt  = otp
            ? new Date(Date.now() + expiryMinutes * 60 * 1000)
            : null;

        // ক্রেডিট লিমিট প্রাথমিক চেক — race condition এড়াতে
        // চূড়ান্ত চেক transaction-এর ভেতরে FOR UPDATE দিয়ে হবে (নিচে)
        // NOTE: OTP query-র পরে রাখা হয়েছে যাতে সব mock consume হয় early return-এর আগে।
        if (payment_method === 'credit') {
            const prelimCredit = parseFloat(cust.current_credit) + creditUsed;
            if (prelimCredit > parseFloat(cust.credit_limit)) {
                return res.status(400).json({
                    success: false,
                    message: `ক্রেডিট লিমিট পার হবে। বর্তমান বাকি: ৳${cust.current_credit}, লিমিট: ৳${cust.credit_limit}`
                });
            }
        }

        // বিক্রয় সেভ
        const saleResult = await withTransaction(async (client) => {

            // ── Customer Row Lock — Credit Race Condition Fix ────────────────
            // Transaction-এর বাইরে cust.current_credit পড়া হয়েছিল —
            // দুইজন SR একসাথে একই কাস্টমারে credit sale করলে উভয়েই
            // চেক পাস করত এবং লিমিট exceed হতো।
            // Fix: FOR UPDATE দিয়ে customer row lock করে fresh data নিয়ে
            //      চূড়ান্ত credit check করা হচ্ছে।
            //      অন্য transaction এই row-এ পৌঁছালে lock ছাড়া পর্যন্ত wait করবে।
            // ✅ এখন সব পদ্ধতিতেই lock নেওয়া হয় (আগে শুধু 'credit'-এ) — কারণ ইনভয়েসে
            // "আগের বাকি" স্ন্যাপশট রাখতে এবং বাকি-কাটার সময় consistent মান পড়তে হয়।
            const lockedCustomer = await client.query(
                `SELECT current_credit, credit_limit
                 FROM customers
                 WHERE id = $1
                   AND tenant_id = $2
                 FOR UPDATE`,
                [customer_id, req.tenantId]
            );

            if (lockedCustomer.rows.length === 0) {
                throw Object.assign(
                    new Error('CUSTOMER_NOT_FOUND'),
                    { statusCode: 404, clientMessage: 'কাস্টমার পাওয়া যায়নি।' }
                );
            }

            // বিক্রির ঠিক আগের বাকি (trg_sale_credit চলার আগে) — ইনভয়েস স্ন্যাপশটের জন্য
            const previousDue = parseFloat(lockedCustomer.rows[0].current_credit) || 0;

            if (duePayment > previousDue + 0.009) {
                throw Object.assign(
                    new Error('DUE_PAYMENT_EXCEEDS'),
                    {
                        statusCode: 400,
                        clientMessage: `বাকি আদায় ৳${previousDue.toLocaleString()} এর বেশি হতে পারবে না (এই কাস্টমারের মোট বাকি ৳${previousDue.toLocaleString()})।`
                    }
                );
            }

            if (payment_method === 'credit') {
                const freshCust    = lockedCustomer.rows[0];
                const finalCredit  = parseFloat(freshCust.current_credit) + creditUsed;

                if (finalCredit > parseFloat(freshCust.credit_limit)) {
                    throw Object.assign(
                        new Error('CREDIT_LIMIT_EXCEEDED'),
                        {
                            statusCode: 400,
                            clientMessage: `ক্রেডিট লিমিট পার হবে। বর্তমান বাকি: ৳${freshCust.current_credit}, লিমিট: ৳${freshCust.credit_limit}`
                        }
                    );
                }
            }

            // ── Order Lock — Race Condition Fix ─────────────────────────────
            // FOR UPDATE: এই row অন্য কেউ একই সময়ে lock করতে পারবে না
            // SKIP LOCKED: lock করা row পেলে error না দিয়ে 0 rows ফেরত দেবে
            // এতে একই order দুইজন SR কখনো পাবে না
            let lockedOrderId;

            if (requested_order_id) {
                // explicit order_id পাঠানো হয়েছে — সেটাই lock করো
                const lockResult = await client.query(
                    `SELECT id FROM orders
                     WHERE id = $1
                       AND worker_id = $2
                       AND DATE(requested_at) = $3
                       AND status = 'approved'
                       AND tenant_id = $4
                     FOR UPDATE SKIP LOCKED`,
                    [requested_order_id, req.user.id, today, req.tenantId]
                );
                if (lockResult.rows.length === 0) {
                    throw Object.assign(
                        new Error('ORDER_UNAVAILABLE'),
                        { statusCode: 403, clientMessage: 'এই অর্ডারটি ইতোমধ্যে ব্যবহৃত হয়েছে বা অনুমোদিত নেই।' }
                    );
                }
                lockedOrderId = lockResult.rows[0].id;

            } else {
                // order_id পাঠানো হয়নি — আজকের approved order খোঁজো
                const lockResult = await client.query(
                    `SELECT id FROM orders
                     WHERE worker_id = $1
                       AND DATE(requested_at) = $2
                       AND status = 'approved'
             AND tenant_id = $3
             ORDER BY approved_at DESC
                     LIMIT 1
                     FOR UPDATE SKIP LOCKED`,
                    [req.user.id, today, req.tenantId]
                );
                if (lockResult.rows.length === 0) {
                    throw Object.assign(
                        new Error('ORDER_UNAVAILABLE'),
                        { statusCode: 403, clientMessage: 'আজকের অর্ডার অনুমোদিত হয়নি বা অন্য কেউ ব্যবহার করছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।' }
                    );
                }
                lockedOrderId = lockResult.rows[0].id;
            }

            // ── SR হাতের স্টক যাচাই — অর্ডারে/হাতে নেই এমন পণ্য বা বেশি পরিমাণ বিক্রি আটকাও ──
            // sr_stock_ledger-এ SUM(qty × direction) = SR-এর হাতে এই মুহূর্তে যা আছে।
            // ম্যানেজার approve করলে order_in (+) বসে, বিক্রিতে sale_out (−)।
            // order row উপরে FOR UPDATE দিয়ে lock করা আছে, তাই একই SR-এর দুই বিক্রি একসাথে
            // এই চেক পার হতে পারে না। ফ্রি গিফট (প্রমোশন) আলাদা পথে কমে, তাই বাদ।
            // product_id::text — ledger-এর কলাম টাইপ (uuid/int/text) যাই হোক, তুলনা কাজ করবে।
            const requiredByProduct = new Map();
            for (const it of processedItems) {
                if (it.is_free_gift) continue;
                const key = String(it.product_id);
                const prev = requiredByProduct.get(key) || { qty: 0, name: it.product_name || it.name || key };
                prev.qty += Number(it.qty) || 0;
                requiredByProduct.set(key, prev);
            }
            if (requiredByProduct.size > 0) {
                const stockRes = await client.query(
                    `SELECT product_id::text AS pid, COALESCE(SUM(qty * direction), 0) AS in_hand
                     FROM sr_stock_ledger
                     WHERE worker_id = $1::uuid
                       AND product_id::text = ANY($2::text[])
                     GROUP BY product_id`,
                    [req.user.id, [...requiredByProduct.keys()]]
                );
                const inHandMap = {};
                for (const r of stockRes.rows) inHandMap[String(r.pid)] = Number(r.in_hand) || 0;

                const shortages = [];
                // structured তালিকা — frontend এটা দিয়ে বিক্রয় পেইজেই ওই পণ্যগুলো লাল করে
                // দেখায় (পিছনের ধাপে ফিরে যেতে হয় না), আর হাতের স্টকের সংখ্যাও আপডেট করে
                const shortageDetails = [];
                for (const [pid, need] of requiredByProduct) {
                    const have = Math.max(0, inHandMap[pid] || 0);
                    if (need.qty > have) {
                        shortages.push(have === 0
                            ? `${need.name}: আপনার হাতে নেই`
                            : `${need.name}: হাতে ${have}টি, বিক্রি করতে চাইছেন ${need.qty}টি`);
                        shortageDetails.push({ product_id: pid, name: need.name, need: need.qty, have });
                    }
                }
                if (shortages.length > 0) {
                    throw Object.assign(
                        new Error('INSUFFICIENT_SR_STOCK'),
                        {
                            statusCode: 422,
                            clientMessage: `আপনার হাতের স্টকের বেশি বিক্রি করা যাবে না।\n${shortages.join('\n')}`,
                            shortages: shortageDetails,
                        }
                    );
                }
            }

            // ✅ FIX: সেল হলে সেই দোকানে ভিজিটও হয়েছে ধরা হবে।
            // visit_id না এলে আজকের (BD) ভিজিট খুঁজে লিংক করো; না থাকলে নতুন ভিজিট তৈরি করো।
            let resolvedVisitId = visit_id || null;
            if (!resolvedVisitId) {
                const todaysVisit = await client.query(
                    `SELECT id FROM visits
                     WHERE worker_id = $1 AND customer_id = $2
                       AND visit_date = $3 AND tenant_id = $4
                     ORDER BY created_at DESC LIMIT 1`,
                    [req.user.id, customer_id, today, req.tenantId]
                );
                if (todaysVisit.rows.length > 0) {
                    resolvedVisitId = todaysVisit.rows[0].id;
                } else {
                    const newVisit = await client.query(
                        `INSERT INTO visits (worker_id, customer_id, route_id, will_sell, visit_date, tenant_id)
                         SELECT $1, c.id, c.route_id, true, $3, $4
                         FROM customers c WHERE c.id = $2
                         RETURNING id`,
                        [req.user.id, customer_id, today, req.tenantId]
                    );
                    resolvedVisitId = newVisit.rows[0]?.id || null;
                }
            }

            // শুধু-আদায়ের ভিজিট (will_sell NULL) পরে বিক্রি হলে "বিক্রি হয়েছে" চিহ্নিত করো
            if (resolvedVisitId) {
                await client.query(
                    `UPDATE visits SET will_sell = true WHERE id = $1 AND will_sell IS NULL`,
                    [resolvedVisitId]
                );
            }

            const verifyToken = crypto.randomBytes(32).toString('hex'); // 64-char unique token

            // ✅ কমিশন রেট স্ন্যাপশট: বিক্রির মুহূর্তের SR-রেট ও এই বিক্রির প্রডাক্টগুলোর রেট বিক্রির
            // সারিতেই রাখা হয়, যাতে অ্যাডমিন পরে রেট বদলালে এই বিক্রির কমিশন বদলে না যায়।
            // ব্যর্থ হলে null আসে (বিক্রি আটকায় না) — তখন আগের মতো বর্তমান রেটে হিসাব হবে।
            const commissionSnapshot = await getCommissionSnapshot(
                req.user.id, req.tenantId, processedItems.map(i => i.product_id)
            );

            const result = await client.query(
                `INSERT INTO sales_transactions (worker_id, customer_id, visit_id, order_id,
                  date,
                  items, total_amount, discount_amount, net_amount,
                  payment_method, cash_received, credit_used,
                  replacement_items, replacement_value,
                  credit_balance_used, credit_balance_added,
                  invoice_number, otp_code, otp_expires_at,
                  verify_token,
                  idempotency_key, tenant_id, commission_snapshot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
                 RETURNING *`,
                [
                    req.user.id, customer_id, resolvedVisitId, lockedOrderId,
                    // ✅ FIX: আগে date কলাম বাদ ছিল বলে DB-এর CURRENT_DATE default ব্যবহার
                    // হতো, যেটা UTC session timezone-এ চলে — রাত ১২টা-ভোর ৬টা BD সময়ে
                    // sale ভুল (আগের) দিনে জমা হতো (production data-তেই এর প্রমাণ পাওয়া
                    // গেছে)। এখন উপরে গণনা করা BD-local `today` explicitly পাঠানো হচ্ছে,
                    // settlement/commission-এর getBDToday()-এর সাথে সবসময় মিলবে।
                    today,
                    JSON.stringify(processedItems),
                    totalAmount, discountAmount, netAmount,
                    payment_method, cashReceived, creditUsed,
                    JSON.stringify(processedReplacement), replacementValue,
                    creditBalanceUsed, creditBalanceAdded,
                    invoiceNumber, otp, otpExpiresAt,
                    verifyToken,
                    idempotency_key || null,
                    req.tenantId,  // SaaS: tenant isolation
                    commissionSnapshot ? JSON.stringify(commissionSnapshot) : null
                ]
            );

            // ক্যাশ লেজার: হাতে পাওয়া আসল নগদ (cash_received) বিক্রির তারিখে ঢোকে। বাকি (credit_used) নগদ নয়।
            // বিক্রির সাথে একই transaction — একটা ব্যর্থ হলে দুটোই ফেরত।
            await postCashByMethod(client, {
                tenantId: req.tenantId, method: 'cash', entryDate: toYmd(result.rows[0].date) || today,
                direction: 'in', amount: result.rows[0].cash_received, category: 'cash_sale',
                sourceTable: 'sales_transactions', sourceId: result.rows[0].id,
                note: `বিক্রি ${invoiceNumber}`, createdBy: req.user.id, srWorkerId: srWorkerOf(req.user),
            });

            // ✅ Accounting Phase 2 — GL-HOOK:sale — আয়, ছাড়, VAT, COGS-এর জার্নাল (সুইচ বন্ধ/ব্যর্থ হলে বিক্রয় অক্ষত)
            await glAutoPost.postSale(client, result.rows[0], { userId: req.user.id });

            // ছাড় থাকলে সেটা pending হিসেবে বিক্রির সারিতে লিখে রাখো (একই transaction)
            if (shortDiscount > 0) {
                await client.query(
                    `UPDATE sales_transactions
                     SET short_discount = $1,
                         short_discount_status = 'pending',
                         short_discount_reason = $2
                     WHERE id = $3 AND tenant_id = $4`,
                    [shortDiscount, String(shortDiscountReason).trim(), result.rows[0].id, req.tenantId]
                );
            }

            // ── প্রমোশন usage রেকর্ড + ফ্রি গিফট stock deduct ────────────────
            // একই transaction-এর অংশ: sale rollback হলে এগুলোও rollback হয়,
            // আর FOR UPDATE লক দিয়ে race-condition-এ (দুইজন SR একসাথে শেষ
            // slot/stock নেওয়ার চেষ্টা করলে) দ্বিতীয়জনের পুরো sale ব্যর্থ
            // হবে স্পষ্ট বার্তাসহ — order-lock/credit-limit-এর মতোই pattern।
            for (const applied of applicablePromotions) {
                for (const fi of applied.freeItems) {
                    await deductFreeGiftStock({
                        client,
                        tenantId:    req.tenantId,
                        productId:   fi.product_id,
                        qty:         fi.qty,
                        productName: fi.name,
                    });
                }
                await recordPromotionUsage({
                    client,
                    tenantId:      req.tenantId,
                    promotionId:   applied.promotion.id,
                    saleId:        result.rows[0].id,
                    workerId:      req.user.id,
                    customerId:    customer_id,
                    discountGiven: applied.discountAmount,
                    freeQtyGiven:  applied.freeItems.reduce((s, f) => s + f.qty, 0),
                });
            }

            // ✅ Auto-verify: এই কাস্টমারের প্রথম sale হলে verified badge পাবে
            // (is_verified = false চেক করাতে idempotent — verified_at/verified_by
            //  দ্বিতীয় sale-এ overwrite হবে না, একই transaction-এর অংশ বলে sale
            //  rollback হলে verification-ও rollback হবে)
            await client.query(
                `UPDATE customers
                 SET is_verified = true, verified_at = NOW(), verified_by = $1
                 WHERE id = $2 AND tenant_id = $3 AND is_verified = false`,
                [req.user.id, customer_id, req.tenantId]
            );

            // ✅ Auto-assign: self-registered কাস্টমারের কোনো active assignment
            // থাকে না (কেউ তাদের "দেখতে" পায় না, তাই getCustomers-এ worker-দের
            // জন্য route_id IS NULL + is_verified=false কাস্টমারও দেখানো হচ্ছে —
            // দেখুন customer.controller.js)। যে SR প্রথম sale করলো, স্বাভাবিকভাবে
            // সে-ই এখন থেকে এই কাস্টমারের দায়িত্বে — NOT EXISTS দিয়ে শুধু তখনই
            // assign হবে যখন কোনো active assignment নেই (existing assignment
            // থাকলে touch করা হচ্ছে না)
            await client.query(
                `INSERT INTO customer_assignments (worker_id, customer_id, route_id, assigned_by, tenant_id)
                 SELECT $1, id, route_id, $1, $2 FROM customers
                 WHERE id = $3
                   AND NOT EXISTS (
                       SELECT 1 FROM customer_assignments
                       WHERE customer_id = $3 AND is_active = true
                   )`,
                [req.user.id, req.tenantId, customer_id]
            );

            // ─── স্টক আন্দোলন রেকর্ড ───────────────────────────
            // ⚠️ FIX #1 — Double Deduction সমস্যা সমাধান:
            // approveOrder()-এ products.stock ইতোমধ্যে কমানো হয়েছে।
            // এখানে আবার stock কমালে একই পণ্য দুইবার বাদ যায় — এটা ছিল মূল বাগ।
            // তাই এখানে শুধু audit trail হিসেবে stock_movements রেকর্ড করা হচ্ছে,
            // products টেবিলের stock কলাম আর স্পর্শ করা হচ্ছে না।
            for (const item of processedItems) {
                await client.query(
                    `INSERT INTO stock_movements (product_id, movement_type, quantity, reference_id, reference_type, created_by, tenant_id) VALUES ($1, 'out', $2, $3, 'sale', $4, $5)`,
                    [item.product_id, item.qty, result.rows[0].id, req.user.id, req.tenantId]
                );

                // ─── Ledger: বিক্রয় OUT ───────────────────
                await addLedgerEntry(client, {
                    worker_id:      req.user.id,
                    product_id:     item.product_id,
                    product_name:   item.product_name || item.name,
                    txn_type:       'sale_out',
                    direction:      -1,
                    qty:            item.qty,
                    reference_id:   result.rows[0].id,
                    reference_type: 'sale',
                    note:           `বিক্রয় — Invoice: ${invoiceNumber}`,
                    created_by:     req.user.id,
                    tenantId:       req.tenantId,
                });
            }

            // রিপ্লেসমেন্ট স্টক ফেরত
            for (const item of processedReplacement) {
                await client.query(
                    `UPDATE products SET stock = stock + $1, updated_at = NOW() WHERE id = $2
             AND tenant_id = $3`,
                    [item.qty, item.product_id, req.tenantId]
                );
                await client.query(
                    `INSERT INTO stock_movements (product_id, movement_type, quantity, reference_id, reference_type, note, created_by, tenant_id) VALUES ($1, 'returned', $2, $3, 'sale', 'রিপ্লেসমেন্ট ফেরত', $4, $5)`,
                    [item.product_id, item.qty, result.rows[0].id, req.user.id, req.tenantId]
                );

                // ─── Ledger: রিপ্লেসমেন্ট ফেরত IN ────────
                await addLedgerEntry(client, {
                    worker_id:      req.user.id,
                    product_id:     item.product_id,
                    product_name:   item.product_name || item.name,
                    txn_type:       'order_in',
                    direction:      1,
                    qty:            item.qty,
                    reference_id:   result.rows[0].id,
                    reference_type: 'sale',
                    note:           'রিপ্লেসমেন্ট ফেরত',
                    created_by:     req.user.id,
                    tenantId:       req.tenantId,
                });
            }

            // ─── Customer credit_balance আপডেট ───────────────────
            // ⚠️ FIX #2 — credit_balance_used রেকর্ড হতো কিন্তু customers টেবিলে
            // balance কমানো হতো না, ফলে একই balance বারবার ব্যবহারযোগ্য ছিল।
            if (creditBalanceUsed > 0 || creditBalanceAdded > 0) {
                await client.query(
                    `UPDATE customers
                     SET credit_balance = GREATEST(0, credit_balance - $1) + $2,
                         updated_at = NOW()
                     WHERE id = $3
             AND tenant_id = $4`,
                    [creditBalanceUsed, creditBalanceAdded, customer_id, req.tenantId]
                );
            }

            // ─── বিলের বেশি নগদ → পুরনো বাকি থেকে কাটা ───────────────────
            // createCollection-এর সাথে হুবহু একই ধাপ: collections এন্ট্রি (settlement ও commission-এ
            // ঢোকে) → current_credit কমানো → ইনভয়েসে FIFO বরাদ্দ। একই transaction, তাই বিক্রি
            // rollback হলে এটাও rollback।
            if (duePayment > 0) {
                const colInsert = await client.query(
                    `INSERT INTO collections (sr_id, customer_id, amount, payment_mode,
                        note, status, created_at, tenant_id, idempotency_key, balance_applied)
                     VALUES ($1, $2, $3, 'cash', $4, 'pending', NOW(), $5, $6, true)
                     RETURNING id, created_at`,
                    [
                        req.user.id, customer_id, duePayment,
                        `বিক্রির সাথে বাকি আদায় — Invoice: ${invoiceNumber}`,
                        req.tenantId,
                        idempotency_key ? `${idempotency_key}:due` : null,
                    ]
                );

                // বিলের বেশি নগদে নেওয়া পুরনো বাকি — এটাও নগদ ঢোকা
                await postCashByMethod(client, {
                    tenantId: req.tenantId, method: 'cash', entryDate: dhakaYmd(colInsert.rows[0].created_at),
                    direction: 'in', amount: duePayment, category: 'collection',
                    sourceTable: 'collections', sourceId: colInsert.rows[0].id,
                    note: `বিক্রির সাথে বাকি আদায় ${invoiceNumber}`, createdBy: req.user.id, srWorkerId: srWorkerOf(req.user),
                });

                await client.query(
                    `UPDATE customers
                     SET current_credit = GREATEST(0, current_credit - $1),
                         updated_at     = NOW()
                     WHERE id = $2 AND tenant_id = $3`,
                    [duePayment, customer_id, req.tenantId]
                );

                // resend-এর জন্য আদায়ের মুহূর্তের বাকি (best-effort)
                await saveReceiptSnapshotSafe(client, {
                    table: 'collections', id: colInsert.rows[0].id, tenantId: req.tenantId,
                    dueBefore: previousDue, dueAfter: Math.max(0, previousDue - duePayment),
                });

                // best-effort (SAVEPOINT) — ব্যর্থ হলেও বিক্রি/বাকি-কাটা আটকায় না
                await allocatePaymentSafe(client, {
                    tenantId:   req.tenantId,
                    customerId: customer_id,
                    paymentId:  colInsert.rows[0].id,
                    source:     'collection',
                    amount:     duePayment,
                });
            }

            // ─── ইনভয়েস স্ন্যাপশট: আগের বাকি / বাকি-কাটা / এখনকার মোট বাকি ──
            // trigger ও উপরের কাটা — দুটোর পরে customers থেকেই আসল মান পড়ি।
            const afterCust = await client.query(
                'SELECT current_credit FROM customers WHERE id = $1 AND tenant_id = $2',
                [customer_id, req.tenantId]
            );
            const closingDue = parseFloat(afterCust.rows[0]?.current_credit) || 0;
            const snapshot = { previous_due: previousDue, due_payment: duePayment, closing_due: closingDue };

            // best-effort: migration_invoice_due_snapshot.sql না চললেও বিক্রি আটকাবে না
            await client.query('SAVEPOINT invoice_due_snapshot');
            try {
                await client.query(
                    `UPDATE sales_transactions
                     SET previous_due = $1, due_payment = $2, closing_due = $3
                     WHERE id = $4 AND tenant_id = $5`,
                    [previousDue, duePayment, closingDue, result.rows[0].id, req.tenantId]
                );
                await client.query('RELEASE SAVEPOINT invoice_due_snapshot');
            } catch (snapErr) {
                await client.query('ROLLBACK TO SAVEPOINT invoice_due_snapshot');
                await client.query('RELEASE SAVEPOINT invoice_due_snapshot');
                logger.warn(`[Sale] due snapshot সেভ হয়নি (migration_invoice_due_snapshot.sql চালানো হয়েছে?): ${snapErr.message}`);
            }

            return { ...result.rows[0], ...snapshot };
        });

        // OTP + Invoice একসাথে একটাই Email/SMS
        if (otp) {
            const otpResult = await sendInvoiceOTP(cust, saleResult.id, otp, expiryMinutes, saleResult, req.user, processedItems, req.tenantId);
            logger.info('📤 OTP+Invoice পাঠানো:', JSON.stringify(otpResult.results));
        } else {
            // OTP বন্ধ — তবুও WhatsApp-এ verify লিংক যাবে (SR-এর ধাপ বদলায় না, fire-and-forget)
            sendVerifyLinkOnly(cust, saleResult)
                .then(r => r.success
                    ? logger.info(`📲 [VerifyLink] (OTP ছাড়া) WhatsApp সফল → ${saleResult.invoice_number}`)
                    : logger.warn(`⚠️ [VerifyLink] (OTP ছাড়া) যায়নি (${r.reason || 'unknown'}) — ${saleResult.invoice_number}`))
                .catch(e => logger.error('❌ [VerifyLink] Unexpected error:', e.message));
        }

        // Invoice SMS Fallback (email না থাকলে)
        sendInvoiceNotification(cust, saleResult, req.user, processedItems, req.tenantId)
            .then(r => logger.info('📄 Invoice SMS Fallback:', JSON.stringify(r.results)))
            .catch(e => logger.error('⚠️ Invoice নোটিফিকেশন Error:', e.message));

        // ✅ WhatsApp-এ Invoice ছবি পাঠাও (Puppeteer rendered PNG)
        sendInvoiceWhatsApp(cust, saleResult, req.user, processedItems, req.tenantId)
            .then(r => {
                if (r.success) {
                    logger.info(`📲 [InvoiceWA] ছবি পাঠানো সফল → ${cust.whatsapp || cust.sms_phone}`);
                } else {
                    logger.warn(`⚠️ [InvoiceWA] পাঠানো যায়নি (${r.reason}) — ${saleResult.invoice_number}`);
                }
            })
            .catch(e => logger.error('❌ [InvoiceWA] Unexpected error:', e.message));

        // WhatsApp লিংক তৈরি
        const { company: waCompany } = await loadInvoiceBranding({
            sale: saleResult, worker: req.user, customer: cust, items: processedItems,
            meta: { tenant_id: req.tenantId }
        });
        const waLink = getInvoiceWhatsAppMessage(
            saleResult, cust, req.user, processedItems, waCompany.name
        );

        // ✅ কাস্টমারকে নতুন invoice notification দাও
        const dueNote = saleResult.due_payment > 0
            ? ` | বাকি আদায় ৳${Number(saleResult.due_payment).toLocaleString('bn-BD')}, এখনকার বাকি ৳${Number(saleResult.closing_due).toLocaleString('bn-BD')}`
            : (saleResult.closing_due > 0 ? ` | মোট বাকি ৳${Number(saleResult.closing_due).toLocaleString('bn-BD')}` : '');
        sendCustomerNotification(customer_id, {
            title: '🧾 নতুন ইনভয়েস',
            body:  (payment_method === 'credit' && cashReceived > 0
                ? `Invoice ${invoiceNumber} — মোট: ৳${netAmount.toLocaleString('bn-BD')} (নগদ ৳${cashReceived.toLocaleString('bn-BD')}, বাকি ৳${creditUsed.toLocaleString('bn-BD')})`
                : `Invoice ${invoiceNumber} — মোট: ৳${netAmount.toLocaleString('bn-BD')} (${
                    payment_method === 'cash'   ? 'নগদ' :
                    payment_method === 'credit' ? 'বাকি' : 'মিশ্র'
                })`) + dueNote,
            type:  'new_invoice',
        }).catch(e => logger.error('[Sale] Invoice notification error:', e.message));

        // Firebase → Manager রিয়েলটাইম আপডেট
        if (req.user.manager_id) {
            await firebaseNotify(
                `live/sales/${req.user.manager_id}/${req.user.id}`,
                {
                    invoiceNumber,
                    totalAmount,
                    netAmount,
                    paymentMethod: payment_method,
                    shopName:      cust.shop_name
                }
            );
        }

        // ছাড় অনুমোদনের অপেক্ষায় — ম্যানেজারকে জানাও (ব্যর্থ হলেও বিক্রি আটকাবে না)
        if (shortDiscount > 0 && req.user.manager_id) {
            firebaseNotify(`live/short_discount/${req.user.manager_id}`, {
                saleId: saleResult.id, invoiceNumber, amount: shortDiscount,
                srName: req.user.name_bn || req.user.name_en || '', shopName: cust.shop_name,
                at: new Date().toISOString(),
            }).catch(e => logger.warn('[Sale] short-discount notify skipped:', e.message));
        }

        // ✅ REAL-TIME COMMISSION: sale-এর পরেই commission হিসাব করো
        // Main transaction-এর বাইরে — fail হলেও sale cancel হবে না।
        // Midnight job reconciliation হিসেবে থাকবে।
        setImmediate(async () => {
            try {
                const { rate, amount, totalSales } = await updateCommissionRealtime(
                    req.user.id, today, req.tenantId
                );
                if (amount > 0) {
                    // SR-এর app-এ live commission badge আপডেট
                    await firebaseNotify(
                        `live/commission/${req.user.id}`,
                        {
                            date:        today,
                            totalSales,
                            rate,
                            amount,
                            updatedAt:   new Date().toISOString()
                        }
                    );
                }
            } catch (e) {
                // sale আটকাবে না, কিন্তু নীরবে গিলে ফেলাও চলবে না — আগে এই কারণেই
                // কমিশন কখনো লেখা হচ্ছে না, সেটা কেউ টের পায়নি।
                logger.error('❌ Realtime commission ব্যর্থ:', e.message);
            }
        });

        // ✅ এই বিক্রি থেকে আনুমানিক কমিশন (SR-কে সাথে সাথে দেখানোর জন্য)।
        // sale ইতিমধ্যে commit হয়ে গেছে; এই অংশ ব্যর্থ হলে sale/response আটকায় না।
        // রেট দিনের মোট বিক্রয়ের স্ল্যাবে বদলাতে পারে — তাই এটা "এখনকার রেটে" আনুমানিক।
        let estimatedCommission = null;
        try {
            const day = await getDailyCommissionBreakdown(req.user.id, today, req.tenantId);
            const mine = day.entries.find(e => e.kind === 'sale' && e.id === saleResult.id);
            if (mine) {
                estimatedCommission = {
                    amount:         mine.commission,
                    commissionable: mine.commissionable,
                    rate:           day.rate,
                    rate_mode:      day.rate_mode,
                    status:         mine.status,
                };
            }
        } catch (e) {
            logger.warn('[Sale] estimated commission skipped:', e.message);
        }

        return res.status(201).json({
            success: true,
            message: 'বিক্রয় সফল।',
            data: {
                sale_id:           saleResult.id,
                estimated_commission: estimatedCommission,
                invoice_number:    invoiceNumber,
                total_amount:      totalAmount,
                replacement_value:    replacementValue,
                net_amount:           netAmount,
                otp_required:         otpRequired,
                items:                processedItems,
                replacement_items:    processedReplacement,
                payment_method:       payment_method,
                cash_received:        cashReceived,
                credit_used:          creditUsed,
                due_amount:           creditUsed,
                short_discount:        shortDiscount,
                short_discount_status: shortDiscount > 0 ? 'pending' : null,
                discount_amount:      discountAmount,
                promotion_discount:   promotionDiscount,
                applied_promotions:   applicablePromotions.map(a => ({
                    id:         a.promotion.id,
                    name:       a.promotion.name,
                    discount:   a.discountAmount,
                    free_items: a.freeItems,
                })),
                credit_balance_used:  creditBalanceUsed,
                credit_balance_added: creditBalanceAdded,
                previous_due:         saleResult.previous_due,
                due_payment:          saleResult.due_payment,
                closing_due:          saleResult.closing_due,
                verify_link:       `${getPublicAppUrl()}/verify/${saleResult.verify_token}`,
                whatsapp_link:     `https://wa.me/${(() => { const r = cust.whatsapp?.replace(/\D/g, '') || ''; return r.startsWith('880') ? r : '880' + r.replace(/^0/, ''); })()}?text=${encodeURIComponent(waLink)}`
            }
        });

    } catch (error) {
        logger.error('❌ Create Sale Error:', error.message);

        // Known business errors — transaction-এর ভেতর থেকে throw হওয়া
        const knownErrors = ['ORDER_UNAVAILABLE', 'CREDIT_LIMIT_EXCEEDED', 'CUSTOMER_NOT_FOUND', 'PROMOTION_UNAVAILABLE', 'INSUFFICIENT_SR_STOCK', 'DUE_PAYMENT_EXCEEDS'];
        if (knownErrors.includes(error.message)) {
            return res.status(error.statusCode || 400).json({
                success: false,
                code: error.message,
                message: error.clientMessage || 'বিক্রয়ে সমস্যা হয়েছে।',
                ...(error.shortages ? { shortages: error.shortages } : {}),
            });
        }

        return res.status(500).json({ success: false, message: 'বিক্রয়ে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// SEND INVOICE
// POST /api/sales/invoice/send
// ============================================================

const sendInvoice = async (req, res) => {
    try {
        const { sale_id, send_via } = req.body; // 'whatsapp' or 'sms'

        const sale = await query(
            `SELECT st.*, c.shop_name, c.whatsapp, c.sms_phone, c.owner_name
             FROM sales_transactions st
             JOIN customers c ON st.customer_id = c.id
             WHERE st.id = $1
             AND st.tenant_id = $2`,
            [sale_id, req.tenantId]
        );

        if (sale.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'বিক্রয় পাওয়া যায়নি।' });
        }

        const s = sale.rows[0];

        // send_via: 'email', 'sms', 'auto' (default)
        const sendVia = send_via || 'auto';

        if (sendVia === 'sms') {
            const { sendInvoice: smsSend } = require('../services/sms.service');
            await smsSend(
                s.sms_phone || s.whatsapp,
                s.invoice_number,
                s.net_amount,
                s.shop_name,
                { tenant_id: req.tenantId }
            );
        } else if (sendVia === 'email' && s.email) {
            const { sendInvoiceEmail } = require('../services/email.service');
            const items = typeof s.items === 'string' ? JSON.parse(s.items) : (s.items || []);
            await sendInvoiceEmail(s.email, s, s, req.user, items, { tenant_id: req.tenantId });
        } else {
            // 'auto' — Email আগে, না থাকলে SMS
            const items = typeof s.items === 'string' ? JSON.parse(s.items) : (s.items || []);
            await sendInvoiceNotification(s, s, req.user, items, req.tenantId);
        }

        return res.status(200).json({
            success:     true,
            message:    'Invoice পাঠানো হয়েছে।',
            whatsapp_link: s.whatsapp
                ? `https://wa.me/${(() => { const r = s.whatsapp.replace(/\D/g, ''); return r.startsWith('880') ? r : '880' + r.replace(/^0/, ''); })()}`
                : null
        });

    } catch (error) {
        logger.error('❌ Send Invoice Error:', error.message);
        return res.status(500).json({ success: false, message: 'Invoice পাঠাতে সমস্যা হয়েছে।' });
    }
};


// ============================================================
// VERIFY ORDER BY LINK (public — কাস্টমার WhatsApp/Email লিংকে ট্যাপ করলে)
//   GET  /api/sales/verify/:token   → অর্ডারের তথ্য দেখাও (state বদলায় না)
//   POST /api/sales/verify/:token   → "নিশ্চিত করুন" বাটনে চাপ দিলে verify হয়
// কেন GET-এ verify হয় না: WhatsApp/Telegram লিংক preview-এর জন্য নিজে URL
// fetch করে — GET-এ verify হলে কাস্টমার না চাপলেও অর্ডার নিশ্চিত হয়ে যেত।
// Auth নেই, তাই tenant token থেকেই আসে (64-hex, অনুমান-অযোগ্য)।
// ============================================================

const VERIFY_TOKEN_RE = /^[a-f0-9]{64}$/i;

const findSaleByVerifyToken = async (token) => {
    const result = await query(
        `SELECT st.id, st.tenant_id, st.invoice_number, st.net_amount, st.payment_method,
                st.cash_received, st.credit_used,
                st.otp_verified, st.otp_expires_at, st.created_at,
                c.shop_name, c.owner_name
         FROM sales_transactions st
         JOIN customers c ON c.id = st.customer_id
         WHERE st.verify_token = $1
         LIMIT 1`,
        [token]
    );
    return result.rows[0] || null;
};

const getVerifyInfo = async (req, res) => {
    try {
        const { token } = req.params;
        if (!VERIFY_TOKEN_RE.test(token || '')) {
            return res.status(400).json({ success: false, status: 'invalid', message: 'লিংকটি সঠিক নয়।' });
        }
        const sale = await findSaleByVerifyToken(token);
        if (!sale) {
            return res.status(404).json({ success: false, status: 'invalid', message: 'লিংকটি বৈধ নয়।' });
        }
        const expired = !sale.otp_verified && sale.otp_expires_at && new Date() > new Date(sale.otp_expires_at);
        return res.status(200).json({
            success: true,
            status: sale.otp_verified ? 'already' : (expired ? 'expired' : 'pending'),
            data: {
                invoice_number: sale.invoice_number,
                shop_name:      sale.shop_name,
                net_amount:     sale.net_amount,
                payment_method: sale.payment_method,
                cash_received:  sale.cash_received,
                credit_used:    sale.credit_used,
                created_at:     sale.created_at,
            }
        });
    } catch (error) {
        logger.error('❌ Verify Info Error:', error.message);
        return res.status(500).json({ success: false, status: 'error', message: 'সমস্যা হয়েছে। আবার চেষ্টা করুন।' });
    }
};

const confirmVerifyLink = async (req, res) => {
    try {
        const { token } = req.params;
        if (!VERIFY_TOKEN_RE.test(token || '')) {
            return res.status(400).json({ success: false, status: 'invalid', message: 'লিংকটি সঠিক নয়।' });
        }
        const sale = await findSaleByVerifyToken(token);
        if (!sale) {
            return res.status(404).json({ success: false, status: 'invalid', message: 'লিংকটি বৈধ নয়।' });
        }
        if (sale.otp_verified) {
            return res.status(200).json({ success: true, status: 'already', message: 'এই অর্ডারটি আগেই নিশ্চিত করা হয়েছে।' });
        }
        if (sale.otp_expires_at && new Date() > new Date(sale.otp_expires_at)) {
            return res.status(410).json({ success: false, status: 'expired', message: 'মেয়াদ শেষ। SR-কে জানান।' });
        }
        await query(
            `UPDATE sales_transactions SET otp_verified = true
             WHERE id = $1 AND tenant_id = $2 AND otp_verified = false`,
            [sale.id, sale.tenant_id]
        );
        logger.info(`✅ [VerifyLink] → ${sale.invoice_number} (${sale.shop_name})`);
        return res.status(200).json({ success: true, status: 'success', message: 'অর্ডার নিশ্চিত হয়েছে।' });
    } catch (error) {
        logger.error('❌ Verify Link Error:', error.message);
        return res.status(500).json({ success: false, status: 'error', message: 'সমস্যা হয়েছে। আবার চেষ্টা করুন।' });
    }
};

// SR-এর OTP স্ক্রিন এটা poll করে — কাস্টমার লিংকে ট্যাপ করলেই স্ক্রিন এগিয়ে যায়
// GET /api/sales/:id/verify-status   (auth, worker)
const getSaleVerifyStatus = async (req, res) => {
    try {
        const r = await query(
            `SELECT otp_verified FROM sales_transactions
             WHERE id = $1 AND worker_id = $2 AND tenant_id = $3`,
            [req.params.id, req.user.id, req.tenantId]
        );
        if (r.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'বিক্রয় পাওয়া যায়নি।' });
        }
        return res.status(200).json({ success: true, otp_verified: !!r.rows[0].otp_verified });
    } catch (error) {
        logger.error('❌ Verify Status Error:', error.message);
        return res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
    }
};

// ============================================================
// VERIFY OTP
// POST /api/sales/verify-otp
// ============================================================

const verifyOTP = async (req, res) => {
    try {
        const { sale_id, otp } = req.body;

        const sale = await query(
            'SELECT id, otp_code, otp_expires_at, otp_verified FROM sales_transactions WHERE id = $1',
            [sale_id]
        );

        if (sale.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'বিক্রয় পাওয়া যায়নি।' });
        }

        const s = sale.rows[0];

        if (s.otp_verified) {
            return res.status(400).json({ success: false, message: 'OTP আগে থেকেই যাচাই হয়েছে।' });
        }

        if (new Date() > new Date(s.otp_expires_at)) {
            return res.status(400).json({ success: false, message: 'OTP মেয়াদ শেষ। নতুন OTP নিন।' });
        }

        if (s.otp_code !== otp) {
            return res.status(400).json({ success: false, message: 'OTP ভুল।' });
        }

        await query(
            'UPDATE sales_transactions SET otp_verified = true WHERE id = $1',
            [sale_id]
        );

        return res.status(200).json({ success: true, message: 'OTP যাচাই সফল। বিক্রয় নিশ্চিত।' });

    } catch (error) {
        logger.error('❌ Verify OTP Error:', error.message);
        return res.status(500).json({ success: false, message: 'OTP যাচাইয়ে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET MY SALES
// GET /api/sales/my
// ============================================================

const getMySales = async (req, res) => {
    try {
        const { date, from, to } = req.query;
        // ✅ FIX Bug-1: BD local date default
        const today              = date || getBDToday();

        let conditions = ['st.worker_id = $1'];
        let params     = [req.user.id];
        let paramCount = 1;

        if (from && to) {
            // ✅ FIX: BETWEEN এর দুইটা parameter একসাথে একটাই condition-এ রাখো
            paramCount++;
            const fromParam = paramCount;
            paramCount++;
            const toParam   = paramCount;
            conditions.push(`st.date BETWEEN $${fromParam} AND $${toParam}`);
            params.push(from, to);
        } else {
            paramCount++;
            conditions.push(`st.date = $${paramCount}`);
            params.push(today);
        }

        const result = await query(
            `SELECT st.*, c.shop_name, c.owner_name
             FROM sales_transactions st
             JOIN customers c ON st.customer_id = c.id
             WHERE ${conditions.join(' AND ')}
             ORDER BY st.created_at DESC`,
            params
        );

        // ✅ প্রতিটি ইনভয়েসে কমিশন (আনুমানিক — দিনের রেটে)। ব্যর্থ হলে শুধু বাদ যায়।
        let commissionMap = {};
        try {
            commissionMap = await getSaleCommissionMap(
                req.user.id, result.rows.map(r => r.date), req.tenantId
            );
        } catch (e) {
            logger.warn('[MySales] commission map skipped:', e.message);
        }
        result.rows = result.rows.map(r => {
            const c = commissionMap[r.id];
            return {
                ...r,
                commission:      c ? c.commission : null,
                commission_rate: c ? c.rate       : null,
                commission_mode: c ? c.rate_mode  : null,
            };
        });

        // ─── Visit stats per date (fallback mode এর জন্য) ───────────────
        let visitsByDate = {};
        if (from && to) {
            // Date range: প্রতিটি দিনের visit count আলাদা করে আনি
            const visitResult = await query(
                `SELECT
                    visit_date::text                                AS date,
                    COUNT(*)                                        AS total_visits,
                    COUNT(CASE WHEN will_sell = true THEN 1 END)   AS sold_visits
                 FROM visits
                 WHERE worker_id = $1
                   AND visit_date BETWEEN $2 AND $3
             AND tenant_id = $4
             GROUP BY visit_date`,
                [req.user.id, from, to, req.tenantId]
            );
            visitResult.rows.forEach(row => {
                visitsByDate[row.date] = {
                    total_visits: parseInt(row.total_visits || 0),
                    sold_visits:  parseInt(row.sold_visits || 0),
                };
            });

            // মোট active customer count (সব দিনের জন্য একই)
            const totalCustomersResult = await query(
                `SELECT COUNT(*) AS total
                 FROM customer_assignments
                 WHERE worker_id = $1 AND is_active = true AND customer_id IS NOT NULL
             AND tenant_id = $2`,
                [req.user.id, req.tenantId]
            );
            const totalCustomers = parseInt(totalCustomersResult.rows[0]?.total || 0);

            return res.status(200).json({
                success: true,
                data: result.rows,
                visit_summary: { visitsByDate, total_customers: totalCustomers }
            });
        } else {
            // Single date: visit stats সরাসরি include করি
            const visitResult = await query(
                `SELECT
                    COUNT(*)                                        AS total_visits,
                    COUNT(CASE WHEN will_sell = true THEN 1 END)   AS sold_visits
                 FROM visits
                 WHERE worker_id = $1 AND visit_date = $2
             AND tenant_id = $3`,
                [req.user.id, today, req.tenantId]
            );
            const totalCustomersResult = await query(
                `SELECT COUNT(*) AS total
                 FROM customer_assignments
                 WHERE worker_id = $1 AND is_active = true AND customer_id IS NOT NULL
             AND tenant_id = $2`,
                [req.user.id, req.tenantId]
            );
            return res.status(200).json({
                success: true,
                data: result.rows,
                visit_summary: {
                    visitsByDate: {
                        [today]: {
                            total_visits: parseInt(visitResult.rows[0]?.total_visits || 0),
                            sold_visits:  parseInt(visitResult.rows[0]?.sold_visits || 0),
                        }
                    },
                    total_customers: parseInt(totalCustomersResult.rows[0]?.total || 0)
                }
            });
        }

    } catch (error) {
        logger.error('❌ My Sales Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// TODAY SUMMARY (SR ড্যাশবোর্ড)
// GET /api/sales/today-summary
// ============================================================

const getTodaySummary = async (req, res) => {
    try {
        // ✅ FIX Bug-1: BD local date — sales_transactions.date এর সাথে মিলবে
        const today    = getBDToday();
        const workerId = req.user.id;

        // বিক্রয় সারসংক্ষেপ
        const salesSummary = await query(
            `SELECT
                COUNT(*)                                    AS total_sales,
                COALESCE(SUM(total_amount), 0)              AS total_amount,
                COALESCE(SUM(cash_received), 0)             AS cash_received,
                COALESCE(SUM(credit_used), 0)               AS credit_given,
                COALESCE(SUM(replacement_value), 0)         AS replacement_value,
                COALESCE(SUM(credit_balance_used), 0)       AS credit_collected
             FROM sales_transactions
             WHERE worker_id = $1 AND date = $2
             AND tenant_id = $3`,
            [workerId, today, req.tenantId]
        );

        // ভিজিট সারসংক্ষেপ
        const visitSummary = await query(
            `SELECT
                COUNT(*)                                     AS total_visits,
                COUNT(CASE WHEN will_sell = true THEN 1 END) AS sold_visits,
                COUNT(CASE WHEN will_sell = false THEN 1 END) AS no_sell_visits
             FROM visits
             WHERE worker_id = $1 AND visit_date = $2
             AND tenant_id = $3`,
            [workerId, today, req.tenantId]
        );

        // মোট কাস্টমার
        const totalCustomers = await query(
            `SELECT COUNT(*) AS total
             FROM customer_assignments
             WHERE worker_id = $1 AND is_active = true AND customer_id IS NOT NULL
             AND tenant_id = $2`,
            [workerId, req.tenantId]
        );

        // আজকের অর্ডার
        const todayOrder = await query(
            `SELECT status, total_amount FROM orders
             WHERE worker_id = $1 AND DATE(requested_at) = $2
             AND tenant_id = $3
             ORDER BY requested_at DESC LIMIT 1`,
            [workerId, today, req.tenantId]
        );

        // বকেয়া
        const dues = await query(
            'SELECT outstanding_dues, cash_dues FROM users WHERE id = $1',
            [workerId]
        );

        // ✅ আজকের চেক-ইন স্ট্যাটাস যাচাই
        const attendanceToday = await query(
            `SELECT check_in_time, check_out_time FROM attendance
             WHERE user_id = $1 AND date = $2
             AND tenant_id = $3
             LIMIT 1`,
            [workerId, today, req.tenantId]
        );
        const checkedIn = attendanceToday.rows.length > 0 && !!attendanceToday.rows[0].check_in_time;

        return res.status(200).json({
            success: true,
            data: {
                date:             today,
                sales:            salesSummary.rows[0],
                visits: {
                    ...visitSummary.rows[0],
                    total_customers: parseInt(totalCustomers.rows[0].total),
                    visit_percentage: totalCustomers.rows[0].total > 0
                        ? Math.round((visitSummary.rows[0].total_visits / totalCustomers.rows[0].total) * 100)
                        : 0
                },
                today_order:      todayOrder.rows[0] || null,
                outstanding_dues: dues.rows[0]?.outstanding_dues || 0,
                cash_dues:        dues.rows[0]?.cash_dues        || 0,
                checked_in:       checkedIn   // ✅ নতুন: চেক-ইন হয়েছে কিনা
            }
        });

    } catch (error) {
        logger.error('❌ Today Summary Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET /api/sales/dashboard-summary
// SR হোম ড্যাশবোর্ডের জন্য — একটা কলেই সব ডেটা।
// আগে ৭-৮টা আলাদা endpoint লাগতো (today-summary, orders/today,
// invoice-target/my-progress, commission/live, leaderboard/my-rank,
// promotions/active, notices) — field app-এ network দুর্বল থাকে,
// তাই একটাই round-trip-এ সব একসাথে আনা হলো।
// ============================================================

const getDashboardSummary = async (req, res) => {
    try {
        const workerId = req.user.id;
        const tenantId = req.tenantId;
        const today    = getBDToday();
        const now      = new Date();
        const month    = now.getMonth() + 1;
        const year     = now.getFullYear();

        // আগে লাগবে — team_id, target, dues (নিচের কিছু query এর উপর নির্ভর করে)
        const userRes = await query(
            `SELECT team_id, COALESCE(monthly_invoice_target, 0) AS invoice_target,
                    outstanding_dues, cash_dues
             FROM users WHERE id = $1 AND tenant_id = $2`,
            [workerId, tenantId]
        );
        const teamId        = userRes.rows[0]?.team_id || null;
        const invoiceTarget = parseInt(userRes.rows[0]?.invoice_target || 0);

        const [
            salesRes, visitRes, custRes, ordersRes, orderCountRes, attRes,
            progressRes, commRes, commissionableSales, slabRes,
            teamRankRes, stockRes, promoRes, noticeRes
        ] = await Promise.all([
            query(
                `SELECT COUNT(*) AS total_sales, COALESCE(SUM(total_amount),0) AS total_amount,
                        COALESCE(SUM(cash_received),0) AS cash_received, COALESCE(SUM(credit_used),0) AS credit_given,
                        COALESCE(SUM(replacement_value),0) AS replacement_value, (SELECT COALESCE(SUM(c.amount),0) FROM collections c WHERE c.sr_id=$1 AND c.tenant_id=$3 AND c.status<>'rejected' AND (c.created_at AT TIME ZONE 'Asia/Dhaka')::date=$2::date) AS credit_collected
                 FROM sales_transactions WHERE worker_id=$1 AND date=$2 AND tenant_id=$3`,
                [workerId, today, tenantId]
            ),
            query(
                `SELECT COUNT(*) AS total_visits, COUNT(CASE WHEN will_sell=true THEN 1 END) AS sold_visits,
                        COUNT(CASE WHEN will_sell=false THEN 1 END) AS no_sell_visits
                 FROM visits WHERE worker_id=$1 AND visit_date=$2 AND tenant_id=$3`,
                [workerId, today, tenantId]
            ),
            query(
                `SELECT COUNT(*) AS total FROM customer_assignments
                 WHERE worker_id=$1 AND is_active=true AND customer_id IS NOT NULL AND tenant_id=$2`,
                [workerId, tenantId]
            ),
            query(
                `SELECT * FROM orders WHERE worker_id=$1 AND DATE(requested_at)=$2 AND tenant_id=$3
                 ORDER BY requested_at DESC`,
                [workerId, today, tenantId]
            ),
            query(
                `SELECT COUNT(*) AS count FROM orders
                 WHERE worker_id=$1 AND DATE(requested_at)=$2 AND status NOT IN ('rejected','cancelled') AND tenant_id=$3`,
                [workerId, today, tenantId]
            ),
            query(
                `SELECT check_in_time FROM attendance WHERE user_id=$1 AND date=$2 AND tenant_id=$3 LIMIT 1`,
                [workerId, today, tenantId]
            ),
            query(
                `SELECT COUNT(DISTINCT customer_id)::INTEGER AS achieved
                 FROM sales_transactions
                 WHERE worker_id=$1 AND EXTRACT(MONTH FROM created_at)=$2 AND EXTRACT(YEAR FROM created_at)=$3
                 AND tenant_id=$4`,
                [workerId, month, year, tenantId]
            ),
            query(
                `SELECT sales_amount AS total_sales, commission_rate AS rate, commission_amount AS amount, paid
                 FROM commission WHERE user_id=$1 AND date=$2 AND type='daily'`,
                [workerId, today]
            ),
            // ✅ FIX: raw SUM(total_amount) না নিয়ে commissionable sales (বাকি বাদে,
            // আজ verified হওয়া collection যোগে) — commission টেবিলে যা storeহয়
            // তার সাথে slab progress যেন মিলে থাকে
            getDailyCommissionableSales(workerId, today),
            query(
                `SELECT slab_min, slab_max, rate FROM commission_settings
                 WHERE is_active=true AND tenant_id=$1 ORDER BY slab_min ASC`,
                [tenantId]
            ),
            teamId
                ? query(
                    `SELECT u.id, COALESCE(SUM(st.net_amount),0)::NUMERIC AS total_sales
                     FROM users u
                     LEFT JOIN sales_transactions st
                        ON st.worker_id=u.id
                        AND EXTRACT(MONTH FROM st.created_at)=$2 AND EXTRACT(YEAR FROM st.created_at)=$3
                     WHERE u.team_id=$1 AND u.role='worker' AND u.tenant_id=$4
                     GROUP BY u.id ORDER BY total_sales DESC`,
                    [teamId, month, year, tenantId]
                  )
                : Promise.resolve({ rows: [] }),
            // ⚠️ sr_stock_ledger.product_id (integer) আর products.id (uuid) টাইপ মেলে না
            // (join করলে DB error দেয়), তাই reorder_point দিয়ে না করে simple threshold (≤৫) দিয়ে করা হলো।
            query(
                `SELECT product_id, product_name, SUM(qty*direction) AS in_hand_qty
                 FROM sr_stock_ledger WHERE worker_id=$1
                 GROUP BY product_id, product_name
                 HAVING SUM(qty*direction) > 0 AND SUM(qty*direction) <= 5
                 ORDER BY in_hand_qty ASC LIMIT 5`,
                [workerId]
            ),
            query(
                `SELECT name FROM promotions
                 WHERE is_active=true AND start_date<=$1 AND end_date>=$1 AND tenant_id=$2
                 ORDER BY created_at DESC LIMIT 1`,
                [today, tenantId]
            ),
            query(
                `SELECT title, message FROM notices
                 WHERE (target_role='all' OR target_role='worker') AND is_active=true AND tenant_id=$1
                 AND (expires_at IS NULL OR expires_at > NOW())
                 ORDER BY created_at DESC LIMIT 1`,
                [tenantId]
            )
        ]);

        const totalCustomers = parseInt(custRes.rows[0]?.total || 0);
        const visits          = visitRes.rows[0];

        const achieved    = parseInt(progressRes.rows[0]?.achieved || 0);
        const remaining   = Math.max(0, invoiceTarget - achieved);
        const pct         = invoiceTarget > 0 ? Math.min(100, Math.round(achieved / invoiceTarget * 100)) : 0;
        const daysInMonth = new Date(year, month, 0).getDate();
        const daysLeft    = daysInMonth - now.getDate();

        const usedCount      = parseInt(orderCountRes.rows[0]?.count || 0);
        const remainingSlots = Math.max(0, 3 - usedCount);

        const commission  = commRes.rows[0] || null;
        const todaySales   = commissionableSales || 0;
        const currentRate  = parseFloat(commission?.rate || 0);
        const earnedAmount = parseFloat(commission?.amount || 0);
        // এই SR-এর নিজস্ব রেট সেট থাকলে স্ল্যাব প্রযোজ্য নয়
        const customRate   = await getWorkerRateOverride(workerId, tenantId);
        const currentSlab  = customRate !== null ? null : slabRes.rows.find(s => todaySales >= parseFloat(s.slab_min) && (s.slab_max === null || todaySales <= parseFloat(s.slab_max)));
        const nextSlab     = customRate !== null ? null : slabRes.rows.find(s => parseFloat(s.slab_min) > todaySales);

        const rankIdx = teamId ? teamRankRes.rows.findIndex(r => r.id === workerId) : -1;

        return res.status(200).json({
            success: true,
            data: {
                date:       today,
                checked_in: attRes.rows.length > 0 && !!attRes.rows[0].check_in_time,
                sales:      salesRes.rows[0],
                visits: {
                    ...visits,
                    total_customers:  totalCustomers,
                    visit_percentage: totalCustomers > 0 ? Math.round((visits.total_visits / totalCustomers) * 100) : 0
                },
                dues: {
                    outstanding_dues: userRes.rows[0]?.outstanding_dues || 0,
                    cash_dues:        userRes.rows[0]?.cash_dues        || 0
                },
                orders: {
                    all_orders:      ordersRes.rows,
                    used_count:      usedCount,
                    remaining_slots: remainingSlots,
                    can_order_again: remainingSlots > 0
                },
                target: { target: invoiceTarget, achieved, remaining, pct, days_left: daysLeft },
                commission: {
                    total_sales:  todaySales,
                    rate:         currentRate,
                    amount:       earnedAmount,
                    custom_rate:  customRate,
                    current_slab: currentSlab ? { min: currentSlab.slab_min, max: currentSlab.slab_max, rate: currentSlab.rate } : null,
                    next_slab:    nextSlab ? {
                        min:              nextSlab.slab_min,
                        rate:             nextSlab.rate,
                        needed_sales:     parseFloat(nextSlab.slab_min) - todaySales,
                        bonus_if_reached: Math.round((parseFloat(nextSlab.slab_min) * parseFloat(nextSlab.rate) / 100) - earnedAmount)
                    } : null
                },
                rank: {
                    has_team:      !!teamId,
                    my_rank:       rankIdx >= 0 ? rankIdx + 1 : null,
                    total_members: teamId ? teamRankRes.rows.length : 0
                },
                stock_alerts:     stockRes.rows,
                active_promotion: promoRes.rows[0] || null,
                notice:           noticeRes.rows[0] || null
            }
        });

    } catch (error) {
        logger.error('❌ Dashboard Summary Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// TEAM SALES
// GET /api/sales/team
// ============================================================

const getTeamSales = async (req, res) => {
    try {
        const { from, to, worker_id } = req.query;
        // ✅ FIX Bug-1: BD local date default
        const today                   = getBDToday();
        const fromDate                = from || today;
        const toDate                  = to   || today;

        // 🚨 CRITICAL FIX (31 July 2026): tenant_id filter ছিল না — অন্য
        // tenant-এর sales transaction (কাস্টমার, টাকার অংক সহ) দেখা যেত।
        let conditions = ['st.date BETWEEN $1 AND $2', 'u.tenant_id = $3'];
        let params     = [fromDate, toDate, req.tenantId];
        let paramCount = 3;

        if (req.teamFilter) {
            paramCount++;
            conditions.push(`u.manager_id = $${paramCount}`);
            params.push(req.teamFilter);
        }

        if (worker_id) {
            paramCount++;
            conditions.push(`st.worker_id = $${paramCount}`);
            params.push(worker_id);
        }

        const result = await query(
            `SELECT st.date,
                    u.name_bn AS worker_name, u.employee_code,
                    c.shop_name,
                    st.total_amount, st.net_amount,
                    st.payment_method, st.invoice_number,
                    st.otp_verified, st.created_at
             FROM sales_transactions st
             JOIN users     u ON st.worker_id   = u.id
             JOIN customers c ON st.customer_id = c.id
             WHERE ${conditions.join(' AND ')}
             ORDER BY st.created_at DESC`,
            params
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ Team Sales Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// SALE DETAIL
// GET /api/sales/:id
// ============================================================

const getSaleDetail = async (req, res) => {
    try {
        const result = await query(
            `SELECT st.*,
                    c.shop_name, c.owner_name, c.whatsapp, c.sms_phone,
                    u.name_bn AS worker_name, u.employee_code
             FROM sales_transactions st
             JOIN customers c ON st.customer_id = c.id
             JOIN users     u ON st.worker_id   = u.id
             WHERE st.id = $1
             AND st.tenant_id = $2`,
            [req.params.id, req.tenantId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'বিক্রয় পাওয়া যায়নি।' });
        }

        // SR: নিজের sale অথবা নিজের ম্যানেজারের টিমের কাস্টমারের sale-ই দেখতে পারবে
        if (req.user.role === 'worker' && result.rows[0].worker_id !== req.user.id) {
            if (await denyWorkerOutsideTeam(req, res, result.rows[0].customer_id)) return;
        }

        return res.status(200).json({ success: true, data: result.rows[0] });

    } catch (error) {
        logger.error('❌ Sale Detail Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// SKIP OTP — মেমো ছবি আপলোড বাধ্যতামূলক
// POST /api/sales/skip-otp
// ============================================================

const skipOTPWithPhoto = async (req, res) => {
    try {
        const { sale_id } = req.body;

        if (!sale_id) {
            return res.status(400).json({ success: false, message: 'sale_id দিন।' });
        }

        // ছবি আপলোড না করলে reject
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: 'মেমোর ছবি আপলোড করা বাধ্যতামূলক।'
            });
        }

        // বিক্রয় খোঁজো
        const sale = await query(
            'SELECT id, otp_verified, worker_id FROM sales_transactions WHERE id = $1',
            [sale_id]
        );

        if (sale.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'বিক্রয় পাওয়া যায়নি।' });
        }

        // অন্য SR-এর sale হলে block
        if (sale.rows[0].worker_id !== req.user.id) {
            return res.status(403).json({ success: false, message: 'অনুমতি নেই।' });
        }

        if (sale.rows[0].otp_verified) {
            return res.status(400).json({ success: false, message: 'এই বিক্রয় আগেই verify হয়েছে।' });
        }

        // Cloudinary-তে মেমো ছবি আপলোড
        const memoPhotoUrl = await uploadToCloudinary(
            req.file.buffer,
            'memo_photos',
            `memo_${sale_id}_${Date.now()}`
        );

        // DB update — otp_skipped = true, memo_photo সংরক্ষণ
        await query(
            `UPDATE sales_transactions
             SET otp_skipped    = true,
                 otp_skip_photo = $1,
                 updated_at     = NOW()
             WHERE id = $2
             AND tenant_id = $3`,
            [memoPhotoUrl, sale_id, req.tenantId]
        );

        logger.info(`⚠️ OTP Skip — Sale ${sale_id} by Worker ${req.user.id}, Photo: ${memoPhotoUrl}`);

        return res.status(200).json({
            success: true,
            message: 'মেমো ছবিসহ বিক্রয় সম্পন্ন।',
            data: { memo_photo_url: memoPhotoUrl }
        });

    } catch (error) {
        logger.error('❌ Skip OTP Error:', error.message);
        return res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
    }
};

// ============================================================
// MY MONTHLY SALES SUMMARY
// GET /api/sales/my-monthly?month=6&year=2025
// SR-এর মাসিক দৈনিক বিক্রয় সারসংক্ষেপ
// ============================================================

const getMyMonthlySales = async (req, res) => {
    try {
        const { month, year } = req.query;
        const workerId = req.user.id;

        const targetMonth = parseInt(month) || new Date().getMonth() + 1;
        const targetYear  = parseInt(year)  || new Date().getFullYear();

        const from    = `${targetYear}-${String(targetMonth).padStart(2, '0')}-01`;
        const lastDay = new Date(targetYear, targetMonth, 0).getDate();
        const to      = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${lastDay}`;

        // দৈনিক বিক্রয় + ভিজিট (LEFT JOIN)
        const dailyResult = await query(
            `SELECT
                st.date,
                COUNT(DISTINCT st.id)                 AS sale_count,
                COALESCE(SUM(st.total_amount), 0)     AS total_amount,
                COALESCE(SUM(st.cash_received), 0)    AS cash_received,
                COALESCE(SUM(st.credit_used), 0)      AS credit_given,
                COALESCE(SUM(st.replacement_value),0) AS replacement_value,
                COALESCE(v.total_visits, 0)            AS total_visits,
                COALESCE(v.sold_visits, 0)             AS sold_visits
             FROM sales_transactions st
             LEFT JOIN (
                 SELECT
                     visit_date AS date,
                     COUNT(*) AS total_visits,
                     COUNT(CASE WHEN will_sell = true THEN 1 END) AS sold_visits
                 FROM visits
                 WHERE worker_id = $1 AND visit_date BETWEEN $2 AND $3
                 GROUP BY visit_date
             ) v ON v.date = st.date
             WHERE st.worker_id = $1
               AND st.date BETWEEN $2 AND $3
             AND st.tenant_id = $4
             GROUP BY st.date, v.total_visits, v.sold_visits
             ORDER BY st.date DESC`,
            [workerId, from, to, req.tenantId]
        );

        // visit আছে কিন্তু sale নেই — এমন দিনও include করি
        const visitOnlyResult = await query(
            `SELECT
                visit_date::text AS date,
                COUNT(*) AS total_visits,
                COUNT(CASE WHEN will_sell = true THEN 1 END) AS sold_visits
             FROM visits
             WHERE worker_id = $1
               AND visit_date BETWEEN $2 AND $3
               AND visit_date NOT IN (
                   SELECT DISTINCT date FROM sales_transactions
                   WHERE worker_id = $1 AND date BETWEEN $2 AND $3
               )
             AND tenant_id = $4
             GROUP BY visit_date
             ORDER BY visit_date DESC`,
            [workerId, from, to, req.tenantId]
        );

        // মোট active customer count
        const custResult = await query(
            `SELECT COUNT(*) AS total
             FROM customer_assignments
             WHERE worker_id = $1 AND is_active = true AND customer_id IS NOT NULL
             AND tenant_id = $2`,
            [workerId, req.tenantId]
        );
        const totalCustomers = parseInt(custResult.rows[0]?.total || 0);

        // sale+visit + শুধু-visit দিন মার্জ করা
        const visitOnlyRows = visitOnlyResult.rows.map(r => ({
            date: r.date, sale_count: 0, total_amount: 0,
            cash_received: 0, credit_given: 0, replacement_value: 0,
            total_visits: parseInt(r.total_visits || 0),
            sold_visits:  parseInt(r.sold_visits  || 0),
            total_customers: totalCustomers,
        }));
        const mergedDaily = [
            ...dailyResult.rows.map(r => ({
                ...r,
                total_visits:    parseInt(r.total_visits || 0),
                sold_visits:     parseInt(r.sold_visits  || 0),
                total_customers: totalCustomers,
            })),
            ...visitOnlyRows,
        ].sort((a, b) => String(b.date).localeCompare(String(a.date)));

        // মাসিক মোট
        const totalResult = await query(
            `SELECT
                COUNT(*)                             AS sale_count,
                COALESCE(SUM(total_amount), 0)       AS total_amount,
                COALESCE(SUM(cash_received), 0)      AS cash_received,
                COALESCE(SUM(credit_used), 0)        AS credit_given,
                COALESCE(SUM(replacement_value), 0)  AS replacement_value
             FROM sales_transactions
             WHERE worker_id = $1
               AND date BETWEEN $2 AND $3
             AND tenant_id = $4`,
            [workerId, from, to, req.tenantId]
        );

        // টার্গেট (যদি থাকে)
        const targetResult = await query(
            `SELECT monthly_target, target_visit_rate
             FROM users WHERE id = $1
             AND tenant_id = $2`,
            [workerId, req.tenantId]
        );

        return res.status(200).json({
            success: true,
            data: {
                month: targetMonth,
                year:  targetYear,
                from,
                to,
                daily:             mergedDaily,
                ...totalResult.rows[0],
                monthly_target:    targetResult.rows[0]?.monthly_target    || 0,
                target_visit_rate: targetResult.rows[0]?.target_visit_rate || 80,
            }
        });

    } catch (error) {
        logger.error('❌ Monthly Sales Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// MY VISIT STATS (মাসিক)
// GET /api/sales/my-visit-stats?month=6&year=2025
// ============================================================

const getMyVisitStats = async (req, res) => {
    try {
        const { month, year } = req.query;
        const workerId = req.user.id;

        const targetMonth = parseInt(month) || new Date().getMonth() + 1;
        const targetYear  = parseInt(year)  || new Date().getFullYear();

        const from    = `${targetYear}-${String(targetMonth).padStart(2, '0')}-01`;
        const lastDay = new Date(targetYear, targetMonth, 0).getDate();
        const to      = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${lastDay}`;

        // মাসিক ভিজিট সারসংক্ষেপ
        const visitResult = await query(
            `SELECT
                COUNT(*)                                       AS total_visits,
                COUNT(CASE WHEN will_sell = true  THEN 1 END) AS sold_visits,
                COUNT(CASE WHEN will_sell = false THEN 1 END) AS no_sell_visits
             FROM visits
             WHERE worker_id = $1
               AND visit_date BETWEEN $2 AND $3
             AND tenant_id = $4`,
            [workerId, from, to, req.tenantId]
        );

        // দৈনিক ভিজিট
        const dailyVisit = await query(
            `SELECT
                visit_date AS date,
                COUNT(*)                                       AS total_visits,
                COUNT(CASE WHEN will_sell = true  THEN 1 END) AS sold_visits,
                COUNT(CASE WHEN will_sell = false THEN 1 END) AS no_sell_visits
             FROM visits
             WHERE worker_id = $1
               AND visit_date BETWEEN $2 AND $3
             AND tenant_id = $4
             GROUP BY visit_date
             ORDER BY visit_date DESC`,
            [workerId, from, to, req.tenantId]
        );

        // মোট কাস্টমার
        const custResult = await query(
            `SELECT COUNT(*) AS total
             FROM customer_assignments
             WHERE worker_id = $1 AND is_active = true AND customer_id IS NOT NULL
             AND tenant_id = $2`,
            [workerId, req.tenantId]
        );

        const totalCustomers = parseInt(custResult.rows[0]?.total || 0);
        const totalVisits    = parseInt(visitResult.rows[0]?.total_visits || 0);

        return res.status(200).json({
            success: true,
            data: {
                ...visitResult.rows[0],
                total_customers: totalCustomers,
                visit_rate: totalCustomers > 0
                    ? Math.round((totalVisits / totalCustomers) * 100) : 0,
                daily: dailyVisit.rows
            }
        });

    } catch (error) {
        logger.error('❌ Visit Stats Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET VISIT STATUS FOR TODAY
// GET /api/sales/visit-status/:customerId
// আজকে এই কাস্টমারে ভিজিট হয়েছে কিনা চেক করে
// ============================================================

const getVisitStatus = async (req, res) => {
    try {
        const { customerId } = req.params;
        const workerId = req.user.id;
        // ✅ FIX Bug-1: BD local date
        const today = getBDToday();

        const result = await query(
            `SELECT id, will_sell, no_sell_reason, created_at
             FROM visits
             WHERE worker_id = $1
               AND customer_id = $2
               AND visit_date = $3
             AND tenant_id = $4
             ORDER BY created_at DESC
             LIMIT 1`,
            [workerId, customerId, today, req.tenantId]
        );

        const visited = result.rows.length > 0;

        return res.status(200).json({
            success: true,
            data: {
                visited,
                visit: visited ? result.rows[0] : null
            }
        });

    } catch (error) {
        logger.error('❌ Visit Status Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

const getTeamVisits = async (req, res) => {
    try {
        const { worker_id, date, from, to } = req.query;
        // ✅ FIX Bug-1: BD local date default
        const today    = getBDToday();
        const fromDate = from || date || today;
        const toDate   = to   || date || today;

        let conditions = ['v.visit_date BETWEEN $1 AND $2'];
        let params     = [fromDate, toDate];
        let paramCount = 2;

        // worker_id দিলে সরাসরি সেই worker-এর data আনো — manager filter দরকার নেই
        if (worker_id) {
            paramCount++;
            conditions.push(`v.worker_id = $${paramCount}`);
            params.push(worker_id);
        } else if (req.teamFilter) {
            // worker_id না দিলে পুরো টিমের data ফিল্টার করো
            paramCount++;
            conditions.push(`u.manager_id = $${paramCount}`);
            params.push(req.teamFilter);
        }

        const result = await query(
            `SELECT
                v.id,
                v.visit_date,
                v.created_at,
                v.will_sell,
                v.no_sell_reason,
                v.closed_shop_photo,
                v.location_matched,
                v.location_distance,
                ST_X(v.worker_location::geometry) AS worker_lng,
                ST_Y(v.worker_location::geometry) AS worker_lat,
                u.name_bn        AS worker_name,
                u.employee_code,
                c.shop_name,
                c.owner_name,
                c.whatsapp,
                c.sms_phone,
                c.email,
                r.name           AS route_name
             FROM visits v
             JOIN users     u ON v.worker_id   = u.id
             JOIN customers c ON v.customer_id = c.id
             LEFT JOIN routes r ON c.route_id  = r.id
             WHERE ${conditions.join(' AND ')}
             ORDER BY v.created_at DESC`,
            params
        );

        return res.status(200).json({ success: true, data: result.rows });

    } catch (error) {
        logger.error('❌ Team Visits Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// UPLOAD RECEIPT PHOTO
// POST /api/sales/upload-receipt
// বিক্রয়ের রসিদ/মেমো ছবি Cloudinary তে আপলোড করে URL ফেরত দেয়।
// Sale তৈরির আগে আলাদাভাবে call করা হয়, URL পরে /sales payload-এ যায়।
// ============================================================

const uploadReceipt = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: 'রসিদের ছবি দিন। (receipt_photo field)'
            });
        }

        const workerId  = req.us
        const timestamp = Date.now();

        const url = await uploadToCloudinary(
            req.file.buffer,
            'receipt_photos',
            `receipt_${workerId}_${timestamp}`,
            req.file.mimetype
        );

        if (!url) {
            return res.status(500).json({
                success: false,
                message: 'ছবি আপলোড করা সম্ভব হয়নি। পরে চেষ্টা করুন।'
            });
        }

        return res.status(200).json({
            success: true,
            message: 'রসিদের ছবি আপলোড সফল।',
            data: { url }
        });

    } catch (error) {
        logger.error('❌ Upload Receipt Error:', error.message);
        return res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
    }
};

module.exports = {
    createVisit,
    createSale,
    sendInvoice,
    verifyOTP,
    getVerifyInfo,
    confirmVerifyLink,
    getSaleVerifyStatus,
    skipOTPWithPhoto,
    getMySales,
    getTeamSales,
    getTeamVisits,
    getTodaySummary,
    getDashboardSummary,
    getSaleDetail,
    getMyMonthlySales,
    getMyVisitStats,
    getVisitStatus,
    uploadReceipt
};
