-- ধাপ ৭: SR-এর হাতে থাকা নগদ (sr_holding)। বারবার চালানো নিরাপদ।
-- ১) স্কিমা: worker_id কলাম, নতুন অ্যাকাউন্ট sr_holding, নতুন ক্যাটাগরি sr_settlement
ALTER TABLE cash_ledger ADD COLUMN IF NOT EXISTS worker_id UUID;
CREATE INDEX IF NOT EXISTS idx_cash_ledger_worker ON cash_ledger (tenant_id, worker_id) WHERE worker_id IS NOT NULL;

ALTER TABLE cash_ledger DROP CONSTRAINT IF EXISTS cash_ledger_account_check;
ALTER TABLE cash_ledger ADD CONSTRAINT cash_ledger_account_check
  CHECK (account IN ('cash','bkash','nagad','rocket','bank','sr_holding'));

ALTER TABLE cash_ledger DROP CONSTRAINT IF EXISTS cash_ledger_category_check;
ALTER TABLE cash_ledger ADD CONSTRAINT cash_ledger_category_check
  CHECK (category IN ('cash_sale','collection','credit_payment','shortage_payment','expense','supplier_payment','salary','salary_advance','opening','adjustment','sr_settlement'));

ALTER TABLE cash_day_closes DROP CONSTRAINT IF EXISTS cash_day_closes_account_check;
ALTER TABLE cash_day_closes ADD CONSTRAINT cash_day_closes_account_check
  CHECK (account IN ('cash','bkash','nagad','rocket','bank','sr_holding'));
