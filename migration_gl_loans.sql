-- ============================================================
-- Accounting Phase 4g — "ব্যক্তির কাছ থেকে নেওয়া ধার" (আমাদের দেনা)
-- বারবার চালালেও সমস্যা নেই (idempotent)। বিদ্যমান ডেটা বদলায় না।
--
-- ১) gl_person_entries.entry_type-এ borrow (ধার নেওয়া), payback (ফেরত দেওয়া), opening_due (শুরুর দেনা)
-- ২) cash_ledger.category-তে person_borrow (নগদ ঢুকল), person_payback (নগদ বেরোল)
-- ৩) নতুন অ্যাকাউন্ট 2510 "ব্যক্তির কাছ থেকে নেওয়া ধার" (দায়)
-- ============================================================

ALTER TABLE gl_person_entries ALTER COLUMN entry_type TYPE VARCHAR(20);   -- 'opening_due' ১০ অক্ষরের বেশি
ALTER TABLE gl_person_entries DROP CONSTRAINT IF EXISTS gl_person_entries_entry_type_check;
ALTER TABLE gl_person_entries ADD CONSTRAINT gl_person_entries_entry_type_check
    CHECK (entry_type IN ('opening', 'lend', 'repay', 'borrow', 'payback', 'opening_due'));

ALTER TABLE cash_ledger DROP CONSTRAINT IF EXISTS cash_ledger_category_check;
ALTER TABLE cash_ledger ADD CONSTRAINT cash_ledger_category_check CHECK (category IN (
    'cash_sale', 'collection', 'credit_payment', 'shortage_payment',
    'expense', 'supplier_payment', 'salary', 'salary_advance',
    'opening', 'adjustment', 'sr_settlement',
    'person_lend', 'person_repay',
    'sales_refund',
    'person_borrow', 'person_payback'));

INSERT INTO gl_accounts (tenant_id, code, name_bn, name_en, type, normal_side, parent_id, is_group, is_system)
SELECT a.tenant_id, '2510', 'ব্যক্তির কাছ থেকে নেওয়া ধার', 'Loans from Persons', a.type, a.normal_side, a.id, FALSE, TRUE
  FROM gl_accounts a
 WHERE a.code = '2000'
ON CONFLICT (tenant_id, code) DO NOTHING;
