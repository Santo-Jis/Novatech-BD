// অনলাইনে থাকলেই পণ্য তালিকা cache করে রাখে — যাতে অফলাইনে SalesForm/OrderForm এ পণ্য দেখা যায়
import api from './axios'
import { saveCache, getPendingCount } from './offlineQueue'
import { fetchAndCachePromoSnapshot } from '../utils/offlinePromotions'

// পণ্যের ছবিগুলো service worker-এর cache-এ নামিয়ে রাখো (অফলাইনে দেখানোর জন্য)।
// একটা একটা করে, ব্যাকগ্রাউন্ডে। আগে cache হয়ে থাকলে নেটওয়ার্কে যায় না।
async function warmImages(list) {
  for (const p of list || []) {
    if (!navigator.onLine) return
    const u = p?.image_url
    if (!u || !/^https:\/\/res\.cloudinary\.com\//.test(u)) continue
    try { await fetch(u, { mode: 'cors', credentials: 'omit' }) } catch { /* ignore */ }
  }
}

export async function prefetchProducts() {
  if (!navigator.onLine) return
  try {
    const res  = await api.get('/products?is_active=true')
    const data = res.data.data || []
    if (data.length) {
      await saveCache('products_active',  data)
      await saveCache('products_catalog', data)
      warmImages(data)   // await নয় — ব্যাকগ্রাউন্ডে চলবে
    }
  } catch { /* নীরবে ignore */ }
  // হাতের স্টক — অফলাইনে বিক্রয় ফর্মের জন্য
  try {
    // না-পাঠানো অফলাইন বিক্রয় থাকলে স্টক overwrite নয় (স্থানীয়ভাবে কমানো স্টক মুছে যেত)
    if ((await getPendingCount().catch(() => 1)) > 0) throw new Error('pending')
    const sres = await api.get('/ledger/stock')
    if (sres?.data?.success) {
      const map = {}
      const full = {}   // OrderForm-এর জন্য (শূন্যসহ)
      for (const it of sres.data.items || []) {
        full[String(it.product_id)] = Number(it.in_hand_qty) || 0
        const n = Math.max(0, parseInt(it.in_hand_qty) || 0)
        if (n > 0) map[String(it.product_id)] = n
      }
      await saveCache('sr_stock', map)
      await saveCache('my_stock_in_hand', full)
    }
  } catch { /* নীরবে ignore */ }
  // অফারের সাধারণ snapshot (কাস্টমার-নির্দিষ্ট না) — যে কাস্টমারের পেজ অনলাইনে খোলা হয়নি তাদের জন্য fallback
  fetchAndCachePromoSnapshot(null)
}
