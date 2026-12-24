-- ============================================================
-- migration_drop_duplicate_indexes.sql
--
-- সমস্যা: Supabase linter (0009_duplicate_index) ১৮ জোড়া হুবহু-একই ইনডেক্স পেয়েছে।
-- প্রতিটি INSERT/UPDATE/DELETE-এ প্রতিটি ইনডেক্সই আপডেট হয়, তাই ডুপ্লিকেট = বিনা লাভে দ্বিগুণ
-- লেখা-খরচ + বাড়তি ডিস্ক ও ক্যাশ। (ডেটা বাড়লে এই খরচ বাড়ে; এখন ছোট ডেটায় সামান্য।)
--
-- নিরাপত্তা (এই ফাইল নিজেই যাচাই করে — কোনো শর্ত না মিললে পুরোটা abort, কিছুই বদলায় না):
--   ১. যেটা রাখা হবে (keep) সেটা অবশ্যই আছে;
--   ২. keep ও drop-এর সংজ্ঞা (কলাম, ক্রম, UNIQUE, শর্ত) হুবহু এক — শুধু নাম আলাদা;
--   ৩. কোনো FOREIGN KEY drop-করা ইনডেক্সের উপর নির্ভর করে না;
--   ৪. idempotent: আগেই মুছে থাকলে চুপচাপ এড়িয়ে যায় — দুবার চালালেও ক্ষতি নেই।
--
-- কোনটা রাখা হয়েছে: (ক) constraint-এর অংশ হলে সেটা; (খ) রিপোর অন্য .sql ফাইল যেটা বানায়
-- (যাতে সেই ফাইল আবার চালালে ডুপ্লিকেট ফিরে না আসে); (গ) নইলে বেশি ব্যবহৃত বা যেকোনো একটা।
-- একই সংজ্ঞার দুই ইনডেক্সের মধ্যে প্ল্যানার যেকোনোটা বেছে নেয়, তাই "scans" সংখ্যা দেখে
-- ভুল সিদ্ধান্ত নেওয়ার কিছু নেই — যেটাই থাকুক, কুয়েরির কাজ একই।
--
-- ⚠️ প্রথমে staging-এ চালান। কোনো ইনডেক্স কখনো কোডে নাম ধরে ব্যবহৃত হয় না (ON CONSTRAINT / hint
-- নেই — যাচাই করা হয়েছে)। রোলব্যাক: নিচের "ROLLBACK" অংশে প্রতিটির CREATE আছে।
-- ============================================================

DO $$
DECLARE
    r        record;
    drop_oid oid;
    keep_oid oid;
    drop_def text;
    keep_def text;
    dropped  int := 0;
BEGIN
    FOR r IN
        SELECT * FROM (VALUES
            -- (টেবিল,                    মুছবো,                                রাখবো,                              ধরন)
            ('commission',               'commission_user_date_type_unique',    'commission_user_id_date_type_key', 'constraint'),
            ('credit_reminder_logs',     'idx_credit_reminder_customer',        'idx_credit_reminder_logs_cust_sent','index'),
            ('customer_edit_requests',   'idx_customer_edit_requests_customer', 'idx_customer_edit_req_customer',   'index'),
            ('customer_order_requests',  'idx_cor_assigned',                    'idx_order_requests_assigned',      'index'),
            ('customer_order_requests',  'idx_cor_customer_status_created',     'idx_order_requests_customer_status','index'),
            ('customer_order_requests',  'idx_cor_customer',                    'idx_order_requests_customer',      'index'),
            ('customer_order_requests',  'idx_cor_status',                      'idx_cor_status_created',           'index'),
            ('customer_order_requests',  'idx_order_requests_status',           'idx_cor_status_created',           'index'),
            ('customer_portal_devices',  'idx_cpd_customer_active',             'idx_cpd_active',                   'index'),
            ('customer_portal_tokens',   'idx_cpt_token',                       'idx_portal_tokens_token',          'index'),
            ('customer_return_requests', 'idx_crr_created',                     'idx_crr_created_at',               'index'),
            ('customer_return_requests', 'idx_crr_customer_id',                 'idx_crr_customer',                 'index'),
            ('customer_return_requests', 'idx_return_requests_status',          'idx_crr_status',                   'index'),
            ('customer_return_requests', 'idx_crr_type',                        'idx_return_requests_type',         'index'),
            ('customers',                'idx_customers_route_id',              'idx_customers_route',              'index'),
            ('sales_transactions',       'idx_sales_tenant_date',               'idx_sales_transactions_tenant_date','index'),
            ('sr_stock_ledger',          'idx_ledger_worker_product',           'idx_sr_stock_ledger_worker',       'index'),
            ('tenant_seats',             'idx_tenant_seats_tenant',             'idx_tenant_seats_tenant_id',       'index'),
            ('tenant_seats',             'uq_tenant_seats_tenant_role',         'tenant_seats_tenant_id_role_key',  'index')
        ) AS t(tbl, drop_name, keep_name, kind)
    LOOP
        drop_oid := to_regclass('public.' || quote_ident(r.drop_name));
        keep_oid := to_regclass('public.' || quote_ident(r.keep_name));

        -- ৪. idempotent: আগেই মুছে ফেলা হয়েছে
        IF drop_oid IS NULL THEN CONTINUE; END IF;

        -- ১. যেটা রাখবো সেটা আছে তো?
        IF keep_oid IS NULL THEN
            RAISE EXCEPTION 'ABORT: রাখার কথা % কিন্তু নেই — % মোছা হবে না', r.keep_name, r.drop_name;
        END IF;

        -- ২. সংজ্ঞা হুবহু এক (শুধু নাম বাদ দিয়ে তুলনা)
        drop_def := regexp_replace(pg_get_indexdef(drop_oid), '^(CREATE (UNIQUE )?INDEX) \S+ ON', '\1 ON');
        keep_def := regexp_replace(pg_get_indexdef(keep_oid), '^(CREATE (UNIQUE )?INDEX) \S+ ON', '\1 ON');
        IF drop_def IS DISTINCT FROM keep_def THEN
            RAISE EXCEPTION 'ABORT: % ও % এর সংজ্ঞা আলাদা (%  ≠  %) — মোছা হবে না', r.drop_name, r.keep_name, drop_def, keep_def;
        END IF;

        -- ৩. কোনো FOREIGN KEY এই ইনডেক্সের উপর নির্ভর করে না
        IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND conindid = drop_oid) THEN
            RAISE EXCEPTION 'ABORT: % এর উপর FOREIGN KEY নির্ভরশীল — মোছা হবে না', r.drop_name;
        END IF;

        IF r.kind = 'constraint' THEN
            EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', r.tbl, r.drop_name);
        ELSE
            EXECUTE format('DROP INDEX public.%I', r.drop_name);
        END IF;
        dropped := dropped + 1;
        RAISE NOTICE 'dropped % (kept %)', r.drop_name, r.keep_name;
    END LOOP;

    RAISE NOTICE 'মোট মোছা হয়েছে: % টি ডুপ্লিকেট', dropped;
END
$$;

-- ============================================================
-- ROLLBACK (দরকার হলে — হুবহু আগের অবস্থা ফেরত):
--   ALTER TABLE public.commission ADD CONSTRAINT commission_user_date_type_unique UNIQUE (user_id, date, type);
--   CREATE INDEX idx_credit_reminder_customer      ON public.credit_reminder_logs     (customer_id, sent_at DESC);
--   CREATE INDEX idx_customer_edit_requests_customer ON public.customer_edit_requests (customer_id);
--   CREATE INDEX idx_cor_assigned                  ON public.customer_order_requests  (assigned_to);
--   CREATE INDEX idx_cor_customer_status_created   ON public.customer_order_requests  (customer_id, status, created_at DESC);
--   CREATE INDEX idx_cor_customer                  ON public.customer_order_requests  (customer_id, created_at DESC);
--   CREATE INDEX idx_cor_status                    ON public.customer_order_requests  (status, created_at DESC);
--   CREATE INDEX idx_order_requests_status         ON public.customer_order_requests  (status, created_at DESC);
--   CREATE INDEX idx_cpd_customer_active           ON public.customer_portal_devices  (customer_id, is_active);
--   CREATE INDEX idx_cpt_token                     ON public.customer_portal_tokens   (token);
--   CREATE INDEX idx_crr_created                   ON public.customer_return_requests (created_at DESC);
--   CREATE INDEX idx_crr_customer_id               ON public.customer_return_requests (customer_id);
--   CREATE INDEX idx_return_requests_status        ON public.customer_return_requests (status);
--   CREATE INDEX idx_crr_type                      ON public.customer_return_requests (type);
--   CREATE INDEX idx_customers_route_id            ON public.customers                (route_id);
--   CREATE INDEX idx_sales_tenant_date             ON public.sales_transactions       (tenant_id, date);
--   CREATE INDEX idx_ledger_worker_product         ON public.sr_stock_ledger          (worker_id, product_id);
--   CREATE INDEX idx_tenant_seats_tenant           ON public.tenant_seats             (tenant_id);
--   CREATE UNIQUE INDEX uq_tenant_seats_tenant_role ON public.tenant_seats            (tenant_id, role);
-- ============================================================
