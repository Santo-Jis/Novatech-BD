const PDFDocument = require('pdfkit');
const fs   = require('fs');
const path = require('path');

// Invoice PDF-এর বাংলা ফন্ট (Hind Siliguri — বাংলা + ইংরেজি দুটোই আছে)
const BN_FONT_REGULAR = path.join(__dirname, '../assets/fonts/HindSiliguri-Regular.ttf');
const BN_FONT_BOLD    = path.join(__dirname, '../assets/fonts/HindSiliguri-Bold.ttf');
const logger = require('../config/logger');
const { generateOTP } = require('../config/encryption');
const { sendOTP, sendInvoice: sendInvoiceSMS, getWhatsAppInvoiceLink } = require('./sms.service');
const { sendOTPEmail, sendOTPWithInvoiceEmail, sendInvoiceEmail } = require('./email.service');
const { getPublicAppUrl } = require('../config/publicAppUrl');
const whatsappGateway = require('./whatsappGateway.service');
const { loadInvoiceBranding, itemSubtitle } = require('./invoiceBranding.service');
const { getDueRows, fmt: fmtMoney } = require('./invoiceDue.util');

// ─── WhatsApp Verify Link via Baileys ──────────────────────
// ⚠️ FRONTEND_URL নয় — ওটা CORS-এর জন্য comma/wildcard ধারণ করতে পারে (server.js দেখুন)।
const FRONTEND_URL = getPublicAppUrl();

// ✅ FIX (Notification Platform Phase 2 — audit চলাকালীন পাওয়া গেছে):
// এই ফাইলে একটা তৃতীয়, আগে অচিহ্নিত জায়গায় Baileys-এর জন্য একই
// হার্ডকোডেড ডিফল্ট secret ('change-this-secret') আর raw axios call
// ছিল — Phase 0-এ portalWhatsapp.service.js/invoiceWhatsapp.service.js
// ফিক্স করা হয়েছিল, কিন্তু grep তখন এই ফাইলটা ধরতে পারেনি (miss)।
// এখন whatsappGateway.service.js-এর মধ্য দিয়ে পাঠানো হচ্ছে — একই
// adapter যেটা বাকি WhatsApp sending ব্যবহার করে, তাই এই bug-টা আর
// কোথাও লুকিয়ে থাকতে পারবে না (BAILEYS_URL/API_SECRET শুধু একটা
// জায়গায়, gateway ফাইলে)।
const formatPhoneForWA = (phone) => {
    if (!phone) return null;
    let d = String(phone).replace(/\D/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    // ✅ FIX: আগে '880' + '01XXXXXXXXX' = 88001XXXXXXXXX (বাড়তি 0, ভুল নম্বর) হতো
    if (d.startsWith('880')) return d;
    if (d.startsWith('0'))   return '880' + d.slice(1);
    if (d.length === 10)     return '880' + d;
    return d;
};

// OTP-এর বদলে Verify Link পাঠাও WhatsApp-এ
const sendVerifyLinkWhatsApp = async (phone, verifyToken, shopName, invoiceNumber, netAmount, expiryMinutes = 10, otp = null) => {
    const formattedPhone = formatPhoneForWA(phone);
    if (!formattedPhone) return { success: false, reason: 'invalid_phone' };

    const link = `${FRONTEND_URL}/verify/${verifyToken}`;

    const message =
        `🛒 *ZovoriX — অর্ডার যাচাই করুন*\n` +
        `━━━━━━━━━━━━━━━━\n` +
        `🏪 দোকান: *${shopName}*\n` +
        `🧾 Invoice: *${invoiceNumber}*\n` +
        `💰 মোট: *৳${parseFloat(netAmount || 0).toLocaleString()}*\n` +
        `\n` +
        `নিচের লিংকে ট্যাপ করে অর্ডারটি নিশ্চিত করুন:\n` +
        `${link}\n` +
        (otp ? `🔐 লিংক না খুললে OTP: *${otp}*\n` : '') +
        `\n` +
        (expiryMinutes ? `⏱️ মেয়াদ: ${expiryMinutes} মিনিট\n` : '') +
        `━━━━━━━━━━━━━━━━\n` +
        `_ZovoriX (Ltd.)_`;

    return whatsappGateway.sendText({ to: formattedPhone, body: message, type: 'otp_verify_link' });
};

// OTP বন্ধ (otp_required=false) থাকলেও কাস্টমারকে শুধু WhatsApp verify লিংক পাঠাও।
// OTP কোড/মেয়াদ নেই; Email/SMS-এ পাঠানো হয় না (ওখানে OTP টেক্সট বসানো)।
const sendVerifyLinkOnly = async (customer, sale) => {
    const phone = customer?.whatsapp || customer?.sms_phone;
    if (!phone || !sale?.verify_token) return { success: false, reason: 'no_phone_or_token' };
    return sendVerifyLinkWhatsApp(
        phone, sale.verify_token, customer.shop_name,
        sale.invoice_number, sale.net_amount, null, null
    );
};

// ============================================================
// Invoice Number জেনারেশন
// ============================================================

const generateInvoiceNumber = async (tenantId) => {
    if (!tenantId) throw new Error('generateInvoiceNumber: tenantId আবশ্যক');
    const { query } = require('../config/db');
    const result    = await query('SELECT generate_invoice_number($1::uuid) AS invoice_number', [tenantId]);
    return result.rows[0].invoice_number;
};

// ============================================================
// OTP পাঠানো — Email + SMS Fallback
// ============================================================
// লজিক:
//   1. কাস্টমারের email থাকলে → Email পাঠাও
//   2. Email না থাকলে বা fail হলে → SMS দিয়ে পাঠাও
//   3. দুটোই পাঠানো হলে সেটাও OK
// ============================================================

// ============================================================
// OTP + Invoice একসাথে পাঠানো — একটাই Email/SMS
// ============================================================
// লজিক:
//   1. কাস্টমারের email থাকলে → OTP+Invoice একটাই Email পাঠাও
//   2. Email না থাকলে বা fail হলে → SMS দিয়ে OTP পাঠাও
// ============================================================

const sendInvoiceOTP = async (customer, saleId, otp, expiryMinutes = 10, sale = null, worker = null, items = null, tenantId = null) => {
    const phone = customer.whatsapp || customer.sms_phone;
    const email = customer.email;

    const results = { email: null, sms: null, whatsapp: null };
    let anySent   = false;

    // ── ১. WhatsApp — Verify Link (সবার আগে) ──────────────────
    if (phone && sale?.verify_token) {
        results.whatsapp = await sendVerifyLinkWhatsApp(
            phone,
            sale.verify_token,
            customer.shop_name,
            sale.invoice_number,
            sale.net_amount,
            expiryMinutes,
            otp
        );
        if (results.whatsapp?.success) {
            anySent = true;
            logger.info(`📲 [VerifyLink] WhatsApp সফল → ${phone}`);
        }
    }

    // ── ২. Email — Verify Link + Invoice একসাথে ─────────────────
    if (email) {
        try {
            if (sale && worker && items) {
                results.email = await sendOTPWithInvoiceEmail(email, otp, expiryMinutes, sale, customer, worker, items, { tenant_id: tenantId });
            } else {
                results.email = await sendOTPEmail(email, otp, customer.shop_name, expiryMinutes, sale?.verify_token || null, { tenant_id: tenantId });
            }
            if (results.email?.success && !results.email?.dev && !results.email?.disabled) {
                anySent = true;
                logger.info(`📧 [OTP] Email সফল → ${email}`);
            }
        } catch (err) {
            logger.error(`❌ [OTP] Email ব্যর্থ → ${email}:`, err.message);
            results.email = { success: false, error: err.message };
        }
    }

    // ── ৩. SMS Fallback — WhatsApp ও Email দুটোই fail হলে ──────
    if (phone && !anySent) {
        try {
            results.sms = await sendOTP(phone, otp, customer.shop_name, { tenant_id: tenantId });
            if (results.sms?.success) {
                anySent = true;
                logger.info(`📱 [OTP] SMS সফল → ${phone}`);
            }
        } catch (err) {
            logger.error(`❌ [OTP] SMS ব্যর্থ → ${phone}:`, err.message);
            results.sms = { success: false, error: err.message };
        }
    }

    if (!anySent) {
        logger.warn(`⚠️ OTP পাঠানো যায়নি। Sale ID: ${saleId} | Email: ${email || 'নেই'} | Phone: ${phone || 'নেই'}`);
    }

    return { otp, results };
};

// ============================================================
// Invoice নোটিফিকেশন — শুধু SMS Fallback
// (Email আগেই OTP-এর সাথে পাঠানো হয়েছে)
// ============================================================

const sendInvoiceNotification = async (customer, sale, worker, items, tenantId = null) => {
    const phone = customer.whatsapp || customer.sms_phone;

    const results = { email: null, sms: null };
    let anySent   = false;

    // ── Email skip — OTP-এর সাথেই combined email চলে গেছে ──

    // ── SMS Fallback (email না থাকলে) ──
    if (phone && !customer.email) {
        try {
            results.sms = await sendInvoiceSMS(
                phone,
                sale.invoice_number,
                sale.net_amount,
                customer.shop_name,
                { tenant_id: tenantId }
            );
            if (results.sms?.success) {
                anySent = true;
                logger.info(`📱 Invoice SMS সফল → ${phone}`);
            }
        } catch (err) {
            logger.error(`❌ Invoice SMS ব্যর্থ → ${phone}:`, err.message);
            results.sms = { success: false, error: err.message };
        }
    }

    return { results, anySent };
};

// ============================================================
// Invoice PDF তৈরি
// ============================================================

const generateInvoicePDF = async (sale, customer, worker, items) => {
    // কোম্পানির নাম/ঠিকানা (tenants) + পণ্যের ক্যাটাগরি/ব্র্যান্ড — আর হার্ডকোড নয়
    const branding = await loadInvoiceBranding({ sale, worker, customer, items });
    const company  = branding.company;

    return new Promise((resolve, reject) => {
        try {
            // Receipt size — পণ্য ও বাকির সারি বাড়লে পেজ ২-তে না গড়াতে উচ্চতা সারির সংখ্যা ধরে বাড়ে
            const dueRowCount = getDueRows(sale).length;
            const pageH       = 600 + Math.max(0, (items || []).length - 3) * 22 + (dueRowCount ? dueRowCount * 16 + 30 : 0);
            const doc         = new PDFDocument({ margin: 40, size: [283, pageH] });
            const chunks = [];

            doc.on('data', chunk => chunks.push(chunk));
            doc.on('end',  ()    => resolve(Buffer.concat(chunks)));
            doc.on('error', err  => reject(err));

            // বাংলা ফন্ট embed — না করলে Helvetica-তে বাংলা অক্ষর ভেঙে যায়
            let F = 'Helvetica', FB = 'Helvetica-Bold';
            if (fs.existsSync(BN_FONT_REGULAR) && fs.existsSync(BN_FONT_BOLD)) {
                doc.registerFont('bn',      BN_FONT_REGULAR);
                doc.registerFont('bn-bold', BN_FONT_BOLD);
                F = 'bn'; FB = 'bn-bold';
            } else {
                logger.warn('⚠️ Invoice PDF: বাংলা ফন্ট পাওয়া যায়নি — বাংলা লেখা ভেঙে যাবে');
            }

            // ── Header ──
            doc.fontSize(14).font(FB)
               .text(company.name, { align: 'center' });
            doc.fontSize(8).font(F);
            if (company.address) doc.text(company.address, { align: 'center' });
            if (company.phone)   doc.text(company.phone,   { align: 'center' });
            if (company.email)   doc.text(company.email,   { align: 'center' });

            doc.moveDown(0.3);
            doc.moveTo(40, doc.y).lineTo(243, doc.y).dash(3).stroke();
            doc.undash();
            doc.moveDown(0.3);

            // ── Invoice Info ──
            doc.fontSize(9).font(FB)
               .text(`Invoice: ${sale.invoice_number}`);
            doc.fontSize(8).font(F)
               .text(`তারিখ: ${new Date(sale.created_at).toLocaleDateString('bn-BD')}`)
               .text(`দোকান: ${customer.shop_name}`)
               .text(`মালিক: ${customer.owner_name}`)
               .text(`SR: ${worker.name_bn} (${worker.employee_code})`)
               .text(`প্রতিষ্ঠান: ${company.name}`);

            doc.moveDown(0.3);
            doc.moveTo(40, doc.y).lineTo(243, doc.y).dash(3).stroke();
            doc.undash();
            doc.moveDown(0.3);

            // ── Items ──
            doc.fontSize(8).font(FB)
               .text('পণ্য', 40, doc.y, { width: 100, continued: false });

            let yPos = doc.y;
            doc.text('পরিমাণ', 140, yPos, { width: 40 });
            doc.text('মোট',    185, yPos, { width: 58, align: 'right' });

            doc.moveDown(0.2);
            doc.moveTo(40, doc.y).lineTo(243, doc.y).stroke();
            doc.moveDown(0.2);

            items.forEach(item => {
                const subtotal = item.qty * item.price;
                yPos = doc.y;
                doc.fontSize(8).font(F)
                   .text(item.product_name, 40, yPos, { width: 100 });
                doc.text(`${item.qty} × ৳${item.price}`, 140, yPos, { width: 40 });
                doc.text(item.is_free_gift ? 'ফ্রি (গিফট)' : `৳${subtotal.toLocaleString('bn-BD')}`, 185, yPos, { width: 58, align: 'right' });
                const sub = itemSubtitle(branding.itemMeta, item.product_id);
                if (sub) {
                    // নাম লম্বা হয়ে একাধিক লাইন নিলেও সাব-লাইন নামের নিচেই বসে
                    const nameH = doc.fontSize(8).font(F).heightOfString(String(item.product_name || ''), { width: 100 });
                    doc.fontSize(6.5).fillColor('#555555')
                       .text(sub, 40, yPos + nameH, { width: 100 });
                    doc.fillColor('#000000').fontSize(8);
                }
                doc.moveDown(0.3);
            });

            // Replacement items
            if (sale.replacement_items?.length > 0) {
                doc.moveDown(0.2);
                doc.fontSize(8).font(FB).text('রিপ্লেসমেন্ট (ফেরত):');
                sale.replacement_items.forEach(item => {
                    yPos = doc.y;
                    doc.fontSize(8).font(F)
                       .text(`(-) ${item.product_name}`, 40, yPos, { width: 140 });
                    doc.text(`-৳${item.total}`, 185, yPos, { width: 58, align: 'right' });
                    doc.moveDown(0.3);
                });
            }

            doc.moveDown(0.2);
            doc.moveTo(40, doc.y).lineTo(243, doc.y).stroke();
            doc.moveDown(0.3);

            // ── Summary ──
            const addSummaryRow = (label, value, bold = false) => {
                yPos = doc.y;
                doc.fontSize(9)
                   .font(bold ? FB : F)
                   .text(label, 40, yPos, { width: 140 });
                doc.font(bold ? FB : F)
                   .text(value, 185, yPos, { width: 58, align: 'right' });
                doc.moveDown(0.3);
            };

            addSummaryRow('মোট',                    `৳${sale.total_amount.toLocaleString('bn-BD')}`);
            // discount_amount = প্রমোশন ছাড় + ক্রেডিট ব্যালেন্স ব্যবহার — আলাদা করে দেখাও
            const _credUsed  = parseFloat(sale.credit_balance_used) || 0;
            const _promoOff  = Math.max(0, (parseFloat(sale.discount_amount) || 0) - _credUsed);
            if (_promoOff > 0) {
                addSummaryRow('প্রমোশন ছাড়',      `-৳${_promoOff}`);
            }
            if (_credUsed > 0) {
                addSummaryRow('ছাড় (ব্যালেন্স)',   `-৳${_credUsed}`);
            }
            addSummaryRow('পরিশোধযোগ্য',            `৳${sale.net_amount.toLocaleString('bn-BD')}`, true);

            doc.moveDown(0.2);

            const paymentLabels = { cash: 'নগদ', credit: 'বাকি', replacement: 'রিপ্লেসমেন্ট' };
            addSummaryRow('পেমেন্ট পদ্ধতি',
                (sale.payment_method === 'credit' && parseFloat(sale.cash_received) > 0)
                    ? 'আংশিক (নগদ + বাকি)'
                    : paymentLabels[sale.payment_method]);

            if (sale.cash_received > 0) {
                addSummaryRow('নগদ প্রাপ্ত (বিল)', `৳${sale.cash_received}`);
            }
            if (parseFloat(sale.due_payment) > 0) {
                addSummaryRow('বাকি বাবদ নগদ প্রাপ্ত', `৳${fmtMoney(sale.due_payment)}`);
            }
            if (sale.credit_used > 0) {
                addSummaryRow('বাকি দেওয়া হয়েছে', `৳${sale.credit_used}`);
            }
            if (sale.credit_balance_added > 0) {
                addSummaryRow('ক্রেডিট ব্যালেন্স যোগ', `৳${sale.credit_balance_added}`);
            }

            // ── বাকির হিসাব (স্ন্যাপশট থেকে; পুরনো ইনভয়েসে থাকে না) ──
            const dueRows = getDueRows(sale);
            if (dueRows.length > 0) {
                doc.moveDown(0.1);
                doc.moveTo(40, doc.y).lineTo(243, doc.y).dash(3).stroke();
                doc.undash();
                doc.moveDown(0.3);
                doc.fontSize(8).font(FB).text('বাকির হিসাব', 40, doc.y, { width: 203 });
                doc.moveDown(0.2);
                dueRows.forEach(r => addSummaryRow(r.label, r.value, !!r.bold));
            }

            // OTP যাচাই
            doc.moveDown(0.3);
            doc.fontSize(8).font(F)
               .text(`OTP যাচাই: ${sale.otp_verified ? 'যাচাইকৃত' : 'অযাচাইকৃত'}`,
                     40, doc.y, { width: 203, align: 'center' });

            // Footer
            doc.moveDown(0.5);
            doc.moveTo(40, doc.y).lineTo(243, doc.y).dash(3).stroke();
            doc.undash();
            doc.moveDown(0.3);
            doc.fontSize(8).font(F)
               .text('আমাদের সাথে কেনাকাটার জন্য ধন্যবাদ', 40, doc.y, { width: 203, align: 'center' })
               .text(company.name, 40, doc.y, { width: 203, align: 'center' });

            doc.end();

        } catch (error) {
            reject(error);
        }
    });
};

// ============================================================
// WhatsApp Invoice Message
// ============================================================

const getInvoiceWhatsAppMessage = (sale, customer, worker, items, companyName = null) => {
    const itemsList = items
        .map(i => i.is_free_gift
            ? `• 🎁 ${i.product_name}: ${i.qty} পিস = ফ্রি`
            : `• ${i.product_name}: ${i.qty} × ৳${i.price} = ৳${i.qty * i.price}`)
        .join('\n');

    const replacementList = sale.replacement_items?.length > 0
        ? '\n↩️ *রিপ্লেসমেন্ট (ফেরত):*\n' +
          sale.replacement_items.map(i => `• ${i.product_name}: ${i.qty} পিস = -৳${i.total}`).join('\n')
        : '';

    const paymentLabels = { cash: 'নগদ', credit: 'বাকি', replacement: 'রিপ্লেসমেন্ট' };

    // বাকির হিসাব — স্ন্যাপশট না থাকলে (পুরনো ইনভয়েস) কিছুই যোগ হয় না
    const dueRowsWA = getDueRows(sale);
    const dueBlock  = dueRowsWA.length
        ? '\n━━━━━━━━━━━━━━━━━━\n📒 *বাকির হিসাব*\n' +
          dueRowsWA.map(r => r.bold ? `🔴 *${r.label}: ${r.value}*` : `${r.label}: ${r.value}`).join('\n')
        : '';
    const dueCashLine = parseFloat(sale.due_payment) > 0
        ? `\n💵 বাকি বাবদ নগদ প্রাপ্ত: ৳${fmtMoney(sale.due_payment)}`
        : '';

    return `🧾 *ZovoriX Invoice*
━━━━━━━━━━━━━━━━━━
📋 Invoice: *${sale.invoice_number}*
📅 তারিখ: ${new Date().toLocaleDateString('bn-BD')}
🏪 দোকান: *${customer.shop_name}*
👤 SR: ${worker.name_bn}
━━━━━━━━━━━━━━━━━━
${itemsList}${replacementList}
━━━━━━━━━━━━━━━━━━
💰 মোট: ৳${sale.total_amount}${(() => { const c = parseFloat(sale.credit_balance_used) || 0; const p = Math.max(0, (parseFloat(sale.discount_amount) || 0) - c); return (p > 0 ? `\n🎟️ প্রমোশন ছাড়: -৳${p}` : '') + (c > 0 ? `\n💳 ক্রেডিট ব্যালেন্স থেকে: -৳${c}` : ''); })()}${sale.replacement_value > 0 ? `\n↩️ রিপ্লেসমেন্ট: -৳${sale.replacement_value}` : ''}${sale.credit_balance_added > 0 ? `\n✅ ব্যালেন্সে জমা: +৳${sale.credit_balance_added}` : ''}
💳 পেমেন্ট: ${(sale.payment_method === 'credit' && parseFloat(sale.cash_received) > 0) ? 'আংশিক (নগদ + বাকি)' : paymentLabels[sale.payment_method]}${(sale.payment_method === 'credit' && parseFloat(sale.cash_received) > 0) ? `
💵 নগদ প্রাপ্ত: ৳${sale.cash_received}
📋 বাকি: ৳${sale.credit_used}` : ''}
✅ পরিশোধযোগ্য: *৳${sale.net_amount}*${dueCashLine}${dueBlock}
━━━━━━━━━━━━━━━━━━
_${companyName || 'ZovoriX'}_`;
};

module.exports = {
    generateInvoiceNumber,
    sendInvoiceOTP,
    sendVerifyLinkOnly,
    sendInvoiceNotification,
    generateInvoicePDF,
    getInvoiceWhatsAppMessage
};
