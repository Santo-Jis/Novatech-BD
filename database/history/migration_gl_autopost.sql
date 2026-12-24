-- ============================================================
-- Accounting Phase 2 — অটো-পোস্টিং (বিক্রয়, কালেকশন, খরচ → জেনারেল লেজার)
-- বারবার চালালেও সমস্যা নেই (idempotent)। বিদ্যমান কোনো টেবিল বদলানো হয়নি।
--
-- ১) gl_settings          — tenant-ভিত্তিক সুইচ (শুরুতে বন্ধ) ও go-live তারিখ
-- ২) gl_posting_failures  — অটো-পোস্টিং ব্যর্থ হলে এখানে জমা হয়; মূল বিক্রয়/খরচ কখনো আটকায় না
-- ============================================================

CREATE TABLE IF NOT EXISTS gl_settings (
    tenant_id          UUID PRIMARY KEY REFERENCES tenants(id),
    auto_post_enabled  BOOLEAN NOT NULL DEFAULT FALSE,
    -- এই তারিখ বা পরের লেনদেনই জার্নালে যায়; আগেরগুলো Opening Balance জার্নালে ধরা হয়
    go_live_date       DATE,
    updated_by         UUID REFERENCES users(id),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT gl_settings_live_needs_date CHECK (NOT auto_post_enabled OR go_live_date IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS gl_posting_failures (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id),
    event         VARCHAR(30) NOT NULL,            -- sale | cash_entry | cash_reversal
    source_table  VARCHAR(60) NOT NULL,
    source_id     TEXT NOT NULL,
    error_code    VARCHAR(60),
    error_message TEXT,
    attempts      INTEGER NOT NULL DEFAULT 1,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at   TIMESTAMPTZ,
    resolved_by   UUID REFERENCES users(id)
);
-- একই উৎসের অমীমাংসিত ব্যর্থতা একটাই সারি (আবার ব্যর্থ হলে attempts বাড়ে)
CREATE UNIQUE INDEX IF NOT EXISTS uq_gl_posting_failures_open
    ON gl_posting_failures (tenant_id, event, source_table, source_id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_gl_posting_failures_tenant ON gl_posting_failures (tenant_id, resolved_at);

ALTER TABLE gl_settings          ENABLE ROW LEVEL SECURITY;
ALTER TABLE gl_posting_failures  ENABLE ROW LEVEL SECURITY;
