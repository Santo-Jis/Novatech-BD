-- ভুল পরিশোধ বাতিল: সারি মোছা হয় না, বাতিল হিসেবে থেকে যায়
ALTER TABLE expense_payments ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
ALTER TABLE expense_payments ADD COLUMN IF NOT EXISTS voided_by UUID;

CREATE OR REPLACE VIEW expense_cash WITH (security_invoker = true) AS
    SELECT e.tenant_id, e.id AS expense_id, COALESCE(e.paid_date, e.date) AS date, e.amount, e.payment_method
      FROM expenses e
     WHERE e.is_paid AND NOT EXISTS (SELECT 1 FROM expense_payments p WHERE p.expense_id = e.id AND p.voided_at IS NULL)
    UNION ALL
    SELECT tenant_id, expense_id, paid_date, amount, payment_method FROM expense_payments WHERE voided_at IS NULL;
