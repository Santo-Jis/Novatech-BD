import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { FiRefreshCw, FiCheckCircle, FiAlertTriangle } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import { fmtAmt, fmtBal, apiError } from './accountingUtils'

// Accounting Phase 4c — উপ-খাতা মিলানো: লেজারের মোট বনাম অ্যাপের নিজস্ব হিসাব
export default function SubledgerCheck() {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const { data: res } = await api.get('/accounting/reconcile/subledgers')
      setData(res.data)
    } catch (e) { toast.error(apiError(e, 'মিলানো তথ্য আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  const adjust = async (row) => {
    const dir = row.difference > 0 ? 'ঘাটতি (ব্যয়)' : 'বেশি মজুত (আয়/সমন্বয়)'
    if (!window.confirm(`লেজারের মজুত ${fmtAmt(row.gl_balance)} → অ্যাপের মজুত ${fmtAmt(row.app_balance)}।\n${fmtAmt(Math.abs(row.difference))} টাকা ${dir} হিসেবে একটি সমন্বয় জার্নাল পোস্ট হবে (পরে মুছা যাবে না, শুধু উল্টানো যাবে)। নিশ্চিত?`)) return
    setBusy(true)
    try {
      await api.post('/accounting/reconcile/inventory-adjust', { expectedDiff: row.difference })
      toast.success('মজুত সমন্বয় জার্নাল পোস্ট হয়েছে।')
      load()
    } catch (e) { toast.error(apiError(e, 'সমন্বয় করা যায়নি।')); load() }
    finally { setBusy(false) }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <Button variant="secondary" onClick={load} disabled={loading}><FiRefreshCw /> রিফ্রেশ</Button>
        {data && (data.all_ok
          ? <span className="flex items-center gap-1 text-green-700 text-sm font-semibold"><FiCheckCircle /> সব মিলেছে</span>
          : <span className="flex items-center gap-1 text-amber-600 text-sm font-semibold"><FiAlertTriangle /> কিছু জায়গায় ফারাক আছে</span>)}
      </div>
      <p className="text-xs text-gray-500 max-w-3xl">
        লেজারের মোট ব্যালেন্স অ্যাপের নিজস্ব তালিকা (কাস্টমার বাকি, স্টক, ক্যাশ বুক ইত্যাদি)-র সাথে মেলে কি না এখানে দেখা যায়।
        ফারাক মানে কোনো লেনদেন লেজারের বাইরে ঘটেছে (যেমন হাতে স্টক যোগ/সমন্বয়, দাম বদল)।
      </p>
      <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-400 border-b border-gray-100 dark:border-slate-700">
              <th className="p-3">কোড</th><th className="p-3">খাত</th><th className="p-3 text-right">লেজার</th>
              <th className="p-3 text-right">অ্যাপের হিসাব</th><th className="p-3 text-right">ফারাক</th><th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {loading && !data && <tr><td colSpan={6} className="p-4 text-gray-400">লোড হচ্ছে…</td></tr>}
            {data?.rows.map(r => (
              <tr key={r.code} className="border-b border-gray-50 dark:border-slate-700 align-top">
                <td className="p-3 text-gray-400">{r.code}</td>
                <td className="p-3"><div>{r.name}</div><div className="text-xs text-gray-400">{r.source}</div></td>
                <td className="p-3 text-right tabular-nums">{fmtBal(r.gl_balance)}</td>
                <td className="p-3 text-right tabular-nums">{r.app_balance === null ? '—' : fmtBal(r.app_balance)}</td>
                <td className={`p-3 text-right tabular-nums font-semibold ${r.info ? 'text-gray-400' : r.ok ? 'text-green-700' : 'text-red-600'}`}>
                  {r.difference === null ? 'পাওয়া যায়নি' : r.info ? `${fmtBal(r.difference)} (আনুমানিক)` : r.ok ? '✓ মিলেছে' : fmtBal(r.difference)}
                </td>
                <td className="p-3 text-right">
                  {!r.ok && r.fixable && r.difference !== null && (
                    <Button size="sm" onClick={() => adjust(r)} disabled={busy}>সমন্বয় করুন</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
