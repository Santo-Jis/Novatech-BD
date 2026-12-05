import { useState } from 'react'
import toast from 'react-hot-toast'
import { FiSliders } from 'react-icons/fi'
import api from '../api/axios'
import { useAuthStore } from '../store/auth.store'

// পুনঃঅর্ডার নীতি: প্রতিটি Admin নিজের মতো "N দিনের বিক্রির স্টক" ঠিক করেন
//   ম্যানুয়াল = পণ্যে হাতে লেখা সীমা  |  অটো = দৈনিক গড় বিক্রি × N দিন
// ডেটা: policy = inventory-health.inventory.reorder_policy ; সেভ: POST /reports/reorder-policy (শুধু admin)
const PRESETS = [7, 14, 21, 30, 45, 60]

export default function ReorderPolicyBar({ policy, onSaved }) {
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'
  const [mode, setMode] = useState(null)
  const [days, setDays] = useState(null)
  const [busy, setBusy] = useState(false)
  if (!policy) return null

  const modeV = mode ?? policy.mode
  const daysV = days ?? policy.cover_days
  const dirty = mode !== null || days !== null
  const valid = Number.isInteger(Number(daysV)) && Number(daysV) >= 1 && Number(daysV) <= 365

  const save = async () => {
    setBusy(true)
    try {
      await api.post('/reports/reorder-policy', { mode: modeV, cover_days: Number(daysV) })
      toast.success('পুনঃঅর্ডার নীতি সেভ হয়েছে')
      setMode(null); setDays(null); onSaved?.()
    } catch (e) { toast.error(e.response?.data?.message || 'সেভ করা যায়নি') } finally { setBusy(false) }
  }

  const chip = (active) => `px-3 py-1 rounded-lg text-[11px] font-semibold border transition ${active
    ? 'bg-primary text-white border-primary'
    : 'bg-white dark:bg-slate-700 text-gray-600 dark:text-gray-200 border-gray-200 dark:border-slate-600'} disabled:opacity-60`

  return (
    <div className="bg-gray-50 dark:bg-slate-700/50 rounded-xl p-3 space-y-2">
      <div className="flex items-center gap-2 text-xs font-semibold text-gray-700 dark:text-gray-200">
        <FiSliders className="text-primary" /> পুনঃঅর্ডার নীতি
        <span className="font-normal text-gray-500 dark:text-gray-400">
          {policy.mode === 'auto' ? `— এখন: গড় বিক্রি × ${policy.cover_days} দিন` : '— এখন: পণ্যে হাতে লেখা সীমা'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={!isAdmin} onClick={() => setMode('manual')} className={chip(modeV === 'manual')}>ম্যানুয়াল সীমা</button>
        <button type="button" disabled={!isAdmin} onClick={() => setMode('auto')} className={chip(modeV === 'auto')}>অটো (N দিনের বিক্রি)</button>
      </div>

      {modeV === 'auto' && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-500 dark:text-gray-400">
          <span>স্টক যত দিনের বিক্রির নিচে নামলে "অর্ডার দরকার":</span>
          {PRESETS.map(d => (
            <button key={d} type="button" disabled={!isAdmin} onClick={() => setDays(d)} className={chip(Number(daysV) === d)}>{d} দিন</button>
          ))}
          <input type="number" min="1" max="365" value={daysV} disabled={!isAdmin} onChange={e => setDays(e.target.value)}
                 className="w-16 px-2 py-1 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-700 text-gray-800 dark:text-white" />
          <span>দিন</span>
          {policy.cover_days_is_default && days === null && <span className="text-amber-600">(ডিফল্ট — ডেলিভারি + নিরাপত্তা দিন)</span>}
        </div>
      )}

      <p className="text-[10px] text-gray-400">
        {modeV === 'auto'
          ? `সীমা = গত ${policy.velocity_days} দিনের দৈনিক গড় বিক্রি × ${valid ? daysV : 'N'} দিন। বিক্রির ইতিহাস নেই এমন পণ্যে হাতে লেখা সীমাই চলবে।`
          : 'সীমা = পণ্য এডিটে দেওয়া "পুনঃঅর্ডার সীমা" (নির্দিষ্ট সংখ্যা)।'}
        {!isAdmin && ' · শুধু অ্যাডমিন বদলাতে পারেন।'}
      </p>

      {isAdmin && dirty && (
        <button type="button" disabled={busy || !valid} onClick={save}
                className="font-semibold text-[11px] px-3 py-1 rounded-lg bg-primary text-white disabled:opacity-50">সেভ করুন</button>
      )}
    </div>
  )
}
