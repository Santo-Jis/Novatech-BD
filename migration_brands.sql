-- ============================================================
-- brands — ব্র্যান্ডের নির্দিষ্ট তালিকা + ব্র্যান্ড→কোম্পানি (সাপ্লায়ার) সংযোগ
-- ============================================================
-- সমস্যা: products.brand ছিল সাধারণ টেক্সট, তাই "Cico Tech" / "CiCo Tech" / "Cico tech "
-- আলাদা ব্র্যান্ড গণ্য হতো, আর ব্র্যান্ডের সাথে কোনো কোম্পানি জোড়া ছিল না।
--
-- সমাধান:
--   • brands: প্রতি tenant-এ নাম অনন্য — বড়/ছোট হাত, শেষের/মাঝের বাড়তি স্পেস ধর্তব্য নয়
--   • brands.supplier_id → suppliers: এই ব্র্যান্ডের কোম্পানি (ক্লেইম/ফেরতের গন্তব্য)
--   • products.brand_id → brands; পুরনো টেক্সট products.brand থেকে যায় (পুরনো কোড/রিপোর্ট না ভাঙতে),
--     এখন থেকে সেটা সবসময় brands.name-এর সঠিক বানান ধরে রাখে
--
-- নিরাপত্তা: ADD COLUMN/CREATE IF NOT EXISTS, আবার চালালেও নিরাপদ।
-- ⚠️ ডেপ্লয়ের ক্রম: এই মাইগ্রেশন (স্কিমা + ব্যাকফিল) আগে, নতুন ব্যাকএন্ড কোড পরে।
-- ============================================================

-- ── ১. স্কিমা ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.brands (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
    name        VARCHAR(120) NOT NULL CHECK (btrim(name) <> ''),
    supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    updated_at  TIMESTAMPTZ DEFAULT NOW()
);
-- অনন্যতার চাবি: ছোট হাত + বাড়তি স্পেস ভাঁজ করা (brand.service.js-এর brandKey-এর সাথে হুবহু মিলতে হবে)
CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_tenant_name
    ON public.brands (tenant_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
CREATE INDEX IF NOT EXISTS idx_brands_supplier ON public.brands (supplier_id);
ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;   -- suppliers/supplier_products-এর মতোই: ব্যাকএন্ড ছাড়া সরাসরি API-তে নয়

ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS brand_id UUID REFERENCES public.brands(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_products_brand_id ON public.products (brand_id);

-- ── ২. ব্যাকফিল: বিদ্যমান ব্র্যান্ড টেক্সট → brands, এক বানানে ──────────
-- সঠিক নাম = ওই ব্র্যান্ডে সবচেয়ে বেশি পণ্যে যে বানান আছে (সমান হলে বর্ণানুক্রমে আগেরটা)।
-- পরে ব্র্যান্ড-পাতা থেকে নাম বদলানো যায়।
WITH norm AS (
    SELECT tenant_id,
           regexp_replace(btrim(brand), '\s+', ' ', 'g')                 AS clean,
           lower(regexp_replace(btrim(brand), '\s+', ' ', 'g'))          AS k
    FROM public.products
    WHERE brand IS NOT NULL AND btrim(brand) <> ''
),
counted AS (SELECT tenant_id, k, clean, count(*) AS c FROM norm GROUP BY 1, 2, 3),
canon AS (
    SELECT DISTINCT ON (tenant_id, k) tenant_id, clean
    FROM counted ORDER BY tenant_id, k, c DESC, clean
)
INSERT INTO public.brands (tenant_id, name)
SELECT tenant_id, left(clean, 120) FROM canon
ON CONFLICT DO NOTHING;

UPDATE public.products p
   SET brand_id = b.id, brand = b.name
  FROM public.brands b
 WHERE b.tenant_id = p.tenant_id
   AND lower(regexp_replace(btrim(b.name), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(p.brand), '\s+', ' ', 'g'))
   AND p.brand IS NOT NULL AND btrim(p.brand) <> ''
   AND (p.brand_id IS DISTINCT FROM b.id OR p.brand IS DISTINCT FROM b.name);
