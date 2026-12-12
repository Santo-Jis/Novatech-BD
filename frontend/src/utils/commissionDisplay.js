// ─────────────────────────────────────────────────────────────
// প্রডাক্টের পাশে SR-এর কমিশন দেখানোর হেল্পার (বিশুদ্ধ ফাংশন, UI-মুক্ত)
//
// ডেটা আসে GET /products থেকে (শুধু worker রোলে):
//   commission_rate   : সংখ্যা (%) বা null
//   commission_source : 'product' | 'sr_rate' | 'slab' | undefined
//
// 'slab' হলে rate = null — স্ল্যাব দিনের মোট বিক্রির উপর নির্ভর করে, তাই
// প্রডাক্টপ্রতি নিখুঁত অঙ্ক দেখানো যায় না। ইচ্ছে করে অঙ্ক বানানো হয় না।
//
// ⚠️ এখানকার অঙ্ক সবসময় "আনুমানিক": আসল কমিশন সার্ভারে বিক্রির মুহূর্তের রেট-স্ন্যাপশটে
//    হিসাব হয়; পণ্যের তালিকা অফলাইন ক্যাশেও থাকে (কয়েক ঘণ্টা পুরনো হতে পারে); আর বাকি
//    বিক্রিতে শুধু নগদ-পাওয়া অংশে, ছাড় থাকলে ছাড় বাদে কমিশন হয়।
// ─────────────────────────────────────────────────────────────

const hasKnownRate = (p) =>
  !!p &&
  (p.commission_source === 'product' || p.commission_source === 'sr_rate') &&
  Number.isFinite(Number(p.commission_rate)) &&
  p.commission_rate !== null && p.commission_rate !== ''

// দেখানোর মতো তথ্য না থাকলে null (UI তখন কিছুই দেখায় না)
export function commissionRateLabel(p) {
  if (!p || !p.commission_source) return null
  if (hasKnownRate(p)) return `কমিশন ${Number(p.commission_rate)}%`
  if (p.commission_source === 'slab') return 'কমিশন: স্ল্যাব অনুযায়ী'
  return null
}

// রেট জানা থাকলেই শুধু অঙ্ক; স্ল্যাব/অজানা হলে null (আন্দাজে সংখ্যা নয়)
export function commissionAmount(p, lineTotal) {
  if (!hasKnownRate(p)) return null
  const t = Number(lineTotal)
  if (!Number.isFinite(t) || t <= 0) return null
  return Math.round((t * Number(p.commission_rate)) / 100 * 100) / 100
}

// রেটের উৎসের ছোট ব্যাখ্যা (tooltip/উপলেখের জন্য)
export function commissionSourceNote(p) {
  switch (p?.commission_source) {
    case 'product': return 'এই পণ্যে আপনার নির্দিষ্ট রেট'
    case 'sr_rate': return 'আপনার নির্দিষ্ট রেট'
    case 'slab':    return 'দিনের মোট বিক্রির স্ল্যাব অনুযায়ী — এই পণ্যের অঙ্ক আগে বলা যায় না'
    default:        return null
  }
}
