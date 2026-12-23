// ============================================================
// utils/downloadError.js — ফাইল-ডাউনলোড (responseType: 'blob') ব্যর্থ হলে সার্ভারের বার্তা বের করা
//
// সমস্যা: axios-এ `responseType: 'blob'` দিলে *এরর রেসপন্সও* Blob হয়ে আসে। তাই
// `err.response.data.message` হয় `undefined`, আর `catch { toast.error('সমস্যা হয়েছে') }` সার্ভারের আসল
// কারণ ("তারিখের পরিসর ছোট করুন" / "কিছুক্ষণ পরে চেষ্টা করুন") কখনো দেখায় না।
// এই হেলপার Blob-টা টেক্সট করে JSON পার্স করে বার্তা ফেরত দেয় (না পারলে fallback)।
// বিশুদ্ধ ফাংশন — কোনো React/ব্রাউজার-নির্ভরতা নেই, তাই `node scripts/downloadError.check.mjs`-এ চলে।
// ============================================================

const readBlobText = async (blob) => {
  if (typeof blob.text === 'function') return blob.text()
  return new Promise((resolve, reject) => {           // পুরনো WebView-এর জন্য FileReader fallback
    const fr = new FileReader()
    fr.onload  = () => resolve(String(fr.result))
    fr.onerror = () => reject(fr.error)
    fr.readAsText(blob)
  })
}

/**
 * @param err       axios error (error.response থাকতে পারে বা না-ও)
 * @param fallback  কিছুই না পেলে দেখানোর বার্তা
 * @returns {Promise<string>} ব্যবহারকারীকে দেখানোর বার্তা
 */
export async function getDownloadErrorMessage(err, fallback = 'সমস্যা হয়েছে।') {
  const res = err?.response
  if (!res) {
    // সার্ভারে পৌঁছায়নি (নেটওয়ার্ক/timeout) — "রিপোর্ট ব্যর্থ"-এর বদলে সঠিক কারণ
    return 'সার্ভারের সাথে সংযোগ হয়নি। ইন্টারনেট দেখে আবার চেষ্টা করুন।'
  }
  let data = res.data
  try {
    if (typeof Blob !== 'undefined' && data instanceof Blob) data = JSON.parse(await readBlobText(data))
    else if (typeof data === 'string') data = JSON.parse(data)
  } catch { /* JSON নয় (যেমন HTML এরর-পেজ) — নিচে status দিয়ে বার্তা */ }

  const serverMsg = data && typeof data === 'object' ? data.message : null
  if (serverMsg && typeof serverMsg === 'string') return serverMsg

  if (res.status === 413) return 'রিপোর্টটি অনেক বড় — তারিখের পরিসর ছোট করে আবার চেষ্টা করুন।'
  if (res.status === 429) return 'এই মুহূর্তে অনেকগুলো রিপোর্ট তৈরি হচ্ছে। কয়েক সেকেন্ড পরে আবার চেষ্টা করুন।'
  if (res.status === 403) return 'এই রিপোর্ট দেখার অনুমতি আপনার নেই।'
  return fallback
}
