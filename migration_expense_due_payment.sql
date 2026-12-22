-- নির্দিষ্ট মাসিক খরচ আগে "বকেয়া" থাকবে; পরিশোধ করলে তবেই নগদ থেকে কাটবে।
-- পুরনো সব সারি "পরিশোধিত" থাকে, তাই আগের হিসাব বদলায় না।
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS is_paid BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS paid_date DATE;
CREATE INDEX IF NOT EXISTS idx_expenses_unpaid ON expenses (tenant_id, date) WHERE NOT is_paid;
