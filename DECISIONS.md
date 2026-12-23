# DECISIONS.md — কোডে যা লেখা নেই, কিন্তু জানা দরকার

এই ফাইলটা কোনো progress-log না, feature-list না। এখানে শুধু সেই
সিদ্ধান্তগুলো, যেগুলোর "কেন"-টা কোড পড়ে বোঝা যায় না — আর না জানলে
ভবিষ্যতের কোনো session (মানুষ বা এজেন্ট) এগুলোকে ভুল করে "bug" ভেবে
ভুলভাবে "ঠিক" করে ফেলতে পারে।

---

## customer_order_requests আর deliveries — ইচ্ছাকৃতভাবে link করা নেই

এই দুটো টেবিলের মধ্যে DB-লেভেলে কোনো সংযোগ নেই। এটা bug না — মালিকের
সাথে সরাসরি confirm করা: customer portal-এ কেউ order request করলে,
SR সেটা দেখে গিয়ে fulfill করে **আলাদাভাবে** normal sale/order এন্ট্রি
করে (accounting/stock সেখানেই হয়)। `customer_order_requests` শুধু
request-tracking/communication layer, financial system-of-record না।

**যা করবে না**: এই দুটোকে auto-link করার/একটা approve হলে অন্যটা তৈরি
করার কোনো "fix" বসিও না জিজ্ঞেস না করে — এটা double-accounting তৈরি
করবে (SR-এর ম্যানুয়াল এন্ট্রি + auto-created এন্ট্রি, দুটোই একসাথে)।

## deliveries টেবিল দীর্ঘদিন খালি ছিল (০ row) — এখন না

Backend-এ পুরো pipeline (assign→start→arrive→complete, GPS, OTP)
সম্পূর্ণ তৈরি ছিল, কিন্তু manager-side "assign" করার কোনো UI-ই ছিল না
(২০২৬-০৯-১১ পর্যন্ত)। তাই কখনো একটা row-ও তৈরি হয়নি। এখন
`DeliveryAssign.jsx` (admin + manager, একই component reuse) বসার
পর থেকে এটা বাস্তবে ব্যবহার হচ্ছে। এই তারিখের আগের আর পরের row-সংখ্যায়
হঠাৎ লাফ দেখলে, এটাই কারণ — ডেটা করাপশন না।

## Redis — দুটো আলাদা ব্যবহার, দুই রকম fault-tolerance

- **`redis.js` / `getRedisClient()`** — blocklist + generic cache
  (`cache.js`)। Redis না থাকলে in-memory fallback-এ চলে যায়, single-
  instance-এ নিরাপদ। Log prefix: `❌ Redis Error:`
- **`queue.js` / ioredis connection** — BullMQ job queue। এর কোনো
  graceful fallback নেই (queue মানেই persistent storage, memory-তে
  নকল করা যায় না)। Redis না থাকলে `isQueueAvailable()` false দেয়,
  caller-কে direct-send fallback-এ যেতে হয় (দেখো
  `creditReminder.controller.js`-এর প্যাটার্ন)। Log prefix:
  `❌ Queue Redis connection error:`

**নতুন কোনো ফিচার queue ব্যবহার করতে চাইলে**, এই fallback প্যাটার্নটাই
অনুসরণ করো — Redis সবসময় up থাকবে এটা ধরে নিও না।

## Product listing cache — শুধু default (unfiltered) view-এ, ৩০ সেকেন্ড

`available_stock` লাইভ-কম্পিউটেড (pending/approved order থেকে)।
Filtered/searched query-তে cache করা হয়নি ইচ্ছাকৃতভাবে — cache-key
space সীমিত রাখতে, আর staleness window ছোট রাখতে। এই TTL/scope বাড়ানোর
আগে ভাবো: বেশি stale data মানে বেশি overselling-এর ঝুঁকি।

## জানা, এখনো unfixed ইস্যু

- **`redis.js` blocklist client**-এ periodic "Socket closed unexpectedly"
  error (burst আকারে, ৬ ঘণ্টা ব্যবধানে দেখা গেছে) — সম্ভবত free-tier
  Redis provider idle connection recycle করছে। Non-fatal যাচাই করা
  (কোনো correlated 5xx spike পাওয়া যায়নি), কিন্তু fix হয়নি।
- **`vite.config.js`-এর `sourcemap: true`** — একটা নির্দিষ্ট crash
  investigation-এর জন্য ইচ্ছাকৃতভাবে অন করা (কমেন্টে তারিখ আছে)।
  Investigation শেষ হলে `false`-এ ফেরানো উচিত — যাচাই না করে নিজে থেকে
  বন্ধ কোরো না, হতে পারে এখনো লাগছে।

## Legacy dead code সরানো হয়েছে

`backend/controllers/` আর `backend/routes/` (পুরনো top-level, `backend/
src/controllers|routes/`-এর ডুপ্লিকেট) মুছে ফেলা হয়েছে ইচ্ছাকৃতভাবে —
কোথাও পুরনো ডকুমেন্টেশন/কমেন্টে এই path-এর রেফারেন্স পেলে, ওটা পুরনো,
ফাইলগুলো আর নেই।

## Dev workflow বদলেছে

zip-patch থেকে branch+PR flow-এ (`CONTRIBUTING.md`, PR template)।
GitHub-এ branch protection manually চালু করা এখনো বাকি থাকতে পারে —
কেউ remotely verify করেনি এখনো।

---

## 2026-12 — পারফরম্যান্স অপটিমাইজেশন (Phase 1–2)

**Cache invalidation = version key, prefix-delete নয়।**
`cacheDel` শুধু exact key মোছে। তাই লিখলে `bumpVersion('products:<tenantId>')` ডাকো; key-তে version বসে
(`withVersionedCache`), পুরনো key আর কখনো পড়া হয় না, TTL-এ নিজে মরে। Redis `INCR` ব্যবহার করা হয়নি
(in-memory fallback-এ নেই) — timestamp-ই version। Hit/miss দেখতে `getCacheStats()`।

**Staff header badge = `/api/badges`, polling হালকা।**
ChatBell/NotificationBell আগে প্রতি মিনিটে ৩টা ভারী request (পুরো thread list ×২, ২০টা notification row) করত।
এখন একটাই COUNT-only request, দুই বেল `useBadges` store ভাগ করে। সব polling `utils/poller.js`-এর মাধ্যমে:
ট্যাব hidden হলে থামে, jitter আছে, ব্যর্থতায় backoff। **নিয়ম:** chat/notification দৃশ্যমানতা বদলালে
`listThreads`, `buildStaffVisibilityClause` **এবং** `badges.controller.js` — তিন জায়গাই বদলাতে হবে।

**`reserved_stock` = শুধু `pending` অর্ডারের `requested_qty` (একটাই সংজ্ঞা: `config/reservedStockSql.js`)।**
- createOrder: +requested_qty · approveOrder: stock কমে ও রিজার্ভ মুক্ত (তাই `approved` অর্ডার রিজার্ভে **গোনা হয় না**,
  নইলে একই পণ্য দুবার বাদ পড়ত) · rejectOrder / cancelOrder: রিজার্ভ মুক্ত।
- **আবিষ্কৃত বাগ (প্রোডাকশনে ছিল):** `reservedStock.job` ও product list `item->>'quantity'` পড়ত এবং
  `('pending','approved','processing')` ধরত। কিন্তু অর্ডারের আইটেমে `quantity` কী কখনো লেখা হয় না
  (আছে `requested_qty`/`approved_qty`) — তাই জব প্রতিবার সব সক্রিয় পণ্যের রিজার্ভ **০ করে দিত**, অ্যাপের
  লেনদেনে করা রিজার্ভও। ফলে রিজার্ভ কার্যত অচল ছিল (প্রোডাকশনে সব `reserved_stock = 0`)।
  `processing` status কোনো কোডে সেট হয় না।
- ⚠️ আমার আগের দাবি ("জব একই status-তালিকা ব্যবহার করে", "৯০ পণ্যে অমিল ০") **ভুল ও অর্থহীন ছিল**:
  দুই পাশই একই ভুল কী পড়ে সবসময় ০ পেত। এখন আসল ডেটার আকারে আসল Postgres-এ যাচাই করা।
- `available_stock` (staff list): সক্রিয় পণ্যে `stock − reserved_stock`; নিষ্ক্রিয় পণ্যে (জব ছোঁয় না) live
  হিসাব। রোলব্যাক: `PRODUCT_LIST_LIVE_AVAILABLE=true`। customer-portal-ও `stock − reserved_stock` পড়ে,
  তাই রিজার্ভ ঠিক হওয়ায় সেটাও এখন সত্যিকারের সংখ্যা দেখাবে।
- `reservedStock.job` এখন: ১) `FOR UPDATE SKIP LOCKED` (অ্যাপের লেনদেনের জন্য অপেক্ষা/deadlock নেই, চলমান
  লেনদেনের পণ্য বাদ), ২) লকের *পরে* আলাদা statement-এ হিসাব (race-মুক্ত), ৩) কিছু সংশোধন করলে
  **WARN লগ** `reserved_stock drift সংশোধিত` + পণ্য/আগের/পরের মান। অ্যাপ নিজেই রিজার্ভ ঠিক রাখে, তাই এই
  WARN বারবার দেখা গেলে কোনো কোড-পথ রিজার্ভ আপডেট বাদ দিচ্ছে — কারণ খুঁজুন।

**approve / reject / cancel "একবারই" ঘটে (`lockPendingOrder`)।** আগে pending-চেক লেনদেনের বাইরে ছিল এবং
চূড়ান্ত `UPDATE`-এ `status='pending'` শর্ত ছিল না। ডাবল-ক্লিক/একসাথে দুই অনুরোধে: approve ×২ → **stock ও ledger
দুবার বাদ**; reject/cancel ×২ → রিজার্ভ দুবার কমা। এখন লেনদেনের ভেতরে অর্ডার row `FOR UPDATE` লক + status পুনর্যাচাই;
দ্বিতীয়জন **409** পায়। `rejectOrder` আগে লেনদেন ছাড়াই চলত (মাঝপথে ব্যর্থ হলে রিজার্ভ কমে যেত অথচ অর্ডার
pending থাকত) এবং প্রথম SELECT-এ `tenant_id` ছিল না (অন্য tenant-এর অর্ডারে নোটিফিকেশন যেত) — দুটোই ঠিক।

**Product list পেজিনেশন ঐচ্ছিক।** `?limit=1..200&page=N` — `limit` না দিলে আগের মতো সব পণ্য।

**বুটে `ALTER TABLE` নয়।** `db.js` আগে read-only চেক করে, কলাম না থাকলে তবেই `ALTER`
(প্রতি deploy-এ ACCESS EXCLUSIVE lock নিয়ে `users` টেবিল আটকাত)।

**N+1 কোথায় ঠিক করা হয়েছে / কোথায় ইচ্ছে করে হয়নি।**
ঠিক: `priceList` (items/areas/customers), `commission` product-rate upsert — ইনপুট সীমাহীন বা বড়, ফলাফল সরল।
**বাদ:** `purchaseReturn`, `order`, `sales` — লুপ কার্ট/রিটার্নের আইটেম সংখ্যায় সীমিত, ভেতরে স্টক `FOR UPDATE` লক,
FEFO ব্যাচ খরচ ও টাকার হিসাব আছে; set-based করলে লক-ক্রম/ব্যাচ-ক্রম বদলে ঝুঁকি বাড়ে, লাভ কম।
লোড মাপার পর বাস্তব সমস্যা দেখা গেলে তবেই হাত দিন।

**রেফারেন্স ডেটা (বিভাগ/জেলা/ব্যবসার ক্ষেত্র):** Redis ২৪ ঘণ্টা + `Cache-Control: public, max-age=3600`।
endpoint public বলে `division_id` শুধু ১–৩ অঙ্কের সংখ্যা হলে cache key হয় (Redis ভরে দেওয়া ঠেকাতে)।

**🔒 priceList: tenant মালিকানা যাচাই (নিরাপত্তা ফিক্স)।**
`removePriceListItem`, `addPriceListAreas`, `removePriceListArea`, `removePriceListCustomer` আগে তালিকা এই
tenant-এর কিনা যাচাই করত না — এক tenant-এর admin অন্য tenant-এর তালিকার UUID জানলে আইটেম/এলাকা/কাস্টমার
বদলাতে বা মুছতে পারত। এখন চারটাতেই `ownsPriceList()` (না মিললে 404), এবং `addPriceListAreas` /
`addPriceListCustomers` শুধু **নিজের tenant-এর** রুট/কাস্টমার যোগ করে (অন্যের আইডি নিঃশব্দে বাদ)।
আসল Postgres-এ যাচাই: পুরনো কোডে এই ৪টা আক্রমণ-টেস্ট ব্যর্থ, নতুনে পাস।

**আসল-DB টেস্ট (`*.realdb.test.js`)।** mock SQL যাচাই করে না, তাই `priceList.realdb` ও
`product.availableStock.realdb` আসল PostgreSQL-এ চলে। চালাতে:
`LOCAL_PG_URL=postgres://user:pass@localhost:5432/nvtest npx jest realdb`
(`LOCAL_PG_URL` না থাকলে skip, CI ভাঙে না)। ⚠️ এই টেস্ট টেবিল DROP করে — **কখনো প্রোডাকশন/Supabase URL নয়**।

**GPS ট্র্যাকিং — কোথায় খরচ, কী বদলেছে।**
GPS **Postgres-এ লেখা হয় না**; প্রতি পিং = Firebase RTDB-তে `liveLocations/{id}` ওভাররাইট + `gpsTrail/{id}/{ts}` নতুন
নোড, সাথে Postgres-এ `requireCheckin`-এর `attendance` কুয়েরি। (আমার আগের "GPS টেবিলে retention/partition" ধারণা ভুল ছিল।)
- **`getGpsTrail`:** আগে একজন SR-এর *পুরো ১ বছরের* trail নামিয়ে মেমরিতে এক দিন ছাঁটত (Firebase ডাউনলোডে বিল)।
  এখন `orderByKey().startAt(dayStart).endAt(dayEnd)` রেঞ্জ-কুয়েরি। কী = ১৩-অঙ্কের timestamp; Firebase নথি অনুযায়ী
  শুধু ৩২-বিট-পূর্ণসংখ্যা কী সংখ্যা-ক্রমে, বাকি সব স্ট্রিং-ক্রমে — ১৩ অঙ্ক সেই সীমার বাইরে, আর সমান দৈর্ঘ্যে
  স্ট্রিং-ক্রম = সংখ্যা-ক্রম (২২৮৬ সাল পর্যন্ত)। ⚠️ এটা নকল RTDB-তে ও নথি দিয়ে যাচাই — আসল Firebase প্রজেক্টে
  deploy-এর পর একটা পুরনো দিনের trail খুলে মিলিয়ে নিন।
- **`gpsTrail.job` (রাত ২টা):** আগে `once('value')` দিয়ে *সব ইউজারের সব trail* একবারে সার্ভারের মেমরিতে
  (Render ৫১২MB-এ ডেটা বাড়লে ধসের ঝুঁকি)। এখন Postgres থেকে worker-আইডি, প্রতি ইউজারের শুধু cutoff-এর আগের
  নোড, ৫০০-এর পাতায়; একজনে ব্যর্থ হলে বাকিরা চলে। ⚠️ হার্ড-ডিলিট হওয়া ইউজারের trail (Postgres-এ আইডি নেই)
  এই জব ধরে না — `accountDeletion.job` সেটা সামলায় কিনা যাচাই বাকি।
- **trail নোড ছোট:** শুধু `latitude/longitude/accuracy/timestamp` (আগে name_bn/employee_code/role সহ সব কপি)।
  UI শুধু lat/lng/timestamp পড়ে; পুরনো বড় নোডও ঠিকমতো পড়া যায়।
- **স্থির SR-এ trail নয়:** শেষ trail-বিন্দু থেকে < ১৫ মি সরলে লেখা বাদ (প্রতি ৫ মিনিটে একটা হৃৎস্পন্দন)।
  `liveLocations` সবসময় আপডেট হয়। অবস্থা process-local Map (৫০০০ সীমা) — একাধিক instance-এ বেশি লিখবে, কম নয়।
- **ক্লায়েন্ট (`utils/gpsThrottle.js`):** < ২০ মি সরলে ও ২ মিনিট না পেরোলে পিং পাঠানো হয় না (৭৫% কম request স্থির
  অবস্থায়); চলমানে কোনো বদল নেই। হৃৎস্পন্দন ২ মিনিট — ম্যানেজারের "পুরনো ⚠️" সীমা ৫ মিনিটের নিচে।
  ⚠️ প্রতিটি পিংয়ের বদলে **batch আপলোড বাদ দেওয়া হয়েছে**: লাইভ ম্যাপ ৩০ সেকেন্ডে সতেজ থাকার দাবি ও পুরনো APK-র
  সাথে সামঞ্জস্য — বদলালে ব্যবসায়িক সিদ্ধান্ত (ম্যানেজার দেরিতে দেখবেন)।
- **`requireCheckin`:** ইতিবাচক ফল ৫ মিনিট ক্যাশ (প্রতি পিংয়ে `attendance` কুয়েরি শূন্য)। নেতিবাচক কখনো ক্যাশ হয় না।
  সূক্ষ্মতা: অ্যাডমিন আজকের চেক-ইন মুছলে সর্বোচ্চ ৫ মিনিট পরে কার্যকর।
- চেক চালাতে: `npx jest gps.cost` (backend), `node frontend/scripts/gpsThrottle.check.mjs` (frontend)।

**ভারী এক্সপোর্ট (Excel/PDF) — মাপা সমস্যা, কিউ ছাড়া সমাধান।**
আসল `exportSales*` ফাংশন ১-কোর Node-এ মাপা (সার্ভার-আটকা = দুই event-loop টিকের সর্বোচ্চ ফাঁক):
৫ হাজার সারিতে Excel ০.৫২ সে. / PDF ০.৮১ সে.; ৩০ হাজারে Excel ১.৮ সে. + **২৮৮MB**, PDF **৩.৭ সে. (পুরোটাই সিঙ্ক)**।
বিক্রয় এক্সপোর্টে কোনো সারি-সীমা ছিল না ("সব row লাগে"), তারিখ-পরিসর ব্যবহারকারীর হাতে — Render ৫১২MB-এ OOM-ঝুঁকি।
- **সমাধান:** (১) সারি-সীমা: PDF ২০,০০০ / Excel ১,০০,০০০ → 413 ও বাংলা বার্তা; (২) একসাথে সর্বোচ্চ ২টা ভারী এক্সপোর্ট,
  বাকিরা ৩০ সে. অপেক্ষা (সর্বোচ্চ ৮ জন), তারপর 429; (৩) বিক্রয় Excel streaming writer (মেমরি ২৮৮→১৫MB, আটকা ১.৮ সে.→০.১ সে.);
  (৪) PDF লুপে প্রতি ২০০ সারিতে event loop-কে ছাড়া (আটকা ৩.৭ সে.→০.২২ সে.)। কোড: `services/exportGuard.js`।
  টিউনিং env: `EXPORT_MAX_ROWS_PDF/_EXCEL`, `EXPORT_MAX_CONCURRENT`, `EXPORT_MAX_WAITING`, `EXPORT_WAIT_TIMEOUT_MS`।
- **কেন BullMQ কিউ নয়:** ফাইল রাখার জায়গা লাগত (Render ডিস্ক অস্থায়ী), ডাউনলোড আর সাথে সাথে হতো না (UX বদল),
  Redis ফ্রি-টিয়ারের "Socket closed" সমস্যা আছে। সীমা-সহ এক্সপোর্ট এখন কয়েক সেকেন্ডে শেষ হয়, মিনিটে নয়।
  **কিউ তখন দরকার** যখন একটা এক্সপোর্ট ১০–১৫ সেকেন্ডের বেশি চলে (যেমন সীমা অনেক বাড়ালে বা জটিল রিপোর্টে) —
  তখন S3/Cloudinary-তে ফাইল রেখে নোটিফিকেশন-লিংক দিন।
- **যাচাই:** নতুন Excel ও পুরনোটা ExcelJS দিয়ে ঘর-ঘর (মান, রং, ফন্ট, মার্জ, প্রস্থ) ও স্বাধীন `openpyxl` দিয়ে মিলিয়ে হুবহু এক;
  PDF-এর পৃষ্ঠা-সংখ্যা পুরনোর সমান। Excel ফাইল ~২০% বড় (shared-strings বন্ধ) — মেমরির বিনিময়ে গ্রহণযোগ্য।
- **উপস্থিতি/কমিশন/বকেয়া/ব্যাচ Excel-ও streaming (`streamExcel` হেলপার)।** আমার আগের ধারণা ("এগুলোর সারি সংখ্যায় সীমিত")
  **ভুল ছিল** — বিশেষত ব্যাচ: প্রতি কেনায় জমে, কোনো তারিখ/LIMIT সীমা নেই, `SELECT b.*`। মাপা (non-streaming):
  ব্যাচ ৫০,০০০ সারি → **৪৯৩MB** (৫১২MB সার্ভারে একাই OOM), ৩.৮ সে. আটকা; বকেয়া ৫০,০০০ → ২৯৭MB, ২.৫ সে.।
  streaming-এ: ব্যাচ ২৫MB / ০.০৮ সে., বকেয়া ২৪MB / ০.০৭ সে. (সময়ও অর্ধেক)। ১,০০,০০০-সারি সীমা এখন নিরাপদ।
  আউটপুট পুরনোর সাথে ১৬ কেসে (৪ এক্সপোর্ট × ০/১/৪০/১৫০০ সারি) ঘর-ঘর ও স্টাইল-স্টাইল হুবহু এক — শর্তাধীন লাল/হলুদ
  সারি, ফুটার, মার্জ (আগের `A1:G1`/`A1:H1` অসঙ্গতিসহ অবিকল) সব। ⚠️ নতুন Excel এক্সপোর্ট যোগ করলে `streamExcel` ব্যবহার করুন,
  `new ExcelJS.Workbook()` + `wb.xlsx.write(res)` নয়।
- **`sharp`: মাপা, বদলানো হয়নি।** ১২MP ফোন-ছবি (৭.৬MB): ১ জন ≈ ৩৮MB, ৫ জন একসাথে ≈ ১২২MB, ১০ জন ≈ ৭৫–৯৭MB —
  ৫১২MB-এর ভেতরে নিরাপদ। `sharp.cache(false)` + `concurrency(1)` দিয়ে **কোনো পার্থক্য নেই** (৩৮ বনাম ৩৭MB),
  তাই বসানো হয়নি। ৪৮MP ফ্ল্যাগশিপ (৩০MB) ও PNG স্ক্রিনশট (৩৪MB) multer-এর ১০MB সীমাতেই আটকায় — সেই সীমাই আসল সুরক্ষা,
  তা **বাড়াবেন না** (বাড়ালে ওই ছবিগুলো sharp-এ পৌঁছে মেমরি-চাপ বাড়াবে)।
- **বিক্রয় PDF-এর বাংলা ফন্ট ঠিক করা হয়েছে।** আগে `Helvetica` (বাংলা glyph নেই) → শিরোনাম, কলাম, নাম, দোকান, ৳ সব
  **অপাঠ্য গারবেজ** (`šÉ¿™YÍ›¯›`) ছাপা হতো — আমার আগের "ঠিকমতো না-ও দেখা যেতে পারে" বর্ণনা সমস্যাটা কমিয়ে বলেছিল।
  এখন বান্ডল-করা `HindSiliguri` (চালু ইনভয়েস/রসিদ/PO যা ব্যবহার করে); PDF-কে ছবি বানিয়ে চোখে যাচাই: যুক্তাক্ষর
  (ক্র, স্ট, শ্র, ষ্ট, র্য, শ্ব) নিখুঁত শেপ হয়, টেস্ট ফন্ট এমবেড হয়েছে কিনা দেখে।
- ⚠️ **একই সমস্যা আরও দুই জায়গায় (ঠিক করা হয়নি):** কাস্টমার-পোর্টালের দুটো PDF — `customerPortal.controller.js`
  (~৩২৯১: ACCOUNT STATEMENT) ও `customerPortalConnection.controller.js` (~৬৯৭: CONSOLIDATED STATEMENT) — লেবেল ইংরেজি,
  কিন্তু কাস্টমারের বাংলা নাম (`shop_name`/`owner_name`/`full_name`) ও `৳` চিহ্ন `Helvetica`-তে ছাপে → একই গারবেজ হওয়ার কথা।
  কাস্টমার-মুখী নথি ও নির্দিষ্ট x-অবস্থানের কলাম-ছক, তাই ফন্ট বদলালে বিন্যাস সরতে পারে — DB-নির্ভর বলে চোখে যাচাই
  করা যায়নি, তাই ছোঁয়া হয়নি। ঠিক করতে: `registerFont('bn'…)` + `Helvetica`→`bn`, তারপর আসল ডেটায় রেন্ডার করে দেখুন।

**ফ্রন্টএন্ডে এক্সপোর্টের এরর-বার্তা (`utils/downloadError.js`)।** `responseType: 'blob'`-এ *এরর রেসপন্সও Blob*,
তাই `err.response.data.message` ছিল `undefined` — সার্ভারের "তারিখের পরিসর ছোট করুন" (413)/"কিছুক্ষণ পরে চেষ্টা করুন" (429)
ব্যবহারকারী কখনো দেখত না, শুধু "সমস্যা হয়েছে।" (এই বাগ আগেও ছিল — যেকোনো এক্সপোর্ট-এরর লুকাত)। এখন `Reports.jsx` ও
`Batches.jsx` Blob থেকে বার্তা পড়ে (JSON/স্ট্রিং/HTML/নেটওয়ার্ক-এরর সব সামলে)। আসল Express + HTTP + axios(blob) দিয়ে শেষ-থেকে-শেষ যাচাই।
⚠️ বাকি ডাউনলোড-পেজ (PurchaseOrders, Billing, CashBook, Team, SRRecruitment) একই `catch { toast('সমস্যা হয়েছে') }` ধরনের —
আমার পরিবর্তনের গার্ড তাদের ছোঁয় না, তাই বদলাইনি; একই হেলপার বসানো যায়। চেক: `node frontend/scripts/downloadError.check.mjs`।

**`exportGuard` env-বাগ:** `Number(x) || default` লিখলে `EXPORT_MAX_WAITING=0` নিঃশব্দে ৮ হয়ে যেত (`0` falsy) — এখন `envInt`।
