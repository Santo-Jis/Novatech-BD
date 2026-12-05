-- ক্যাশ লেজার (ধাপ ১)। বারবার চালালেও সমস্যা নেই।
-- প্রতিটা নগদ ঢোকা/বেরোনো একটা সারি। সারি কখনো বদলায় না/মোছা যায় না —
-- ভুল হলে উল্টো এন্ট্রি (reverses_id) আর দরকারে নতুন সঠিক এন্ট্রি (revision + 1)।
-- ব্যালেন্স = SUM(in) − SUM(out)। এই ধাপে কোনো পুরনো কোড/কার্ড বদলায় না।

CREATE TABLE IF NOT EXISTS cash_ledger (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(id),
    entry_date   DATE NOT NULL,                       -- লেনদেন যেদিন হয়েছে (Asia/Dhaka)
    account      VARCHAR NOT NULL DEFAULT 'cash',     -- ভবিষ্যতে bkash/bank/sr_holding
    direction    VARCHAR(3) NOT NULL CHECK (direction IN ('in', 'out')),
    amount       NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    category     VARCHAR NOT NULL CHECK (category IN (
                    'cash_sale', 'collection', 'credit_payment', 'shortage_payment',
                    'expense', 'supplier_payment', 'salary', 'salary_advance',
                    'opening', 'adjustment')),
    source_table VARCHAR,                             -- কোন মূল টেবিল থেকে
    source_id    TEXT,                                -- সেই টেবিলের সারির id
    revision     INTEGER NOT NULL DEFAULT 1,          -- একই উৎসের সংশোধিত এন্ট্রি হলে বাড়ে
    reverses_id  UUID REFERENCES cash_ledger(id),     -- উল্টো এন্ট্রি হলে কোনটাকে উল্টাচ্ছে
    note         TEXT,
    created_by   UUID REFERENCES users(id),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT cash_ledger_source_pair CHECK ((source_table IS NULL) = (source_id IS NULL))
);

-- একই উৎস একই revision-এ দুইবার গোনা যাবে না (উল্টো এন্ট্রি বাদে)
CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_ledger_source_revision
    ON cash_ledger (tenant_id, source_table, source_id, revision)
    WHERE reverses_id IS NULL AND source_table IS NOT NULL;

-- একটা এন্ট্রি সর্বোচ্চ একবার উল্টানো যায়
CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_ledger_reverses
    ON cash_ledger (reverses_id) WHERE reverses_id IS NOT NULL;

-- প্রতি tenant/account-এ opening একটাই
CREATE UNIQUE INDEX IF NOT EXISTS uq_cash_ledger_opening
    ON cash_ledger (tenant_id, account) WHERE category = 'opening' AND reverses_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_cash_ledger_tenant_date ON cash_ledger (tenant_id, account, entry_date);
CREATE INDEX IF NOT EXISTS idx_cash_ledger_source      ON cash_ledger (tenant_id, source_table, source_id);

-- সারি বদলানো/মোছা নিষিদ্ধ
CREATE OR REPLACE FUNCTION cash_ledger_block_changes() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'cash_ledger-এর সারি বদলানো বা মোছা যায় না — উল্টো এন্ট্রি দিন';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_cash_ledger_immutable ON cash_ledger;
CREATE TRIGGER trg_cash_ledger_immutable
    BEFORE UPDATE OR DELETE ON cash_ledger
    FOR EACH ROW EXECUTE FUNCTION cash_ledger_block_changes();

-- পুরো টেবিল TRUNCATE করাও নিষিদ্ধ
DROP TRIGGER IF EXISTS trg_cash_ledger_no_truncate ON cash_ledger;
CREATE TRIGGER trg_cash_ledger_no_truncate
    BEFORE TRUNCATE ON cash_ledger
    FOR EACH STATEMENT EXECUTE FUNCTION cash_ledger_block_changes();

-- অন্য টেবিলের মতো: RLS চালু, policy নেই (শুধু backend পড়তে/লিখতে পারবে)
ALTER TABLE cash_ledger ENABLE ROW LEVEL SECURITY;
