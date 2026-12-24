// মুক্ত ক্যাশের একমাত্র হিসাব — ড্যাশবোর্ড কার্ড ও সকালের রিমাইন্ডার দুটোই এখান থেকে নেয়।
// মুক্ত ক্যাশ = ক্যাশ − (বকেয়া খরচ + ৭ দিনের নিয়মিত খরচ + বেতন + তারিখওয়ালা ধার + সাপ্লায়ার)
const { query, withTransaction } = require('../config/db');
const { getCashBalance } = require('../controllers/admin.controller');
const { getPayablesHealth } = require('./payablesHealth.service');
const { getSalaryOutlook } = require('./salaryOutlook.service');
const { listLenders } = require('./glLoans.service');
const { todayBD } = require('./cashLedger.service');
const { buildFreeCash } = require('./freeCash.helpers');

const cashOf = async (tenantId) => {
    let body = null;
    await getCashBalance({ tenantId }, { status() { return this; }, json(b) { body = b; return this; } });
    const n = Number(body?.data?.balance);
    if (!body?.data || !Number.isFinite(n)) throw new Error('ক্যাশ ব্যালেন্স পাওয়া যায়নি');
    return n;
};

// কোনো একটা অংশ না এলে পুরোটাই ব্যর্থ হয়, নইলে মুক্ত ক্যাশ বেশি দেখাত
const getFreeCash = async (tenantId, today = todayBD()) => {
    const [bills, templates, supplier, salary, loans, cash] = await Promise.all([
        query(`SELECT e.expense_type AS name, to_char(COALESCE(e.due_date, e.date), 'YYYY-MM-DD') AS date,
                      e.amount - COALESCE((SELECT SUM(p.amount) FROM expense_payments p
                                            WHERE p.expense_id = e.id AND p.voided_at IS NULL), 0) AS amount
                 FROM expenses e WHERE e.tenant_id = $1 AND NOT e.is_paid`, [tenantId]),
        query(`SELECT r.expense_type, r.amount, r.day_of_month, r.is_active, r.skip_months,
                      to_char(r.start_date, 'YYYY-MM-DD') AS start_date, to_char(r.end_date, 'YYYY-MM-DD') AS end_date,
                      (SELECT to_char(MAX(e.date), 'YYYY-MM-DD') FROM expenses e WHERE e.recurring_expense_id = r.id) AS last_generated_date
                 FROM recurring_expenses r WHERE r.tenant_id = $1`, [tenantId]),
        getPayablesHealth({ tenantId }),
        getSalaryOutlook(tenantId),
        withTransaction((client) => listLenders(client, tenantId)),
        cashOf(tenantId),
    ]);
    return buildFreeCash({
        today, cash, bills: bills.rows, templates: templates.rows,
        supplier: supplier.totals || {}, salary, loans: loans.lenders,
    });
};

module.exports = { getFreeCash };
