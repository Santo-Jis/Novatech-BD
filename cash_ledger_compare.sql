-- ক্যাশ লেজার তুলনা রিপোর্ট (শুধু পড়ে, কিছু বদলায় না)। Supabase SQL Editor-এ একটা একটা করে চালান।
-- since = ব্যাকফিলের শুরুর তারিখ (CASH_BALANCE_START-এর সমান)।

-- ═══ রিপোর্ট ১: ক্যাটাগরি ধরে পুরনো হিসাব বনাম লেজার (শুধু নগদ অ্যাকাউন্ট) ═══
-- diff = ০ মানে মিলে গেছে। (ঢোকা ধনাত্মক, বেরোনো ঋণাত্মক)
WITH p AS (SELECT DATE '2026-12-01' AS since),
legacy AS (
    SELECT tenant_id, 'cash_sale' AS category,
           SUM(CASE WHEN payment_method::text IN ('cash', 'credit') THEN COALESCE(cash_received, 0) ELSE 0 END) AS amt
      FROM sales_transactions, p WHERE date >= p.since GROUP BY tenant_id
    UNION ALL
    SELECT tenant_id, 'collection', SUM(amount)
      FROM collections, p
     WHERE payment_mode = 'cash' AND status <> 'rejected'
       AND (created_at AT TIME ZONE 'Asia/Dhaka')::date >= p.since GROUP BY tenant_id
    UNION ALL
    SELECT tenant_id, 'credit_payment', SUM(amount)
      FROM credit_payments, p
     WHERE COALESCE(payment_method, 'cash') = 'cash' AND payment_date >= p.since GROUP BY tenant_id
    UNION ALL
    SELECT tenant_id, 'shortage_payment', SUM(amount)
      FROM shortage_payments, p
     WHERE payment_method::text = 'cash_paid'
       AND COALESCE(payment_date, (created_at AT TIME ZONE 'Asia/Dhaka')::date) >= p.since GROUP BY tenant_id
    UNION ALL
    SELECT tenant_id, 'expense', -SUM(amount)
      FROM expense_cash, p WHERE COALESCE(payment_method, 'cash') = 'cash' AND date >= p.since GROUP BY tenant_id
    UNION ALL
    SELECT tenant_id, 'supplier_payment', -SUM(amount)
      FROM supplier_payments, p
     WHERE payment_method = 'cash' AND voided_at IS NULL
       AND (created_at AT TIME ZONE 'Asia/Dhaka')::date >= p.since GROUP BY tenant_id
    UNION ALL
    SELECT tenant_id, 'salary', -SUM(net_payable)
      FROM salary_payments, p
     WHERE status = 'paid' AND payment_method = 'cash'
       AND (COALESCE(paid_at, created_at) AT TIME ZONE 'Asia/Dhaka')::date >= p.since GROUP BY tenant_id
    UNION ALL
    SELECT tenant_id, 'salary_advance', -SUM(amount)
      FROM salary_advances, p WHERE payment_method = 'cash' AND advance_date >= p.since GROUP BY tenant_id
),
ledger AS (
    SELECT tenant_id, category,
           SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END) AS amt
      FROM cash_ledger, p
     WHERE account IN ('cash', 'sr_holding') AND category NOT IN ('adjustment', 'opening', 'sr_settlement') AND entry_date >= p.since
     GROUP BY tenant_id, category
)
SELECT COALESCE(l.tenant_id, g.tenant_id) AS tenant_id,
       COALESCE(l.category,  g.category)  AS category,
       COALESCE(l.amt, 0)                 AS purono_hishab,
       COALESCE(g.amt, 0)                 AS ledger,
       COALESCE(g.amt, 0) - COALESCE(l.amt, 0) AS diff
  FROM legacy l
  FULL JOIN ledger g ON g.tenant_id = l.tenant_id AND g.category = l.category
 ORDER BY 1, 2;

-- ═══ রিপোর্ট ২: প্রতিটা অ্যাকাউন্টের ব্যালেন্স (opening ০ ধরে) ═══
SELECT tenant_id, account,
       SUM(CASE direction WHEN 'in' THEN amount ELSE 0 END)  AS total_in,
       SUM(CASE direction WHEN 'out' THEN amount ELSE 0 END) AS total_out,
       SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END) AS balance
  FROM cash_ledger
 GROUP BY tenant_id, account
 ORDER BY tenant_id, account;

-- ═══ রিপোর্ট ৩: লেজারে ওঠেনি এমন সারি, কারণসহ ═══
-- 'অচেনা পদ্ধতি' = cheque/other বাদে অন্য কিছু (যেমন card): কোন অ্যাকাউন্টে যাবে ঠিক করতে হবে।
-- (cheque → ব্যাংক, other → নগদ ধরা হয়েছে; গ্রাহকের কাছ থেকে পাওয়া চেক ক্লিয়ার না হওয়া পর্যন্ত বাদ।)
-- 'ইচ্ছাকৃত বাদ' = রাইট-অফ বা prepaid কিস্তি (টাকা বেরোয়নি/আগেই বেরিয়েছে)।
WITH p AS (SELECT DATE '2026-12-01' AS since),
cand AS (
    SELECT 'collections' AS src, c.tenant_id, c.id::text AS id, c.payment_mode AS method, c.amount,
           (c.created_at AT TIME ZONE 'Asia/Dhaka')::date AS d,
           CASE WHEN c.payment_mode = 'cheque' THEN 'ইচ্ছাকৃত বাদ: গ্রাহকের চেক (ক্লিয়ার হয়নি)'
                WHEN cash_ledger_account_of(c.payment_mode) IS NULL THEN 'অচেনা পদ্ধতি' END AS reason
      FROM collections c, p WHERE c.status <> 'rejected' AND (c.created_at AT TIME ZONE 'Asia/Dhaka')::date >= p.since
    UNION ALL
    SELECT 'credit_payments', t.tenant_id, t.id::text, COALESCE(t.payment_method, 'cash'), t.amount, t.payment_date,
           CASE WHEN t.payment_method = 'cheque' THEN 'ইচ্ছাকৃত বাদ: গ্রাহকের চেক (ক্লিয়ার হয়নি)'
                WHEN cash_ledger_account_of(COALESCE(t.payment_method, 'cash')) IS NULL THEN 'অচেনা পদ্ধতি' END
      FROM credit_payments t, p WHERE t.payment_date >= p.since
    UNION ALL
    SELECT 'expenses', e.tenant_id, e.id::text, COALESCE(e.payment_method, 'cash'), e.amount, e.date,
           CASE WHEN e.source IS NOT DISTINCT FROM 'batch_writeoff' THEN 'ইচ্ছাকৃত বাদ: ব্যাচ রাইট-অফ'
                WHEN e.prepaid_expense_id IS NOT NULL               THEN 'ইচ্ছাকৃত বাদ: prepaid কিস্তি'
                WHEN cash_ledger_account_of(COALESCE(e.payment_method, 'cash')) IS NULL THEN 'অচেনা পদ্ধতি' END
      FROM expenses e, p WHERE e.is_paid AND COALESCE(e.paid_date, e.date) >= p.since
       AND NOT EXISTS (SELECT 1 FROM expense_payments x WHERE x.expense_id = e.id AND x.voided_at IS NULL)
    UNION ALL
    SELECT 'supplier_payments', s.tenant_id, s.id::text, s.payment_method, s.amount,
           (s.created_at AT TIME ZONE 'Asia/Dhaka')::date,
           CASE WHEN cash_ledger_account_of(s.payment_method) IS NULL THEN 'অচেনা পদ্ধতি' END
      FROM supplier_payments s, p WHERE s.voided_at IS NULL AND (s.created_at AT TIME ZONE 'Asia/Dhaka')::date >= p.since
    UNION ALL
    SELECT 'salary_payments', w.tenant_id, w.id::text, w.payment_method, w.net_payable,
           (COALESCE(w.paid_at, w.created_at) AT TIME ZONE 'Asia/Dhaka')::date,
           CASE WHEN cash_ledger_account_of(w.payment_method) IS NULL THEN 'অচেনা পদ্ধতি' END
      FROM salary_payments w, p WHERE w.status = 'paid' AND (COALESCE(w.paid_at, w.created_at) AT TIME ZONE 'Asia/Dhaka')::date >= p.since
    UNION ALL
    SELECT 'salary_advances', a.tenant_id, a.id::text, a.payment_method, a.amount, a.advance_date,
           CASE WHEN cash_ledger_account_of(a.payment_method) IS NULL THEN 'অচেনা পদ্ধতি' END
      FROM salary_advances a, p WHERE a.advance_date >= p.since
)
SELECT c.src, c.id, c.method, c.amount, c.d AS tarikh, c.reason AS karon
  FROM cand c
 WHERE c.amount > 0
   AND NOT EXISTS (SELECT 1 FROM cash_ledger l
                    WHERE l.tenant_id = c.tenant_id AND l.source_table = c.src AND l.source_id = c.id)
 ORDER BY c.d, c.src;

-- ═══ রিপোর্ট ৪: লেজারে আছে কিন্তু মূল সারি আর নেই/বদলে গেছে (বাকি থাকা উচিত নয়) ═══
SELECT l.source_table, l.source_id, l.category, l.amount, l.entry_date
  FROM cash_ledger l
 WHERE l.reverses_id IS NULL AND l.source_table IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM cash_ledger r WHERE r.reverses_id = l.id)
   AND ((l.source_table = 'collections'       AND NOT EXISTS (SELECT 1 FROM collections       x WHERE x.id::text = l.source_id AND x.status <> 'rejected'))
     OR (l.source_table = 'supplier_payments' AND NOT EXISTS (SELECT 1 FROM supplier_payments x WHERE x.id::text = l.source_id AND x.voided_at IS NULL))
     OR (l.source_table = 'salary_payments'   AND NOT EXISTS (SELECT 1 FROM salary_payments   x WHERE x.id::text = l.source_id AND x.status = 'paid'))
     OR (l.source_table = 'salary_advances'   AND NOT EXISTS (SELECT 1 FROM salary_advances   x WHERE x.id::text = l.source_id))
     OR (l.source_table = 'expenses'          AND NOT EXISTS (SELECT 1 FROM expenses          x WHERE x.id::text = l.source_id)));
