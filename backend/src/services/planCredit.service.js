// প্ল্যান কেনার ফ্রি Email/SMS ক্রেডিট — প্রতি কোম্পানিতে জীবনে একবারই।
// মান frontend/src/constants/planPricing.js-এর freeCreditTk-এর সাথে মিলিয়ে রাখুন।
const PLAN_FREE_CREDIT_PAISA = { standard: 10000, pro: 30000, max: 80000, erp: 100000 };
const REFERENCE = 'plan_free_credit';

// client = চলমান transaction। ওয়ালেট row lock করা হয়, তাই একসাথে দুটো কল হলেও দুইবার যোগ হয় না।
const grantPlanCredit = async (client, tenantId, plan) => {
    const amount = PLAN_FREE_CREDIT_PAISA[plan];
    if (!amount) return 0;

    await client.query(
        `INSERT INTO tenant_wallets (tenant_id, balance_paisa) VALUES ($1, 0)
         ON CONFLICT (tenant_id) DO NOTHING`,
        [tenantId]
    );
    const wallet = await client.query(
        `SELECT balance_paisa FROM tenant_wallets WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId]
    );
    const given = await client.query(
        `SELECT 1 FROM credit_transactions WHERE tenant_id = $1 AND reference = $2 LIMIT 1`,
        [tenantId, REFERENCE]
    );
    if (given.rows.length) return 0;

    const balance = Number(wallet.rows[0].balance_paisa) + amount;
    await client.query(
        `UPDATE tenant_wallets SET balance_paisa = $1, updated_at = NOW() WHERE tenant_id = $2`,
        [balance, tenantId]
    );
    await client.query(
        `INSERT INTO credit_transactions
            (tenant_id, type, amount_paisa, balance_after_paisa, reference, description)
         VALUES ($1, 'adjustment', $2, $3, $4, $5)`,
        [tenantId, amount, balance, REFERENCE, `${plan} প্ল্যানের ফ্রি ক্রেডিট (একবার)`]
    );
    return amount;
};

module.exports = { grantPlanCredit, PLAN_FREE_CREDIT_PAISA };
