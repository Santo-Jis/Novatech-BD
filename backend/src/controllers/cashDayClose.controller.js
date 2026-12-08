// দিন বন্ধ — Admin ও Accountant। বন্ধ করলে ফেরানো যায় না; ভুল সংশোধন হয় আজকের তারিখে অ্যাডজাস্টমেন্টে।
const logger = require('../config/logger');
const svc = require('../services/cashDayClose.service');

const known = (res, e, tag) => {
    if (e.code === 'CASH_CLOSE_INVALID') return res.status(400).json({ success: false, message: e.message });
    if (e.code === 'CASH_CLOSE_CONFLICT' || e.code === '23505') {
        return res.status(409).json({ success: false, message: e.code === '23505' ? 'এই দিন আগেই বন্ধ হয়েছে। পাতা রিফ্রেশ করুন।' : e.message });
    }
    logger.error(`❌ ${tag}:`, e.message);
    return res.status(500).json({ success: false, message: 'সমস্যা হয়েছে।' });
};

const getCloseStatus = async (req, res) => {
    try { return res.status(200).json({ success: true, data: await svc.getStatus(req.tenantId) }); }
    catch (e) { return known(res, e, 'Day Close Status Error'); }
};

const previewClose = async (req, res) => {
    try { return res.status(200).json({ success: true, data: await svc.preview(req.tenantId, req.query.date) }); }
    catch (e) { return known(res, e, 'Day Close Preview Error'); }
};

const closeDay = async (req, res) => {
    try {
        const { date, counts, note } = req.body || {};
        const data = await svc.closeDay(req.tenantId, { date, counts, note, userId: req.user.id, role: req.user.role });
        logger.info(`🔒 ক্যাশ দিন বন্ধ: ${date} by ${req.user.id} (${req.user.role}) diff=${data.has_difference}`);
        return res.status(201).json({ success: true, data, message: `${date} পর্যন্ত হিসাব বন্ধ হয়েছে।` });
    } catch (e) { return known(res, e, 'Day Close Error'); }
};

module.exports = { getCloseStatus, previewClose, closeDay };
