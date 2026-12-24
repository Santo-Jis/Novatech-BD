// অফলাইনে করা বিক্রি/আদায়ের অস্থায়ী রসিদ — ফোনেই দেখা, প্রিন্ট ও শেয়ার করার জন্য।
// ⚠️ এটা চূড়ান্ত ইনভয়েস নয়: নেট এলে সার্ভার নিজে ইনভয়েস বানিয়ে কাস্টমারকে WhatsApp-এ পাঠায়।
// সংরক্ষণ localStorage-এ (১৪ দিন, সর্বোচ্চ ৬০টি) — IndexedDB cache-এর ২৪ ঘণ্টার মেয়াদে মুছে যেত।
const KEY      = 'zovorix_offline_receipts'
const MAX_KEEP = 60
const MAX_AGE  = 14 * 24 * 3600 * 1000

const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || [] } catch (e) { return [] } }
const put  = (arr) => { try { localStorage.setItem(KEY, JSON.stringify(arr.slice(0, MAX_KEEP))) } catch (e) { /* ignore */ } }

export function saveOfflineReceipt(r) {
  const rec = { ...r, id: r.id || r.key, created_at: r.created_at || Date.now() }
  const rest = load().filter(x => x.id !== rec.id && Date.now() - x.created_at < MAX_AGE)
  put([rec, ...rest])
  return rec.id
}
export const listOfflineReceipts = () => load().filter(x => Date.now() - x.created_at < MAX_AGE)
export const getOfflineReceipt   = (id) => load().find(x => x.id === id) || null

// অস্থায়ী রেফারেন্স নম্বর: OFF-২০২৬১২২৩-AB12
export function tempRef(ts = Date.now(), key = '') {
  const d = new Date(ts + 6 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '')
  return `OFF-${d}-${String(key).replace(/-/g, '').slice(0, 4).toUpperCase()}`
}

const money = (n) => '৳' + (Math.round((parseFloat(n) || 0) * 100) / 100).toLocaleString('en-IN')
const when  = (ts) => new Date(ts).toLocaleString('bn-BD', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const PAY   = { cash: 'নগদ', credit: 'বাকি', partial: 'আংশিক নগদ', bkash: 'bKash', nagad: 'Nagad', cheque: 'চেক' }

// WhatsApp/SMS-এ পাঠানোর সাদা লেখা
export function buildReceiptText(r) {
  const L = []
  L.push(r.kind === 'collection' ? '🧾 বাকি আদায়ের রসিদ (অস্থায়ী)' : '🧾 বিক্রয় রসিদ (অস্থায়ী)')
  L.push(`রেফ: ${r.ref}`)
  L.push(`তারিখ: ${when(r.created_at)}`)
  L.push(`দোকান: ${r.customer_name || '—'}`)
  if (r.sr_name) L.push(`বিক্রয় প্রতিনিধি: ${r.sr_name}`)
  L.push('')
  if (r.kind === 'collection') {
    L.push(`আদায়: ${money(r.amount)} (${PAY[r.payment_mode] || r.payment_mode})`)
    if (r.cheque_no) L.push(`চেক: ${r.cheque_bank || ''} ${r.cheque_no} ${r.cheque_date || ''}`.trim())
  } else {
    ;(r.items || []).forEach((i, n) => L.push(`${n + 1}. ${i.name} × ${i.qty} = ${money(i.price * i.qty)}`))
    ;(r.free_items || []).forEach(i => L.push(`🎁 ফ্রি: ${i.name} × ${i.qty}`))
    L.push('')
    L.push(`মোট: ${money(r.subtotal)}`)
    if (r.promo_discount > 0)  L.push(`প্রমোশন ছাড়: -${money(r.promo_discount)}`)
    if (r.credit_discount > 0) L.push(`জমা ব্যালেন্স থেকে: -${money(r.credit_discount)}`)
    if (r.vat > 0)             L.push(`ভ্যাট: ${money(r.vat)}`)
    L.push(`সর্বমোট: ${money(r.total)}`)
    L.push(`পেমেন্ট: ${PAY[r.payment_method] || r.payment_method}`)
    if (r.cash_received > 0) L.push(`নগদ পেয়েছি: ${money(r.cash_received)}`)
    if (r.due > 0)           L.push(`বাকি: ${money(r.due)}`)
  }
  L.push('')
  L.push('⚠️ অফলাইনে তৈরি অস্থায়ী রসিদ। চূড়ান্ত ইনভয়েস ও ছাড়ের হিসাব নেট এলে সার্ভার থেকে পাঠানো হবে।')
  return L.join('\n')
}

// বাংলাদেশি নম্বর → wa.me ফরম্যাট (01XXXXXXXXX → 8801XXXXXXXXX)
export function waNumber(phone) {
  const d = String(phone || '').replace(/\D/g, '')
  if (!d) return ''
  if (d.startsWith('880')) return d
  if (d.startsWith('0'))   return '88' + d
  return d
}
