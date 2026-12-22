/**
 * onboarding.routes.js — নতুন ফাইল
 * Copy করো: backend/src/routes/onboarding.routes.js
 *
 * server.js-এ যোগ করো (অন্য /api/* routes-এর মতোই, কোনো auth middleware ছাড়া):
 *   const onboardingRoutes = require('./routes/onboarding.routes');
 *   app.use('/api', onboardingRoutes);
 *
 * Endpoints:
 *   POST /api/register                 — নতুন company/tenant register
 *   GET  /api/register/check-slug/:slug — slug available কিনা check
 */

const express = require('express');
const router  = express.Router();
const rateLimit = require('express-rate-limit');
const { sendRegisterOtp, registerCompany, checkSlugAvailability } = require('../controllers/onboarding.controller');

// এক IP থেকে ঘণ্টায় সর্বোচ্চ ১০টা কোড
const otpLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10,
  message: { success: false, message: 'অনেকবার চেষ্টা হয়েছে। পরে আবার করুন।' } });

router.post('/register/send-otp', otpLimiter, sendRegisterOtp);
router.post('/register', registerCompany);
router.get('/register/check-slug/:slug', checkSlugAvailability);

module.exports = router;
