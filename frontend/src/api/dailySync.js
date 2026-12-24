// আজকের সব দরকারি ডেটা একবারে ফোনে নামিয়ে রাখে — SR কোনো পেজ না খুললেও।
// রুট তালিকা, সব রুটের কাস্টমার, পণ্য, স্টক, অফার, ড্যাশবোর্ড সারাংশ।
// চালু হয়: অ্যাপ খুললে, নেট ফিরলে, চেক-ইন করলে, আর প্রতি ১০ মিনিটে (৩ ঘণ্টার পুরনো হলে)।
import toast from 'react-hot-toast'
import api from './axios'
import { saveCache, getPendingCount } from './offlineQueue'
import { prefetchProducts } from './prefetchProducts'
import { cacheCustomerDetails } from './prefetchCustomers'
import { prefetchPromoSnapshots } from '../utils/offlinePromotions'
import { cacheKeyFor, getPositionOnce, applyPendingCreditReductions, FETCH_LIMIT } from '../hooks/useCustomers'

const LAST_KEY   = 'zovorix_last_daily_sync'
const MAX_ROUTES = 20
const PARTIAL_RETRY_MS = 10 * 60 * 1000
let running = false

// ঢাকার তারিখ (offlineQueue-র "আজকের" হিসাবের সাথে এক)
const today = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10)
const readLast = () => { try { return JSON.parse(localStorage.getItem(LAST_KEY)) } catch (e) { return null } }

export async function syncDailyData({ maxAgeMs = 3 * 3600 * 1000 } = {}) {
  if (running || !navigator.onLine) return
  const last = readLast()
  if (last && last.date === today()) {
    const age = Date.now() - last.at
    if (last.partial ? age < PARTIAL_RETRY_MS : age < maxAgeMs) return
  }
  running = true
  try {
    // ১) রুট তালিকা
    const rres   = await api.get('/routes/worker-list')
    const routes = rres.data.data || []
    await saveCache('routes_list', routes)

    // ২) প্রতিটি রুটের কাস্টমার (+ প্রতিজনের আলাদা cache)
    // না-পাঠানো অফলাইন কাজ থাকলে কাস্টমার তালিকা overwrite নয় — স্থানীয়ভাবে কমানো বাকি/ক্রেডিট মুছে যেত।
    // sync শেষ হলে পরের চেষ্টায় (১০ মিনিটে) হবে।
    const pending = await getPendingCount().catch(() => 1)
    const allIds = []
    if (pending === 0) {
      const position = await getPositionOnce()
      for (const r of routes.slice(0, MAX_ROUTES)) {
        if (!navigator.onLine) throw new Error('offline')
        const params = new URLSearchParams({ route_id: String(r.id), limit: String(FETCH_LIMIT) })
        if (position) { params.append('lat', String(position.lat)); params.append('lng', String(position.lng)) }
        const cres   = await api.get('/customers?' + params)
        const merged = applyPendingCreditReductions(cres.data.data || [])
        await saveCache(cacheKeyFor(r.id), merged)
        await cacheCustomerDetails(merged)
        merged.forEach(c => c?.id && allIds.push(c.id))
      }
    }

    // ২.৫) কাস্টমার-নির্দিষ্ট অফারের তথ্য (ব্যর্থ হলে sync আটকায় না)
    if (allIds.length) await prefetchPromoSnapshots(allIds).catch(() => {})

    // ৩) পণ্য, হাতের স্টক, অফার (নিজেই না-পাঠানো কাজ থাকলে স্টক ছোঁয় না)
    await prefetchProducts()

    // ৪) ড্যাশবোর্ড সারাংশ
    try {
      const d = await api.get('/sales/dashboard-summary')
      await saveCache('dashboard_summary', d.data.data)
    } catch (e) { /* নীরবে ignore */ }

    const partial = pending > 0
    const first   = !last || last.date !== today()
    localStorage.setItem(LAST_KEY, JSON.stringify({ date: today(), at: Date.now(), partial }))
    if (first && !partial) toast.success('✅ আজকের ডেটা অফলাইনের জন্য প্রস্তুত', { duration: 4000 })
  } catch (e) {
    /* নেট/সার্ভার সমস্যা — নীরবে; পরের ট্রিগারে আবার চেষ্টা */
  } finally {
    running = false
  }
}
