-- ক্যাশ লেজার ধাপ ২: অ্যাকাউন্ট + পুরনো লেনদেন লেজারে তোলা (ব্যাকফিল)।
-- আগে migration_cash_ledger.sql চালাতে হবে। এটা বারবার চালালেও কোনো সারি দুইবার ঢোকে না।
--
-- শুরুর (opening) ব্যালেন্স ০ (১ ডিসেম্বরের আগে হাতে ০ টাকা ছিল), তাই opening এন্ট্রি নেই।
-- ব্যাকফিলের শুরুর তারিখ এই দুই জায়গায় একই রাখতে হবে: এখানকার since আর Render-এর CASH_BALANCE_START।

-- ১) অ্যাকাউন্ট: নগদ, বিকাশ, নগদ (Nagad), রকেট, ব্যাংক। SR-এর হাতের জন্য sr_holding ধাপ ৬-এর পরে।
ALTER TABLE cash_ledger DROP CONSTRAINT IF EXISTS cash_ledger_account_check;
ALTER TABLE cash_ledger ADD CONSTRAINT cash_ledger_account_check
    CHECK (account IN ('cash', 'bkash', 'nagad', 'rocket', 'bank'));

-- ২) পেমেন্ট পদ্ধতি → অ্যাকাউন্ট। অচেনা পদ্ধতি (cheque, other ইত্যাদি) NULL — এগুলো ব্যাকফিলে
--    ঢোকে না, তুলনা রিপোর্টে আলাদা করে দেখানো হয়, আন্দাজে কোনো অ্যাকাউন্টে ধরা হয় না।
--    cheque → bank, other → cash (মালিকের সিদ্ধান্ত)। গ্রাহকের কাছ থেকে পাওয়া চেক ঢোকে না (নিচে)।
CREATE OR REPLACE FUNCTION cash_ledger_account_of(method text) RETURNS text AS $$
    SELECT CASE lower(btrim(coalesce(method, '')))
        WHEN 'cash'          THEN 'cash'
        WHEN 'bkash'         THEN 'bkash'
        WHEN 'nagad'         THEN 'nagad'
        WHEN 'rocket'        THEN 'rocket'
        WHEN 'bank'          THEN 'bank'
        WHEN 'bank_transfer' THEN 'bank'
        WHEN 'cheque'        THEN 'bank'   -- আমরা চেক দিলে ব্যাংক থেকে বেরোয়
        WHEN 'other'         THEN 'cash'
        ELSE NULL
    END
$$ LANGUAGE sql IMMUTABLE;

-- ৩) ব্যাকফিল। প্রতিটা সারি একই নিয়মে, যে নিয়মে পুরনো ক্যাশ কার্ড হিসাব করত
--    (শুধু নগদ নয়, প্রতিটা পদ্ধতি নিজের অ্যাকাউন্টে)।
DO $$
DECLARE
    since date := DATE '2026-12-01';
BEGIN
    -- নগদ বিক্রি: হাতে পাওয়া আসল নগদ (cash_received); credit বিক্রিতে শুধু নগদ-পাওয়া অংশ
    INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category,
                             source_table, source_id, revision, note)
    SELECT s.tenant_id, s.date, 'cash', 'in', x.amt, 'cash_sale',
           'sales_transactions', s.id::text, 1, 'ব্যাকফিল'
      FROM sales_transactions s
     CROSS JOIN LATERAL (SELECT CASE WHEN s.payment_method::text IN ('cash', 'credit')
                                     THEN COALESCE(s.cash_received, 0) ELSE 0 END AS amt) x
     WHERE s.date >= since AND x.amt > 0
    ON CONFLICT (tenant_id, source_table, source_id, revision)
        WHERE reverses_id IS NULL AND source_table IS NOT NULL DO NOTHING;

    -- SR-এর বাকি আদায় (rejected বাদে)
    INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category,
                             source_table, source_id, revision, note)
    SELECT c.tenant_id, (c.created_at AT TIME ZONE 'Asia/Dhaka')::date, a.acct, 'in', c.amount,
           'collection', 'collections', c.id::text, 1, 'ব্যাকফিল'
      FROM collections c
     CROSS JOIN LATERAL (SELECT cash_ledger_account_of(c.payment_mode) AS acct) a
     WHERE c.status <> 'rejected' AND a.acct IS NOT NULL AND c.amount > 0
       AND c.payment_mode <> 'cheque'   -- গ্রাহকের চেক ক্লিয়ার না হওয়া পর্যন্ত টাকা নয়
       AND (c.created_at AT TIME ZONE 'Asia/Dhaka')::date >= since
    ON CONFLICT (tenant_id, source_table, source_id, revision)
        WHERE reverses_id IS NULL AND source_table IS NOT NULL DO NOTHING;

    -- সরাসরি বাকি পরিশোধ (পদ্ধতি ফাঁকা থাকলে নগদ)
    INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category,
                             source_table, source_id, revision, note)
    SELECT p.tenant_id, p.payment_date, a.acct, 'in', p.amount,
           'credit_payment', 'credit_payments', p.id::text, 1, 'ব্যাকফিল'
      FROM credit_payments p
     CROSS JOIN LATERAL (SELECT cash_ledger_account_of(COALESCE(p.payment_method, 'cash')) AS acct) a
     WHERE a.acct IS NOT NULL AND p.amount > 0 AND p.payment_date >= since
       AND COALESCE(p.payment_method, 'cash') <> 'cheque'
    ON CONFLICT (tenant_id, source_table, source_id, revision)
        WHERE reverses_id IS NULL AND source_table IS NOT NULL DO NOTHING;

    -- SR-এর ঘাটতি নগদে পরিশোধ
    INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category,
                             source_table, source_id, revision, note)
    SELECT h.tenant_id, COALESCE(h.payment_date, (h.created_at AT TIME ZONE 'Asia/Dhaka')::date),
           'cash', 'in', h.amount, 'shortage_payment', 'shortage_payments', h.id::text, 1, 'ব্যাকফিল'
      FROM shortage_payments h
     WHERE h.payment_method::text = 'cash_paid' AND h.amount > 0
       AND COALESCE(h.payment_date, (h.created_at AT TIME ZONE 'Asia/Dhaka')::date) >= since
    ON CONFLICT (tenant_id, source_table, source_id, revision)
        WHERE reverses_id IS NULL AND source_table IS NOT NULL DO NOTHING;

    -- খরচ (পদ্ধতি ফাঁকা = নগদ, যেমন SR খরচ রিপোর্ট)।
    -- বাদ: ব্যাচ রাইট-অফ (টাকা বেরোয়নি, শুধু স্টকের ক্ষতি) এবং prepaid কিস্তি (টাকা আগেই বেরিয়েছে)।
    INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category,
                             source_table, source_id, revision, note)
    SELECT e.tenant_id, e.date, a.acct, 'out', e.amount,
           'expense', 'expenses', e.id::text, 1, 'ব্যাকফিল'
      FROM expenses e
     CROSS JOIN LATERAL (SELECT cash_ledger_account_of(COALESCE(e.payment_method, 'cash')) AS acct) a
     WHERE a.acct IS NOT NULL AND e.amount > 0 AND e.date >= since
       AND e.source IS DISTINCT FROM 'batch_writeoff'
       AND e.prepaid_expense_id IS NULL
       AND e.is_paid
       AND NOT EXISTS (SELECT 1 FROM expense_payments x WHERE x.expense_id = e.id AND x.voided_at IS NULL)
    ON CONFLICT (tenant_id, source_table, source_id, revision)
        WHERE reverses_id IS NULL AND source_table IS NOT NULL DO NOTHING;

    -- সাপ্লায়ার পেমেন্ট (void বাদে)
    INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category,
                             source_table, source_id, revision, note)
    SELECT p.tenant_id, (p.created_at AT TIME ZONE 'Asia/Dhaka')::date, a.acct, 'out', p.amount,
           'supplier_payment', 'supplier_payments', p.id::text, 1, 'ব্যাকফিল'
      FROM supplier_payments p
     CROSS JOIN LATERAL (SELECT cash_ledger_account_of(p.payment_method) AS acct) a
     WHERE p.voided_at IS NULL AND a.acct IS NOT NULL AND p.amount > 0
       AND (p.created_at AT TIME ZONE 'Asia/Dhaka')::date >= since
    ON CONFLICT (tenant_id, source_table, source_id, revision)
        WHERE reverses_id IS NULL AND source_table IS NOT NULL DO NOTHING;

    -- দেওয়া বেতন (status = paid)
    INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category,
                             source_table, source_id, revision, note)
    SELECT p.tenant_id, (COALESCE(p.paid_at, p.created_at) AT TIME ZONE 'Asia/Dhaka')::date, a.acct,
           'out', p.net_payable, 'salary', 'salary_payments', p.id::text, 1, 'ব্যাকফিল'
      FROM salary_payments p
     CROSS JOIN LATERAL (SELECT cash_ledger_account_of(p.payment_method) AS acct) a
     WHERE p.status = 'paid' AND a.acct IS NOT NULL AND p.net_payable > 0
       AND (COALESCE(p.paid_at, p.created_at) AT TIME ZONE 'Asia/Dhaka')::date >= since
    ON CONFLICT (tenant_id, source_table, source_id, revision)
        WHERE reverses_id IS NULL AND source_table IS NOT NULL DO NOTHING;

    -- অগ্রিম বেতন
    INSERT INTO cash_ledger (tenant_id, entry_date, account, direction, amount, category,
                             source_table, source_id, revision, note)
    SELECT v.tenant_id, v.advance_date, a.acct, 'out', v.amount,
           'salary_advance', 'salary_advances', v.id::text, 1, 'ব্যাকফিল'
      FROM salary_advances v
     CROSS JOIN LATERAL (SELECT cash_ledger_account_of(v.payment_method) AS acct) a
     WHERE a.acct IS NOT NULL AND v.amount > 0 AND v.advance_date >= since
    ON CONFLICT (tenant_id, source_table, source_id, revision)
        WHERE reverses_id IS NULL AND source_table IS NOT NULL DO NOTHING;
END $$;
