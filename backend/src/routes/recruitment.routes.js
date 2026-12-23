const express  = require('express');
const router   = express.Router();
const multer   = require('multer');
const { auth } = require('../middlewares/auth');
const { isAdmin } = require('../middlewares/roleCheck');
const {
    submitApplication,
    getApplications,
    getApplication,
    updateStatus,
    exportCSV,
    sendSROTP,
    confirmSROTP,
    getPublicTenantInfo,
    getApplyLink,
    getFormConfig,
    saveFormConfig,
    resetFormConfig,
} = require('../controllers/recruitment.controller');
const { requirePlan } = require('../middlewares/planFeature');

// Photo upload — memory storage (Cloudinary তে পাঠাবো)
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
    fileFilter: (req, file, cb) => {
        if (!file.mimetype.startsWith('image/'))
            return cb(new Error('শুধু ছবি আপলোড করা যাবে।'));
        cb(null, true);
    },
}).single('photo');

// ── Public (লগিন ছাড়া) ───────────────────────────────────────
// WhatsApp OTP যাচাই (SR আবেদনের আগে) — auth ছাড়া কারণ এটি public form
router.post('/verify-phone/send',    sendSROTP);
router.post('/verify-phone/confirm', confirmSROTP);
router.post('/apply', upload, submitApplication);
router.get('/tenant/:slug', getPublicTenantInfo);

// ── Admin only ────────────────────────────────────────────────
router.get('/export',     auth, requirePlan('erp'), isAdmin, exportCSV);
router.get('/apply-link', auth, requirePlan('erp'), isAdmin, getApplyLink);
// ⚠️ '/:id' এর আগে থাকতে হবে, নইলে "form-config" id ধরা পড়বে
router.get('/form-config',    auth, requirePlan('erp'), isAdmin, getFormConfig);
router.put('/form-config',    auth, requirePlan('erp'), isAdmin, saveFormConfig);
router.delete('/form-config', auth, requirePlan('erp'), isAdmin, resetFormConfig);
router.get('/',           auth, requirePlan('erp'), isAdmin, getApplications);
router.get('/:id',        auth, requirePlan('erp'), isAdmin, getApplication);
router.put('/:id/status', auth, requirePlan('erp'), isAdmin, updateStatus);

module.exports = router;
