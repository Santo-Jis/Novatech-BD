-- ============================================================
-- Accounting Phase 1 — Core General Ledger
-- বারবার চালালেও সমস্যা নেই (idempotent)।
--
-- নীতি (cash_ledger-এর মতোই):
--   • পোস্টেড জার্নাল ও তার লাইন কখনো বদলানো/মোছা যায় না — ভুল হলে উল্টো জার্নাল (reversal)।
--   • Debit = Credit না হলে জার্নাল পোস্ট হয় না — এটা DB trigger-এই আটকানো, শুধু কোডে নয়।
--   • বন্ধ (closed/locked) পিরিয়ডে পোস্ট করা যায় না।
--   • সব টেবিলে tenant_id; প্রতিটি tenant-এর নিজস্ব Chart of Accounts।
-- ============================================================

-- ── ১. Chart of Accounts ────────────────────────────────────
CREATE TABLE IF NOT EXISTS gl_accounts (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(id),
    code         VARCHAR(20)  NOT NULL,
    name_bn      VARCHAR(150) NOT NULL,
    name_en      VARCHAR(150),
    type         VARCHAR(12)  NOT NULL
                 CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
    -- স্বাভাবিক দিক: asset/expense = debit, বাকিগুলো = credit। Contra অ্যাকাউন্টে (যেমন
    -- বিক্রয় ছাড়, জমাকৃত অবচয়) উল্টো হয়, তাই আলাদা কলাম।
    normal_side  VARCHAR(6)   NOT NULL CHECK (normal_side IN ('debit', 'credit')),
    parent_id    UUID REFERENCES gl_accounts(id),
    is_group     BOOLEAN NOT NULL DEFAULT FALSE,   -- হেডার অ্যাকাউন্টে সরাসরি পোস্ট করা যায় না
    is_system    BOOLEAN NOT NULL DEFAULT FALSE,   -- সিস্টেমের ডিফল্ট; মোছা/ধরন বদলানো যায় না
    is_active    BOOLEAN NOT NULL DEFAULT TRUE,
    -- নগদ/ব্যাংক/মোবাইল ব্যাংকিং অ্যাকাউন্ট হলে cash_ledger.account-এর নাম (ধাপ ৪ রিকনসিলিয়েশনের জন্য)
    cash_account VARCHAR(20) CHECK (cash_account IS NULL OR cash_account IN ('cash','bkash','nagad','rocket','bank','sr_holding')),
    description  TEXT,
    created_by   UUID REFERENCES users(id),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_gl_accounts_code UNIQUE (tenant_id, code),
    CONSTRAINT gl_accounts_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX IF NOT EXISTS idx_gl_accounts_tenant_type ON gl_accounts (tenant_id, type);
CREATE INDEX IF NOT EXISTS idx_gl_accounts_parent      ON gl_accounts (parent_id);
-- একই tenant-এ একটা cash_account নামে একটাই সক্রিয় GL অ্যাকাউন্ট
CREATE UNIQUE INDEX IF NOT EXISTS uq_gl_accounts_cash_account
    ON gl_accounts (tenant_id, cash_account) WHERE cash_account IS NOT NULL AND is_active;

-- ── ২. হিসাব পিরিয়ড (মাস) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS gl_periods (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(id),
    name         VARCHAR(40) NOT NULL,             -- যেমন 2026-12
    fiscal_year  VARCHAR(9)  NOT NULL,             -- যেমন 2026-27 (জুলাই–জুন)
    start_date   DATE NOT NULL,
    end_date     DATE NOT NULL,
    status       VARCHAR(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'locked')),
    closed_by    UUID REFERENCES users(id),
    closed_at    TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_gl_periods_start UNIQUE (tenant_id, start_date),
    CONSTRAINT gl_periods_range CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_gl_periods_tenant_dates ON gl_periods (tenant_id, start_date, end_date);

-- ── ৩. ভাউচার নম্বর কাউন্টার ──────────────────────────────────
-- (tenant, prefix, fiscal_year) প্রতি ধারাবাহিক নম্বর; INSERT … ON CONFLICT DO UPDATE দিয়ে
-- অ্যাটমিকভাবে বাড়ে, তাই একসাথে দুজন একই নম্বর পাবে না।
CREATE TABLE IF NOT EXISTS gl_voucher_counters (
    tenant_id    UUID NOT NULL REFERENCES tenants(id),
    prefix       VARCHAR(8) NOT NULL,
    fiscal_year  VARCHAR(9) NOT NULL,
    last_no      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (tenant_id, prefix, fiscal_year)
);

-- ── ৪. জার্নাল হেডার ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS gl_journals (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id),
    voucher_no    VARCHAR(40),                      -- পোস্ট হওয়ার সময় বসে; ড্রাফটে NULL
    voucher_type  VARCHAR(12) NOT NULL DEFAULT 'journal'
                  CHECK (voucher_type IN ('journal', 'opening', 'adjustment', 'reversal', 'auto')),
    entry_date    DATE NOT NULL,
    period_id     UUID REFERENCES gl_periods(id),
    description   TEXT,
    status        VARCHAR(8) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
    -- অটো-পোস্টিংয়ের উৎস (ধাপ ২): একই উৎস একই revision-এ দুইবার গোনা যাবে না
    source_table  VARCHAR(60),
    source_id     TEXT,
    revision      INTEGER NOT NULL DEFAULT 1,
    reverses_id   UUID REFERENCES gl_journals(id),
    created_by    UUID REFERENCES users(id),
    posted_by     UUID REFERENCES users(id),
    posted_at     TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT gl_journals_source_pair CHECK ((source_table IS NULL) = (source_id IS NULL)),
    CONSTRAINT gl_journals_posted_fields CHECK (
        status = 'draft' OR (voucher_no IS NOT NULL AND period_id IS NOT NULL AND posted_at IS NOT NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_gl_journals_voucher_no
    ON gl_journals (tenant_id, voucher_no) WHERE voucher_no IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_gl_journals_source_revision
    ON gl_journals (tenant_id, source_table, source_id, revision)
    WHERE reverses_id IS NULL AND source_table IS NOT NULL;
-- একটা জার্নাল সর্বোচ্চ একবার উল্টানো যায়
CREATE UNIQUE INDEX IF NOT EXISTS uq_gl_journals_reverses
    ON gl_journals (reverses_id) WHERE reverses_id IS NOT NULL;
-- প্রতি tenant-এ opening জার্নাল একটাই
CREATE UNIQUE INDEX IF NOT EXISTS uq_gl_journals_opening
    ON gl_journals (tenant_id) WHERE voucher_type = 'opening' AND reverses_id IS NULL AND status = 'posted';
CREATE INDEX IF NOT EXISTS idx_gl_journals_tenant_date   ON gl_journals (tenant_id, entry_date);
CREATE INDEX IF NOT EXISTS idx_gl_journals_tenant_status ON gl_journals (tenant_id, status);

-- ── ৫. জার্নাল লাইন ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS gl_journal_lines (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    UUID NOT NULL REFERENCES tenants(id),
    journal_id   UUID NOT NULL REFERENCES gl_journals(id) ON DELETE CASCADE,
    line_no      INTEGER NOT NULL,
    account_id   UUID NOT NULL REFERENCES gl_accounts(id),   -- RESTRICT: ব্যবহৃত অ্যাকাউন্ট মোছা যায় না
    debit        NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (debit  >= 0),
    credit       NUMERIC(16,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
    description  TEXT,
    CONSTRAINT gl_lines_one_side CHECK ((debit > 0) <> (credit > 0)),
    CONSTRAINT uq_gl_lines_no UNIQUE (journal_id, line_no)
);
CREATE INDEX IF NOT EXISTS idx_gl_lines_account ON gl_journal_lines (tenant_id, account_id);
CREATE INDEX IF NOT EXISTS idx_gl_lines_journal ON gl_journal_lines (journal_id);

-- ============================================================
-- Triggers
-- ============================================================

-- (ক) জার্নাল: পোস্টেড হলে আর বদলানো/মোছা যাবে না; ড্রাফট→পোস্ট হওয়ার মুহূর্তে সব নিয়ম যাচাই
CREATE OR REPLACE FUNCTION gl_journals_guard() RETURNS trigger AS $$
DECLARE
    v_cnt    INTEGER;
    v_debit  NUMERIC(18,2);
    v_credit NUMERIC(18,2);
    v_status VARCHAR;
    v_ptn    UUID;
    v_bad    INTEGER;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.status = 'posted' THEN
            RAISE EXCEPTION 'পোস্টেড জার্নাল মোছা যায় না — উল্টো জার্নাল (reversal) দিন';
        END IF;
        RETURN OLD;
    END IF;

    -- UPDATE
    IF OLD.status = 'posted' THEN
        RAISE EXCEPTION 'পোস্টেড জার্নাল বদলানো যায় না — উল্টো জার্নাল (reversal) দিন';
    END IF;

    IF NEW.status = 'posted' THEN
        SELECT COUNT(*), COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0)
          INTO v_cnt, v_debit, v_credit
          FROM gl_journal_lines WHERE journal_id = NEW.id;

        IF v_cnt < 2 THEN
            RAISE EXCEPTION 'জার্নালে কমপক্ষে ২টি লাইন লাগবে';
        END IF;
        IF v_debit <> v_credit THEN
            RAISE EXCEPTION 'জার্নাল সমতুল নয়: Debit % ≠ Credit %', v_debit, v_credit;
        END IF;
        IF v_debit <= 0 THEN
            RAISE EXCEPTION 'জার্নালের মোট অঙ্ক শূন্য হতে পারবে না';
        END IF;

        IF NEW.period_id IS NULL THEN
            RAISE EXCEPTION 'পিরিয়ড ছাড়া জার্নাল পোস্ট করা যায় না';
        END IF;
        SELECT status INTO v_status FROM gl_periods WHERE id = NEW.period_id AND tenant_id = NEW.tenant_id;
        IF v_status IS DISTINCT FROM 'open' THEN
            RAISE EXCEPTION 'পিরিয়ড বন্ধ বা লকড — এই তারিখে পোস্ট করা যাবে না';
        END IF;
        PERFORM 1 FROM gl_periods
          WHERE id = NEW.period_id AND NEW.entry_date BETWEEN start_date AND end_date;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'জার্নালের তারিখ পিরিয়ডের সীমার বাইরে';
        END IF;

        -- হেডার (is_group) বা নিষ্ক্রিয় অ্যাকাউন্টে পোস্ট নিষিদ্ধ
        SELECT COUNT(*) INTO v_bad
          FROM gl_journal_lines l JOIN gl_accounts a ON a.id = l.account_id
         WHERE l.journal_id = NEW.id AND (a.is_group OR NOT a.is_active);
        IF v_bad > 0 THEN
            RAISE EXCEPTION 'হেডার বা নিষ্ক্রিয় অ্যাকাউন্টে পোস্ট করা যায় না';
        END IF;

        NEW.posted_at := COALESCE(NEW.posted_at, NOW());
    END IF;

    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_gl_journals_guard ON gl_journals;
CREATE TRIGGER trg_gl_journals_guard
    BEFORE UPDATE OR DELETE ON gl_journals
    FOR EACH ROW EXECUTE FUNCTION gl_journals_guard();

-- (খ) লাইন: পোস্টেড জার্নালে লাইন যোগ/বদল/মোছা নিষিদ্ধ; tenant মিলতে হবে
CREATE OR REPLACE FUNCTION gl_lines_guard() RETURNS trigger AS $$
DECLARE
    v_jn_status VARCHAR;
    v_jn_tenant UUID;
    v_ac_tenant UUID;
    v_jn_id     UUID;
BEGIN
    v_jn_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.journal_id ELSE NEW.journal_id END;
    SELECT status, tenant_id INTO v_jn_status, v_jn_tenant FROM gl_journals WHERE id = v_jn_id;

    -- হেডার আগেই মুছে গেছে (draft-এর ON DELETE CASCADE) — লাইন মুছতে দাও
    IF NOT FOUND THEN
        RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;

    IF v_jn_status = 'posted' THEN
        RAISE EXCEPTION 'পোস্টেড জার্নালের লাইন বদলানো যায় না — উল্টো জার্নাল (reversal) দিন';
    END IF;

    IF TG_OP <> 'DELETE' THEN
        IF NEW.tenant_id <> v_jn_tenant THEN
            RAISE EXCEPTION 'জার্নাল ও লাইনের tenant মেলেনি';
        END IF;
        SELECT tenant_id INTO v_ac_tenant FROM gl_accounts WHERE id = NEW.account_id;
        IF v_ac_tenant IS DISTINCT FROM NEW.tenant_id THEN
            RAISE EXCEPTION 'অ্যাকাউন্ট এই tenant-এর নয়';
        END IF;
    END IF;

    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_gl_lines_guard ON gl_journal_lines;
CREATE TRIGGER trg_gl_lines_guard
    BEFORE INSERT OR UPDATE OR DELETE ON gl_journal_lines
    FOR EACH ROW EXECUTE FUNCTION gl_lines_guard();

-- (গ) অ্যাকাউন্টে লেনদেন থাকলে ধরন/স্বাভাবিক দিক বদলানো এবং হেডারে রূপান্তর নিষিদ্ধ
CREATE OR REPLACE FUNCTION gl_accounts_guard() RETURNS trigger AS $$
BEGIN
    IF (NEW.type IS DISTINCT FROM OLD.type
        OR NEW.normal_side IS DISTINCT FROM OLD.normal_side
        OR (NEW.is_group AND NOT OLD.is_group))
       AND EXISTS (SELECT 1 FROM gl_journal_lines WHERE account_id = OLD.id) THEN
        RAISE EXCEPTION 'লেনদেন আছে এমন অ্যাকাউন্টের ধরন বা দিক বদলানো যায় না';
    END IF;
    IF OLD.tenant_id <> NEW.tenant_id THEN
        RAISE EXCEPTION 'অ্যাকাউন্টের tenant বদলানো যায় না';
    END IF;
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_gl_accounts_guard ON gl_accounts;
CREATE TRIGGER trg_gl_accounts_guard
    BEFORE UPDATE ON gl_accounts
    FOR EACH ROW EXECUTE FUNCTION gl_accounts_guard();

-- (ঘ) TRUNCATE নিষিদ্ধ (জার্নাল ও লাইন)
CREATE OR REPLACE FUNCTION gl_block_truncate() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'হিসাবের টেবিল TRUNCATE করা যায় না';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_gl_journals_no_truncate ON gl_journals;
CREATE TRIGGER trg_gl_journals_no_truncate
    BEFORE TRUNCATE ON gl_journals
    FOR EACH STATEMENT EXECUTE FUNCTION gl_block_truncate();

DROP TRIGGER IF EXISTS trg_gl_lines_no_truncate ON gl_journal_lines;
CREATE TRIGGER trg_gl_lines_no_truncate
    BEFORE TRUNCATE ON gl_journal_lines
    FOR EACH STATEMENT EXECUTE FUNCTION gl_block_truncate();

-- ── RLS: অন্য টেবিলের মতো চালু, policy নেই (শুধু backend পড়তে/লিখতে পারবে) ──
ALTER TABLE gl_accounts         ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_periods          ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_voucher_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_journals         ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_journal_lines    ENABLE ROW LEVEL SECURITY;

-- ── আপগ্রেড: cash_ledger-এ 'sr_holding' (ধাপ ৭) যোগ হওয়ায় GL-এর cash_account তালিকাও বাড়ল ──
-- (আগে migration চালানো থাকলেও এই অংশ নিরাপদে আবার চালানো যায়)
ALTER TABLE gl_accounts DROP CONSTRAINT IF EXISTS gl_accounts_cash_account_check;
ALTER TABLE gl_accounts ADD CONSTRAINT gl_accounts_cash_account_check
    CHECK (cash_account IS NULL OR cash_account IN ('cash','bkash','nagad','rocket','bank','sr_holding'));
