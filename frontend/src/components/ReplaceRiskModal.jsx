import { useEffect, useState } from 'react'
import api from '../api/axios'
import Modal from './ui/Modal'
import Button from './ui/Button'

// ঝুঁকিপূর্ণ গ্যারান্টি-পণ্যের তালিকা: অ্যাডমিনের অনুমান বনাম সিস্টেমের হিসাব।
// ⚠️ শুধু তথ্য/সতর্কতা — এখান থেকে কিছু বদলায় না; অনুমান বদলাতে পণ্য সম্পাদনা করুন।
const fmt = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en', { maximumFractionDigits: 1 }))

const FLAG_LABEL = {
  loss_at_actual:   { text: 'আসল হারে লোকসান', cls: 'bg-red-100 text-red-700' },
  loss_at_estimate: { text: 'অনুমানেও লোকসান', cls: 'bg-red-100 text-red-700' },
  underestimated:   { text: 'অনুমান কম',       cls: 'bg-amber-100 text-amber-700' },
  no_estimate:      { text: 'অনুমান নেই',      cls: 'bg-amber-100 text-amber-700' },
}

export default function ReplaceRiskModal({ isOpen, onClose, onOpenProduct }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    setLoading(true); setError(false)
    api.get('/products/replace-risk')
      .then(res => { if (!cancelled) setData(res.data.data) })
      .catch(() => { if (!cancelled) setError(true) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [isOpen])

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="⚠️ রিপ্লেসমেন্ট ঝুঁকি — পণ্যের তালিকা"
      size="lg"
      footer={<Button variant="ghost" onClick={onClose}>বন্ধ করুন</Button>}
    >
      <div className="space-y-3 text-sm">
        <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
          অ্যাডমিনের বসানো অনুমানের সাথে গত {data?.window_months || 12} মাসের আসল হিসাব মিলিয়ে দেখা হয়েছে।
          আসল হার মোটামুটি নির্দেশক — নিখুঁত নয় (রিপ্লেস অনেক সময় আগের বিক্রির পণ্যের হয় এবং দোকানদারের বিক্রি সিস্টেমে নেই)।
          ১০০ পিসের কম বিক্রিতে আসল হার ধরা হয় না। এখান থেকে কিছু বদলায় না।
        </p>

        {loading && <p className="text-center text-gray-400 py-6">হিসাব হচ্ছে…</p>}
        {error && <p className="text-center text-red-500 py-6">তালিকা আনা যায়নি। আবার চেষ্টা করুন।</p>}

        {data && !loading && (
          data.items.length === 0 ? (
            <p className="text-center text-green-600 py-6">
              ✅ {data.total_warranty_products}টা গ্যারান্টি-পণ্যের কোনোটিতে সতর্কতা নেই।
            </p>
          ) : (
            <>
              <p className="text-xs text-gray-500">{data.total_warranty_products}টা গ্যারান্টি-পণ্যের মধ্যে {data.flagged}টায় সতর্কতা:</p>
              <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
                {data.items.map(r => (
                  <div key={r.id} className="border border-gray-200 dark:border-slate-600 rounded-xl p-3 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-gray-800 dark:text-gray-100 truncate">{r.name}</p>
                        <p className="text-[11px] text-gray-400">{r.sku}</p>
                      </div>
                      {onOpenProduct && (
                        <button type="button" className="text-xs text-blue-600 hover:underline shrink-0" onClick={() => onOpenProduct(r.id)}>
                          অনুমান বদলান
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {r.flags.map(f => (
                        <span key={f} className={`text-[10px] px-1.5 py-0.5 rounded-full ${FLAG_LABEL[f].cls}`}>{FLAG_LABEL[f].text}</span>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div><p className="text-gray-400">অ্যাডমিনের অনুমান</p><p className="font-semibold">{r.expected_replace_pct === null ? 'সেট নেই' : `${fmt(r.expected_replace_pct)}%`}</p></div>
                      <div><p className="text-gray-400">সিস্টেমের হিসাব</p><p className="font-semibold">{r.actual_rate_pct === null ? 'ডেটা কম' : `${fmt(r.actual_rate_pct)}%`}</p></div>
                      <div><p className="text-gray-400">বিক্রি / রিপ্লেস</p><p className="font-semibold">{r.sold_qty} / {r.replaced_qty} পিস</p></div>
                      <div>
                        <p className="text-gray-400">ঝুঁকি-সহ লাভ/ইউনিট</p>
                        <p className={`font-semibold ${(r.adjusted_margin_at_actual ?? r.adjusted_margin_at_estimate ?? 0) < 0 ? 'text-red-600' : ''}`}>
                          ৳{fmt(r.adjusted_margin_at_actual ?? r.adjusted_margin_at_estimate)}
                          <span className="font-normal text-gray-400"> {r.adjusted_margin_at_actual !== null ? '(আসল হারে)' : '(অনুমানে)'}</span>
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )
        )}
      </div>
    </Modal>
  )
}
