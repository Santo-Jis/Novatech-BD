-- ============================================================
-- গ্যারান্টি-নীতি: পণ্যের মেয়াদ + রিপ্লেস রিকোয়েস্টের প্রমাণ/যাচাই রেকর্ড
-- ============================================================
-- ব্যবসার নিয়ম: গ্যারান্টির মেয়াদ গোনা হয় দোকানদারের গ্রাহকের কাছে বিক্রির তারিখ থেকে (যেটা
-- সিস্টেমে নেই, বেশিরভাগ ক্ষেত্রে মুখের কথা)। তাই সিস্টেম তারিখ প্রমাণ করে না; সে যা জানে
-- (নন-গ্যারান্টি, কেনা-পরিমাণ, আমাদের বিক্রির তারিখ) তা কঠোরভাবে যাচাই করে, আর প্রমাণের মান
-- (কার্ড/মৌখিক) রেকর্ড করে ম্যানেজারের হাতে ছাড়ে।
--
-- products.warranty_months:
--     NULL = নীতি সেট নেই (রিপ্লেস চলে, তবে ম্যানেজার সতর্কতা দেখেন)
--     0    = নন-গ্যারান্টি (রিপ্লেস চলে না)
--     1..120 = গ্যারান্টির মেয়াদ, মাসে
-- return_requests.proof_type     : 'card' (কার্ডে তারিখ) | 'verbal' (মুখের কথা)
-- return_requests.shop_sale_date : কার্ডের তারিখ (শুধু proof_type='card')
-- return_requests.warranty_check : যাচাইয়ের ফল (স্ন্যাপশট, অডিটের জন্য)
--
-- নিরাপত্তা:
--   - শুধু ADD COLUMN, সবই NULLABLE, কোনো DEFAULT নেই → বিদ্যমান সারি ও পুরনো কোড অক্ষত,
--     টেবিল রিরাইট হয় না। পুরনো রিটার্ন-সারিতে সব NULL থাকবে (নিয়ম প্রযোজ্য ছিল না)।
--   - IF NOT EXISTS → আবার চালালেও নিরাপদ।
--
-- ⚠️ ডেপ্লয়ের ক্রম: এই মাইগ্রেশন আগে, নতুন ব্যাকএন্ড কোড পরে।
--    (নতুন কোড এই কলামে লেখে/পড়ে; কলাম না থাকলে রিটার্ন জমা ও পণ্য তৈরি/আপডেট ব্যর্থ হবে।)
-- ============================================================

ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS warranty_months smallint;

ALTER TABLE public.products
    DROP CONSTRAINT IF EXISTS products_warranty_months_check;
ALTER TABLE public.products
    ADD CONSTRAINT products_warranty_months_check
    CHECK (warranty_months IS NULL OR (warranty_months >= 0 AND warranty_months <= 120));

ALTER TABLE public.return_requests
    ADD COLUMN IF NOT EXISTS proof_type     varchar(10),
    ADD COLUMN IF NOT EXISTS shop_sale_date date,
    ADD COLUMN IF NOT EXISTS warranty_check jsonb;

ALTER TABLE public.return_requests
    DROP CONSTRAINT IF EXISTS return_requests_proof_type_check;
ALTER TABLE public.return_requests
    ADD CONSTRAINT return_requests_proof_type_check
    CHECK (proof_type IS NULL OR proof_type IN ('card', 'verbal'));

COMMENT ON COLUMN public.products.warranty_months IS
    'গ্যারান্টির মেয়াদ (মাস): NULL=নীতি সেট নেই, 0=নন-গ্যারান্টি (রিপ্লেস নয়), N=N মাস';
COMMENT ON COLUMN public.return_requests.proof_type IS
    'গ্যারান্টি-রিপ্লেসে প্রমাণের ধরন: card=কার্ডে তারিখ, verbal=মুখের কথা';
COMMENT ON COLUMN public.return_requests.warranty_check IS
    'গ্যারান্টি-নীতি যাচাইয়ের ফল (প্রতি পণ্যের স্ট্যাটাস/কারণ/ব্যতিক্রম) — অডিট স্ন্যাপশট';
