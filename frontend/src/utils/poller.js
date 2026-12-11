// ============================================================
// utils/poller.js — visibility-aware, jitter + backoff সহ polling engine
//
// কেন: কয়েক ডজন setInterval সরাসরি ব্যবহার হচ্ছিল — ট্যাব/অ্যাপ background-এ
// গেলেও চলত, সব ইউজার একই সেকেন্ডে request মারত, আর সার্ভার ডাউন হলেও একই
// হারে ঠুকরাত। এখন:
//   • ট্যাব hidden হলে থামে, আবার visible হলেই একবার সাথে সাথে refresh
//   • প্রতিবার ±jitter% এলোমেলো ব্যবধান (thundering herd এড়াতে)
//   • callback throw করলে ব্যবধান দ্বিগুণ হতে থাকে (max পর্যন্ত), সফল হলে রিসেট
// callback-কে ব্যর্থতায় throw করতে হবে, নইলে backoff কাজ করবে না।
// ============================================================

export function createPoller(callback, intervalMs, { jitter = 0.1, maxBackoffMs = 5 * 60 * 1000 } = {}) {
  let timer = null
  let running = false
  let failures = 0
  let inFlight = false

  const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

  const nextDelay = () => {
    const base = Math.min(intervalMs * 2 ** failures, maxBackoffMs)
    return Math.max(1000, base * (1 + (Math.random() * 2 - 1) * jitter))
  }

  const schedule = () => {
    if (!running) return
    timer = setTimeout(tick, nextDelay())
  }

  const tick = async () => {
    timer = null
    if (!running || inFlight) return
    if (isHidden()) return // visible হলে onVisibility আবার চালু করবে
    inFlight = true
    try {
      await callback()
      failures = 0
    } catch {
      failures = Math.min(failures + 1, 6)
    } finally {
      inFlight = false
    }
    schedule()
  }

  const onVisibility = () => {
    if (running && !isHidden() && timer === null && !inFlight) tick()
  }

  return {
    start({ immediate = true } = {}) {
      if (running) return
      running = true
      failures = 0
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
      if (immediate) tick()
      else schedule()
    },
    stop() {
      running = false
      if (timer) clearTimeout(timer)
      timer = null
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    },
    // হাতে-কলমে এখনই একবার চালাও (যেমন action-এর পর)
    async trigger() {
      if (timer) { clearTimeout(timer); timer = null }
      if (!running) { try { await callback() } catch { /* ignore */ } return }
      await tick()
    },
  }
}
