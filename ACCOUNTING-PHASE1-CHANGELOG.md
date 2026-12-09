# Accounting Phase 1 — Core General Ledger

ERP-লেভেল অ্যাকাউন্টিংয়ের ভিত। বিদ্যমান কোনো ফিচার/টেবিল/API বদলানো হয়নি — সবকিছু **নতুন ও আলাদা**
(`gl_*` টেবিল, `/api/accounting/*`, `/accounting/*` পেজ)। ধাপ ২-এর আগে পর্যন্ত কোনো বিক্রয়/কালেকশন/খরচ
আপনা-আপনি জার্নালে যায় না; অ্যাকাউন্টেন্ট ম্যানুয়াল ভাউচার লিখতে পারেন।

## ডেপ্লয়ের ধাপ
1. Supabase SQL editor-এ `migration_gl_core.sql` চালান (বারবার চালালেও নিরাপদ)।
2. ব্যাকএন্ড ডেপ্লয় (নতুন env লাগে না)। প্রথম `GET /api/accounting/accounts`-এ tenant-এর ডিফল্ট
   Chart of Accounts (৫২টি অ্যাকাউন্ট) নিজে বসে।
3. ফ্রন্টএন্ড ডেপ্লয়। admin: সাইডবার → Reports & System → "হিসাব (Accounting)"।
   accountant: Manager প্যানেলের সাইডবারে "হিসাব (Accounting)" গ্রুপ।
4. `node scripts/check-rls.js` — নতুন ৫টি টেবিলে RLS চালু আছে।

## কী যোগ হয়েছে
| স্তর | ফাইল |
|---|---|
| DB | `migration_gl_core.sql` — `gl_accounts`, `gl_periods`, `gl_voucher_counters`, `gl_journals`, `gl_journal_lines` + trigger |
| সার্ভিস | `backend/src/services/accounting.service.js` |
| API | `backend/src/controllers/accounting.controller.js`, `backend/src/routes/accounting.routes.js`, `server.js`-এ মাউন্ট |
| UI | `frontend/src/pages/accounting/` (অ্যাকাউন্ট তালিকা, জার্নাল ভাউচার, জেনারেল লেজার), `App.jsx`, `AdminLayout.jsx`, `ManagerLayout.jsx` |
| টেস্ট | `backend/src/tests/accounting.service.test.js` (jest), `backend/scripts/gl-postgres-selftest.js` (আসল Postgres) |

## DB-স্তরের গ্যারান্টি (trigger)
- পোস্টেড জার্নাল ও তার লাইন বদলানো/মোছা যায় না; ভুল হলে উল্টো জার্নাল (reversal)।
- Debit ≠ Credit, ২-র কম লাইন, বা মোট ০ হলে পোস্ট হয় না।
- বন্ধ/লকড পিরিয়ডে পোস্ট হয় না; হেডার (group) বা নিষ্ক্রিয় অ্যাকাউন্টে পোস্ট হয় না।
- অন্য tenant-এর অ্যাকাউন্ট লাইনে বসানো যায় না। লেনদেনওয়ালা অ্যাকাউন্টের ধরন বদলানো/মোছা যায় না।
- `TRUNCATE` নিষিদ্ধ। ভাউচার নম্বর ধারাবাহিক ও গ্যাপহীন (পোস্ট ব্যর্থ হলে নম্বরও ফেরত যায়)।

## API (`/api/accounting`, শুধু admin ও accountant)
`GET/POST /accounts` · `GET /accounts/balances?as_of=` · `PUT/DELETE /accounts/:id` ·
`GET /periods` · `POST /periods/generate {fiscal_year_start}` ·
`GET/POST /journals` · `GET/PUT/DELETE /journals/:id` · `POST /journals/:id/post` · `POST /journals/:id/reverse` ·
`GET /ledger/:accountId?from=&to=&page=&limit=`

ভাউচার নম্বর: `JV|AJ|OB|RV|AU-<আর্থিক বছর>-<৬ অঙ্ক>` যেমন `JV-2026-27-000001` (আর্থিক বছর জুলাই–জুন)।

## ইচ্ছাকৃতভাবে এই ধাপে নেই
- **অটো-পোস্টিং** (বিক্রয়, কালেকশন, খরচ…) → Phase 2। এই ধাপে `gl_journals.source_table/source_id/revision` ও ইউনিক ইনডেক্স তৈরি আছে।
- **Maker-checker অনুমোদন, পিরিয়ড বন্ধ/লকের UI** → Phase 3। এখন `created_by`/`posted_by` রেকর্ড হয় এবং অডিট লগে (`GL_*` action) লেখা হয়।
- **Trial Balance / Balance Sheet** → Phase 3।
- **পূর্ণ অ্যাকাউন্টেন্ট প্যানেল (Phase 0)** → এখনকার `/accounting` একটি হালকা শেল; Phase 0-তে সেটি নতুন প্যানেলের ভেতরে ঢুকবে।
- **`accounting_enabled` per-tenant সুইচ** → Phase 2-এ, যখন অটো-পোস্টিং বিদ্যমান ফ্লোতে হাত দেবে।

## যাচাইয়ের ফলাফল
- `jest src/tests/accounting.service.test.js` → ৪৮টি পাস; `cashLedger.service.test.js` ও আগের মতো পাস।
- `scripts/gl-postgres-selftest.js` (অস্থায়ী আসল Postgres) → ৬১টি পরীক্ষা পাস: migration দুইবার চলে, trigger-গুলো সরাসরি SQL-এও আটকায়, লেজারের চলমান ব্যালেন্স, রিভার্সাল, দ্বিতীয় tenant-এর আলাদা CoA।
- ফ্রন্টএন্ড `vite build` সফল।
- ⚠️ **আসল Supabase DB, ব্রাউজারে UI ক্লিক-থ্রু এবং লগইন-করা HTTP রুট চালিয়ে দেখা হয়নি।** স্টেজিংয়ে migration চালিয়ে প্রথমে একটি tenant-এ ম্যানুয়াল পরীক্ষা করুন।
