-- ============================================================
-- কাস্টমার বিলের চেয়ে কম নগদ দিলে — "ছাড়" (ম্যানেজার অনুমোদন সহ)
-- ============================================================
-- বাকি রাখার পথ আগে থেকেই আছে ("আংশিক" পেমেন্ট, ক্রেডিট লিমিটের ভেতরে)।
-- এই migration শুধু "ছাড়" পথটার জন্য কলাম যোগ করে।
--
-- বিক্রির সারিতে:
--   net_amount    = আসল বিল (যেমন ১৩৩৫)         — অনুমোদনের আগে বদলায় না
--   cash_received = আসলে হাতে পাওয়া নগদ (১৩০০)  — তাই সেটলমেন্টে নগদ মেলে
--   short_discount = ছাড়ের অঙ্ক (৩৫)
--   short_discount_status = pending | approved | rejected
--     approved → net_amount/discount_amount থেকে ছাড় বাদ/যোগ হয় (রিপোর্ট ঠিক হয়)
--     rejected → অঙ্কটা SR-এর নগদ ঘাটতি (cash_mismatch) হিসেবে তার বকেয়ায় যোগ হয়
-- সীমা ও চালু/বন্ধ: নিচের system_settings সারিগুলো (অ্যাডমিন Settings থেকে বদলায়)
-- ============================================================

ALTER TABLE sales_transactions
  ADD COLUMN IF NOT EXISTS short_discount             NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS short_discount_status      VARCHAR(20),
  ADD COLUMN IF NOT EXISTS short_discount_reason      TEXT,
  ADD COLUMN IF NOT EXISTS short_discount_reviewed_by UUID,
  ADD COLUMN IF NOT EXISTS short_discount_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS short_discount_review_note TEXT;

ALTER TABLE sales_transactions
  DROP CONSTRAINT IF EXISTS chk_short_discount_status;
ALTER TABLE sales_transactions
  ADD CONSTRAINT chk_short_discount_status
  CHECK (short_discount_status IS NULL OR short_discount_status IN ('pending','approved','rejected'));

-- ম্যানেজারের "অনুমোদনের অপেক্ষায়" তালিকা দ্রুত আনার জন্য
CREATE INDEX IF NOT EXISTS idx_sales_short_discount_pending
  ON sales_transactions (tenant_id, created_at DESC)
  WHERE short_discount_status = 'pending';

-- ── সেটিংস (প্রতিটি tenant-এর জন্য ডিফল্ট; অ্যাডমিন Settings থেকে বদলাবে) ─────────
-- short_discount_enabled       : মাস্টার সুইচ, ডিফল্ট 'false' (বন্ধ) — অ্যাডমিন চালু করলে তবেই SR ছাড় চাইতে পারবে
-- short_discount_round_step    : বিলকে শুধু নিচের নিকটতম এই ধাপের গুণিতক পর্যন্ত নামানো যায় (ডিফল্ট ৫০; ০ = নিয়ম বন্ধ)
--                                ৪০৫০ → ছাড় নেই, ৪০৭০ → সর্বোচ্চ ২০, ৪০৯৯ → সর্বোচ্চ ৪৯
-- max_short_discount           : অতিরিক্ত ফ্ল্যাট ৳ সীমা (০ = নেই)
-- max_short_discount_pct       : বিলের সর্বোচ্চ কত % (ডিফল্ট ১; ০ = নেই) — বিল ছোট হলে ছাড়ও ছোট: ৪০৪০ → ৪০, ১০৪০ → ১০
-- short_discount_profit_share_pct : ছাড় এই বিক্রির মোট লাভের সর্বোচ্চ কত % (ডিফল্ট ৫০; শুধু সার্ভারে হিসাব, কাউকে দেখানো হয় না)
-- তিনটা সীমার (রাউন্ড-অঙ্ক, ফ্ল্যাট, %) ছোটটাই খাটে (পূর্ণ টাকায় নিচে); তার উপর গোপন লাভ-সীমা।
INSERT INTO system_settings (key, value, description, tenant_id)
SELECT d.key, d.value, d.description, t.id
FROM tenants t
CROSS JOIN (VALUES
  ('short_discount_enabled',          'false', 'কম নগদে ছাড়ের সুবিধা চালু (true) / বন্ধ (false)'),
  ('short_discount_round_step',       '50',    'বিলকে নিচের নিকটতম এই ধাপের গুণিতক পর্যন্ত নামানো যায় (০ = নিয়ম বন্ধ)'),
  ('max_short_discount',              '0',     'কম নগদে ছাড়ের অতিরিক্ত ফ্ল্যাট সীমা, প্রতি বিক্রিতে ৳ (০ = নেই)'),
  ('max_short_discount_pct',          '1',     'কম নগদে ছাড় বিলের সর্বোচ্চ কত % (০ = নেই)'),
  ('short_discount_profit_share_pct', '50',    'কম নগদে ছাড় এই বিক্রির মোট লাভের সর্বোচ্চ কত %')
) AS d(key, value, description)
WHERE NOT EXISTS (
  SELECT 1 FROM system_settings s WHERE s.key = d.key AND s.tenant_id = t.id
);
