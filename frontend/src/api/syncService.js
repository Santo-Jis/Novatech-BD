// ============================================================
// Sync Service
// Online হলে offline queue auto-sync করে
// ============================================================

import api from '../api/axios'
import {
  getPendingQueue,
  updateQueueItem,
  removeQueueItem,
  getPendingCount,
} from './offlineQueue'
import toast from 'react-hot-toast'

let isSyncing = false
let syncListeners = []

export function onSyncUpdate(fn) {
  syncListeners.push(fn)
  return () => { syncListeners = syncListeners.filter(l => l !== fn) }
}

function notifyListeners(count) {
  syncListeners.forEach(fn => fn(count))
}

// ── Item-এর readable label তৈরি (error toast-এর জন্য) ────────
function _itemLabel(item) {
  const name = item?.payload?._customer_name
  switch (item?.type) {
    case 'SALE': {
      const total = item?.payload?._total
      const amt   = total != null ? ` (৳${Number(total).toLocaleString('bn-BD')})` : ''
      return name ? `বিক্রয় — ${name}${amt}` : 'বিক্রয়'
    }
    case 'VISIT':
      return name ? `ভিজিট — ${name}` : 'ভিজিট'
    case 'COLLECTION':
      return name ? `আদায় — ${name}` : 'আদায়'
    case 'ORDER':
      return 'অর্ডার'
    case 'ATTENDANCE':
      return 'হাজিরা'
    // ✅ NEW (Phase 5): connection-সংক্রান্ত queue আইটেমের লেবেল
    case 'QR_CONNECT':
      return 'কাস্টমার সংযোগ (QR)'
    case 'CONNECTION_REQUEST':
      return name ? `সংযোগ অনুরোধ — ${name}` : 'সংযোগ অনুরোধ'
    default:
      return item?.type || 'ডেটা'
  }
}

// ── একটি queue item sync করা ────────────────────────────────
async function syncItem(item) {
  try {
    await updateQueueItem(item.id, { status: 'syncing' })

    if (item.type === 'SALE') {
      const payload = { ...item.payload }

      // receipt photo base64 থেকে blob বানাও
      if (payload._receipt_photo_base64) {
        try {
          const blob = await fetch(payload._receipt_photo_base64).then(r => r.blob())
          const uploadForm = new FormData()
          uploadForm.append('receipt_photo', blob, 'receipt.jpg')
          const uploadRes = await api.post('/sales/upload-receipt', uploadForm, {
            headers: { 'Content-Type': 'multipart/form-data' },
          })
          payload.receipt_photo = uploadRes.data.data?.url
        } catch {
          // ছবি upload ব্যর্থ হলেও sale চলবে
        }
        delete payload._receipt_photo_base64
      }

      // offline-এ order_id ছিল না — এখন fetch করো
      if (!payload.order_id) {
        try {
          const orderRes = await api.get('/orders/today')
          const fetchedId = orderRes.data.data?.id
          if (!fetchedId) {
            // order পাওয়া গেছে কিন্তু id নেই — sync করা যাবে না
            throw new Error('আজকের order পাওয়া যায়নি। প্রথমে order তৈরি করুন।')
          }
          payload.order_id = fetchedId
        } catch (orderErr) {
          // order fetch ব্যর্থ — backend order_id ছাড়া sale block করে,
          // তাই এখানেই abort করো। syncItem-এর outer catch এটা handle করবে।
          throw orderErr
        }
      }

      await api.post('/sales', payload)

    } else if (item.type === 'VISIT') {
      const formData = new FormData()
      const p = item.payload

      formData.append('customer_id', p.customer_id)
      formData.append('will_sell', p.will_sell)
      if (p.route_id) formData.append('route_id', p.route_id)
      if (p.no_sell_reason) formData.append('no_sell_reason', p.no_sell_reason)
      if (p.latitude)  formData.append('latitude',  p.latitude)
      if (p.longitude) formData.append('longitude', p.longitude)

      // closed shop photo
      if (p._closed_photo_base64) {
        try {
          const blob = await fetch(p._closed_photo_base64).then(r => r.blob())
          formData.append('closed_shop_photo', blob, 'closed_shop.jpg')
        } catch { /* ignore */ }
      }

      await api.post('/sales/visit', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })

    } else if (item.type === 'ORDER') {
      await api.post('/orders', item.payload)

    } else if (item.type === 'ATTENDANCE') {
      await api.post('/attendance/checkin', item.payload)

    } else if (item.type === 'COLLECTION') {
      // ✅ receipt photo base64 → blob, বাকি fields FormData-তে
      const { _receipt_photo, ...body } = item.payload

      const formData = new FormData()
      Object.entries(body).forEach(([k, v]) => {
        if (v !== undefined && v !== null) formData.append(k, v)
      })

      if (_receipt_photo) {
        try {
          const res  = await fetch(_receipt_photo)
          const blob = await res.blob()
          formData.append('receipt_photo', blob, 'receipt.jpg')
        } catch { /* ছবি ছাড়াও collection submit হবে */ }
      }

      await api.post('/collections', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })

    // ✅ NEW (Phase 5 — কোড অডিট): QR স্ক্যান/connection-request offline-queue
    // connectViaQrScan/sendConnectionRequest ব্যাকএন্ডে ইতিমধ্যেই idempotency-সদৃশ
    // dup-check আছে (status IN pending/connected/blocked) — তাই sync দেরি হয়ে
    // ততক্ষণে অন্য কোনোভাবে (staff অন্য উপায়ে, বা customer নিজে request পাঠিয়ে)
    // সংযোগ হয়ে গেলেও, এই sync ব্যর্থ হবে ঠিকই কিন্তু ডুপ্লিকেট/করাপ্ট ডেটা তৈরি করবে না।
    } else if (item.type === 'QR_CONNECT') {
      await api.post('/connections/qr-scan', item.payload)

    } else if (item.type === 'CONNECTION_REQUEST') {
      await api.post('/connections/request', item.payload)
    }

    await removeQueueItem(item.id)
    return { success: true }

  } catch (err) {
    const newRetry = (item.retry_count || 0) + 1
    // ৩ বারের বেশি fail হলে failed mark করো
    const newStatus = newRetry >= 3 ? 'failed' : 'pending'
    const errorMsg  = err.response?.data?.message || err.message
    // নেট/সার্ভার সমস্যা হলে retry গোনা হবে না — pending থাকবে
    const status = err.response?.status
    if ((!err.response && err.request) || status >= 500 || status === 401) {
      await updateQueueItem(item.id, { status: 'pending', last_error: errorMsg })
      return { success: false, item, errorMsg, transient: true }
    }
    await updateQueueItem(item.id, {
      status: newStatus,
      retry_count: newRetry,
      last_error: errorMsg,
    })
    return { success: false, item, errorMsg }
  }
}

// ── সব pending items sync করা ───────────────────────────────
export async function syncAll() {
  if (isSyncing) return
  if (!navigator.onLine) return

  isSyncing = true   // await-এর আগেই lock
  try {
    await runSync()
  } finally {
    isSyncing = false
  }
}

async function runSync() {
  const items = await getPendingQueue()
  const toSync = items.filter(i => i.status === 'pending' || i.status === 'syncing')
  if (toSync.length === 0) return

  const toastId = toast.loading(
    `⏳ ${toSync.length}টি offline ডেটা sync হচ্ছে...`,
    { duration: Infinity }
  )

  let successCount = 0
  const failures   = []   // { item, errorMsg }

  for (const item of toSync) {
    const result = await syncItem(item)
    if (result.success) successCount++
    else failures.push({ item: result.item, errorMsg: result.errorMsg })
    if (result.transient) break   // নেট খারাপ — ক্রম ঠিক রেখে পরে চেষ্টা
  }

  toast.dismiss(toastId)

  const failCount = failures.length

  if (successCount > 0 && failCount === 0) {
    toast.success(`✅ ${successCount}টি ডেটা সফলভাবে sync হয়েছে!`, { duration: 4000 })

  } else if (successCount > 0 && failCount > 0) {
    toast(`✅ ${successCount}টি sync হয়েছে, ⚠️ ${failCount}টি ব্যর্থ হয়েছে`, {
      icon: '⚠️',
      duration: 5000,
    })
    // প্রতিটি failure-এর জন্য আলাদা বিস্তারিত toast
    failures.forEach(({ item, errorMsg }) => {
      const label = _itemLabel(item)
      toast.error(`❌ ${label} — ${errorMsg}`, { duration: 8000 })
    })

  } else if (failCount > 0) {
    failures.forEach(({ item, errorMsg }) => {
      const label = _itemLabel(item)
      toast.error(`❌ ${label} — ${errorMsg}`, { duration: 8000 })
    })
  }

  // Update listener
  const remaining = await getPendingCount()
  notifyListeners(remaining)
}

// ── Online event এ auto sync ─────────────────────────────────
let autoSyncStarted = false

export function initAutoSync() {
  if (autoSyncStarted) return
  autoSyncStarted = true
  // দুর্বল নেটে pending থেকে গেলে প্রতি মিনিটে আবার চেষ্টা
  setInterval(() => syncAll(), 60_000)

  // App crash হলে 'syncing' status আটকে যেতে পারে —
  // startup-এ এগুলো 'pending'-এ reset করো
  getPendingQueue().then(items => {
    const stuck = items.filter(i => i.status === 'syncing')
    stuck.forEach(i => updateQueueItem(i.id, { status: 'pending' }))
  })

  window.addEventListener('online', () => {
    setTimeout(() => syncAll(), 1500) // একটু দেরি করে sync শুরু
  })

  // App open হলেও check করো
  if (navigator.onLine) {
    setTimeout(() => syncAll(), 3000)
  }
}

// ── Manual retry (failed items) ─────────────────────────────
// ✅ FIX #6: retry_count reset করা বন্ধ — সর্বোচ্চ MAX_MANUAL_RETRY বার manual retry
// Exponential backoff: পরবর্তী retry কখন allowed তা next_retry_at দিয়ে track করা হয়
const MAX_MANUAL_RETRY = 5  // মোট এত বার manual retry করা যাবে (auto + manual মিলিয়ে)

export async function retryFailed() {
  const items = await getPendingQueue()
  const now   = Date.now()
  const failed = items.filter(i => i.status === 'failed')

  let skippedCount = 0
  for (const item of failed) {
    const totalRetries = item.retry_count || 0

    // ✅ MAX cap — এর বেশি retry করলে server flood হতে পারে
    if (totalRetries >= MAX_MANUAL_RETRY) {
      skippedCount++
      continue
    }

    // ✅ Exponential backoff: 2^retry * 30s (max 10 min)
    // next_retry_at set না থাকলে এখনই retry করা যাবে
    if (item.next_retry_at && item.next_retry_at > now) {
      const waitSec = Math.round((item.next_retry_at - now) / 1000)
      skippedCount++
      continue
    }

    // Backoff delay হিসাব — পরবর্তী failure-এর জন্য
    const backoffMs = Math.min(Math.pow(2, totalRetries) * 30_000, 600_000) // max 10 min

    await updateQueueItem(item.id, {
      status:        'pending',
      next_retry_at: now + backoffMs,   // পরবর্তী retry-এর আগে এই সময় পর্যন্ত অপেক্ষা
    })
  }

  if (skippedCount > 0) {
    const msg = skippedCount === failed.length
      ? `⏳ সব item হয় সর্বোচ্চ retry শেষ করেছে বা backoff-এ আছে।`
      : `⚠️ ${skippedCount}টি item এখনও retry করার সময় হয়নি বা সর্বোচ্চ সীমায় পৌঁছেছে।`
    toast(msg, { icon: 'ℹ️', duration: 4000 })
  }

  await syncAll()
}
