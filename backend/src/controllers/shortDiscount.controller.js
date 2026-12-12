const logger = require('../config/logger');
const { query, withTransaction } = require('../config/db');
const { addDuesLedgerEntry } = require('../services/dues.service');
const { updateCommissionRealtime } = require('../services/commission.service');

// ============================================================
// SHORT DISCOUNT — কাস্টমার বিলের চেয়ে কম নগদ দিলে "ছাড়" অনুমোদন
// Base: /api/short-discounts
//
// SR বিক্রির সময় "ছাড়" বেছে নিলে sales_transactions-এ short_discount_status='pending'
// বসে (createSale দেখুন)। এখানে ম্যানেজার/অ্যাডমিন সেটা অনুমোদন বা বাতিল করে।
//
//   অনুমোদন → net_amount থেকে ছাড় বাদ, discount_amount-এ যোগ (রিপোর্ট/ইনভয়েস ঠিক হয়)।
//   বাতিল   → অঙ্কটা SR-এর নগদ ঘাটতি (cash_mismatch) হিসেবে তার বকেয়ায় যোগ হয়।
// cash_received শুরু থেকেই আসল নগদ, তাই সেটলমেন্টে নগদ মেলে — দুই ক্ষেত্রেই।
// ============================================================

const REVIEWER_ROLES = ['admin', 'manager', 'supervisor'];

// ম্যানেজার/সুপারভাইজার শুধু নিজের টিমের SR-এর; অ্যাডমিন tenant-এর সব
const scopeSql = (user, params, alias = 'u') => {
    if (user.role === 'admin') return '';
    params.push(user.id);
    return ` AND ${alias}.manager_id = $${params.length}`;
};

// GET /api/short-discounts?status=pending|approved|rejected|all
const listShortDiscounts = async (req, res) => {
    try {
        const status = ['pending', 'approved', 'rejected'].includes(req.query.status)
            ? req.query.status : (req.query.status === 'all' ? 'all' : 'pending');

        const params = [req.tenantId];
        let where = `st.tenant_id = $1 AND st.short_discount > 0`;
        if (status !== 'all') { params.push(status); where += ` AND st.short_discount_status = $${params.length}`; }
        where += scopeSql(req.user, params);

        const result = await query(
            `SELECT st.id, st.invoice_number, st.created_at, st.date,
                    st.net_amount, st.cash_received, st.short_discount,
                    st.short_discount_status AS status, st.short_discount_reason AS reason,
                    st.short_discount_reviewed_at AS reviewed_at, st.short_discount_review_note AS review_note,
                    c.shop_name, c.owner_name,
                    u.id AS worker_id, u.name_bn AS sr_name,
                    rv.name_bn AS reviewed_by_name
             FROM sales_transactions st
             JOIN users u      ON u.id = st.worker_id
             JOIN customers c  ON c.id = st.customer_id
             LEFT JOIN users rv ON rv.id = st.short_discount_reviewed_by
             WHERE ${where}
             ORDER BY st.created_at DESC
             LIMIT 200`,
            params
        );
        return res.status(200).json({ success: true, data: result.rows });
    } catch (error) {
        logger.error('❌ List Short Discounts Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// GET /api/short-discounts/mine — SR নিজের ছাড়ের অবস্থা দেখবে
const myShortDiscounts = async (req, res) => {
    try {
        const result = await query(
            `SELECT st.id, st.invoice_number, st.created_at, st.short_discount,
                    st.short_discount_status AS status, st.short_discount_reason AS reason,
                    st.short_discount_review_note AS review_note, c.shop_name
             FROM sales_transactions st
             JOIN customers c ON c.id = st.customer_id
             WHERE st.worker_id = $1 AND st.tenant_id = $2 AND st.short_discount > 0
             ORDER BY st.created_at DESC LIMIT 50`,
            [req.user.id, req.tenantId]
        );
        return res.status(200).json({ success: true, data: result.rows });
    } catch (error) {
        logger.error('❌ My Short Discounts Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

// GET /api/short-discounts/limit — SR-এর অ্যাপ জানবে সর্বোচ্চ কত ছাড় দেওয়া যায় (০ = বন্ধ)
const getLimit = async (req, res) => {
    try {
        const r = await query(
            "SELECT key, value FROM system_settings WHERE tenant_id = $1 AND key = ANY($2::text[])",
            [req.tenantId, ['short_discount_enabled', 'short_discount_round_step', 'max_short_discount', 'max_short_discount_pct']]
        );
        const c = Object.fromEntries(r.rows.map(x => [x.key, x.value]));
        const stepRaw = parseFloat(c.short_discount_round_step ?? '50');
        return res.status(200).json({
            success: true,
            data: {
                enabled: c.short_discount_enabled === 'true',
                step:    Number.isFinite(stepRaw) ? Math.max(0, stepRaw) : 50,
                max:     Math.max(0, parseFloat(c.max_short_discount || '0') || 0),   // ০ = ফ্ল্যাট সীমা নেই
                pct:     Math.min(100, Math.max(0, parseFloat(c.max_short_discount_pct || '0') || 0)), // ০ = % সীমা নেই
            }
        });
    } catch (error) {
        logger.error('❌ Short Discount Limit Error:', error.message);
        return res.status(500).json({ success: false, message: 'তথ্য আনতে সমস্যা হয়েছে।' });
    }
};

const review = (decision) => async (req, res) => {
    try {
        const { saleId } = req.params;
        const note = (req.body?.review_note || '').toString().trim() || null;

        if (decision === 'rejected' && !note) {
            return res.status(400).json({ success: false, message: 'বাতিলের কারণ লিখুন।' });
        }

        const out = await withTransaction(async (client) => {
            const params = [saleId, req.tenantId];
            const scope  = scopeSql(req.user, params);

            // sale row lock — একই ছাড় দুইবার review হওয়া ঠেকায়
            const found = await client.query(
                `SELECT st.id, st.worker_id, st.invoice_number, st.net_amount, st.discount_amount,
                        st.short_discount, st.short_discount_status, st.date::text AS sale_date
                 FROM sales_transactions st
                 JOIN users u ON u.id = st.worker_id
                 WHERE st.id = $1 AND st.tenant_id = $2 AND st.short_discount > 0 ${scope}
                 FOR UPDATE OF st`,
                params
            );
            if (found.rows.length === 0) {
                throw Object.assign(new Error('NOT_FOUND'), { statusCode: 404, clientMessage: 'ছাড়ের অনুরোধ পাওয়া যায়নি।' });
            }
            const sale = found.rows[0];
            if (sale.short_discount_status !== 'pending') {
                throw Object.assign(new Error('ALREADY_REVIEWED'), { statusCode: 409, clientMessage: 'এই অনুরোধ আগেই review হয়েছে।' });
            }
            const amount = parseFloat(sale.short_discount) || 0;

            if (decision === 'approved') {
                await client.query(
                    `UPDATE sales_transactions
                     SET net_amount      = GREATEST(0, net_amount - $1),
                         discount_amount = COALESCE(discount_amount, 0) + $1,
                         short_discount_status      = 'approved',
                         short_discount_reviewed_by = $2,
                         short_discount_reviewed_at = NOW(),
                         short_discount_review_note = $3,
                         updated_at = NOW()
                     WHERE id = $4 AND tenant_id = $5`,
                    [amount, req.user.id, note, sale.id, req.tenantId]
                );
            } else {
                await client.query(
                    `UPDATE sales_transactions
                     SET short_discount_status      = 'rejected',
                         short_discount_reviewed_by = $1,
                         short_discount_reviewed_at = NOW(),
                         short_discount_review_note = $2,
                         updated_at = NOW()
                     WHERE id = $3 AND tenant_id = $4`,
                    [req.user.id, note, sale.id, req.tenantId]
                );
                // ছাড় নামঞ্জুর → কাস্টমারের কম দেওয়া টাকা SR-এর নগদ ঘাটতি
                await addDuesLedgerEntry(client, {
                    workerId:  sale.worker_id,
                    dueType:   'cash_mismatch',
                    amount,
                    cashAmount: amount,
                    note:      `ছাড় নামঞ্জুর — Invoice ${sale.invoice_number}${note ? ': ' + note : ''}`,
                    createdBy: req.user.id,
                    tenantId:  req.tenantId,
                });
            }
            return { id: sale.id, worker_id: sale.worker_id, invoice_number: sale.invoice_number, amount, sale_date: sale.sale_date };
        });

        // ✅ কমিশন পুনর্হিসাব — শুধু বাতিলে। pending ও approved দুই অবস্থাতেই ছাড়ের অঙ্ক
        // কমিশনযোগ্য বিক্রি থেকে বাদ যায় (commission.service.js::_shortDeduct), তাই
        // অনুমোদনে কমিশন বদলায় না। বাতিলে বাদ-যাওয়া অঙ্ক ফিরে আসে, তাই বিক্রির নিজের
        // তারিখের কমিশন নতুন করে হিসাব করতে হয়। best-effort: ব্যর্থ হলে review আটকাবে
        // না (রাতের জব বা পরের বিক্রি/আদায়ে ঠিক হয়ে যাবে), তবে লগ থাকবে।
        if (decision === 'rejected') {
            try {
                await updateCommissionRealtime(out.worker_id, out.sale_date, req.tenantId);
            } catch (commErr) {
                logger.error('❌ ছাড় বাতিলের পর কমিশন পুনর্হিসাব ব্যর্থ:', commErr.message);
            }
        }

        // SR-কে জানাও (best-effort)
        try {
            const { firebaseNotify } = require('../services/firebase.notify');
            await firebaseNotify(`live/short_discount_result/${out.worker_id}`, {
                saleId: out.id, invoiceNumber: out.invoice_number, amount: out.amount,
                status: decision, note,
            });
        } catch (_) { /* notification ব্যর্থ হলে review আটকাবে না */ }

        return res.status(200).json({
            success: true,
            message: decision === 'approved'
                ? 'ছাড় অনুমোদিত হয়েছে।'
                : 'ছাড় বাতিল হয়েছে — অঙ্কটা SR-এর নগদ ঘাটতিতে যোগ হয়েছে।',
            data: out,
        });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.clientMessage });
        }
        logger.error(`❌ Short Discount ${decision} Error:`, error.message);
        return res.status(500).json({ success: false, message: 'Review-এ সমস্যা হয়েছে।' });
    }
};

module.exports = {
    REVIEWER_ROLES,
    listShortDiscounts,
    myShortDiscounts,
    getLimit,
    approveShortDiscount: review('approved'),
    rejectShortDiscount:  review('rejected'),
};
