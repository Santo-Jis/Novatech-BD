// GPS ট্র্যাকার — (১) অফলাইনে পয়েন্ট ফোনে জমা রাখে, নেট এলে ব্যাচে পাঠায়
//                  (২) নেটিভ অ্যাপে ব্যাকগ্রাউন্ড ফোরগ্রাউন্ড-সার্ভিস (স্ক্রিন বন্ধ/অ্যাপ ব্যাকগ্রাউন্ডেও চলে)
import { Capacitor, registerPlugin } from '@capacitor/core'
import api from '../api/axios'

const KEY         = 'zovorix_gps_queue'
const MAX_POINTS  = 3000        // সর্বোচ্চ জমা (পুরনোগুলো আগে বাদ যায়)
const CHUNK       = 200         // একবারে সার্ভারে পাঠানোর পয়েন্ট
const MIN_GAP_MS  = 25000       // দুই পয়েন্টের ন্যূনতম ব্যবধান (~৩০ সেকেন্ড)
const HEARTBEAT_MS = 120000     // স্থির থাকলেও প্রতি ২ মিনিটে লাইভ অবস্থান নবায়ন (gpsThrottle-এর সাথে মিল)

// ব্যাটারি (থাকলে) — ম্যানেজার/অ্যাডমিন লাইভ ম্যাপে দেখেন
let batteryInfo = null   // { level: 0-100, charging: bool }
function initBattery() {
  try {
    if (typeof navigator === 'undefined' || !navigator.getBattery) return
    navigator.getBattery().then((b) => {
      const upd = () => { batteryInfo = { level: Math.round(b.level * 100), charging: !!b.charging } }
      upd()
      b.addEventListener('levelchange', upd)
      b.addEventListener('chargingchange', upd)
    }).catch(() => {})
  } catch (e) { /* ignore */ }
}
initBattery()

let lastTs   = 0
let lastFix  = null
let flushing = false
let flushStarted = false

const load  = () => { try { return JSON.parse(localStorage.getItem(KEY)) || [] } catch (e) { return [] } }
const store = (arr) => { try { localStorage.setItem(KEY, JSON.stringify(arr.slice(-MAX_POINTS))) } catch (e) { /* ignore */ } }

// একটা GPS পয়েন্ট জমা রাখো (ফোনে), তারপর পাঠানোর চেষ্টা
export function recordPoint(loc) {
  if (!loc || loc.latitude == null || loc.longitude == null) return
  const ts = Number(loc.time) || Date.now()
  lastFix = { latitude: loc.latitude, longitude: loc.longitude, accuracy: loc.accuracy == null ? null : loc.accuracy, ts }
  if (ts - lastTs < MIN_GAP_MS) return
  lastTs = ts
  const q = load()
  const pt = { latitude: loc.latitude, longitude: loc.longitude, accuracy: lastFix.accuracy, ts }
  if (batteryInfo) { pt.battery = batteryInfo.level; pt.charging = batteryInfo.charging }
  q.push(pt)
  store(q)
  flushPoints()
}

export async function flushPoints() {
  if (flushing || !navigator.onLine) return
  flushing = true
  try {
    for (;;) {
      const q = load()
      if (!q.length) break
      const chunk = q.slice(0, CHUNK)
      try {
        await api.post('/location/batch', { points: chunk })
      } catch (err) {
        const s = err.response && err.response.status
        // নেট/সার্ভার সমস্যা বা লগইন নবায়ন চলছে — পয়েন্ট রেখে দাও, পরে আবার
        if (!err.response || s >= 500 || s === 401 || s === 429) break
        // অন্য 4xx (যেমন চেক-ইন নেই) — এই ব্যাচ বাদ, নইলে সারি আটকে যাবে
      }
      store(load().slice(chunk.length))
    }
  } finally {
    flushing = false
  }
}

// নেট ফিরলে + প্রতি মিনিটে জমা পয়েন্ট পাঠাও; স্থির থাকলে লাইভ অবস্থান নবায়ন
export function initGpsFlush() {
  if (flushStarted) return
  flushStarted = true
  window.addEventListener('online', () => flushPoints())
  setInterval(() => {
    if (lastFix && Date.now() - lastFix.ts < 5 * 60000 && Date.now() - lastTs >= HEARTBEAT_MS) {
      recordPoint({ ...lastFix, time: Date.now() })
    } else {
      flushPoints()
    }
  }, 30000)
}

// ── নেটিভ ব্যাকগ্রাউন্ড ট্র্যাকিং ────────────────────────────
let BackgroundGeolocation = null
let watcherId = null
let starting  = false

export async function startNativeTracking(onError) {
  if (!Capacitor.isNativePlatform() || watcherId || starting) return
  starting = true
  try {
    if (!BackgroundGeolocation) BackgroundGeolocation = registerPlugin('BackgroundGeolocation')
    watcherId = await BackgroundGeolocation.addWatcher(
      {
        backgroundTitle:   'ZovoriX — কাজের ট্র্যাকিং চালু',
        backgroundMessage: 'কাজের সময় আপনার লোকেশন রেকর্ড হচ্ছে',
        requestPermissions: true,
        stale: false,
        distanceFilter: 20,
      },
      (loc, err) => {
        if (err) { if (onError) onError(err); return }
        if (loc) recordPoint(loc)
      }
    )
  } catch (e) {
    if (onError) onError(e)
  } finally {
    starting = false
  }
}

export async function stopNativeTracking() {
  if (!watcherId || !BackgroundGeolocation) return
  const id = watcherId
  watcherId = null
  try { await BackgroundGeolocation.removeWatcher({ id }) } catch (e) { /* ignore */ }
}
