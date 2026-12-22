-- ============================================================
-- কোম্পানি আলাদা রাখা (multi-tenant isolation) — ধাপ ১
-- ✅ নতুন কোড ডিপ্লয়ের *আগে* চালান। পুরনো কোড চালু থাকা অবস্থায়ও নিরাপদ।
-- বারবার চালানো যায়।
-- ============================================================
BEGIN;

-- credit_settings: আগে id=1 হাতে বসানো হতো, তাই sequence পিছিয়ে থাকতে পারে
SELECT setval(pg_get_serial_sequence('public.credit_settings', 'id'),
              GREATEST((SELECT COALESCE(MAX(id), 0) FROM public.credit_settings), 1));

-- SKU / NID / employee code — পুরো সিস্টেমের বদলে কোম্পানির ভেতরে unique
CREATE UNIQUE INDEX IF NOT EXISTS products_tenant_sku_key        ON public.products (tenant_id, sku);
CREATE UNIQUE INDEX IF NOT EXISTS users_tenant_nid_key           ON public.users    (tenant_id, nid);
CREATE UNIQUE INDEX IF NOT EXISTS users_tenant_employee_code_key ON public.users    (tenant_id, employee_code);
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_sku_key;
ALTER TABLE public.users    DROP CONSTRAINT IF EXISTS users_nid_key;
ALTER TABLE public.users    DROP CONSTRAINT IF EXISTS users_employee_code_key;

-- কোম্পানিভিত্তিক কোড প্রিফিক্স
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS code_prefix VARCHAR(6);
-- বর্তমান মূল কোম্পানি আগের মতোই NTB থাকবে
UPDATE public.tenants SET code_prefix = 'NTB'
 WHERE id = '00000000-0000-0000-0000-000000000001' AND code_prefix IS NULL;

-- code_prefix খালি থাকলে Company ID (slug)-এর প্রথম ৬টা অক্ষর/সংখ্যা
CREATE OR REPLACE FUNCTION public.tenant_code_prefix(p_tenant_id uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
    SELECT COALESCE(
        (SELECT COALESCE(
                    NULLIF(code_prefix, ''),
                    NULLIF(UPPER(LEFT(REGEXP_REPLACE(slug, '[^A-Za-z0-9]', '', 'g'), 6)), ''))
           FROM tenants WHERE id = p_tenant_id),
        'CO');
$$;

CREATE OR REPLACE FUNCTION public.generate_customer_code(p_date date, p_tenant_id uuid)
RETURNS varchar LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_code VARCHAR(25);
BEGIN
    LOOP
        v_code := tenant_code_prefix(p_tenant_id) || '-C-' || TO_CHAR(p_date,'YY') || '-' ||
                  LPAD(FLOOR(RANDOM()*99999+1)::TEXT,5,'0') || '-' || TO_CHAR(p_date,'DD');
        EXIT WHEN NOT EXISTS (SELECT 1 FROM customers WHERE customer_code = v_code);
    END LOOP;
    RETURN v_code;
END;
$$;

CREATE OR REPLACE FUNCTION public.generate_employee_code(p_role user_role, p_join_date date, p_tenant_id uuid)
RETURNS varchar LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_role_code VARCHAR(4); v_code VARCHAR(25);
BEGIN
    v_role_code := CASE p_role
        WHEN 'admin' THEN 'AD' WHEN 'manager' THEN 'M'
        WHEN 'supervisor' THEN 'S' WHEN 'asm' THEN 'A'
        WHEN 'rsm' THEN 'R' WHEN 'accountant' THEN 'AC'
        WHEN 'worker' THEN 'W' ELSE 'U' END;
    LOOP
        v_code := tenant_code_prefix(p_tenant_id) || '-' || v_role_code || '-' || TO_CHAR(p_join_date,'YY') || '-' ||
                  LPAD(FLOOR(RANDOM()*99999+1)::TEXT,5,'0') || '-' || TO_CHAR(p_join_date,'DD');
        EXIT WHEN NOT EXISTS (SELECT 1 FROM users WHERE tenant_id = p_tenant_id AND employee_code = v_code);
    END LOOP;
    RETURN v_code;
END;
$$;

CREATE OR REPLACE FUNCTION public.generate_invoice_number(p_tenant_id uuid)
RETURNS varchar LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_invoice VARCHAR(50);
BEGIN
    LOOP
        v_invoice := tenant_code_prefix(p_tenant_id) || '-INV-' || TO_CHAR(NOW(),'YYYYMMDD') || '-' ||
                     LPAD(FLOOR(RANDOM()*99999+1)::TEXT,5,'0');
        EXIT WHEN NOT EXISTS (SELECT 1 FROM sales_transactions WHERE invoice_number = v_invoice);
    END LOOP;
    RETURN v_invoice;
END;
$$;

COMMIT;
