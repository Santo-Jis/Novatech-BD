-- ============================================================
-- products.expected_replace_pct — আনুমানিক রিপ্লেসমেন্ট হার (%)
-- ============================================================
-- উদ্দেশ্য: গ্যারান্টি পণ্যে কিছু অংশ রিপ্লেস হবেই। অ্যাডমিন একটা অনুমান বসায়, ফর্ম
-- "ঝুঁকি-সমন্বিত মার্জিন" দেখায়:  দাম − কেনা দাম − (কেনা দাম × হার ÷ ১০০)
-- (ধরা হয় রিপ্লেস হওয়া প্রতিটি নষ্ট পিসের কেনা দাম ক্ষতি — সাপ্লায়ার ফেরত নিলে আসল ক্ষতি কম)
--
-- NULL = সেট নেই | 0..100 = শতাংশ (২ দশমিক পর্যন্ত)
-- ⚠️ ব্যবসার ক্ষতির অনুমান — cost_price-এর মতোই শুধু admin/manager দেখে (ব্যাকএন্ডে strip করা)।
--
-- নিরাপত্তা: শুধু ADD COLUMN, NULLABLE, কোনো DEFAULT নেই → বিদ্যমান সারি ও পুরনো কোড অক্ষত,
-- টেবিল রিরাইট হয় না। আবার চালালেও নিরাপদ (IF NOT EXISTS / DROP CONSTRAINT IF EXISTS)।
-- ⚠️ ডেপ্লয়ের ক্রম: এই মাইগ্রেশন আগে, নতুন ব্যাকএন্ড কোড পরে।
-- ============================================================

ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS expected_replace_pct numeric(5,2);

ALTER TABLE public.products
    DROP CONSTRAINT IF EXISTS products_expected_replace_pct_check;
ALTER TABLE public.products
    ADD CONSTRAINT products_expected_replace_pct_check
    CHECK (expected_replace_pct IS NULL OR (expected_replace_pct >= 0 AND expected_replace_pct <= 100));

COMMENT ON COLUMN public.products.expected_replace_pct IS
    'আনুমানিক রিপ্লেসমেন্ট হার (%): NULL=সেট নেই। ঝুঁকি-সমন্বিত মার্জিনের জন্য। শুধু admin/manager দেখে।';
