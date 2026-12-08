-- ধাপ ৭ (এক-বারের স্থানান্তর): ডিপ্লয়ের আগে নগদ অ্যাকাউন্টে লেখা, কিন্তু এখনো সেটেলমেন্ট হয়নি এমন
-- SR-এর নগদ বিক্রি/আদায় → নগদ থেকে SR-এর হাতের অ্যাকাউন্টে। কোড ডিপ্লয়ের পরে চালাতে হবে।
-- প্রতি SR-এর জন্য একটাই স্থানান্তর (source_id = worker id) — দ্বিতীয়বার চালালে কিছু ঢোকে না।
-- সময়সীমা: SR-এর সর্বশেষ সেটেলমেন্ট জমার (created_at) পরের এন্ট্রি — settlementCash.service-এর window_from_at-এর মতো।
WITH sr_rows AS (
    SELECT l.tenant_id,
           CASE l.source_table
                WHEN 'sales_transactions' THEN st.worker_id
                WHEN 'collections'        THEN col.sr_id
                WHEN 'credit_payments'    THEN cp.worker_id
           END AS worker_id,
           l.direction, l.amount, l.created_at
      FROM cash_ledger l
      LEFT JOIN sales_transactions st ON l.source_table = 'sales_transactions' AND st.id::text = l.source_id
      LEFT JOIN collections col       ON l.source_table = 'collections'        AND col.id::text = l.source_id
      LEFT JOIN credit_payments cp    ON l.source_table = 'credit_payments'    AND cp.id::text  = l.source_id
     WHERE l.account = 'cash' AND l.category IN ('cash_sale','collection','credit_payment')
),
held AS (
    SELECT r.tenant_id, r.worker_id,
           SUM(CASE WHEN r.direction = 'in' THEN r.amount ELSE -r.amount END) AS amt
      FROM sr_rows r
      JOIN users u ON u.id = r.worker_id AND u.role = 'worker'
     WHERE r.worker_id IS NOT NULL
       AND r.created_at > COALESCE((SELECT max(s.created_at) FROM daily_settlements s WHERE s.worker_id = r.worker_id), '-infinity'::timestamptz)
     GROUP BY r.tenant_id, r.worker_id
    HAVING SUM(CASE WHEN r.direction = 'in' THEN r.amount ELSE -r.amount END) > 0
),
out_rows AS (
    INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category, source_table, source_id, revision, note, worker_id)
    SELECT tenant_id, (now() AT TIME ZONE 'Asia/Dhaka')::date, 'cash', 'out', amt, 'sr_settlement',
           'sr_holding_migration_out', worker_id::text, 1, 'স্থানান্তর: সেটেলমেন্ট হয়নি এমন SR-নগদ নগদ থেকে SR-এর হাতে', worker_id
      FROM held
    ON CONFLICT DO NOTHING
    RETURNING source_id
)
INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category, source_table, source_id, revision, note, worker_id)
SELECT h.tenant_id, (now() AT TIME ZONE 'Asia/Dhaka')::date, 'sr_holding', 'in', h.amt, 'sr_settlement',
       'sr_holding_migration_in', h.worker_id::text, 1, 'স্থানান্তর: সেটেলমেন্ট হয়নি এমন SR-নগদ নগদ থেকে SR-এর হাতে', h.worker_id
  FROM held h
  JOIN out_rows o ON o.source_id = h.worker_id::text
ON CONFLICT DO NOTHING;
