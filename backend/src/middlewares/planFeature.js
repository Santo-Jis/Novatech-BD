// প্ল্যান অনুযায়ী ফিচার লক — /pricing-এর তুলনা-তালিকা (frontend/src/constants/planFeatures.js) মেনে।
// শুধু সক্রিয় পেইড standard/pro/max গ্রাহকের ক্ষেত্রে আটকায়। ট্রায়াল, পুরনো 'basic' ও ERP সব পায়।
// auth / portalAuth-এর পরে বসাতে হবে (req.tenantId দরকার)।
const logger = require('../config/logger');
const { getTenantById } = require('./tenantResolver');

const RANK  = { standard: 1, pro: 2, max: 3, erp: 4 };
const LABEL = { pro: 'Pro', max: 'Max', erp: 'ERP' };

const isLocked = (tenant, minPlan) =>
    !!tenant && tenant.status === 'active' && !!RANK[tenant.plan] && RANK[tenant.plan] < RANK[minPlan];

const requirePlan = (minPlan) => async (req, res, next) => {
    try {
        const tenant = await getTenantById(req.tenantId);
        if (isLocked(tenant, minPlan)) {
            return res.status(403).json({
                success: false,
                message: `এই ফিচারটি ${LABEL[minPlan]} বা তার উপরের প্ল্যানে আছে। প্ল্যান আপগ্রেড করুন।`,
                code: 'PLAN_FEATURE_LOCKED',
            });
        }
    } catch (err) {
        logger.warn('⚠️ Plan feature check failed (fail-open):', err.message);
    }
    return next();
};

module.exports = { requirePlan, isLocked };
