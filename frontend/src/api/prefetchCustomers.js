// রুটের কাস্টমারদের আগে থেকে ফোনে জমা রাখে — অফলাইনে বিক্রয়/ভিজিট/আদায় পেজ চলার জন্য
import api from './axios'
import { saveCache, getCache } from './offlineQueue'

// তালিকার প্রতিটি কাস্টমারকে আলাদা key-তে (customer_<id>) রাখা — VisitPage/SalesForm এটাই খোঁজে।
// আজকের আরও পূর্ণ (detail) cache থাকলে সেটা মোছা হয় না।
export async function cacheCustomerDetails(list) {
  for (const c of list || []) {
    if (!c?.id) continue
    try {
      const ex = await getCache('customer_' + c.id)
      if (!ex?.isToday) await saveCache('customer_' + c.id, c)
    } catch { /* ignore */ }
  }
}

export async function prefetchCustomers(routeId) {
  if (!navigator.onLine || !routeId) return
  try {
    const key = 'customers_route_' + routeId
    const ex = await getCache(key)
    if (!ex?.isToday) {
      const res  = await api.get('/customers?route_id=' + routeId + '&limit=100')
      const data = res.data.data || []
      if (data.length) await saveCache(key, data)
    }
    const list = (await getCache(key))?.data
    await cacheCustomerDetails(list)
  } catch { /* নীরবে ignore */ }
}
