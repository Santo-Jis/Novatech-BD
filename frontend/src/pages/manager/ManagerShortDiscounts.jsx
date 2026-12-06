import { useState, useEffect, useCallback } from 'react'
import api from '../../api/axios'
import toast from 'react-hot-toast'
import { FiRefreshCw, FiCheck, FiX } from 'react-icons/fi'

const money = (n) => Number(n || 0).toLocaleString('en', { maximumFractionDigits: 2 })

const TABS = [
  { key: 'pending',  label: 'অপেক্ষায়' },
  { key: 'approved', label: 'অনুমোদিত' },
  { key: 'rejected', label: 'বাতিল' },
]

function Card({ item, onReview }) {
  const [note, setNote]       = useState('')
  const [rejecting, setRej]   = useState(false)
  const [busy, setBusy]       = useState(false)
  const pending = item.status === 'pending'

  const act = async (decision) => {
    if (decision === 'reject' && !note.trim()) { toast.error('বাতিলের কারণ লিখুন।'); return }
    setBusy(true)
    await onReview(item.id, decision, note.trim())
    setBusy(false)
  }

  return (
    <div className="bg-white rounded-2xl border border-gray-100 p-4 space-y-2 shadow-sm">
      <div className="flex justify-between items-start gap-2">
        <div className="min-w-0">
          <p className="font-bold text-gray-900 truncate">{item.shop_name}</p>
          <p className="text-xs text-gray-500">SR: {item.sr_name} · {item.invoice_number}</p>
        </div>
        <span className="text-lg font-bold text-amber-600 whitespace-nowrap">৳{money(item.short_discount)}</span>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="bg-gray-50 rounded-xl px-3 py-2"><p className="text-gray-500">বিল</p><p className="font-semibold">৳{money(item.net_amount)}</p></div>
        <div className="bg-gray-50 rounded-xl px-3 py-2"><p className="text-gray-500">নগদ পেয়েছে</p><p className="font-semibold">৳{money(item.cash_received)}</p></div>
      </div>

      <p className="text-sm text-gray-700"><span className="text-gray-500">কারণ: </span>{item.reason}</p>
      <p className="text-[11px] text-gray-400">{new Date(item.created_at).toLocaleString('bn-BD')}</p>

      {!pending && (
        <p className="text-xs text-gray-500">
          {item.status === 'approved' ? '✅ অনুমোদন' : '❌ বাতিল'}
          {item.reviewed_by_name ? ` — ${item.reviewed_by_name}` : ''}
          {item.review_note ? `: ${item.review_note}` : ''}
        </p>
      )}

      {pending && (
        <div className="space-y-2 pt-1">
          {rejecting && (
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="বাতিলের কারণ (বাধ্যতামূলক)"
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm" />
          )}
          <div className="flex gap-2">
            {!rejecting ? (
              <>
                <button disabled={busy} onClick={() => act('approve')}
                  className="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold flex items-center justify-center gap-1 disabled:opacity-60">
                  <FiCheck /> অনুমোদন
                </button>
                <button disabled={busy} onClick={() => setRej(true)}
                  className="flex-1 py-2.5 rounded-xl bg-red-50 text-red-600 border border-red-200 text-sm font-bold flex items-center justify-center gap-1">
                  <FiX /> বাতিল
                </button>
              </>
            ) : (
              <>
                <button disabled={busy} onClick={() => act('reject')}
                  className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-sm font-bold disabled:opacity-60">বাতিল নিশ্চিত করুন</button>
                <button disabled={busy} onClick={() => { setRej(false); setNote('') }}
                  className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm">ফিরুন</button>
              </>
            )}
          </div>
          {rejecting && <p className="text-[11px] text-gray-500">বাতিল করলে ৳{money(item.short_discount)} SR-এর নগদ ঘাটতিতে যোগ হবে।</p>}
        </div>
      )}
    </div>
  )
}

export default function ManagerShortDiscounts() {
  const [tab, setTab]       = useState('pending')
  const [items, setItems]   = useState([])
  const [loading, setLoad]  = useState(true)

  const load = useCallback(async () => {
    setLoad(true)
    try {
      const res = await api.get('/short-discounts', { params: { status: tab } })
      setItems(res.data.data || [])
    } catch { toast.error('তালিকা আনা যায়নি।') }
    finally { setLoad(false) }
  }, [tab])

  useEffect(() => { load() }, [load])

  const review = async (id, decision, review_note) => {
    try {
      const res = await api.put(`/short-discounts/${id}/${decision}`, { review_note })
      toast.success(res.data.message)
      setItems(prev => prev.filter(i => i.id !== id))
    } catch (e) {
      toast.error(e.response?.data?.message || 'সমস্যা হয়েছে।')
      load()
    }
  }

  return (
    <div className="space-y-4 max-w-2xl mx-auto">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold text-gray-900">🏷️ কম নগদে ছাড় অনুমোদন</h1>
        <button onClick={load} className="p-2 rounded-xl bg-gray-100"><FiRefreshCw className={loading ? 'animate-spin' : ''} /></button>
      </div>

      <div className="flex gap-2">
        {TABS.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`px-4 py-2 rounded-xl text-sm font-semibold ${tab === t.key ? 'bg-primary text-white' : 'bg-gray-100 text-gray-600'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {loading ? <p className="text-center text-gray-400 py-10">লোড হচ্ছে...</p>
        : items.length === 0 ? <p className="text-center text-gray-400 py-10">কিছু নেই।</p>
        : <div className="space-y-3">{items.map(i => <Card key={i.id} item={i} onReview={review} />)}</div>}
    </div>
  )
}
