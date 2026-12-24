-- ============================================================
-- sr_product_commission_rates: tenant সামঞ্জস্য গার্ড (ডেটাবেস লেভেল)
-- ============================================================
-- সমস্যা: worker_id ও product_id আলাদা FK, তাই ডেটাবেস নিজে যাচাই করত না
-- যে দুটোই row-এর tenant_id-এর। যাচাই শুধু ব্যাকএন্ড কোডে ছিল।
-- সমাধান: ট্রিগার, যাতে কোডে ভুল হলেও ভুল ডেটা ঢুকতে না পারে।
-- যাচাই (২০২৬-১২-১০): বিদ্যমান ৮৬টা row-তে কোনো মিসম্যাচ নেই।
-- ============================================================

CREATE OR REPLACE FUNCTION public.sr_product_commission_tenant_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users u
     WHERE u.id = NEW.worker_id AND u.tenant_id = NEW.tenant_id
  ) THEN
    RAISE EXCEPTION 'worker % does not belong to tenant %', NEW.worker_id, NEW.tenant_id
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = NEW.product_id AND p.tenant_id = NEW.tenant_id
  ) THEN
    RAISE EXCEPTION 'product % does not belong to tenant %', NEW.product_id, NEW.tenant_id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sr_product_commission_tenant_guard
  ON public.sr_product_commission_rates;

CREATE TRIGGER trg_sr_product_commission_tenant_guard
  BEFORE INSERT OR UPDATE OF tenant_id, worker_id, product_id
  ON public.sr_product_commission_rates
  FOR EACH ROW
  EXECUTE FUNCTION public.sr_product_commission_tenant_guard();
