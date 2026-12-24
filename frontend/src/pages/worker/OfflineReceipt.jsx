import { useEffect, useState } from 'react'
import { useNavigate, useParams, Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { FiPrinter, FiShare2, FiCopy, FiArrowLeft, FiClock, FiCheckCircle } from 'react-icons/fi'
import { getPendingQueue } from '../../api/offlineQueue'
import { getOfflineReceipt, listOfflineReceipts, buildReceiptText, waNumber } from '../../utils/offlineReceipt'

const money = (n) => '৳' + (Math.round((parseFloat(n) || 0) * 100) / 100).toLocaleString('en-IN')
const when  = (ts) => new Date(ts).toLocaleString('bn-BD', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const PAY   = { cash: 'নগদ', credit: 'বাকি', partial: 'আংশিক নগদ', bkash: 'bKash', nagad: 'Nagad', cheque: 'চেক' }

// পেন্ডিং কিউতে এই key আছে কি? থাকলে এখনো সার্ভারে যায়নি
function usePendingKeys() {
  const [keys, setKeys] = useState(null)
  useEffect(() => {
    let live = true
    const run = () => getPendingQueue().then(q => { if (live) setKeys(new Set(q.map(i => i.payload?.idempotency_key).filter(Boolean))) }).catch(() => { if (live) setKeys(new Set()) })
    run()
    const t = setInterval(run, 15000)
    return () => { live = false; clearInterval(t) }
  }, [])
  return keys
}

function StatusBadge({ pending }) {
  if (pending === null) return null
  return pending
    ? <span className="inline-flex items-center gap-1 text-[11px] bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full"><FiClock size={11} /> সার্ভারে পাঠানো বাকি</span>
    : <span className="inline-flex items-center gap-1 text-[11px] bg-green-100 text-green-700 px-2 py-0.5 rounded-full"><FiCheckCircle size={11} /> সার্ভারে পাঠানো হয়েছে</span>
}

function ReceiptList() {
  const keys = usePendingKeys()
  const list = listOfflineReceipts()
  return (
    <div className="p-4 space-y-3">
      <h1 className="text-lg font-bold">🧾 অফলাইন রসিদ</h1>
      {!list.length && <p className="text-sm text-gray-500">কোনো অফলাইন রসিদ নেই। অফলাইনে বিক্রি বা আদায় করলে এখানে জমা হবে (১৪ দিন)।</p>}
      {list.map(r => (
        <Link key={r.id} to={`/worker/receipts/${r.id}`} className="block bg-white rounded-2xl shadow-sm border p-3">
          <div className="flex justify-between items-start gap-2">
            <div className="min-w-0">
              <p className="font-semibold text-sm truncate">{r.customer_name || '—'}</p>
              <p className="text-[11px] text-gray-400">{r.ref} · {when(r.created_at)}</p>
            </div>
            <p className="font-bold text-sm">{money(r.kind === 'collection' ? r.amount : r.total)}</p>
          </div>
          <div className="mt-1 flex justify-between items-center">
            <span className="text-[11px] text-gray-500">{r.kind === 'collection' ? 'বাকি আদায়' : 'বিক্রয়'}</span>
            <StatusBadge pending={keys ? keys.has(r.key) : null} />
          </div>
        </Link>
      ))}
    </div>
  )
}

export default function OfflineReceipt() {
  const { id } = useParams()
  const navigate = useNavigate()
  const keys = usePendingKeys()
  if (!id) return <ReceiptList />
  const r = getOfflineReceipt(id)
  if (!r) {
    return (
      <div className="p-6 text-center space-y-3">
        <p className="text-gray-600">রসিদটি পাওয়া যায়নি (১৪ দিনের পুরনো বা মুছে গেছে)।</p>
        <Link to="/worker/receipts" className="text-primary underline text-sm">সব রসিদ</Link>
      </div>
    )
  }

  const text = buildReceiptText(r)
  const share = async () => {
    try {
      if (navigator.share) { await navigator.share({ title: 'রসিদ', text }); return }
    } catch (e) { if (e && e.name === 'AbortError') return }
    const num = waNumber(r.customer_phone)
    window.open(`https://wa.me/${num}?text=${encodeURIComponent(text)}`, '_blank')
  }
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); toast.success('কপি হয়েছে') } catch (e) { toast.error('কপি করা যায়নি') }
  }

  return (
    <div className="p-4 space-y-3">
      <style>{`@media print{body *{visibility:hidden}#receipt-print,#receipt-print *{visibility:visible}#receipt-print{position:absolute;left:0;top:0;width:100%;box-shadow:none!important;border:0!important}}`}</style>
      <div className="flex items-center justify-between no-print">
        <button onClick={() => navigate(-1)} className="text-sm text-gray-600 flex items-center gap-1"><FiArrowLeft /> ফিরুন</button>
        <StatusBadge pending={keys ? keys.has(r.key) : null} />
      </div>

      <div id="receipt-print" className="bg-white rounded-2xl shadow border p-4 text-sm">
        <div className="text-center border-b pb-2 mb-2">
          <p className="font-bold text-base">{r.kind === 'collection' ? 'বাকি আদায়ের রসিদ' : 'বিক্রয় রসিদ'}</p>
          <p className="text-[11px] text-amber-600">অস্থায়ী (অফলাইনে তৈরি)</p>
        </div>
        <div className="space-y-0.5 text-[13px]">
          <p><span className="text-gray-500">রেফ:</span> {r.ref}</p>
          <p><span className="text-gray-500">তারিখ:</span> {when(r.created_at)}</p>
          <p><span className="text-gray-500">দোকান:</span> {r.customer_name || '—'}</p>
          {r.sr_name && <p><span className="text-gray-500">প্রতিনিধি:</span> {r.sr_name}</p>}
        </div>

        {r.kind === 'collection' ? (
          <div className="mt-3 border-t pt-2 space-y-1">
            <div className="flex justify-between font-bold"><span>আদায়</span><span>{money(r.amount)}</span></div>
            <p className="text-gray-500 text-[13px]">মাধ্যম: {PAY[r.payment_mode] || r.payment_mode}</p>
            {r.cheque_no && <p className="text-gray-500 text-[13px]">চেক: {r.cheque_bank} {r.cheque_no} {r.cheque_date}</p>}
          </div>
        ) : (
          <div className="mt-3 border-t pt-2">
            {(r.items || []).map((i, n) => (
              <div key={n} className="flex justify-between py-0.5">
                <span>{i.name} × {i.qty}</span><span>{money(i.price * i.qty)}</span>
              </div>
            ))}
            {(r.free_items || []).map((i, n) => (
              <div key={'f' + n} className="flex justify-between py-0.5 text-pink-600"><span>🎁 {i.name} × {i.qty}</span><span>ফ্রি</span></div>
            ))}
            <div className="border-t mt-2 pt-2 space-y-0.5">
              <div className="flex justify-between"><span>মোট</span><span>{money(r.subtotal)}</span></div>
              {r.promo_discount > 0 && <div className="flex justify-between text-pink-600"><span>প্রমোশন ছাড়</span><span>-{money(r.promo_discount)}</span></div>}
              {r.credit_discount > 0 && <div className="flex justify-between"><span>জমা ব্যালেন্স</span><span>-{money(r.credit_discount)}</span></div>}
              {r.vat > 0 && <div className="flex justify-between"><span>ভ্যাট</span><span>{money(r.vat)}</span></div>}
              <div className="flex justify-between font-bold text-base"><span>সর্বমোট</span><span>{money(r.total)}</span></div>
              <div className="flex justify-between text-gray-600"><span>পেমেন্ট</span><span>{PAY[r.payment_method] || r.payment_method}</span></div>
              {r.cash_received > 0 && <div className="flex justify-between text-gray-600"><span>নগদ পেয়েছি</span><span>{money(r.cash_received)}</span></div>}
              {r.due > 0 && <div className="flex justify-between text-red-600 font-semibold"><span>বাকি</span><span>{money(r.due)}</span></div>}
            </div>
          </div>
        )}
        <p className="mt-3 text-[10px] text-gray-400 border-t pt-2">
          চূড়ান্ত ইনভয়েস ও ছাড়ের হিসাব নেট এলে সার্ভার তৈরি করে কাস্টমারকে WhatsApp-এ পাঠাবে।
          {r.kind !== 'collection' && ' প্রমোশন ছাড় এখানে আনুমানিক।'}
        </p>
      </div>

      <div className="grid grid-cols-3 gap-2 no-print">
        <button onClick={() => window.print()} className="bg-gray-800 text-white rounded-xl py-3 text-sm flex flex-col items-center gap-1"><FiPrinter /> প্রিন্ট</button>
        <button onClick={share} className="bg-green-600 text-white rounded-xl py-3 text-sm flex flex-col items-center gap-1"><FiShare2 /> শেয়ার</button>
        <button onClick={copy} className="bg-gray-100 text-gray-700 rounded-xl py-3 text-sm flex flex-col items-center gap-1"><FiCopy /> কপি</button>
      </div>
      <div className="flex gap-2 no-print">
        <Link to="/worker/customers" className="flex-1 text-center bg-primary text-white rounded-xl py-3 text-sm font-semibold">পরের কাস্টমার</Link>
        <Link to="/worker/receipts" className="flex-1 text-center border rounded-xl py-3 text-sm">সব রসিদ</Link>
      </div>
    </div>
  )
}
