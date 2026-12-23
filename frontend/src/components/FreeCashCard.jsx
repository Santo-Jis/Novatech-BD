import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../api/axios'
import CollectionListCard from './CollectionListCard'
import { upcomingBills, addDays } from './upcomingBills'
import { fmtMoney, fmtDate, todayBD } from './expenses/expenseConstants'

// মুক্ত ক্যাশ = ক্যাশ − (বকেয়া খরচ + ৭ দিনের নিয়মিত খরচ + সাপ্লায়ারের মেয়াদোত্তীর্ণ ও ৭ দিনের দেনা)
export default function FreeCashCard({ cash, billDues, payables, lenders, nonce }) {
  const [templates, setTemplates] = useState(null)
  const [salary, setSalary] = useState(null)
  useEffect(() => {
    let alive = true
    api.get('/expense/salary-outlook')
      .then(r => { if (alive) setSalary(r.data?.data ?? null) })
      .catch(() => { if (alive) setSalary(null) })
    api.get('/expense/company/recurring')
      .then(r => { if (alive) setTemplates(r.data?.data ?? null) })
      .catch(() => { if (alive) setTemplates(null) })
    return () => { alive = false }
  }, [nonce])

  // কোনো একটা অংশ না এলে সংখ্যা দেখানো হয় না, নইলে মুক্ত ক্যাশ বেশি দেখাত
  const t = payables && !payables.restricted ? payables.totals : null
  if (cash === null || !billDues || !templates || !t || !salary || !lenders) return null

  const today = todayBD()
  const items = [
    ...billDues.map(d => ({ name: d.expense_type, when: `শেষ তারিখ ${fmtDate(d.due_date || d.date)}`, overdue: String(d.due_date || d.date).slice(0, 10) < today, amount: Number(d.amount), to: '/admin/company-expenses' })),
    ...upcomingBills(templates, today).map(d => ({ name: d.expense_type, when: fmtDate(d.date), amount: d.amount, to: '/admin/company-expenses' })),
    { name: 'সাপ্লায়ার', when: 'মেয়াদ পেরিয়েছে', overdue: true, amount: Number(t.overdue || 0), to: '/accounting/payables' },
    { name: 'সাপ্লায়ার', when: '৭ দিনের মধ্যে', amount: Number(t.due_soon || 0), to: '/accounting/payables' },
    ...salary.filter(s => s.due_date <= addDays(today, 7)).map(s => ({
      name: `বেতন ${s.month}/${s.year}`, overdue: s.due_date < today, when: s.due_date < today ? 'মেয়াদ পেরিয়েছে' : fmtDate(s.due_date), amount: s.amount, to: '/admin/salary-pay',
    })),
    ...lenders.filter(l => l.balance > 0 && l.loan_due_date && l.loan_due_date <= addDays(today, 7)).map(l => ({
      name: `ধার: ${l.name}`, when: fmtDate(l.loan_due_date), overdue: l.loan_due_date < today, amount: Number(l.balance), to: '/accounting/loans',
    })),
  ].filter(i => i.amount > 0)
  // অগ্রাধিকার: ১ মেয়াদোত্তীর্ণ, ২ কিস্তি ও বেতন, ৩ ভাড়া/বিল/সাপ্লায়ার, ৪ অন্যান্য
  const rank = i => i.overdue ? 1 : /কিস্তি|বেতন/.test(i.name) ? 2 : /ভাড়া|বিল|সাপ্লায়ার/.test(i.name) ? 3 : 4
  items.sort((a, b) => rank(a) - rank(b))
  const later = salary.filter(s => s.due_date > addDays(today, 7) && s.amount > 0)

  const total = items.reduce((s, i) => s + i.amount, 0)
  const free = cash - total
  // শুক্রবার বাদে কর্মদিবস
  const workDays = Array.from({ length: 8 }, (_, i) => addDays(today, i)).filter(d => new Date(d).getUTCDay() !== 5).length

  return (
    <>
    <section aria-label="মুক্ত ক্যাশ" className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-slate-700 space-y-2">
      <p className="text-xs font-bold text-gray-500 dark:text-gray-400">মুক্ত ক্যাশ (৭ দিনের দেনা বাদে)</p>
      <p className={`text-2xl font-bold ${free < 0 ? 'text-red-600' : 'text-green-600'}`}>{free < 0 ? '−' : ''}{fmtMoney(Math.abs(free))}</p>
      {free < 0 && <p className="text-xs text-red-600">রোজ প্রায় {fmtMoney(Math.ceil(-free / workDays))} জোগাড় করতে হবে</p>}
      {items.map((i, k) => (
        <Link key={k} to={i.to} className="flex justify-between gap-2 text-sm text-gray-700 dark:text-gray-200">
          <span>{k + 1}. {i.name} · {i.when}</span><span className="font-semibold">{fmtMoney(i.amount)}</span>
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
