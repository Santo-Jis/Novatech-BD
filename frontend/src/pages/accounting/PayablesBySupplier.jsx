import { Fragment, useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { FiRefreshCw, FiChevronDown, FiChevronRight } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import { fmtAmt, apiError } from './accountingUtils'

// Accounting Phase 4f — আমাদের দেনা: কার কাছে আমরা কত দেব (সাপ্লায়ার-ভিত্তিক) + কাস্টমারের অগ্রিম
export default function PayablesBySupplier() {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState({})

  const load = useCallback(async () => {
    setLoading(true)
    try { const { data: res } = await api.get('/accounting/payables'); setData(res.data) }
    catch (e) { toast.error(apiError(e, 'দেনার তালিকা আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  const sup = data?.suppliers
  const gl = data?.gl
  const diff = sup && gl ? Math.round((sup.totals.net - gl.supplier_payable) * 100) / 100 : 0

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="secondary" onClick={load} disabled={loading}><FiRefreshCw /> রিফ্রেশ</Button>
      </div>

      {sup && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 max-w-4xl">
          <Card label="সাপ্লায়ারদের দিতে হবে" value={sup.totals.owed} tone="text-red-600" />
          <Card label="সাপ্লায়ারকে বেশি দেওয়া" value={Math.abs(sup.totals.overpaid)} />
          <Card label="অগ্রিম দেওয়া (মাল আসেনি)" value={sup.totals.advance} />
          <Card label="কাস্টমারের অগ্রিম (ফেরতযোগ্য)" value={data.customers.total} />
        </div>
      )}

      {sup && gl && (
        <p className={`text-xs max-w-3xl ${Math.abs(diff) < 0.5 ? 'text-green-700' : 'text-amber-600'}`}>
          লেজারে সাপ্লায়ারের পাওনা ৳{fmtAmt(gl.supplier_payable)}।{' '}
          {Math.abs(diff) < 0.5 ? '✓ নিচের মোটের সাথে মিলেছে।'
            : `নিচের মোট (৳${fmtAmt(sup.totals.net)}) থেকে ৳${fmtAmt(Math.abs(diff))} ${diff > 0 ? 'কম' : 'বেশি'}। PO-তে থেকে যাওয়া ছোট বাকি (ছাড়/মওকুফ) থাকলে এমন হয়।`}
        </p>
      )}

      <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 overflow-x-auto max-w-4xl">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-400 border-b border-gray-100 dark:border-slate-700">
              <th className="p-3">সাপ্লায়ার</th><th className="p-3 text-right">মাল নেওয়া</th><th className="p-3 text-right">ফেরত</th>
              <th className="p-3 text-right">পরিশোধ</th><th className="p-3 text-right">বাকি</th><th className="p-3 text-right">অগ্রিম</th>
            </tr>
          </thead>
          <tbody>
            {loading && !data && <tr><td colSpan={6} className="p-4 text-gray-400">লোড হচ্ছে…</td></tr>}
            {sup?.rows.length === 0 && <tr><td colSpan={6} className="p-4 text-gray-400">কোনো সাপ্লায়ারের হিসাব নেই।</td></tr>}
            {sup?.rows.map(s => (
              <Fragment key={s.supplier_id}>
                <tr className="border-b border-gray-50 dark:border-slate-700 cursor-pointer" onClick={() => setOpen(o => ({ ...o, [s.supplier_id]: !o[s.supplier_id] }))}>
                  <td className="p-3 font-medium">{s.pos.length > 0 ? (open[s.supplier_id] ? <FiChevronDown className="inline" /> : <FiChevronRight className="inline" />) : null} {s.name}</td>
                  <td className="p-3 text-right tabular-nums">{fmtAmt(s.received)}</td>
                  <td className="p-3 text-right tabular-nums">{fmtAmt(s.returned)}</td>
                  <td className="p-3 text-right tabular-nums">{fmtAmt(s.paid)}</td>
                  <td className={`p-3 text-right tabular-nums font-semibold ${s.balance > 0.5 ? 'text-red-600' : s.balance < -0.5 ? 'text-amber-600' : 'text-green-700'}`}>{Math.abs(s.balance) < 0.5 ? '✓ শোধ' : fmtAmt(s.balance)}</td>
                  <td className="p-3 text-right tabular-nums">{s.advance > 0 ? fmtAmt(s.advance) : '—'}</td>
                </tr>
                {open[s.supplier_id] && s.pos.map(p => (
                  <tr key={s.supplier_id + p.po_number} className="bg-gray-50 dark:bg-slate-900/40 text-xs text-gray-600 dark:text-gray-300">
                    <td className="p-2 pl-8">{p.po_number} <span className="text-gray-400">{p.order_date}</span></td>
                    <td className="p-2 text-right tabular-nums">{fmtAmt(p.received)}</td>
                    <td className="p-2 text-right tabular-nums">{fmtAmt(p.returned)}</td>
                    <td className="p-2 text-right tabular-nums">{fmtAmt(p.paid)}</td>
                    <td className="p-2 text-right tabular-nums">{fmtAmt(p.balance)}</td><td />
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {data?.customers.rows.length > 0 && (
        <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 overflow-x-auto max-w-4xl">
          <div className="p-3 text-sm font-semibold">কাস্টমারের অগ্রিম/ক্রেডিট (আমাদের ফেরত বা সমন্বয় করতে হবে)</div>
          <table className="w-full text-sm"><tbody>
            {data.customers.rows.map(c => (
              <tr key={c.id} className="border-t border-gray-50 dark:border-slate-700"><td className="p-3">{c.shop_name}<div className="text-xs text-gray-400">{c.owner_name}</div></td><td className="p-3 text-right tabular-nums">{fmtAmt(c.amount)}</td></tr>
            ))}
          </tbody></table>
        </div>
      )}
    </div>
  )
}

function Card({ label, value, tone = '' }) {
  return (
    <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 p-3">
      <div className="text-xs text-gray-400">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${tone}`}>৳{fmtAmt(value)}</div>
    </div>
  )
}
