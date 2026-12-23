import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import api from '../../api/axios'
import { fmtMoney, fmtDate } from './expenseConstants'

export default function PaymentHistory({ reloadKey, onChanged }) {
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    api.get('/expense/company/payments')
      .then(r => { if (alive) setRows(r.data?.data || []) })
      .catch(() => { if (alive) toast.error('পরিশোধের ইতিহাস আনা যায়নি।') })
    return () => { alive = false }
  }, [reloadKey])
  if (!rows.length) return null

  const cancel = async p => {
    if (!window.confirm(`${p.expense_type}: ${fmtMoney(Number(p.amount))} পরিশোধ বাতিল করবেন?`)) return
    setBusy(true)
    try {
      await api.post(`/expense/company/payments/${p.id}/void`)
      toast.success('বাতিল হয়েছে।')
      onChanged()
    } catch (e) {
      toast.error(e.response?.data?.message || 'বাতিল করা যায়নি।')
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="rounded-2xl border border-gray-100 dark:border-slate-700 bg-white dark:bg-slate-800 p-4">
      <summary className="font-bold text-sm text-gray-700 dark:text-gray-200">পরিশোধের ইতিহাস</summary>
      {rows.map(p => (
        <div key={p.id} className="flex items-center justify-between gap-2 py-2 text-sm dark:text-gray-200">
          <span className={p.voided_at ? 'line-through text-gray-400' : ''}>{fmtDate(p.paid_date)} · {p.expense_type} · {fmtMoney(Number(p.amount))}</span>
          {p.voided_at
            ? <span className="text-xs text-gray-400">বাতিল</span>
            : <button type="button" disabled={busy} onClick={() => cancel(p)} className="text-xs text-red-600">বাতিল করুন</button>}
        </div>
      ))}
    </details>
  )
}
