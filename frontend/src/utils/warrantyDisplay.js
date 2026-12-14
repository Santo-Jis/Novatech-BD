// ─────────────────────────────────────────────────────────────
// গ্যারান্টি-নীতির দেখানোর হেল্পার (বিশুদ্ধ ফাংশন, UI-মুক্ত)
//
// products.warranty_months: null/undefined = নীতি সেট নেই | 0 = নন-গ্যারান্টি | N = N মাস
// নিয়মগুলোর আসল প্রয়োগ সার্ভারে (backend/src/services/warranty.service.js) — এখানকার সবকিছু
// শুধু আগাম ইঙ্গিত; সার্ভারের সিদ্ধান্তই চূড়ান্ত।
// ─────────────────────────────────────────────────────────────

const BN = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯']
export const bn = (n) => String(n).replace(/\d/g, (d) => BN[d])

// সার্ভারের appliesTo-র প্রতিফলন: শুধু রিপ্লেস + ক্ষতিগ্রস্ত/অন্যান্য
export const warrantyApplies = (type, reason) =>
  type === 'replacement' && (reason === 'damaged' || reason === 'other')

export const normalizeMonths = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 ? n : null
}

// ১২ মাসের গুণিতক হলে বছরে ("১ বছর"), নইলে মাসে ("৬ মাস")
export const formatMonths = (m) => (m % 12 === 0 ? `${bn(m / 12)} বছর` : `${bn(m)} মাস`)

// → { text, tone: 'ok' | 'bad' | 'warn' }
export function warrantyLabel(product) {
  const m = normalizeMonths(product?.warranty_months)
  if (m === 0) return { text: 'নন-গ্যারান্টি — রিপ্লেস হবে না', tone: 'bad' }
  if (m === null) return { text: 'গ্যারান্টির নীতি সেট নেই', tone: 'warn' }
  return { text: `গ্যারান্টি: ${formatMonths(m)}`, tone: 'ok' }
}

// সার্ভারের warranty_check.status → ম্যানেজারের জন্য ব্যাজ (null হলে ব্যাজ নেই)
export function warrantyBadge(check) {
  if (!check || typeof check !== 'object') return null
  switch (check.status) {
    case 'exception_requested': return { text: 'ব্যতিক্রম অনুরোধ', tone: 'bad' }
    case 'review':              return { text: check.proof_type === 'verbal' ? 'মৌখিক দাবি' : 'যাচাই দরকার', tone: 'warn' }
    case 'ok':                  return { text: 'কার্ডে তারিখ', tone: 'ok' }
    default:                    return null
  }
}

// ম্যানেজারকে দেখানোর বিবরণ-লাইনগুলো (কিছু না থাকলে খালি তালিকা)
export function warrantyDetailLines(check) {
  if (!check || typeof check !== 'object') return []
  const lines = []
  if (check.proof_type === 'card' && check.shop_sale_date) lines.push(`কার্ডের তারিখ: ${check.shop_sale_date}`)
  if (check.proof_type === 'verbal') lines.push('প্রমাণ: মুখের কথা (তারিখ যাচাই করা যায়নি)')
  for (const it of check.items || []) {
    const bits = []
    if (it.warranty_months === 0) bits.push('নন-গ্যারান্টি')
    else if (it.warranty_months === null || it.warranty_months === undefined) bits.push('নীতি সেট নেই')
    else bits.push(`মেয়াদ ${formatMonths(it.warranty_months)}`)
    if (typeof it.bought_qty === 'number') bits.push(`কেনা ${bn(it.bought_qty)}, আগে রিপ্লেস ${bn(it.claimed_qty || 0)}`)
    if (it.deadline) bits.push(`মেয়াদ শেষ ${it.deadline}`)
    if (it.window_end) bits.push(`সর্বোচ্চ জানালা ${it.window_end}`)
    lines.push(`${it.product_name || 'পণ্য'}: ${bits.join(' · ')}`)
  }
  if (check.exception?.note) lines.push(`ব্যতিক্রমের কারণ (SR): ${check.exception.note}`)
  const d = check.exception_decision
  if (d) lines.push(`ব্যতিক্রম ${d.decision === 'approved' ? 'অনুমোদিত' : 'বাতিল'}`)
  return lines
}
