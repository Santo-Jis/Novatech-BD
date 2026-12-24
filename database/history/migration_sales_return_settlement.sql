-- ============================================================
-- Accounting Phase 3b — বিক্রয় ফেরতের নিষ্পত্তি (বাকি কমানো / নগদ ফেরত / পরের বিক্রয়ে সমন্বয়)
-- বারবার চালালেও সমস্যা নেই (idempotent)। বিদ্যমান ডেটা বদলায় না; শুধু নতুন কলাম ও একটি নতুন ক্যাশ-ক্যাটাগরি।
-- ============================================================

ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS settled_at       TIMESTAMPTZ;
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS settled_by       UUID;
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS settle_due       NUMERIC(14,2);   -- কাস্টমারের বাকি থেকে কাটা
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS settle_cash      NUMERIC(14,2);   -- নগদ/বিকাশ ইত্যাদিতে ফেরত
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS settle_credit    NUMERIC(14,2);   -- কাস্টমারের ক্রেডিট ব্যালেন্সে (পরের বিক্রয়ে সমন্বয়)
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS settle_method    VARCHAR(20);
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS settle_conditions JSONB;          -- প্রতিটি পণ্যের ভালো/নষ্ট সংখ্যা
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS settle_good_cost NUMERIC(14,2);   -- ভালো মালের কেনা দাম (স্টকে ফেরত)
ALTER TABLE return_requests ADD COLUMN IF NOT EXISTS settle_note      TEXT;

ALTER TABLE cash_ledger DROP CONSTRAINT IF EXISTS cash_ledger_category_check;
ALTER TABLE cash_ledger ADD CONSTRAINT cash_ledger_category_check CHECK (category IN (
    'cash_sale', 'collection', 'credit_payment', 'shortage_payment',
    'expense', 'supplier_payment', 'salary', 'salary_advance',
    'opening', 'adjustment', 'sr_settlement',
    'person_lend', 'person_repay',
    'sales_refund'));
