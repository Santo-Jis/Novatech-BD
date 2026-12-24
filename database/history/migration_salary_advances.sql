-- অগ্রিম বেতন (salary advance)। বারবার চালালেও সমস্যা নেই।
CREATE TABLE IF NOT EXISTS salary_advances (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL REFERENCES tenants(id),
    worker_id      UUID NOT NULL REFERENCES users(id),
    amount         NUMERIC NOT NULL CHECK (amount > 0),
    advance_date   DATE NOT NULL,
    month          INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    year           INTEGER NOT NULL,
    payment_method VARCHAR NOT NULL DEFAULT 'cash',
    note           TEXT,
    created_by     UUID REFERENCES users(id),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_salary_advances_worker_month ON salary_advances (worker_id, year, month);
-- অন্য টেবিলের মতো: RLS চালু, policy নেই (শুধু backend পড়তে/লিখতে পারবে)
ALTER TABLE salary_advances ENABLE ROW LEVEL SECURITY;

ALTER TABLE salary_payments ADD COLUMN IF NOT EXISTS advance_deducted        NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE salary_payments ADD COLUMN IF NOT EXISTS advance_carried_to_dues NUMERIC NOT NULL DEFAULT 0;
