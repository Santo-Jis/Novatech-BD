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

**`available_stock` (staff product list) = `stock − reserved_stock`।**
আগে প্রতি request-এ সব অর্ডারের items JSON স্ক্যান হতো (O(পণ্য×অর্ডার))। `reserved_stock` order.controller-এ
লেনদেনের ভেতরে আপডেট হয় এবং `reservedStock.job` একই status-তালিকা (`pending/approved/processing`) দিয়ে
পুনর্মিলন করে। নিষ্ক্রিয় পণ্যে job আপডেট করে না, তাই শুধু তাদের জন্য live হিসাব। রোলব্যাক:
`PRODUCT_LIST_LIVE_AVAILABLE=true`। **অপরিবর্তিত:** order commit/payment/credit পথ সবসময় live DB পড়ে।
(প্রোডাকশনে ৯০ পণ্যে নতুন-পুরনো হিসাবের অমিল ০ যাচাই করা হয়েছে।)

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

**জানা সীমাবদ্ধতা: `available_stock` এখন `reserved_stock`-এর মতোই সতেজ।**
order.controller লেনদেনের ভেতরে আপডেট করে বলে সাধারণত তাৎক্ষণিক; কিন্তু কোনো পথ reserved_stock না ছুঁয়ে
অর্ডার-status বদলালে `reservedStock.job` ঠিক করা পর্যন্ত (সর্বোচ্চ ~১ ঘণ্টা) পুরনো সংখ্যা দেখাতে পারে।
সন্দেহ হলে `PRODUCT_LIST_LIVE_AVAILABLE=true`। সতর্ক-সংকেত: job-এর লগে "drift সংশোধন" বারবার দেখা গেলে
কোনো পথে reserved_stock আপডেট বাদ পড়ছে — সেটা খুঁজে ঠিক করুন।
