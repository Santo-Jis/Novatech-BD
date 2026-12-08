-- ধাপ ৬: দিন বন্ধ (day close) + বন্ধ দিন লক। পুনরায় চালালেও নিরাপদ (idempotent)।
CREATE TABLE IF NOT EXISTS cash_day_closes (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        UUID NOT NULL,
    close_date       DATE NOT NULL,
    account          TEXT NOT NULL CHECK (account IN ('cash','bkash','nagad','rocket','bank')),
    expected_balance NUMERIC(14,2) NOT NULL,          -- লেজার অনুযায়ী ওই দিন শেষের ব্যালেন্স
    counted_balance  NUMERIC(14,2),                   -- হাতে গুনে পাওয়া (ঐচ্ছিক)
    difference       NUMERIC(14,2),                   -- counted − expected
    note             TEXT,
    closed_by        UUID,
    closed_by_role   TEXT,
    closed_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, close_date, account)
);
CREATE INDEX IF NOT EXISTS idx_cash_day_closes_tenant_date ON cash_day_closes (tenant_id, close_date DESC);

-- দিন বন্ধের রেকর্ড বদলানো/মোছা যাবে না
CREATE OR REPLACE FUNCTION cash_day_closes_block_changes() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'cash_day_closes অপরিবর্তনীয় — % নিষিদ্ধ', TG_OP;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_cash_day_closes_immutable ON cash_day_closes;
CREATE TRIGGER trg_cash_day_closes_immutable BEFORE UPDATE OR DELETE ON cash_day_closes
    FOR EACH ROW EXECUTE FUNCTION cash_day_closes_block_changes();
DROP TRIGGER IF EXISTS trg_cash_day_closes_no_truncate ON cash_day_closes;
CREATE TRIGGER trg_cash_day_closes_no_truncate BEFORE TRUNCATE ON cash_day_closes
    FOR EACH STATEMENT EXECUTE FUNCTION cash_day_closes_block_changes();
ALTER TABLE cash_day_closes ENABLE ROW LEVEL SECURITY;

-- বন্ধ দিনে নতুন এন্ট্রি এলে সেটা আজকের তারিখে বসে (মূল তারিখ নোটে থাকে) — বন্ধ দিনের হিসাব কখনো বদলায় না।
CREATE OR REPLACE FUNCTION cash_ledger_lock_closed_days() RETURNS trigger AS $$
DECLARE last_close DATE;
BEGIN
    IF NEW.category = 'opening' THEN RETURN NEW; END IF;
    SELECT max(close_date) INTO last_close FROM cash_day_closes WHERE tenant_id = NEW.tenant_id;
    IF last_close IS NOT NULL AND NEW.entry_date <= last_close THEN
        NEW.note := COALESCE(NEW.note || ' ', '') || '[বন্ধ দিনের এন্ট্রি — মূল তারিখ ' || NEW.entry_date::text || ']';
        NEW.entry_date := (now() AT TIME ZONE 'Asia/Dhaka')::date;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_cash_ledger_lock_closed_days ON cash_ledger;
CREATE TRIGGER trg_cash_ledger_lock_closed_days BEFORE INSERT ON cash_ledger
    FOR EACH ROW EXECUTE FUNCTION cash_ledger_lock_closed_days();
