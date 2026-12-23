// চালাতে: node scripts/gpsThrottle.check.mjs   (কোনো টেস্ট-রানার/dependency লাগে না — Node-এর নিজস্ব ESM)
// ⚠️ src/utils/gpsThrottle.js বিশুদ্ধ ESM রাখতে হবে (কোনো React/ব্রাউজার import নয়), নইলে এই চেক ভাঙবে।
import assert from 'node:assert/strict'
import { shouldSendLocation, distanceMeters, MIN_MOVE_METERS, HEARTBEAT_MS } from '../src/utils/gpsThrottle.js'

const T = 1_700_000_000_000
const p = (lat, lng, ts) => ({ latitude: lat, longitude: lng, ts })
let n = 0; const t = (name, fn) => { fn(); n++; console.log('  ✓', name) }

t('প্রথম পিং সবসময় যায়', () => assert.equal(shouldSendLocation(null, p(23.78, 90.41, T)), true))
t('দাঁড়িয়ে থাকলে (<২০ মি, <২ মিনিট) যায় না', () => {
  const last = p(23.78, 90.41, T)
  assert.equal(shouldSendLocation(last, p(23.78002, 90.41001, T + 30_000)), false)   // ~২.৫ মি
  assert.equal(shouldSendLocation(last, p(23.78, 90.41, T + 90_000)), false)
})
t('২০ মিটারের বেশি সরলে সাথে সাথে যায়', () => {
  assert.equal(shouldSendLocation(p(23.78, 90.41, T), p(23.7802, 90.41, T + 30_000)), true)   // ~২২ মি
})
t('স্থির থাকলেও ২ মিনিটে হৃৎস্পন্দন যায়', () => {
  const last = p(23.78, 90.41, T)
  assert.equal(shouldSendLocation(last, p(23.78, 90.41, T + HEARTBEAT_MS - 1)), false)
  assert.equal(shouldSendLocation(last, p(23.78, 90.41, T + HEARTBEAT_MS)), true)
})
t('force=true হলে (GPS error থেকে ফেরা) সবসময় যায়', () => {
  const last = p(23.78, 90.41, T)
  assert.equal(shouldSendLocation(last, p(23.78, 90.41, T + 1000), true), true)   // স্থির ও তাজা হলেও force-এ যায়
  assert.equal(shouldSendLocation(last, p(23.78, 90.41, T + 1000), false), false)   // force ছাড়া যায় না
})
t('হৃৎস্পন্দন (২ মি) ম্যানেজারের "পুরনো" সীমা (৫ মি)-র অনেক নিচে', () => assert.ok(HEARTBEAT_MS * 2 < 5 * 60_000))
t('জিটার-সীমা সার্ভারের trail-সীমা (১৫ মি)-র চেয়ে কম নয়', () => assert.ok(MIN_MOVE_METERS >= 15))
t('দূরত্ব-হিসাব সঠিক (১° অক্ষাংশ ≈ ১১১ কিমি)', () => {
  const d = distanceMeters({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 0 })
  assert.ok(Math.abs(d - 111195) < 200, String(d))
})
t('একই বিন্দুতে দূরত্ব ০', () => assert.equal(distanceMeters(p(23.7, 90.4, 0), p(23.7, 90.4, 0)), 0))
t('১ ঘণ্টায় স্থির SR: ৩০-সেকেন্ডের ১২০ টিক → মাত্র ৩০টা request (৭৫% কম)', () => {
  let last = null, sent = 0
  for (let i = 0; i < 120; i++) {
    const now = p(23.78 + (i % 3) * 1e-5, 90.41, T + i * 30_000)   // ~১ মি জিটার
    if (shouldSendLocation(last, now, i === 0)) { sent++; last = now }
  }
  assert.equal(sent, 30)
})
t('চলমান SR (প্রতি ৩০ সে. ~১০০ মি): কোনো ঝাপসা/বাদ নেই — ১২০ টিকেই ১২০ request', () => {
  let last = null, sent = 0
  for (let i = 0; i < 120; i++) {
    const now = p(23.78 + i * 0.001, 90.41, T + i * 30_000)
    if (shouldSendLocation(last, now, i === 0)) { sent++; last = now }
  }
  assert.equal(sent, 120)
})
console.log(`\n${n}/${n} পাস`)
