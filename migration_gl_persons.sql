-- ============================================================
-- Accounting Phase 3 — "ব্যক্তির পাওনা" (ব্যক্তি / SR / Ex-SR-কে ধার ও ফেরত)
-- বারবার চালালেও সমস্যা নেই (idempotent)। বিদ্যমান ডেটা বদলায় না।
--
-- ১) gl_persons         — যাদের কাছে ব্যবসার টাকা পাওনা
-- ২) gl_person_entries  — শুরুর বাকি / ধার দেওয়া / ফেরত নেওয়া (বাতিল হলে voided_at)
-- ৩) cash_ledger.category-তে person_lend (ধার দেওয়া), person_repay (ফেরত পাওয়া) যোগ
-- ============================================================

CREATE TABLE IF NOT EXISTS gl_persons (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    name        VARCHAR(120) NOT NULL,
    kind        VARCHAR(10)  NOT NULL DEFAULT 'person' CHECK (kind IN ('person', 'sr', 'ex_sr')),
    phone       VARCHAR(30),
    note        TEXT,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_by  UUID REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_gl_persons_name ON gl_persons (tenant_id, lower(name));

CREATE TABLE IF NOT EXISTS gl_person_entries (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL REFERENCES tenants(id),
    person_id      UUID NOT NULL REFERENCES gl_persons(id),
    entry_date     DATE NOT NULL,
    entry_type     VARCHAR(10) NOT NULL CHECK (entry_type IN ('opening', 'lend', 'repay')),
    amount         NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    account        VARCHAR(20),                 -- cash/bkash/... (opening-এ খালি)
    note           TEXT,
    cash_ledger_id UUID REFERENCES cash_ledger(id),
    created_by     UUID REFERENCES users(id),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    voided_at      TIMESTAMPTZ,
    voided_by      UUID REFERENCES users(id),
    void_reason    TEXT
);
CREATE INDEX IF NOT EXISTS idx_gl_person_entries_person ON gl_person_entries (tenant_id, person_id, entry_date);

ALTER TABLE gl_persons         ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_person_entries  ENABLE ROW LEVEL SECURITY;

ALTER TABLE cash_ledger DROP CONSTRAINT IF EXISTS cash_ledger_category_check;
ALTER TABLE cash_ledger ADD CONSTRAINT cash_ledger_category_check CHECK (category IN (
    'cash_sale', 'collection', 'credit_payment', 'shortage_payment',
    'expense', 'supplier_payment', 'salary', 'salary_advance',
    'opening', 'adjustment', 'sr_settlement',
    'person_lend', 'person_repay'));

-- ৪) যেসব tenant-এর Chart of Accounts আগেই তৈরি, তাদের জন্য 1440 অ্যাকাউন্ট (নতুন tenant ডিফল্টেই পায়)
INSERT INTO gl_accounts (tenant_id, code, name_bn, name_en, type, normal_side, parent_id, is_group, is_system)
SELECT a.tenant_id, '1440', 'ব্যক্তি/SR-এর কাছে পাওনা', 'Receivable from Persons/SRs', a.type, a.normal_side, a.id, FALSE, TRUE
  FROM gl_accounts a
 WHERE a.code = '1100'
ON CONFLICT (tenant_id, code) DO NOTHING;
