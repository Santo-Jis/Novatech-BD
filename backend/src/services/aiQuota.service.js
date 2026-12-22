// প্ল্যানের মাসিক ফ্রি AI টোকেন কোটা (tenants.ai_tokens_monthly)।
// কোটার ভেতরে ওয়ালেট থেকে কাটে না; শেষ হলে কাটে। নিজের API key-র ব্যবহার গোনা হয় না।
const { query } = require('../config/db');

const getAIQuota = async (tenantId) => {
    const r = await query(
        `SELECT t.ai_tokens_monthly AS quota,
                (SELECT COALESCE(SUM(l.total_tokens), 0) FROM ai_usage_logs l
                  WHERE l.tenant_id = t.id AND l.key_source = 'platform'
                    AND l.created_at >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Dhaka') AT TIME ZONE 'Asia/Dhaka') AS used
           FROM tenants t WHERE t.id = $1`,
        [tenantId]
    );
    const limit = Number(r.rows[0]?.quota || 0);
    const used = Number(r.rows[0]?.used || 0);
    return { limit, used, exhausted: used >= limit };
};

const QUOTA_WARNING = 'এই মাসের ফ্রি AI কোটা শেষ। এখন থেকে ব্যবহারের টাকা ওয়ালেট থেকে কাটা হবে।';

module.exports = { getAIQuota, QUOTA_WARNING };
