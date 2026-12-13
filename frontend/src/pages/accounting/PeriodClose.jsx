import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { FiRefreshCw, FiLock, FiUnlock } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import { apiError } from './accountingUtils'

// Accounting Phase 4d — মাস বন্ধ: বন্ধ মাসে নতুন জার্নাল পোস্ট করা যায় না
export default function PeriodClose() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    try { const { data } = await api.get('/accounting/periods/overview'); setRows(data.data || []) }
    catch (e) { toast.error(apiError(e, 'মাসের তালিকা আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  const close = async (p) => {
    if (!window.confirm(`${p.name} মাস বন্ধ করবেন?\nবন্ধ হলে এই মাসে আর কোনো জার্নাল পোস্ট যাবে না (প্রয়োজনে পরে কারণ লিখে খুলতে পারবেন)।`)) return
    setBusyId(p.id)
    try { await api.post(`/accounting/periods/${p.id}/close`); toast.success(`${p.name} বন্ধ হয়েছে।`) }
    catch (e) { toast.error(apiError(e, 'বন্ধ করা যায়নি।')) }
    finally { setBusyId(null); load() }
  }
  const reopen = async (p) => {
    const reason = window.prompt(`${p.name} আবার খোলার কারণ লিখুন:`)
    if (!reason) return
    setBusyId(p.id)
    try { await api.post(`/accounting/periods/${p.id}/reopen`, { reason }); toast.success(`${p.name} খোলা হয়েছে।`) }
    catch (e) { toast.error(apiError(e, 'খোলা যায়নি।')) }
    finally { setBusyId(null); load() }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="secondary" onClick={load} disabled={loading}><FiRefreshCw /> রিফ্রেশ</Button>
      </div>
      <p className="text-xs text-gray-500 max-w-3xl">
        মাস শেষ হলে হিসাব মিলিয়ে বন্ধ করুন — এরপর ওই মাসের হিসাব আর বদলাবে না। নিয়ম: মাস শেষ হতে হবে, ড্রাফট জার্নাল থাকবে না, আগের মাস আগে বন্ধ হতে হবে।
        বন্ধ মাসের তারিখে অটো-পোস্টিং হলে সেটি "অটো-পোস্টিং → ব্যর্থ" তালিকায় জমবে।
      </p>
      <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 overflow-x-auto max-w-3xl">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-400 border-b border-gray-100 dark:border-slate-700">
              <th className="p-3">মাস</th><th className="p-3">অবস্থা</th><th className="p-3 text-right">জার্নাল</th><th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && !loading && <tr><td colSpan={4} className="p-4 text-gray-400">কোনো মাস নেই।</td></tr>}
            {rows.map(p => (
              <tr key={p.id} className="border-b border-gray-50 dark:border-slate-700">
                <td className="p-3"><div className="font-medium">{p.name}</div><div className="text-xs text-gray-400">{p.start_date} → {p.end_date}</div></td>
                <td className="p-3">{p.status === 'open'
                  ? <span className="text-green-700">খোলা</span>
                  : <span className="text-gray-500 flex items-center gap-1"><FiLock /> বন্ধ</span>}</td>
                <td className="p-3 text-right tabular-nums">{p.posted_count}{p.draft_count > 0 && <span className="text-amber-600"> (+{p.draft_count} ড্রাফট)</span>}</td>
                <td className="p-3 text-right">
                  {p.status === 'open'
                    ? <Button size="sm" onClick={() => close(p)} disabled={busyId === p.id}><FiLock /> বন্ধ করুন</Button>
                    : <Button size="sm" variant="secondary" onClick={() => reopen(p)} disabled={busyId === p.id}><FiUnlock /> খুলুন</Button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
