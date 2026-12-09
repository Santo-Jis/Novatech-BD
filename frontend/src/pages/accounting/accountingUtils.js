// Accounting Phase 1 — সব পেজের সাধারণ সহায়ক
export { todayBD } from '../../components/expenses/expenseConstants'

export const TYPE_LABEL = {
  asset: 'সম্পদ', liability: 'দায়', equity: 'মালিকানা স্বত্ব', income: 'আয়', expense: 'ব্যয়',
}
export const TYPE_ORDER = ['asset', 'liability', 'equity', 'income', 'expense']
export const TYPE_OPTIONS = TYPE_ORDER.map(v => ({ value: v, label: TYPE_LABEL[v] }))

export const VOUCHER_LABEL = {
  journal: 'জার্নাল', opening: 'ওপেনিং ব্যালেন্স', adjustment: 'সমন্বয়', reversal: 'উল্টো এন্ট্রি', auto: 'অটো',
}

// টাকার অঙ্ক — সবসময় ২ দশমিক; শূন্য হলে ড্যাশ (লেজারে পরিষ্কার দেখানোর জন্য)
export const fmtAmt = (n, dash = false) => {
  const v = Number(n || 0)
  if (dash && v === 0) return '—'
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// Debit/Credit সহ ব্যালেন্স — স্বাভাবিক দিকের উল্টো হলে ঋণাত্মক দেখায়
export const fmtBal = (n) => {
  const v = Number(n || 0)
  return v < 0 ? `(${fmtAmt(Math.abs(v))})` : fmtAmt(v)
}

export const apiError = (e, fallback = 'কাজটি সম্পন্ন করা যায়নি।') =>
  e?.response?.data?.message || e?.message || fallback

export const monthStart = (d) => d.slice(0, 8) + '01'

// আর্থিক বছর (জুলাই–জুন) শুরুর তারিখ
export const fiscalStart = (ymd) => {
  const y = parseInt(ymd.slice(0, 4), 10)
  const m = parseInt(ymd.slice(5, 7), 10)
  return `${m >= 7 ? y : y - 1}-07-01`
}
