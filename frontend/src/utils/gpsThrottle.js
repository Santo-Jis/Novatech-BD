// ============================================================
// utils/gpsThrottle.js — GPS পিং কখন সার্ভারে পাঠানো দরকার (বিশুদ্ধ ফাংশন, কোনো ব্রাউজার-নির্ভরতা নেই)
//
// কেন: SR দাঁড়িয়ে থাকলেও (দোকানে, লাঞ্চে) প্রতি ৩০ সেকেন্ডে একই জায়গার request যেত — প্রতিটায় সার্ভারে
// auth + check-in যাচাই, Firebase live-লেখা। এখন: ১৫ মিটারের কম সরলে এবং শেষ পাঠানোর পর ২ মিনিট না
// পেরোলে পাঠানো হয় না। ২ মিনিটের হৃৎস্পন্দন রাখা হয়েছে কারণ ম্যানেজারের ম্যাপ ৫ মিনিটের বেশি পুরনো
// ডেটাকে "পুরনো ⚠️" দেখায় (LiveTracking.jsx) — ২ মিনিটে সেই সীমার অনেক নিচে থাকি।
// ⚠️ চলমান SR-এ কোনো পরিবর্তন নেই: ২০ মিটার বা বেশি সরলেই পরের ৩০-সেকেন্ডের টিকেই যায়।
// ============================================================

export const MIN_MOVE_METERS   = 20           // সার্ভারের trail-সীমা (১৫ মি)-র চেয়ে সামান্য বেশি: GPS jitter ঠেকাতে
export const HEARTBEAT_MS      = 2 * 60 * 1000 // স্থির থাকলেও এর বেশি চুপ থাকা নয়

const toRad = (d) => (d * Math.PI) / 180

export function distanceMeters(a, b) {
  const R = 6371000
  const dLat = toRad(b.latitude - a.latitude)
  const dLon = toRad(b.longitude - a.longitude)
  const h = Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

/**
 * @param last  শেষ সফলভাবে পাঠানো { latitude, longitude, ts } অথবা null
 * @param now   বর্তমান { latitude, longitude, ts }
 * @param force true হলে (যেমন GPS error থেকে ফেরার পর) সবসময় পাঠাও
 */
export function shouldSendLocation(last, now, force = false) {
  if (force || !last) return true
  if (now.ts - last.ts >= HEARTBEAT_MS) return true
  return distanceMeters(last, now) >= MIN_MOVE_METERS
}
