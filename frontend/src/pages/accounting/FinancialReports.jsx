import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { FiPrinter, FiDownload, FiRefreshCw } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import Input from '../../components/ui/Input'
import { fmtAmt, fmtBal, apiError, todayBD, monthStart } from './accountingUtils'

// Accounting Phase 4a — আর্থিক রিপোর্ট: ট্রায়াল ব্যালেন্স · লাভ-ক্ষতি · ব্যালেন্স শিট
const TABS = [
  { key: 'pl', label: 'লাভ-ক্ষতি' },
  { key: 'bs', label: 'ব্যালেন্স শিট' },
  { key: 'tb', label: 'ট্রায়াল ব্যালেন্স' },
]

const downloadCsv = (name, rows) => {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const blob = new Blob(['﻿' + rows.map(r => r.map(esc).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

const Section = ({ title, rows, total, totalLabel, signed = false }) => (
  <div className="mb-4">
    <h3 className="text-sm font-bold text-gray-700 dark:text-gray-200 mb-1">{title}</h3>
    <table className="w-full text-sm">
      <tbody>
        {rows.length === 0 && <tr><td className="py-1 text-gray-400" colSpan={3}>— কিছু নেই —</td></tr>}
        {rows.map(r => (
          <tr key={r.code} className="border-b border-gray-50 dark:border-slate-700">
            <td className="py-1 pr-2 text-gray-400 w-16">{r.code}</td>
            <td className="py-1">{r.name_bn}</td>
            <td className="py-1 text-right tabular-nums">{signed ? fmtBal(r.amount) : fmtAmt(r.amount)}</td>
          </tr>
        ))}
        <tr className="font-semibold"><td /><td className="py-1.5">{totalLabel || 'মোট'}</td><td className="py-1.5 text-right tabular-nums">{fmtBal(total)}</td></tr>
      </tbody>
    </table>
  </div>
)

export default function FinancialReports() {
  const [tab, setTab] = useState('pl')
  const [from, setFrom] = useState(monthStart(todayBD()))
  const [to, setTo] = useState(todayBD())
  const [loaded, setLoaded] = useState({ tab: null, data: null })
  // ট্যাব বদলালে আগের ট্যাবের ডেটা দিয়ে নতুন ট্যাব আঁকা হয় না (আলাদা আকার)
  const data = loaded.tab === tab ? loaded.data : null
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const url = tab === 'pl' ? `/accounting/reports/profit-loss?from=${from}&to=${to}`
        : tab === 'bs' ? `/accounting/reports/balance-sheet?as_of=${to}`
        : `/accounting/reports/trial-balance?as_of=${to}`
      const { data: res } = await api.get(url)
      setLoaded({ tab, data: res.data })
    } catch (e) { toast.error(apiError(e, 'রিপোর্ট আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [tab, from, to])
  useEffect(() => { load() }, [load])

  const exportCsv = () => {
    if (!data) return
    if (tab === 'tb') {
      downloadCsv(`trial-balance-${data.as_of}.csv`, [['কোড', 'অ্যাকাউন্ট', 'ডেবিট', 'ক্রেডিট', 'ক্লোজিং ডেবিট', 'ক্লোজিং ক্রেডিট'],
        ...data.rows.map(r => [r.code, r.name_bn, r.debit, r.credit, r.closing_debit, r.closing_credit]),
        ['', 'মোট', data.totals.debit, data.totals.credit, data.totals.closing_debit, data.totals.closing_credit]])
    } else if (tab === 'pl') {
      const t = data.totals
      downloadCsv(`profit-loss-${data.from}_${data.to}.csv`, [['বিবরণ', 'টাকা'],
        ...data.revenue.map(r => [r.name_bn, r.amount]), ['মোট আয়', t.revenue],
        ...data.cogs.map(r => [r.name_bn, r.amount]), ['মোট পণ্যের ব্যয়', t.cogs], ['মোট মুনাফা (Gross)', t.gross_profit],
        ...data.opex.map(r => [r.name_bn, r.amount]), ['মোট পরিচালন ব্যয়', t.opex], ['নিট মুনাফা', t.net_profit]])
    } else {
      downloadCsv(`balance-sheet-${data.as_of}.csv`, [['বিবরণ', 'টাকা'],
        ...data.assets.map(r => [r.name_bn, r.amount]), ['মোট সম্পদ', data.totals.assets],
        ...data.liabilities.map(r => [r.name_bn, r.amount]), ['মোট দায়', data.totals.liabilities],
        ...data.equity.map(r => [r.name_bn, r.amount]), ['চলতি মুনাফা', data.current_earnings], ['মোট মালিকানা স্বত্ব', data.totals.equity],
        ['দায় + মালিকানা স্বত্ব', data.totals.liabilities_and_equity]])
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <div className="flex gap-1 bg-gray-100 dark:bg-slate-700 rounded-xl p-1">
          {TABS.map(t => (
            <button key={t.key} onClick={() => setTab(t.key)}
              className={`px-4 py-1.5 rounded-lg text-sm ${tab === t.key ? 'bg-white dark:bg-slate-800 shadow font-semibold text-primary' : 'text-gray-500'}`}>{t.label}</button>
          ))}
        </div>
        {tab === 'pl' && <Input type="date" label="থেকে" value={from} onChange={e => setFrom(e.target.value)} />}
        <Input type="date" label={tab === 'pl' ? 'পর্যন্ত' : 'যে তারিখ পর্যন্ত'} value={to} onChange={e => setTo(e.target.value)} />
        <Button variant="secondary" onClick={load}><FiRefreshCw /> রিফ্রেশ</Button>
        <Button variant="secondary" onClick={exportCsv} disabled={!data}><FiDownload /> CSV</Button>
        <Button variant="secondary" onClick={() => window.print()} disabled={!data}><FiPrinter /> প্রিন্ট</Button>
      </div>

      <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 p-5 max-w-3xl">
        {loading && !data && <p className="text-gray-400 text-sm">লোড হচ্ছে…</p>}

        {data && tab === 'pl' && (
          <>
            <h2 className="font-bold text-lg mb-1">লাভ-ক্ষতির হিসাব</h2>
            <p className="text-xs text-gray-400 mb-4">{data.from} থেকে {data.to} (শুধু পোস্টেড জার্নাল; অটো-পোস্টিং go-live-এর আগের লেনদেন এতে নেই)</p>
            <Section title="আয়" rows={data.revenue} total={data.totals.revenue} totalLabel="মোট নিট আয় (ছাড়/ফেরত বাদে)" />
            <Section title="বিক্রীত পণ্যের ব্যয় (COGS)" rows={data.cogs} total={data.totals.cogs} />
            <div className="flex justify-between font-bold py-2 border-y border-gray-200 dark:border-slate-600 mb-4">
              <span>মোট মুনাফা (Gross Profit)</span><span className="tabular-nums">{fmtBal(data.totals.gross_profit)}</span></div>
            <Section title="পরিচালন ব্যয়" rows={data.opex} total={data.totals.opex} />
            <div className={`flex justify-between font-bold text-lg py-2 ${data.totals.net_profit < 0 ? 'text-red-600' : 'text-green-700'}`}>
              <span>নিট {data.totals.net_profit < 0 ? 'ক্ষতি' : 'মুনাফা'}</span><span className="tabular-nums">{fmtBal(data.totals.net_profit)}</span></div>
          </>
        )}

        {data && tab === 'bs' && (
          <>
            <h2 className="font-bold text-lg mb-1">ব্যালেন্স শিট</h2>
            <p className="text-xs text-gray-400 mb-4">{data.as_of} তারিখ পর্যন্ত</p>
            <Section title="সম্পদ" rows={data.assets} total={data.totals.assets} totalLabel="মোট সম্পদ" signed />
            <Section title="দায়" rows={data.liabilities} total={data.totals.liabilities} totalLabel="মোট দায়" signed />
            <div className="mb-4">
              <Section title="মালিকানা স্বত্ব" rows={[...data.equity, { code: '—', name_bn: 'চলতি মুনাফা/ক্ষতি (এখন পর্যন্ত)', amount: data.current_earnings }]}
                total={data.totals.equity} totalLabel="মোট মালিকানা স্বত্ব" signed />
            </div>
            <div className="flex justify-between font-bold py-2 border-t border-gray-200 dark:border-slate-600">
              <span>দায় + মালিকানা স্বত্ব</span><span className="tabular-nums">{fmtBal(data.totals.liabilities_and_equity)}</span></div>
            <p className={`text-xs mt-2 ${data.balanced ? 'text-green-600' : 'text-red-600 font-semibold'}`}>
              {data.balanced ? '✓ সম্পদ = দায় + মালিকানা স্বত্ব — মিলেছে' : '⚠ মেলেনি — হিসাবে গরমিল আছে'}</p>
          </>
        )}

        {data && tab === 'tb' && (
          <>
            <h2 className="font-bold text-lg mb-1">ট্রায়াল ব্যালেন্স</h2>
            <p className="text-xs text-gray-400 mb-4">{data.as_of} তারিখ পর্যন্ত</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[560px]">
                <thead><tr className="text-left text-gray-500 border-b">
                  <th className="py-1">কোড</th><th>অ্যাকাউন্ট</th><th className="text-right">ডেবিট</th><th className="text-right">ক্রেডিট</th>
                  <th className="text-right">ক্লোজিং Dr</th><th className="text-right">ক্লোজিং Cr</th></tr></thead>
                <tbody>
                  {data.rows.map(r => (
                    <tr key={r.account_id} className="border-b border-gray-50 dark:border-slate-700">
                      <td className="py-1 text-gray-400">{r.code}</td><td>{r.name_bn}</td>
                      <td className="text-right tabular-nums">{fmtAmt(r.debit, true)}</td><td className="text-right tabular-nums">{fmtAmt(r.credit, true)}</td>
                      <td className="text-right tabular-nums">{fmtAmt(r.closing_debit, true)}</td><td className="text-right tabular-nums">{fmtAmt(r.closing_credit, true)}</td>
                    </tr>))}
                  <tr className="font-bold"><td /><td className="py-1.5">মোট</td>
                    <td className="text-right tabular-nums">{fmtAmt(data.totals.debit)}</td><td className="text-right tabular-nums">{fmtAmt(data.totals.credit)}</td>
                    <td className="text-right tabular-nums">{fmtAmt(data.totals.closing_debit)}</td><td className="text-right tabular-nums">{fmtAmt(data.totals.closing_credit)}</td></tr>
                </tbody>
              </table>
            </div>
            <p className={`text-xs mt-2 ${data.balanced ? 'text-green-600' : 'text-red-600 font-semibold'}`}>
              {data.balanced ? '✓ ডেবিট = ক্রেডিট — মিলেছে' : '⚠ ডেবিট ও ক্রেডিট মেলেনি'}</p>
          </>
        )}
      </div>
    </div>
  )
}
