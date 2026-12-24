import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../api/axios'
import CollectionListCard from './CollectionListCard'
import { fmtMoney, fmtDate } from './expenses/expenseConstants'

const LINKS = { supplier: '/accounting/payables', salary: '/admin/salary-pay', loan: '/accounting/loans' }
const whenText = i => i.kind === 'supplier' ? (i.overdue ? 'মেয়াদ পেরিয়েছে' : '৭ দিনের মধ্যে')
  : i.overdue ? `মেয়াদ পেরিয়েছে (${fmtDate(i.date)})` : fmtDate(i.date)

// হিসাব সার্ভারে (freeCash.service) — এখানে শুধু দেখানো
export default function FreeCashCard({ nonce }) {
  const [data, setData] = useState(null)
  useEffect(() => {
    let alive = true
    api.get('/expense/free-cash')
      .then(r => { if (alive) setData(r.data?.data ?? null) })
      .catch(() => { if (alive) setData(null) })
    return () => { alive = false }
  }, [nonce])
  if (!data) return null
  const { free, total, per_day, items, later } = data

  return (
    <>
      <section aria-label="মুক্ত ক্যাশ" className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-slate-700 space-y-2">
        <p className="text-xs font-bold text-gray-500 dark:text-gray-400">মুক্ত ক্যাশ (৭ দিনের দেনা বাদে)</p>
        <p className={`text-2xl font-bold ${free < 0 ? 'text-red-600' : 'text-green-600'}`}>{free < 0 ? '−' : ''}{fmtMoney(Math.abs(free))}</p>
        {free < 0 && <p className="text-xs text-red-600">রোজ প্রায় {fmtMoney(per_day)} জোগাড় করতে হবে</p>}
        {items.map((i, k) => (
          <Link key={k} to={LINKS[i.kind] || '/admin/company-expenses'} className="flex justify-between gap-2 text-sm text-gray-700 dark:text-gray-200">
            <span>{k + 1}. {i.name} · {whenText(i)}</span><span className="font-semibold">{fmtMoney(i.amount)}</span>
          </Link>
        ))}
        {later.map(s => (
          <p key={s.month} className="text-xs text-amber-700 dark:text-amber-400">
            সামনে: বেতন {s.month}/{s.year}, আনুমানিক {fmtMoney(s.amount)}, {fmtDate(s.due_date)} (উপরের হিসাবে ধরা হয়নি)
          </p>
        ))}
        <p className="text-[11px] text-gray-400">মোট দিতে হবে {fmtMoney(total)}। তারিখ ছাড়া ব্যক্তিগত দেনা ও শর্ত অজানা সাপ্লায়ারের দেনা এতে ধরা হয়নি।</p>
      </section>
      <CollectionListCard shortfall={Math.max(0, -free)} nonce={nonce} />
    </>
  )
}
