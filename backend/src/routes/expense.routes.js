const express = require('express');
const logger = require('../config/logger');
const { getSalaryOutlook } = require('../services/salaryOutlook.service');
const router  = express.Router();
const { auth }       = require('../middlewares/auth');
const { allowRoles } = require('../middlewares/roleCheck');
const {
    expenseReceiptUpload,
    submitExpense,
    getTodayExpense,
    getMyExpenses,
    getTeamExpenses,
    reviewExpense,
    updateExpense
} = require('../controllers/expense.controller');
const {
    receiptUpload,
    listCompanyExpenses,
    createCompanyExpense,
    updateCompanyExpense,
    deleteCompanyExpense,
    payCompanyExpense, setExpenseDueDate, listExpensePayments, voidExpensePayment,
    listCategories, createCategory, updateCategory, deleteCategory,
    listRecurring, createRecurring, updateRecurring, deleteRecurring, skipRecurringMonth,
    listPrepaid, createPrepaid, deletePrepaid, getBudgets, setBudget
} = require('../controllers/companyExpense.controller');

// ============================================================
// SR Routes (worker)
// ============================================================

// আজকের রিপোর্ট আছে কিনা
router.get('/today',
    auth,
    allowRoles('worker'),
    getTodayExpense
);

// নিজের ইতিহাস দেখো
router.get('/my',
    auth,
    allowRoles('worker'),
    getMyExpenses
);

// নতুন রিপোর্ট জমা দাও
router.post('/submit',
    auth,
    allowRoles('worker'),
    expenseReceiptUpload,
    submitExpense
);

// pending রিপোর্ট edit করো
router.put('/:id',
    auth,
    allowRoles('worker'),
    expenseReceiptUpload,
    updateExpense
);

// ============================================================
// Manager / Admin Routes
// ============================================================

// দলের সব রিপোর্ট দেখো
router.get('/team',
    auth,
    allowRoles('admin', 'manager', 'supervisor', 'asm', 'rsm', 'accountant'),
    getTeamExpenses
);

// Approve / Reject
router.patch('/:id/review',
    auth,
    allowRoles('admin', 'manager', 'supervisor', 'asm', 'rsm', 'accountant'),
    reviewExpense
);

// ============================================================
// কোম্পানির সাধারণ খরচ (ভাড়া, বিদ্যুৎ ইত্যাদি) — Admin / Accountant
// ============================================================
const fin = [auth, allowRoles('admin', 'accountant')];

// ক্যাটাগরি ও নির্দিষ্ট মাসিক খরচ — '/company/:id'-এর আগে রাখা হয়েছে
router.get('/company/categories',        ...fin, listCategories);
router.post('/company/categories',       ...fin, createCategory);
router.put('/company/categories/:id',    ...fin, updateCategory);
router.delete('/company/categories/:id', ...fin, deleteCategory);

router.get('/company/recurring',         ...fin, listRecurring);
router.post('/company/recurring',        ...fin, createRecurring);
router.put('/company/recurring/:id',     ...fin, updateRecurring);
router.delete('/company/recurring/:id',  ...fin, deleteRecurring);
router.put('/company/recurring/:id/skip', ...fin, skipRecurringMonth);

router.get('/company/prepaid',           ...fin, listPrepaid);
router.post('/company/prepaid',          ...fin, receiptUpload, createPrepaid);
router.delete('/company/prepaid/:id',    ...fin, deletePrepaid);

router.get('/company/budgets',           ...fin, getBudgets);
router.put('/company/budgets',           ...fin, setBudget);

router.get('/company',        ...fin, listCompanyExpenses);
router.post('/company',       ...fin, receiptUpload, createCompanyExpense);
router.get('/salary-outlook', ...fin, async (req, res) => {
    try {
        res.json({ success: true, data: await getSalaryOutlook(req.tenantId) });
    } catch (error) {
        logger.error('❌ salaryOutlook Error:', error.message);
        res.status(500).json({ success: false, message: 'বেতনের হিসাব আনা যায়নি।' });
    }
});
router.put('/company/:id/due-date', ...fin, setExpenseDueDate);
router.get('/company/payments', ...fin, listExpensePayments);
router.post('/company/payments/:paymentId/void', ...fin, voidExpensePayment);
router.get('/free-cash', ...fin, async (req, res) => {
    try {
        res.json({ success: true, data: await require('../services/freeCash.service').getFreeCash(req.tenantId) });
    } catch (error) {
        logger.error('❌ freeCash Error:', error.message);
        res.status(500).json({ success: false, message: 'মুক্ত ক্যাশের হিসাব আনা যায়নি।' });
    }
});
router.put('/company/:id/pay', ...fin, payCompanyExpense);
router.put('/company/:id',    ...fin, receiptUpload, updateCompanyExpense);
router.delete('/company/:id', ...fin, deleteCompanyExpense);

module.exports = router;
