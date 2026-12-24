-- ============================================================
-- products.supplier_refund_pct — সাপ্লায়ার নষ্ট মালের কত % ফেরত/বদলে দেয়
-- ============================================================
-- উদ্দেশ্য: "রিপ্লেসের সম্ভাব্য ক্ষতি" এতদিন নষ্ট পিসের পুরো কেনা দাম ধরত। সাপ্লায়ার নষ্ট মাল
-- ফেরত নিলে বা বদলে দিলে আসল ক্ষতি কম। হিসাব:
--   নিট ক্ষতি = কেনা দাম × রিপ্লেস% × (১ − সাপ্লায়ার ফেরত% ÷ ১০০)
-- NULL = সেট নেই (০% ধরা হয়, অর্থাৎ পুরো ক্ষতি) | ০..১০০ = শতাংশ
-- ⚠️ ব্যবসার ক্ষতির অনুমান — cost_price-এর মতোই শুধু admin/manager দেখে।
-- নিরাপত্তা: শুধু ADD COLUMN, NULLABLE, কোনো DEFAULT নেই; আবার চালালেও নিরাপদ।
-- ⚠️ ডেপ্লয়ের ক্রম: এই মাইগ্রেশন আগে, নতুন ব্যাকএন্ড কোড পরে।
-- ============================================================
ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS supplier_refund_pct numeric(5,2);
ALTER TABLE public.products
    DROP CONSTRAINT IF EXISTS products_supplier_refund_pct_check;
ALTER TABLE public.products
    ADD CONSTRAINT products_supplier_refund_pct_check
    CHECK (supplier_refund_pct IS NULL OR (supplier_refund_pct >= 0 AND supplier_refund_pct <= 100));
COMMENT ON COLUMN public.products.supplier_refund_pct IS
    'সাপ্লায়ার নষ্ট মালের কত % ফেরত/বদলে দেয়: NULL=সেট নেই (০% ধরা হয়)। শুধু admin/manager দেখে।';
