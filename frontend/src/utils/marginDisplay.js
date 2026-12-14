// ─────────────────────────────────────────────────────────────
// মার্জিন ও ঝুঁকি-সমন্বিত মার্জিন (বিশুদ্ধ ফাংশন, UI-মুক্ত)
//
// নামমাত্র লাভ  = বিক্রয়মূল্য (ছাড়ের পর) − কেনা দাম          [আগে থেকে যেমন ছিল]
// রিপ্লেসের ক্ষতি = কেনা দাম × আনুমানিক রিপ্লেস% ÷ ১০০
//   (ধরা হয় রিপ্লেস হওয়া প্রতিটি নষ্ট পিসের কেনা দাম ক্ষতি)
// সাপ্লায়ার ফেরত% থাকলে: নিট ক্ষতি = কেনা দাম × রিপ্লেস% × (১ − ফেরত% ÷ ১০০)  (সেট না থাকলে ০% = পুরো ক্ষতি)
// ঝুঁকি-সমন্বিত লাভ = নামমাত্র লাভ − নিট ক্ষতি
//
// % সবসময় বিক্রয়মূল্যের ওপর (বিদ্যমান MarginSummary-র নিয়ম অপরিবর্তিত)।
// ─────────────────────────────────────────────────────────────

const num = (v) => {
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : 0
}

// ছাড় বাদ দিয়ে আসল বিক্রয়মূল্য (VAT/Tax সরকারের টাকা, লাভে ধরা হয় না)
export function sellPriceAfterDiscount(price, discount = 0, discountType = 'flat') {
  const p = num(price)
  const d = num(discount)
  const discAmt = discountType === 'percent' ? (p * d) / 100 : d
  return { sellPrice: Math.max(0, p - discAmt), discAmt }
}

// রিপ্লেস% বৈধ (০..১০০) হলে সংখ্যা, নইলে null ("সেট নেই")। ০ বৈধ।
export function normalizeReplacePct(v) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null
}

// ফেরত: null (দেখানোর মতো কিছু নেই: দাম বা কেনা দাম ০) অথবা
//   { margin, marginPct, replacePct|null, loss|null, adjustedMargin|null, adjustedPct|null }
// ⚠️ "দেখানোর মতো কিছু আছে কিনা" মূল দাম (price) ও কেনা দামের ওপর — ছাড়ের পরের দামের ওপর নয়।
//    (১০০% ছাড়ে sellPrice = ০ হলেও লোকসান দেখানো দরকার; আগের MarginSummary-ও এভাবেই চলত)
export function computeMargin({ price, sellPrice, cost, replacePct, refundPct }) {
  const s = num(sellPrice)
  const c = num(cost)
  const basePrice = price === undefined ? s : num(price)
  if (!basePrice || !c) return null
  const margin = s - c
  const marginPct = s > 0 ? (margin / s) * 100 : 0
  const rp = normalizeReplacePct(replacePct)
  if (rp === null) {
    return { margin, marginPct, replacePct: null, refundPct: null, grossLoss: null, loss: null, adjustedMargin: null, adjustedPct: null }
  }
  const rf = normalizeReplacePct(refundPct) ?? 0          // সেট না থাকলে ০% ফেরত
  const grossLoss = (c * rp) / 100                       // ফেরতের আগে
  const loss = grossLoss * (1 - rf / 100)                // নিট ক্ষতি
  const adjustedMargin = margin - loss
  const adjustedPct = s > 0 ? (adjustedMargin / s) * 100 : 0
  return { margin, marginPct, replacePct: rp, refundPct: rf, grossLoss, loss, adjustedMargin, adjustedPct }
}
