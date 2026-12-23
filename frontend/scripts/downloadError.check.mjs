// চালাতে: node scripts/downloadError.check.mjs   (কোনো টেস্ট-রানার লাগে না — Node 18+ এ Blob বিল্ট-ইন)
import assert from 'node:assert/strict'
import { getDownloadErrorMessage } from '../src/utils/downloadError.js'
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('  ✓', name) }
const blobOf = (obj) => new Blob([JSON.stringify(obj)], { type: 'application/json' })
const err = (status, data) => ({ response: { status, data } })

await t('🔒 মূল বাগ: Blob-এ মোড়া সার্ভার-বার্তা বের হয় (413)', async () => {
  const msg = 'এই রিপোর্টে 25,000টি সারি — PDF-এর সীমা 20,000টি। তারিখের পরিসর ছোট করে আবার চেষ্টা করুন।'
  assert.equal(await getDownloadErrorMessage(err(413, blobOf({ success: false, message: msg }))), msg)
})
await t('429-এর বার্তাও (Blob)', async () => {
  const msg = 'এই মুহূর্তে অনেকগুলো রিপোর্ট তৈরি হচ্ছে। কয়েক সেকেন্ড পরে আবার চেষ্টা করুন।'
  assert.equal(await getDownloadErrorMessage(err(429, blobOf({ message: msg }))), msg)
})
await t('সাধারণ (non-blob) অবজেক্ট ডেটাও কাজ করে', async () => {
  assert.equal(await getDownloadErrorMessage(err(400, { message: 'ভুল তারিখ' })), 'ভুল তারিখ')
})
await t('JSON-স্ট্রিং ডেটাও', async () => {
  assert.equal(await getDownloadErrorMessage(err(500, JSON.stringify({ message: 'x' }))), 'x')
})
await t('বার্তা না থাকলে 413 → নিজস্ব বাংলা বার্তা', async () => {
  assert.match(await getDownloadErrorMessage(err(413, blobOf({}))), /তারিখের পরিসর ছোট/)
})
await t('বার্তা না থাকলে 429 → নিজস্ব বার্তা', async () => {
  assert.match(await getDownloadErrorMessage(err(429, blobOf({}))), /কয়েক সেকেন্ড পরে/)
})
await t('HTML এরর-পেজ (JSON নয়) → ভাঙে না, fallback', async () => {
  const html = new Blob(['<html>502 Bad Gateway</html>'], { type: 'text/html' })
  assert.equal(await getDownloadErrorMessage(err(502, html), 'ফলব্যাক'), 'ফলব্যাক')
})
await t('নেটওয়ার্ক এরর (response নেই) → সংযোগ-বার্তা, "রিপোর্ট ব্যর্থ" নয়', async () => {
  assert.match(await getDownloadErrorMessage(new Error('Network Error'), 'ফলব্যাক'), /সংযোগ হয়নি/)
  assert.match(await getDownloadErrorMessage(undefined), /সংযোগ হয়নি/)
})
await t('খালি Blob → fallback', async () => {
  assert.equal(await getDownloadErrorMessage(err(500, new Blob([])), 'ফলব্যাক'), 'ফলব্যাক')
})
await t('বার্তা-ক্ষেত্র স্ট্রিং না হলে উপেক্ষিত (অবজেক্ট/সংখ্যা)', async () => {
  assert.equal(await getDownloadErrorMessage(err(500, blobOf({ message: { a: 1 } })), 'ফলব্যাক'), 'ফলব্যাক')
})
console.log(`\n${n}/${n} পাস`)
