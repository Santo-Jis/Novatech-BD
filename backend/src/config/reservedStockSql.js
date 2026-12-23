// ============================================================
// reserved_stock-এর একমাত্র সংজ্ঞা (single source of truth)
//
// "রিজার্ভ" = এখনো `pending` অর্ডারের `requested_qty`।
//   • createOrder: রিজার্ভ বাড়ে (+requested_qty)
//   • approveOrder: stock কমে এবং রিজার্ভ মুক্ত হয় — তাই `approved` অর্ডার রিজার্ভে গোনা হয় না
//     (গুনলে একই পণ্য দুবার বাদ পড়ত: একবার stock থেকে, একবার রিজার্ভ থেকে)
//   • rejectOrder / cancelOrder: রিজার্ভ মুক্ত হয়
//
// ⚠️ ইতিহাস: আগে sync job ও product list `item->>'quantity'` পড়ত এবং
// ('pending','approved','processing') ধরত। কিন্তু অর্ডারের আইটেমে `quantity` কী কখনো লেখা হয় না
// (আছে requested_qty / approved_qty), তাই জব প্রতিবার সব রিজার্ভ ০ করে দিত।
// এখন জব, product list ও তালিকা-ছাড়া একক পণ্য — সবাই এই ফাইলের সূত্র ব্যবহার করে।
// `quantity` শুধু পুরনো ডেটার fallback হিসেবে রাখা হয়েছে।
// ============================================================

const RESERVING_STATUS = 'pending';

// একটা jsonb আইটেমের পরিমাণ (int); অবৈধ/অনুপস্থিত হলে ০
const itemQtySql = (item = 'item') => `(CASE
    WHEN COALESCE(${item}->>'requested_qty', ${item}->>'approved_qty', ${item}->>'quantity') ~ '^[0-9]+$'
    THEN COALESCE(${item}->>'requested_qty', ${item}->>'approved_qty', ${item}->>'quantity')::int
    ELSE 0 END)`;

// orders.items সবসময় array হিসেবে (অন্য আকার হলে খালি array)
const safeItemsSql = (orders = 'o') => `(CASE
    WHEN jsonb_typeof(${orders}.items::jsonb) = 'array' THEN ${orders}.items::jsonb
    ELSE '[]'::jsonb END)`;

// একটা পণ্যের live রিজার্ভ (p = products alias) — নিষ্ক্রিয় পণ্য ও রোলব্যাক ফ্ল্যাগ পথে ব্যবহৃত।
// tenant_id মেলানো হয় (আগে অন্য tenant-এর সব অর্ডারও স্ক্যান হতো); product_id text-তুলনা, তাই
// খারাপ ডেটায় uuid cast error হয় না।
const liveReservedSql = (product = 'p') => `COALESCE((
    SELECT SUM(${itemQtySql('item')})
    FROM orders o, jsonb_array_elements(${safeItemsSql('o')}) AS item
    WHERE o.status = '${RESERVING_STATUS}'
      AND o.tenant_id = ${product}.tenant_id
      AND item->>'product_id' = ${product}.id::text
), 0)`;

// available = stock − live reserved
const liveAvailableSql = (product = 'p') => `(${product}.stock - ${liveReservedSql(product)})`;

module.exports = { RESERVING_STATUS, itemQtySql, safeItemsSql, liveReservedSql, liveAvailableSql };
