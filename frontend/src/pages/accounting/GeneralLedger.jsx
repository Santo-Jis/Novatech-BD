import { useState, useEffect, useCallback, useMemo } from 'react'
import { useSearchParams, Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import api from '../../api/axios'
import Input from '../../components/ui/Input'
import { Pagination } from '../../components/ui/Table'
import { TYPE_LABEL, TYPE_ORDER, VOUCHER_LABEL, fmtAmt, fmtBal, apiError, todayBD, fiscalStart } from './accountingUtils'

export default function GeneralLedger() {
  const [params, setParams] = useSearchParams()
  const accountId = params.get('account') || ''
  const [accounts, setAccounts] = useState([])
  const [from, setFrom] = useState(fiscalStart(todayBD()))
  const [to, setTo] = useState(todayBD())
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [page, setPage] = useState(1)

  useEffect(() => {
    api.get('/accounting/accounts').then(({ data: r }) => setAccounts(r.data || [])).catch(e => toast.error(apiError(e)))
  }, [])

  const grouped = useMemo(() => TYPE_ORDER.map(t => ({ type: t, items: accounts.filter(a => a.type === t && a.is_active) })).filter(g => g.items.length), [accounts])

  const load = useCallback(async () => {
    if (!accountId) { setData(null); return }
    setLoading(true)
    try {
      const { data: r } = await api.get(`/accounting/ledger/${accountId}`, { params: { from, to, page, limit: 100 } })
      setData(r.data)
    } catch (e) { toast.error(apiError(e, 'লেজার আনা যায়নি।')); setData(null) }
    finally { setLoading(false) }
  }, [accountId, from, to, page])
  useEffect(() => { load() }, [load])
  useEffect(() => { setPage(1) }, [accountId, from, to])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1 w-80 max-w-full">
          <label className="text-sm font-medium text-gray-700 dark:text-gray-300">অ্যাকাউন্ট</label>
          <select value={accountId} onChange={e => setParams(e.target.value ? { account: e.target.value } : {})}
            className="w-full border rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-800 dark:text-gray-100 dark:border-slate-600 border-gray-200">
            <option value="">— অ্যাকাউন্ট বেছে নিন —</option>
            {grouped.map(g => (
              <optgroup key={g.type} label={TYPE_LABEL[g.type]}>
                {g.items.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name_bn}{a.is_group ? ' (হেডার)' : ''}</option>)}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="w-40"><Input type="date" label="থেকে" value={from} onChange={e => setFrom(e.target.value)} /></div>
        <div className="w-40"><Input type="date" label="পর্যন্ত" value={to} onChange={e => setTo(e.target.value)} /></div>
      </div>

      {!accountId ? (
        <div className="rounded-xl border border-dashed border-gray-200 dark:border-slate-700 py-16 text-center text-gray-400 text-sm">
          লেজার দেখতে একটি অ্যাকাউন্ট বেছে নিন।
        </div>
      ) : (
        <>
          {data && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {[['শুরুর ব্যালেন্স', fmtBal(data.opening_balance)], ['মোট Debit', fmtAmt(data.total_debit)],
                ['মোট Credit', fmtAmt(data.total_credit)], ['শেষ ব্যালেন্স', fmtBal(data.closing_balance)]].map(([k, v]) => (
                <div key={k} className="rounded-xl bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700 px-4 py-3">
                  <p className="text-xs text-gray-500">{k}</p>
                  <p className="text-lg font-bold tabular-nums text-gray-800 dark:text-gray-100">{v}</p>
                </div>
              ))}
            </div>
          )}
          <div className="overflow-x-auto rounded-xl border border-gray-100 dark:border-slate-700 bg-white dark:bg-slate-800">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 dark:bg-slate-700/50 text-xs text-gray-600 dark:text-gray-300">
                  <th className="px-4 py-3 text-left">তারিখ</th><th className="px-4 py-3 text-left">ভাউচার</th>
                  {data?.account?.is_group && <th className="px-4 py-3 text-left">অ্যাকাউন্ট</th>}
                  <th className="px-4 py-3 text-left">বিবরণ</th><th className="px-4 py-3 text-right">Debit</th>
                  <th className="px-4 py-3 text-right">Credit</th><th className="px-4 py-3 text-right">ব্যালেন্স</th>
                </tr>
              </thead>
              <tbody>
                {loading ? <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-400">লোড হচ্ছে…</td></tr> : data && (
                  <>
                    <tr className="bg-gray-50/60 dark:bg-slate-700/20 text-gray-500">
                      <td className="px-4 py-2" colSpan={data.account.is_group ? 5 : 4}>শুরুর ব্যালেন্স ({data.from})</td>
                      <td className="px-4 py-2" />
                      <td className="px-4 py-2 text-right tabular-nums font-semibold">{fmtBal(data.opening_balance)}</td>
                    </tr>
                    {data.rows.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-gray-400">এই সময়ে কোনো লেনদেন নেই।</td></tr>}
                    {data.rows.map((r, i) => (
                      <tr key={`${r.journal_id}-${i}`} className="border-t border-gray-100 dark:border-slate-700">
                        <td className="px-4 py-2 whitespace-nowrap">{r.entry_date}</td>
                        <td className="px-4 py-2 font-mono text-xs">
                          <Link className="hover:underline" to="/accounting/journals">{r.voucher_no}</Link>
                          {r.voucher_type === 'reversal' && <span className="ml-1 text-amber-600">({VOUCHER_LABEL.reversal})</span>}
                        </td>
                        {data.account.is_group && <td className="px-4 py-2 text-xs text-gray-500">{r.account_code} {r.account_name}</td>}
                        <td className="px-4 py-2 text-gray-600 dark:text-gray-300">{r.description || '—'}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{fmtAmt(r.debit, true)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{fmtAmt(r.credit, true)}</td>
                        <td className="px-4 py-2 text-right tabular-nums font-semibold">{fmtBal(r.balance)}</td>
                      </tr>
                    ))}
                  </>
                )}
              </tbody>
            </table>
          </div>
          {data && <Pagination page={data.pagination.page} totalPages={data.pagination.totalPages} onChange={setPage} />}
          <p className="text-xs text-gray-400">শুধু পোস্টেড জার্নাল। ব্যালেন্স অ্যাকাউন্টের স্বাভাবিক দিকে; বন্ধনীতে উল্টো দিকের ব্যালেন্স।</p>
        </>
      )}
    </div>
  )
}
