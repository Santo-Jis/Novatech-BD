-- খরচের আংশিক পরিশোধ
CREATE TABLE IF NOT EXISTS expense_payments (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL,
    expense_id     UUID NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
    amount         NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    paid_date      DATE NOT NULL,
    payment_method VARCHAR NOT NULL DEFAULT 'cash',
    created_by     UUID,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_expense_payments_expense ON expense_payments (expense_id);
ALTER TABLE expense_payments ENABLE ROW LEVEL SECURITY;

-- খরচ বাবদ আসলে কবে কত টাকা গেছে
CREATE OR REPLACE VIEW expense_cash WITH (security_invoker = true) AS
    SELECT e.tenant_id, e.id AS expense_id, COALESCE(e.paid_date, e.date) AS date, e.amount, e.payment_method
      FROM expenses e
     WHERE e.is_paid AND NOT EXISTS (SELECT 1 FROM expense_payments p WHERE p.expense_id = e.id)
    UNION ALL
    SELECT tenant_id, expense_id, paid_date, amount, payment_method FROM expense_payments;
REVOKE ALL ON expense_cash FROM anon, authenticated;
