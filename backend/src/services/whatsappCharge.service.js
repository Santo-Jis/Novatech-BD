// ============================================================
// backend/src/services/whatsappCharge.service.js
//
// WhatsApp মেসেজের জন্য tenant wallet থেকে টাকা কাটা (sms.service.js-এর মতোই):
//   • শুধু টেক্সট  → whatsapp_text_price_paisa (ডিফল্ট ৬৫ পয়সা)
//   • PDF/ডকুমেন্ট → whatsapp_pdf_price_paisa  (ডিফল্ট ৮০ পয়সা)
//
// tenantId না থাকলে (যেমন কাস্টমার পোর্টালের OTP/নিরাপত্তা সতর্কতা, যেখানে SMS/Email-ও
// বর্তমানে চার্জ হয় না) কিছুই কাটা হয় না।
// ব্যালেন্স অপ্রতুল হলে blocked=true — caller পাঠানো আটকাবে।
// ব্যালেন্স-সিস্টেমে অন্য কোনো সমস্যা হলে মেসেজ আটকানো হয় না (fail-open), শুধু লগ থাকে।
// ============================================================
const logger = require('../config/logger');
const walletService = require('./wallet.service');

/**
 * @param {string|null} tenantId
 * @param {'text'|'pdf'} kind
 * @param {string} description
 * @returns {Promise<{charged:number, blocked?:boolean, balance_paisa?:number}>}
 */
const chargeWhatsApp = async (tenantId, kind, description) => {
    if (!tenantId) return { charged: 0 };
    try {
        const pricing = await walletService.getPricing();
        const amount = kind === 'pdf' ? pricing.whatsappPdfPricePaisa : pricing.whatsappTextPricePaisa;
        if (!amount || amount <= 0) return { charged: 0 };

        await walletService.deduct(tenantId, amount, { type: 'whatsapp_charge', description });
        return { charged: amount };
    } catch (err) {
        if (err.code === 'INSUFFICIENT_BALANCE') {
            logger.warn(`⚠️ WhatsApp ব্লকড — অপ্রতুল ব্যালেন্স (tenant ${tenantId})`);
            return { charged: 0, blocked: true, balance_paisa: err.balance_paisa };
        }
        logger.error('⚠️ WhatsApp wallet deduct ব্যর্থ (মেসেজ তবু পাঠানো হচ্ছে, charge ছাড়া):', err.message);
        return { charged: 0 };
    }
};

// পাঠানো ব্যর্থ হলে কাটা টাকা ফেরত
const refundWhatsApp = (tenantId, amountPaisa, description) => {
    if (!tenantId || !amountPaisa) return;
    walletService.recharge(tenantId, amountPaisa, { type: 'refund', description })
        .catch((e) => logger.error('⚠️ WhatsApp রিফান্ড ব্যর্থ:', e.message));
};

module.exports = { chargeWhatsApp, refundWhatsApp };
