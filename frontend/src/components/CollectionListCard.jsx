import { useEffect, useState } from 'react'
import api from '../api/axios'
import { fmtMoney, fmtDate } from './expenses/expenseConstants'

export default function CollectionListCard({ shortfall, nonce }) {
  const [rows, setRows] = useState(null)
  const [all, setAll] = useState(false)
  useEffect(() => {
    let alive = true
    api.get('/reports/collection-priority')
      .then(r => { if (alive) setRows(r.data?.data ?? null) })
      .catch(() => { if (alive) setRows(null) })
    return () => { alive = false }
  }, [nonce])
  if (!rows?.length) return null

  // ঘাটতি পূরণে তালিকার প্রথম কতজনের পুরো টাকা লাগবে
  let sum = 0, need = 0
  while (need < rows.length && sum < shortfall) sum += rows[need++].amount

  return (
    <section aria-label="আদায়ের তালিকা" className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-slate-700 space-y-2">
      <p className="text-xs font-bold text-gray-500 dark:text-gray-400">আজ কার কাছ থেকে তুলবেন</p>
      {shortfall > 0 && (
        <p className="text-xs text-red-600">
          {sum >= shortfall ? `ঘাটতি পূরণে প্রথম ${need.toLocaleString('bn-BD')} জনের টাকা লাগবে (${fmtMoney(sum)})` : `সবার বাকি তুললেও ${fmtMoney(shortfall - sum)} কম থাকবে`}
        </p>
      )}
      {(all ? rows : rows.slice(0, 7)).map((r, k) => (
        <div key={r.id} className="flex justify-between gap-2 text-sm text-gray-700 dark:text-gray-200">
          <span>
            {k + 1}. {r.name}
            <span className="block text-[11px] text-gray-400">{r.reason}{r.last_paid ? ` · শেষ পরিশোধ ${fmtDate(r.last_paid)}` : ''}</span>
          </span>
          <span className="text-right">
            <span className="block font-semibold">{fmtMoney(r.amount)}</span>
            {r.phone && <a href={`tel:${r.phone}`} className="text-xs text-blue-600">কল করুন</a>}
          </span>
        </div>
      ))}
      {rows.length > 7 && (
        <button type="button" onClick={() => setAll(!all)} className="text-xs text-blue-600">{all ? 'কম দেখান' : 'সবাইকে দেখান'}</button>
      )}
    </section>
  )
}
