const express = require('express');
const router = express.Router();
const { auth } = require('../middlewares/auth');
const { allowRoles, checkTeamAccess } = require('../middlewares/roleCheck');
const { getSalesReport, getAttendanceReport, getCommissionReport, getCreditReport, getEmployeePDFReport, getDashboardKPI, getPLStatement, getLedger, getFinanceHealth, getInventoryHealth, getReceivablesHealth, getSrPerformanceHealth, getActionList, getHealthDetail, getTargetPlan, applySrTargets, saveTargetWindow, getPurchasePlan, savePurchaseSettings, getReorderPolicy, saveReorderPolicy, getVisitPlan, getSeasonality, getPayablesHealth, getSrIntegrity, getCustomerInsights, getMonthlyArchive, getTopProducts, getTopShops } = require('../controllers/report.controller');
const { getExpenseReport } = require('../controllers/expense.controller');
const { getReturnReport }  = require('../controllers/return.controller');
router.get('/kpi', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getDashboardKPI);
router.get('/sales', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getSalesReport);
router.get('/attendance', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getAttendanceReport);
router.get('/commission', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), getCommissionReport);
router.get('/credit', auth, allowRoles('admin','manager','supervisor','accountant'), checkTeamAccess, getCreditReport);
router.get('/employee/:id/pdf', auth, allowRoles('admin','manager'), getEmployeePDFReport);
router.get('/pl', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getPLStatement);
router.get('/finance-health', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getFinanceHealth);
router.get('/inventory-health', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getInventoryHealth);
router.get('/collection-priority', auth, allowRoles('admin','accountant'), async (req, res) => {
    try {
        res.json({ success: true, data: await require('../services/collectionPriority.service').getCollectionPriority(req.tenantId) });
    } catch (error) {
        require('../config/logger').error('❌ Collection Priority Error:', error.message);
        res.status(500).json({ success: false, message: 'আদায়ের তালিকা আনা যায়নি।' });
    }
});
router.get('/receivables-health', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getReceivablesHealth);
router.get('/sr-performance',    auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getSrPerformanceHealth);
router.get('/action-list',       auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getActionList);
router.get('/health-detail/:type', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getHealthDetail);
router.get('/plan-targets', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getTargetPlan);
router.post('/plan-targets/apply', auth, allowRoles('admin'), applySrTargets);
router.put('/plan-targets/window', auth, allowRoles('admin'), saveTargetWindow);
router.get('/purchase-plan', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getPurchasePlan);
router.post('/purchase-plan/settings', auth, allowRoles('admin'), savePurchaseSettings);
router.get('/reorder-policy', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), getReorderPolicy);
router.post('/reorder-policy', auth, allowRoles('admin'), saveReorderPolicy);
router.get('/visit-plan', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getVisitPlan);
router.get('/my-visit-plan', auth, allowRoles('worker'), getVisitPlan);
router.get('/seasonality', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getSeasonality);
router.get('/payables-health', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getPayablesHealth);
router.get('/sr-integrity', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getSrIntegrity);
router.get('/customer-insights', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getCustomerInsights);
router.get('/ledger', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getLedger);
router.get('/archive', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getMonthlyArchive);
router.get('/top-products', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getTopProducts);
router.get('/top-shops', auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), checkTeamAccess, getTopShops);
router.get('/expense',  auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), getExpenseReport);
router.get('/return',   auth, allowRoles('admin','manager','supervisor','asm','rsm','accountant'), getReturnReport);
module.exports = router;
