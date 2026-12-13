import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { FiRefreshCw, FiCheck, FiX } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import { fmtAmt, apiError } from './accountingUtils'

// Accounting Phase 4e — আদায় যাচাই: SR-এর জমা দেওয়া আদায় admin/accountant মিলিয়ে নিশ্চিত বা বাতিল করে
const TABS = [
  { key: 'submitted', label: 'যাচাই বাকি' },
  { key: 'pending', label: 'SR-এর হিসাব জমা বাকি' },
]
const MODE = { cash: 'ক্যাশ', bkash: 'বিকাশ', nagad: 'নগদ (Nagad)', cheque: 'চেক', bank: 'ব্যাংক' }

export default function CollectionReview() {
  const [tab, setTab] = useState('submitted')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try { const { data: res } = await api.get(`/accounting/collections/review?status=${tab}`); setData(res.data) }
    catch (e) { toast.error(apiError(e, 'তালিকা আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [tab])
  useEffect(() => { load() }, [load])

  const act = async (row, action, reject_reason) => {
    await api.patch(`/collections/${row.id}/verify`, { action, reject_reason })
  }
  const verifyOne = async (row) => {
    setBusy(true)
    try { await act(row, 'verify'); toast.success('যাচাই হয়েছে।') }
    catch (e) { toast.error(apiError(e, 'যাচাই করা যায়নি।')) }
    finally { setBusy(false); load() }
  }
  const rejectOne = async (row) => {
    const reason = window.prompt(`৳${fmtAmt(row.amount)} (${row.shop_name || ''}) আদায় বাতিলের কারণ লিখুন।\nসতর্কতা: বাতিল করলে কাস্টমারের বাকি আবার বেড়ে যাবে এবং ক্যাশ বুকে উল্টো এন্ট্রি পড়বে।`)
    if (!reason) return
    setBusy(true)
    try { await act(row, 'reject', reason); toast.success('বাতিল হয়েছে।') }
    catch (e) { toast.error(apiError(e, 'বাতিল করা যায়নি।')) }
    finally { setBusy(false); load() }
  }
  const verifyAll = async () => {
    const rows = data?.list?.rows || []
    if (!rows.length) return
    if (!window.confirm(`${rows.length}টি আদায় (মোট ৳${fmtAmt(data.list.total)}) সব যাচাই করবেন?\nSR-এর কাছ থেকে টাকা বুঝে নিয়ে থাকলেই করুন। যাচাই হলে ওই আদায় SR-এর কমিশনের হিসাবেও যোগ হয়।`)) return
    setBusy(true)
    let ok = 0, bad = 0
    for (const r of rows) { try { await act(r, 'verify'); ok++ } catch { bad++ } }
    setBusy(false)
    toast[bad ? 'error' : 'success'](`${ok}টি যাচাই হয়েছে${bad ? `, ${bad}টি হয়নি` : ''}।`)
    load()
  }

  const rows = data?.list?.rows || []
  const c = data?.counts
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex gap-1 bg-gray-100 dark:bg-slate-700 rounded-xl p-1">
          {TABS.map(t => (
            <button key={t.key} onClick={() => setTab(t.key)}
              className={`px-4 py-1.5 rounded-lg text-sm ${tab === t.key ? 'bg-white dark:bg-slate-800 shadow font-semibold text-primary' : 'text-gray-500'}`}>
              {t.label}{c ? ` (${c[t.key].n})` : ''}
            </button>
          ))}
        </div>
        <Button variant="secondary" onClick={load} disabled={loading}><FiRefreshCw /> রিফ্রেশ</Button>
        {tab === 'submitted' && rows.length > 0 && <Button onClick={verifyAll} disabled={busy}><FiCheck /> সব যাচাই ({rows.length})</Button>}
      </div>
      <p className="text-xs text-gray-500 max-w-3xl">
        {tab === 'submitted'
          ? 'SR দিনশেষের হিসাব জমা দিয়েছে; টাকা বুঝে নিয়ে থাকলে "যাচাই" দিন। কাস্টমারের বাকি আদায়ের সময়ই কমে গেছে, তাই যাচাইয়ে বাকি আবার কমে না।'
          : 'এই আদায়গুলো SR এখনো দিনশেষের হিসাবে জমা দেয়নি। এগুলো এখানে যাচাই করা যায় না — আগে SR-কে হিসাব (settlement) জমা দিতে বলুন। পুরনো হলে লাল দেখায়।'}
      </p>
      <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-400 border-b border-gray-100 dark:border-slate-700">
              <th className="p-3">তারিখ</th><th className="p-3">SR</th><th className="p-3">দোকান</th>
              <th className="p-3">মাধ্যম</th><th className="p-3 text-right">টাকা</th><th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {loading && !data && <tr><td colSpan={6} className="p-4 text-gray-400">লোড হচ্ছে…</td></tr>}
            {data && rows.length === 0 && <tr><td colSpan={6} className="p-4 text-gray-400">কিছু বাকি নেই।</td></tr>}
            {rows.map(r => (
              <tr key={r.id} className="border-b border-gray-50 dark:border-slate-700 align-top">
                <td className="p-3 whitespace-nowrap">{r.date}<div className={`text-xs ${r.age_days > 7 ? 'text-red-600' : 'text-gray-400'}`}>{r.age_days} দিন আগে</div></td>
                <td className="p-3">{r.sr_name || '—'}</td>
                <td className="p-3">{r.shop_name || '—'}<div className="text-xs text-gray-400">{r.owner_name}</div></td>
                <td className="p-3">{MODE[r.payment_mode] || r.payment_mode || '—'}</td>
                <td className="p-3 text-right tabular-nums">{fmtAmt(r.amount)}</td>
                <td className="p-3 text-right whitespace-nowrap">
                  {tab === 'submitted' && (<>
                    <Button size="sm" onClick={() => verifyOne(r)} disabled={busy}><FiCheck /> যাচাই</Button>{' '}
                    <Button size="sm" variant="secondary" onClick={() => rejectOne(r)} disabled={busy}><FiX /> বাতিল</Button>
                  </>)}
                  {tab === 'submitted' && !r.settlement_id && <div className="text-xs text-amber-600 mt-1">হিসাবের সাথে যুক্ত নয়</div>}
                </td>
              </tr>
            ))}
            {rows.length > 0 && (
              <tr className="font-semibold"><td className="p-3" colSpan={4}>মোট</td><td className="p-3 text-right tabular-nums">{fmtAmt(data.list.total)}</td><td /></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
