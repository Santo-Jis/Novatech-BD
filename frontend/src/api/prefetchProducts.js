// অনলাইনে থাকলেই পণ্য তালিকা cache করে রাখে — যাতে অফলাইনে SalesForm/OrderForm এ পণ্য দেখা যায়
import api from './axios'
import { saveCache } from './offlineQueue'
import { fetchAndCachePromoSnapshot } from '../utils/offlinePromotions'

export async function prefetchProducts() {
  if (!navigator.onLine) return
  try {
    const res  = await api.get('/products?is_active=true')
    const data = res.data.data || []
    if (data.length) {
      await saveCache('products_active',  data)
      await saveCache('products_catalog', data)
    }
  } catch { /* নীরবে ignore */ }
  // হাতের স্টক — অফলাইনে বিক্রয় ফর্মের জন্য
  try {
    const sres = await api.get('/ledger/stock')
    if (sres?.data?.success) {
      const map = {}
      for (const it of sres.data.items || []) {
        const n = Math.max(0, parseInt(it.in_hand_qty) || 0)
        if (n > 0) map[String(it.product_id)] = n
      }
      await saveCache('sr_stock', map)
    }
  } catch { /* নীরবে ignore */ }
  // অফারের সাধারণ snapshot (কাস্টমার-নির্দিষ্ট না) — যে কাস্টমারের পেজ অনলাইনে খোলা হয়নি তাদের জন্য fallback
  fetchAndCachePromoSnapshot(null)
}
