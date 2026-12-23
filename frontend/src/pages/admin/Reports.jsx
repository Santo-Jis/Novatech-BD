import { useState } from 'react'
import api from '../../api/axios'
import { getDownloadErrorMessage } from '../../utils/downloadError'
import { Card } from '../../components/ui/Badge'
import Button from '../../components/ui/Button'
import Input, { Select } from '../../components/ui/Input'
import Table from '../../components/ui/Table'
import { SalesChart } from '../../components/charts/Charts'
import Badge from '../../components/ui/Badge'
import toast from 'react-hot-toast'
import { FiDownload, FiBarChart2, FiFileText, FiBookOpen, FiArchive, FiAward } from 'react-icons/fi'

const REPORT_TABS = [
  { key: 'sales',      label: '📊 বিক্রয়' },
  { key: 'attendance', label: '📅 হাজিরা' },
  { key: 'commission', label: '💰 কমিশন' },
  { key: 'credit',     label: '💳 ক্রেডিট' },
  { key: 'expense',    label: '🧾 খরচ' },
  { key: 'return',     label: '↩️ রিটার্ন' },
  { key: 'pl',         label: '📈 P&L' },
  { key: 'ledger',     label: '📒 লেজার' },
  { key: 'archive',    label: '🗄️ Archive' },
  { key: 'top',        label: '🏆 শীর্ষ তালিকা' },
  { key: 'promotions', label: '🎁 প্রমোশন' }, // ← Phase ৪
]

export default function AdminReports() {
  const [tab,     setTab]     = useState('sales')
  const [from,    setFrom]    = useState(new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().split('T')[0])
  const [to,      setTo]      = useState(new Date().toISOString().split('T')[0])
  const [month,   setMonth]   = useState(String(new Date().getMonth() + 1))
  const [year,    setYear]    = useState(String(new Date().getFullYear()))
  const [groupBy, setGroupBy] = useState('day')
  const [data,      setData]      = useState(null)
  const [loading,   setLoading]   = useState(false)
  const [salesPage, setSalesPage] = useState(1)

  const months = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: new Date(2024, i, 1).toLocaleString('bn-BD', { month: 'long' }) }))
  const years  = [2024, 2025, 2026].map(y => ({ value: String(y), label: String(y) }))

  const fetchReport = async (page = 1) => {
    setLoading(true)
    try {
      let res
      if (tab === 'sales')      res = await api.get(`/reports/sales?from=${from}&to=${to}&group_by=${groupBy}&page=${page}&limit=100`)
      else if (tab === 'attendance') res = await api.get(`/reports/attendance?year=${year}&month=${month}`)
      else if (tab === 'commission') res = await api.get(`/reports/commission?year=${year}&month=${month}`)
      else if (tab === 'credit')     res = await api.get('/reports/credit')
      else if (tab === 'expense')    res = await api.get(`/reports/expense?year=${year}&month=${month}`)
      else if (tab === 'pl')         res = await api.get(`/reports/pl?from=${from}&to=${to}`)
      else if (tab === 'ledger')     res = await api.get(`/reports/ledger?from=${from}&to=${to}`)
      else if (tab === 'return')     res = await api.get(`/reports/return?year=${year}&month=${month}`)
      else if (tab === 'archive')    res = await api.get(`/reports/archive?year=${year}&month=${month}`)
      else if (tab === 'top')        res = await Promise.all([
        api.get(`/reports/top-products?from=${from}&to=${to}`),
        api.get(`/reports/top-shops?from=${from}&to=${to}`)
      ])
      else if (tab === 'promotions') res = await api.get('/promotions') // ← Phase ৪: বিদ্যমান endpoint reuse

      if (tab === 'top') setData({ products: res[0].data.data, shops: res[1].data.data })
      else setData(res.data.data)
    } catch { toast.error('রিপোর্ট আনতে সমস্যা হয়েছে।') }
    finally { setLoading(false) }
  }

  const exportExcel = async () => {
    try {
      let url = ''
      if (tab === 'sales')      url = `/reports/sales?from=${from}&to=${to}&group_by=${groupBy}&export=excel`
      if (tab === 'attendance') url = `/reports/attendance?year=${year}&month=${month}&export=excel`
      if (tab === 'commission') url = `/reports/commission?year=${year}&month=${month}&export=excel`
      if (tab === 'credit')     url = '/reports/credit?export=excel'
      if (tab === 'expense')    url = `/reports/expense?year=${year}&month=${month}&export=excel`
      if (!url) { toast('এই রিপোর্টে Excel নেই।'); return }
      const res = await api.get(url, { responseType: 'blob' })
      const a   = document.createElement('a')
      a.href     = URL.createObjectURL(res.data)
      a.download = `${tab}_report.xlsx`
      a.click()
      toast.success('Excel ডাউনলোড হচ্ছে।')
    } catch (err) { toast.error(await getDownloadErrorMessage(err, 'সমস্যা হয়েছে।')) }   // ✅ 413/429-এর সার্ভার-বার্তা (Blob থেকে) দেখাও
  }

  const renderFilters = () => (
    <div className="flex flex-wrap gap-3 items-end">
      {['sales','pl','ledger','top'].includes(tab) && (
        <>
          <Input label="শুরু" type="date" value={from} onChange={e => setFrom(e.target.value)} className="w-40" />
          <Input label="শেষ"  type="date" value={to}   onChange={e => setTo(e.target.value)}   className="w-40" />
        </>
      )}
      {tab === 'sales' && (
        <Select label="গ্রুপ" value={groupBy} onChange={e => setGroupBy(e.target.value)}
          options={[{ value: 'day', label: 'দিন' }, { value: 'worker', label: 'SR' }]} className="w-28" />
      )}
      {['attendance','commission','archive', 'expense', 'return'].includes(tab) && (
        <>
          <Select label="মাস" options={months} value={month} onChange={e => setMonth(e.target.value)} className="w-36" />
          <Select label="বছর" options={years}  value={year}  onChange={e => setYear(e.target.value)}  className="w-28" />
        </>
      )}
      <div className="flex gap-2">
        <Button onClick={fetchReport} loading={loading} icon={<FiBarChart2 />}>দেখুন</Button>
        {data && ['sales','attendance','commission','credit','expense'].includes(tab) && (
          <Button variant="outline" onClick={exportExcel} icon={<FiDownload />}>Excel</Button>
        )}
      </div>
    </div>
  )

  const renderPL = () => {
    if (!data) return null
    const { revenue, expenses, payroll, summary } = data
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[['নেট বিক্রয়', `৳${parseInt(revenue.net_sales).toLocaleString()}`, 'text-secondary'],
  ['মোট বিক্রয়', `৳${parseInt(revenue.gross_sales).toLocaleString()}`, 'text-secondary'],
            ['ভ্যাট', `৳${parseInt(revenue.vat || 0).toLocaleString()}`, 'text-amber-600'],
            ['ডিসকাউন্ট', `৳${parseInt(revenue.discount || 0).toLocaleString()}`, 'text-orange-500'],
            ['পণ্যের ক্রয়মূল্য (COGS)', `৳${parseInt(data.cogs?.total_cogs || 0).toLocaleString()}`, 'text-blue-600'],
            ['মোট খরচ', `৳${parseInt(expenses.total_expenses).toLocaleString()}`, 'text-red-600'],
            ['বেতন+কমিশন', `৳${parseInt(payroll.total_cost ?? ((payroll.total_salary || 0) + (payroll.total_commission || 0))).toLocaleString()}`, 'text-purple-600'],
          ].map(([label, val, cls]) => (
            <Card key={label} className="text-center">
              <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
              <p className={`text-xl font-bold mt-1 ${cls}`}>{val}</p>
            </Card>
          ))}
        </div>
        <Card title="মুনাফার সারসংক্ষেপ">
          <div className="space-y-3">
            {[
              ['মোট বিক্রয় (ভ্যাট সহ)', revenue.gross_sales, false],
              ['(-) ডিসকাউন্ট', revenue.discount || 0, true],
              ['(-) রিপ্লেসমেন্ট', revenue.replacement_value || 0, true],
              ['নেট বিক্রয় (ভ্যাট সহ)', revenue.net_sales, false, true],
              ['(-) ভ্যাট ও ট্যাক্স (সরকারের প্রাপ্য)', revenue.vat_tax ?? revenue.vat ?? 0, true],
              ['ভ্যাট-ট্যাক্স বাদে বিক্রয়', revenue.net_sales_ex_vat ?? revenue.net_sales, false, true],
              ['(-) সেলস রিটার্ন', data.returns?.total_value || 0, true],
              ['(-) পণ্যের ক্রয়মূল্য (COGS)', data.cogs?.total_cogs || 0, true],
              ['গ্রস মুনাফা', summary.gross_profit, false, true],
              ['(-) পরিচালন খরচ', expenses.total_expenses, true],
              ['(-) বেতন ও কমিশন', payroll.total_cost ?? ((payroll.total_salary || 0) + (payroll.total_commission || 0)), true],
            ].map(([label, val, neg, bold]) => (
              <div key={label} className={`flex justify-between py-1.5 border-b border-gray-100 dark:border-slate-700 text-sm ${bold ? 'font-bold' : ''}`}>
                <span className="text-gray-600 dark:text-gray-300">{label}</span>
                <span className={neg ? 'text-red-500' : 'text-gray-800 dark:text-gray-100'}>
                  {neg ? '-' : ''}৳{parseInt(val || 0).toLocaleString()}
                </span>
              </div>
            ))}
            <div className="flex justify-between pt-2 text-base font-bold">
              <span className="text-gray-800 dark:text-gray-100">নেট মুনাফা</span>
              <span className={parseFloat(summary.net_profit) >= 0 ? 'text-secondary' : 'text-red-600'}>
                ৳{parseInt(summary.net_profit || 0).toLocaleString()}
                <span className="text-xs ml-1 font-normal">({summary.profit_margin}%)</span>
              </span>
            </div>
          </div>
        </Card>
        {data.cogs?.lines_without_cost > 0 && (
          <p className="text-xs text-amber-600 bg-amber-50 dark:bg-amber-900/20 rounded-xl p-3">
            ⚠️ {data.cogs.lines_without_cost}টি বিক্রয় লাইনের পণ্যে ক্রয়মূল্য (cost price) দেওয়া নেই, তাই ওগুলোর COGS ০ ধরা হয়েছে — মুনাফা আসলের চেয়ে বেশি দেখাতে পারে।
            {data.cogs.products_without_cost?.length > 0 && <> পণ্য: <b>{data.cogs.products_without_cost.join(', ')}</b>। পণ্যের পেজে cost price দিলেই এই রিপোর্ট ঠিক হয়ে যাবে।</>}
          </p>
        )}
        <div className="text-xs text-gray-400 space-y-1">
          <p>
            ভাড়া, কিস্তি ও বিলের মতো <b>মাসিক খরচ</b> মাসের দিন সংখ্যা দিয়ে ভাগ করে দিন হিসেবে ধরা হয়েছে — বেছে নেওয়া সময়ের যত দিন ওই মাসে পড়ে তত দিনের অংশই খরচে আসে।
          </p>
          <p>
            বেতন ও কমিশন <b>প্রাপ্য (accrual)</b> ভিত্তিতে ধরা হয়েছে — পরিশোধ না হলেও এই সময়ের বেতন খরচে আসে
            ({payroll.staff_count || 0} জন কর্মী ও ম্যানেজার; এই সময়ে আসলে পরিশোধিত ৳{parseInt(payroll.net_paid || 0).toLocaleString()})।
            {payroll.manager_cost > 0 && <> এর মধ্যে ম্যানেজারদের বেতন ৳{parseInt(payroll.manager_cost).toLocaleString()}।</>}
            হাজিরা কর্তন বেশি হলে কারও বেতন ০-র নিচে নামে না।
          </p>
          <p>
            COGS বিক্রয়ের সময়ের ক্রয়মূল্যে সংরক্ষিত, তাই পরে ক্রয়মূল্য বদলালেও পুরোনো মুনাফা বদলায় না।
            সেলস রিটার্ন ভ্যাট-ট্যাক্স বাদে ধরা হয়েছে। রিটার্নে নষ্ট/মেয়াদোত্তীর্ণ পণ্যের খরচ ক্ষতি হিসেবেই থাকে; গ্রাহক-পোর্টালের রিটার্নে COGS ফেরত ধরা হয় না।
          </p>
          <p>গ্রাহকের বকেয়া কর্তন খরচ হিসেবে ধরা হয়নি।</p>
        </div>
      </div>
    )
  }

  const renderLedger = () => {
    if (!data) return null
    const { entries, summary, total } = data
    const cols = [
      { title: 'তারিখ', dataIndex: 'date', render: v => new Date(v).toLocaleDateString('bn-BD') },
      { title: 'ধরন', dataIndex: 'type', render: v => <span className="text-xs font-medium">{v}</span> },
      { title: 'পার্টি/বিবরণ', dataIndex: 'party', render: v => <span className="text-sm">{v || '—'}</span> },
      { title: 'SR', dataIndex: 'worker_name' },
      { title: 'রেফারেন্স', dataIndex: 'ref', render: v => <span className="font-mono text-xs">{v}</span> },
      { title: 'পরিমাণ', dataIndex: 'amount', render: (v, row) => (
        <span className={`font-bold text-sm ${row.entry_type === 'expense' ? 'text-red-600' : 'text-secondary'}`}>
          {row.entry_type === 'expense' ? '-' : '+'}৳{parseInt(v || 0).toLocaleString()}
        </span>
      )},
    ]
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-4">
          {[
            ['মোট আয়', summary.total_income, 'text-secondary'],
            ['মোট ব্যয়', summary.total_expense, 'text-red-500'],
            ['নেট', summary.net, parseFloat(summary.net) >= 0 ? 'text-primary' : 'text-red-600'],
          ].map(([l, v, c]) => (
            <Card key={l} className="text-center">
              <p className="text-xs text-gray-500 dark:text-gray-400">{l}</p>
              <p className={`text-lg font-bold mt-1 ${c}`}>৳{parseInt(v || 0).toLocaleString()}</p>
            </Card>
          ))}
        </div>
        <Card title={`লেনদেন তালিকা (মোট: ${total})`}><Table columns={cols} data={entries} compact /></Card>
      </div>
    )
  }

  const renderArchive = () => {
    if (!data) return null
    const { sales, attendance, payroll, top_workers } = data
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            ['Invoice', sales.invoice_count, 'text-primary'],
            ['মোট বিক্রয়', `৳${parseInt(sales.gross_sales || 0).toLocaleString()}`, 'text-secondary'],
            ['উপস্থিত', attendance.present, 'text-emerald-600'],
            ['মোট বেতন', `৳${parseInt(payroll.total_payable || 0).toLocaleString()}`, 'text-purple-600'],
          ].map(([l, v, c]) => (
            <Card key={l} className="text-center">
              <p className="text-xs text-gray-500 dark:text-gray-400">{l}</p>
              <p className={`text-xl font-bold mt-1 ${c}`}>{v}</p>
            </Card>
          ))}
        </div>
        <Card title="শীর্ষ ৫ SR">
          <Table columns={[
            { title: 'নাম', dataIndex: 'name_bn' },
            { title: 'কোড', dataIndex: 'employee_code' },
            { title: 'বিক্রয়', dataIndex: 'total_sales', render: v => `৳${parseInt(v || 0).toLocaleString()}` },
            { title: 'Invoice', dataIndex: 'invoice_count' },
          ]} data={top_workers || []} compact />
        </Card>
      </div>
    )
  }

  const renderTop = () => {
    if (!data) return null
    return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card title="🏆 শীর্ষ পণ্য">
          <Table columns={[
            { title: 'পণ্য', dataIndex: 'product_name' },
            { title: 'SKU', dataIndex: 'sku', render: v => <span className="font-mono text-xs">{v}</span> },
            { title: 'পরিমাণ', dataIndex: 'total_qty', render: v => <span className="font-bold text-primary">{parseInt(v || 0)}</span> },
            { title: 'আয়', dataIndex: 'total_revenue', render: v => `৳${parseInt(v || 0).toLocaleString()}` },
          ]} data={data.products || []} compact />
        </Card>
        <Card title="🏪 শীর্ষ দোকান">
          <Table columns={[
            { title: 'দোকান', dataIndex: 'shop_name' },
            { title: 'রুট', dataIndex: 'route_name' },
            { title: 'অর্ডার', dataIndex: 'order_count', render: v => <span className="font-bold text-secondary">{v}</span> },
            { title: 'মোট কেনা', dataIndex: 'total_purchase', render: v => `৳${parseInt(v || 0).toLocaleString()}` },
          ]} data={data.shops || []} compact />
        </Card>
      </div>
    )
  }

  const renderExisting = () => {
    if (!data) return null
    if (tab === 'sales' && data.records) {
      const cols = groupBy === 'worker' ? [
        { title: 'SR নাম', dataIndex: 'worker_name' },
        { title: 'Invoice', dataIndex: 'total_invoices' },
        { title: 'মোট বিক্রয়', dataIndex: 'total_sales', render: v => `৳${parseInt(v).toLocaleString()}` },
        { title: 'নগদ', dataIndex: 'cash', render: v => `৳${parseInt(v).toLocaleString()}` },
        { title: 'বাকি', dataIndex: 'credit', render: v => `৳${parseInt(v).toLocaleString()}` },
      ] : groupBy === 'day' ? [
        { title: 'তারিখ', dataIndex: 'date', render: v => new Date(v).toLocaleDateString('bn-BD') },
        { title: 'Invoice', dataIndex: 'total_invoices' },
        { title: 'মোট বিক্রয়', dataIndex: 'total_sales', render: v => `৳${parseInt(v || 0).toLocaleString()}` },
        { title: 'নগদ', dataIndex: 'cash', render: v => `৳${parseInt(v || 0).toLocaleString()}` },
        { title: 'বাকি', dataIndex: 'credit', render: v => `৳${parseInt(v || 0).toLocaleString()}` },
      ] : [
        { title: 'তারিখ', dataIndex: 'date', render: v => new Date(v).toLocaleDateString('bn-BD') },
        { title: 'Invoice', dataIndex: 'invoice_number' },
        { title: 'SR', dataIndex: 'worker_name' },
        { title: 'দোকান', dataIndex: 'shop_name' },
        { title: 'মোট', dataIndex: 'total_amount', render: v => `৳${parseInt(v).toLocaleString()}` },
        { title: 'পেমেন্ট', dataIndex: 'payment_method', render: v => <Badge variant={v} /> },
        { title: 'OTP', dataIndex: 'otp_verified', render: v => v ? '✅' : '❌' },
      ]
      // দিন/SR গ্রুপে ব্যাকএন্ড summary পাঠায় না — records থেকে হিসাব
      const sumField = k => data.records.reduce((a, r) => a + parseFloat(r[k] || 0), 0)
      const summary = data.summary || (data.records.length ? {
        total_sales:    sumField('total_sales'),
        total_cash:     sumField('cash'),
        total_credit:   sumField('credit'),
        total_invoices: sumField('total_invoices'),
      } : null)
      return (
        <div className="space-y-4">
          {summary && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {[
                ['মোট বিক্রয়', `৳${parseInt(summary.total_sales || 0).toLocaleString()}`, 'text-primary'],
                ['নগদ', `৳${parseInt(summary.total_cash || 0).toLocaleString()}`, 'text-secondary'],
                ['বাকি', `৳${parseInt(summary.total_credit || 0).toLocaleString()}`, 'text-amber-600'],
                ['Invoice', summary.total_invoices || 0, 'text-gray-700 dark:text-gray-200'],
              ].map(([l, v, c]) => (
                <Card key={l} className="text-center">
                  <p className="text-xs text-gray-500 dark:text-gray-400">{l}</p>
                  <p className={`text-xl font-bold mt-1 ${c}`}>{v}</p>
                </Card>
              ))}
            </div>
          )}
          {groupBy === 'day' && data.records.length > 0 && (
            <Card title="চার্ট">
              <SalesChart data={data.records.slice(0, 14).map(s => ({
                date: new Date(s.date).toLocaleDateString('bn-BD', { month: 'short', day: 'numeric' }),
                total: parseFloat(s.total_sales ?? s.total_amount ?? 0)
              })).reverse()} />
            </Card>
          )}
          <Card title="বিস্তারিত"><Table columns={cols} data={data.records} compact /></Card>
          {/* Pagination — শুধু default (বিস্তারিত) mode-এ, group_by থাকলে দরকার নেই */}
          {data.pagination && groupBy === 'day' && (
            <div className="flex items-center justify-between px-1">
              <p className="text-xs text-gray-500 dark:text-gray-400">
                মোট {data.pagination.total.toLocaleString()} টি invoice —
                পেজ {data.pagination.page} / {data.pagination.totalPages}
              </p>
              <div className="flex gap-1">
                <button
                  disabled={data.pagination.page <= 1}
                  onClick={() => {
                    const prev = data.pagination.page - 1
                    setSalesPage(prev)
                    fetchReport(prev)
                  }}
                  className="px-3 py-1.5 text-xs rounded-lg border border-gray-200 dark:border-slate-600 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors"
                >
                  ← আগে
                </button>
                {/* কাছের page নম্বর */}
                {Array.from({ length: data.pagination.totalPages }, (_, i) => i + 1)
                  .filter(p => Math.abs(p - data.pagination.page) <= 2)
                  .map(p => (
                    <button
                      key={p}
                      onClick={() => { setSalesPage(p); fetchReport(p) }}
                      className={`px-3 py-1.5 text-xs rounded-lg border transition-colors ${
                        p === data.pagination.page
                          ? 'bg-primary text-white border-primary'
                          : 'border-gray-200 dark:border-slate-600 hover:bg-gray-50 dark:hover:bg-slate-700'
                      }`}
                    >
                      {p}
                    </button>
                  ))
                }
                <button
                  disabled={data.pagination.page >= data.pagination.totalPages}
                  onClick={() => {
                    const next = data.pagination.page + 1
                    setSalesPage(next)
                    fetchReport(next)
                  }}
                  className="px-3 py-1.5 text-xs rounded-lg border border-gray-200 dark:border-slate-600 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors"
                >
                  পরে →
                </button>
              </div>
            </div>
          )}
        </div>
      )
    }
    if (tab === 'attendance' && data.workers) {
      return <Card title="হাজিরা রিপোর্ট"><Table columns={[
        { title: 'নাম', dataIndex: 'name_bn' },
        { title: 'উপস্থিত', dataIndex: 'present', render: v => <span className="text-emerald-600 font-semibold">{v}</span> },
        { title: 'দেরি', dataIndex: 'late', render: v => <span className="text-amber-600 font-semibold">{v}</span> },
        { title: 'অনুপস্থিত', dataIndex: 'absent', render: v => <span className="text-red-600 font-semibold">{v}</span> },
        { title: 'কর্তন', dataIndex: 'total_deduction', render: v => `৳${parseInt(v || 0)}` },
      ]} data={data.workers} compact /></Card>
    }
    if (tab === 'commission' && data.workers) {
      return <Card title="কমিশন রিপোর্ট"><Table columns={[
        { title: 'নাম', dataIndex: 'name_bn' },
        { title: 'বিক্রয়', dataIndex: 'total_sales', render: v => `৳${parseInt(v || 0).toLocaleString()}` },
        { title: 'কমিশন', dataIndex: 'commission', render: v => <span className="text-amber-600 font-bold">৳{parseInt(v || 0)}</span> },
        { title: 'বোনাস', dataIndex: 'bonus', render: v => `৳${parseInt(v || 0)}` },
        { title: 'নেট বেতন', dataIndex: 'net_payable', render: v => <span className="font-bold text-secondary">৳{parseInt(v || 0).toLocaleString()}</span> },
      ]} data={data.workers} compact /></Card>
    }
    if (tab === 'credit' && data.customers) {
      return <Card title="ক্রেডিট রিপোর্ট"><Table columns={[
        { title: 'দোকান', dataIndex: 'shop_name' },
        { title: 'রুট', dataIndex: 'route_name' },
        { title: 'লিমিট', dataIndex: 'credit_limit', render: v => `৳${parseInt(v || 0).toLocaleString()}` },
        { title: 'বকেয়া', dataIndex: 'current_credit', render: v => <span className="font-bold text-red-600">৳{parseInt(v || 0).toLocaleString()}</span> },
        { title: 'ব্যবহার', dataIndex: 'usage_pct', render: v => <span className={parseFloat(v) >= 80 ? 'text-red-600 font-bold' : 'text-gray-600'}>{v}%</span> },
      ]} data={data.customers} compact /></Card>
    }
    if (tab === 'expense' && data) {
      const workers  = data.workers  || []
      const summary  = data.summary  || {}
      const byStatus = data.by_status || {}
      return (
        <div className="space-y-4">
          {/* Summary cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              ['মোট খরচ',    `৳${parseInt(summary.total_amount || 0).toLocaleString()}`, 'text-primary'],
              ['অনুমোদিত',  `৳${parseInt(summary.approved_amount || 0).toLocaleString()}`, 'text-secondary'],
              ['অপেক্ষমাণ', byStatus.pending  || 0, 'text-yellow-600'],
              ['বাতিল',     byStatus.rejected || 0, 'text-red-500'],
            ].map(([l, v, c]) => (
              <Card key={l} className="text-center">
                <p className="text-xs text-gray-500 dark:text-gray-400">{l}</p>
                <p className={`text-xl font-bold mt-1 ${c}`}>{v}</p>
              </Card>
            ))}
          </div>
          {/* Per-SR breakdown */}
          <Card title="SR ভিত্তিক খরচ">
            <Table
              columns={[
                { title: 'SR নাম',     dataIndex: 'name_bn' },
                { title: 'যাতায়াত',  dataIndex: 'transport_total', render: v => `৳${parseInt(v || 0).toLocaleString()}` },
                { title: 'খাবার',     dataIndex: 'food_total',      render: v => `৳${parseInt(v || 0).toLocaleString()}` },
                { title: 'অন্যান্য', dataIndex: 'misc_total',       render: v => `৳${parseInt(v || 0).toLocaleString()}` },
                { title: 'মোট',       dataIndex: 'total',           render: v => <span className="font-bold text-primary">৳{parseInt(v || 0).toLocaleString()}</span> },
                { title: 'অনুমোদিত', dataIndex: 'approved_count',  render: v => <span className="text-green-600 font-semibold">{v}</span> },
                { title: 'অপেক্ষমাণ',dataIndex: 'pending_count',   render: v => <span className="text-yellow-600 font-semibold">{v}</span> },
              ]}
              data={workers}
              compact
            />
          </Card>
        </div>
      )
    }
  }

  // ✅ NEW (Phase ৪): সহজ সারাংশ টেবিল — বিদ্যমান GET /promotions রিইউজ
  // করে, তাই নতুন backend endpoint লাগেনি। Excel export ইচ্ছাকৃতভাবে বাদ
  // (অন্য ট্যাবগুলোর মতো ডেডিকেটেড export endpoint বানানো এই ধাপের বাইরে)।
  const renderPromotions = () => {
    if (!data || !Array.isArray(data)) return null
    const totalDiscount = data.reduce((s, p) => s + Number(p.total_discount_given || 0), 0)
    const totalUses     = data.reduce((s, p) => s + Number(p.use_count || 0), 0)
    // মেয়াদ শেষ হলে "সক্রিয়" ধরা হবে না
    const startOfToday  = new Date(); startOfToday.setHours(0, 0, 0, 0)
    const isExpired     = p => !!p.end_date && new Date(p.end_date) < startOfToday
    const activeCount   = data.filter(p => p.is_active && !isExpired(p) && p.approval_status !== 'pending').length
    const pendingCount  = data.filter(p => p.approval_status === 'pending').length

    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Card className="p-4"><p className="text-xs text-gray-500">সক্রিয় অফার</p><p className="text-xl font-bold text-blue-700">{activeCount}</p></Card>
          <Card className="p-4"><p className="text-xs text-gray-500">অনুমোদনের অপেক্ষায়</p><p className="text-xl font-bold text-amber-600">{pendingCount}</p></Card>
          <Card className="p-4"><p className="text-xs text-gray-500">মোট ব্যবহার</p><p className="text-xl font-bold text-purple-700">{totalUses}</p></Card>
          <Card className="p-4"><p className="text-xs text-gray-500">মোট ছাড় (সর্বমোট)</p><p className="text-xl font-bold text-pink-700">৳{totalDiscount.toLocaleString('bn-BD')}</p></Card>
        </div>
        <Card className="p-4">
          <Table
            columns={[
              { title: 'নাম',    dataIndex: 'name' },
              { title: 'ধরন',    dataIndex: 'type' },
              { title: 'অবস্থা', dataIndex: 'is_active', render: (v, r) =>
                  r.approval_status === 'pending'
                    ? <span className="text-amber-600 font-medium">অনুমোদনের অপেক্ষায়</span>
                    : v && isExpired(r) ? <span className="text-red-500 font-medium">মেয়াদ শেষ</span>
                    : v ? <span className="text-green-600 font-medium">সক্রিয়</span> : <span className="text-gray-400">বন্ধ</span>
              },
              { title: 'ব্যবহার', dataIndex: 'use_count', render: v => v || 0 },
              { title: 'মোট ছাড়', dataIndex: 'total_discount_given', render: v => `৳${Number(v || 0).toLocaleString('bn-BD')}` },
              { title: 'মেয়াদ',  dataIndex: 'end_date', render: v => v ? new Date(v).toLocaleDateString('bn-BD') : '—' },
            ]}
            data={data}
            compact
          />
        </Card>
        <p className="text-xs text-gray-400">বিস্তারিত রিপোর্ট (SR/রুট leaderboard, before/after lift, ROI) দেখতে Promotions পেজে যান।</p>
      </div>
    )
  }

  const renderReturn = () => {
    if (!data) return null
    const summary = data.summary || {}
    const rows    = data.data    || []
    return (
      <div className="space-y-4">
        {/* Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            ['মোট রিটার্ন',   summary.total_count     || 0,                          'text-primary'],
            ['অনুমোদিত',     summary.approved_count  || 0,                          'text-emerald-600'],
            ['মোট মূল্য',    `৳${parseFloat(summary.total_value    || 0).toLocaleString()}`, 'text-amber-600'],
            ['অনুমোদিত মূল্য',`৳${parseFloat(summary.approved_value || 0).toLocaleString()}`, 'text-secondary'],
          ].map(([l, v, c]) => (
            <Card key={l} className="text-center">
              <p className="text-xs text-gray-500 dark:text-gray-400">{l}</p>
              <p className={`text-xl font-bold mt-1 ${c}`}>{v}</p>
            </Card>
          ))}
        </div>
        {/* Type breakdown */}
        <div className="grid grid-cols-2 gap-4">
          <Card className="text-center">
            <p className="text-xs text-gray-500 dark:text-gray-400">রিটার্ন</p>
            <p className="text-2xl font-bold text-primary mt-1">{summary.return_count || 0}</p>
          </Card>
          <Card className="text-center">
            <p className="text-xs text-gray-500 dark:text-gray-400">রিপ্লেসমেন্ট</p>
            <p className="text-2xl font-bold text-purple-600 mt-1">{summary.replacement_count || 0}</p>
          </Card>
        </div>
        {/* Table */}
        <Card title="রিটার্ন তালিকা">
          <Table
            columns={[
              { title: 'SR', dataIndex: 'sr_name', render: (v, row) => (
                <div>
                  <p className="font-medium text-sm">{v}</p>
                  <p className="text-xs text-gray-400">{row.employee_code}</p>
                </div>
              )},
              { title: 'কাস্টমার', dataIndex: 'customer_name', render: (v, row) => (
                <div>
                  <p className="text-sm">{v}</p>
                  <p className="text-xs text-gray-400">{row.shop_name}</p>
                </div>
              )},
              { title: 'ধরন', dataIndex: 'type', render: v => (
                <Badge variant={v === 'replacement' ? 'replacement' : 'info'} label={v === 'replacement' ? 'রিপ্লেসমেন্ট' : 'রিটার্ন'} size="xs" />
              )},
              { title: 'মূল্য', dataIndex: 'total_value', render: v => `৳${parseFloat(v || 0).toLocaleString()}` },
              { title: 'স্ট্যাটাস', dataIndex: 'status', render: v => {
                const map = { pending:'pending', approved:'approved', rejected:'rejected', completed:'active' }
                const labelMap = { pending:'পেন্ডিং', approved:'অনুমোদিত', rejected:'বাতিল', completed:'সম্পন্ন' }
                return <Badge variant={map[v] || 'gray'} label={labelMap[v] || v} size="xs" />
              }},
              { title: 'তারিখ', dataIndex: 'created_at', render: v => new Date(v).toLocaleDateString('bn-BD', { day:'2-digit', month:'short' }) },
            ]}
            data={rows}
            compact
          />
        </Card>
      </div>
    )
  }

  return (
    <div className="space-y-5 animate-fade-in">
      <h1 className="text-2xl font-bold text-gray-800 dark:text-gray-100">রিপোর্ট</h1>

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-100 dark:bg-slate-800 p-1 rounded-xl overflow-x-auto">
        {REPORT_TABS.map(t => (
          <button key={t.key} onClick={() => { setTab(t.key); setData(null); setSalesPage(1) }}
            className={`px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${tab === t.key ? 'bg-white dark:bg-slate-700 text-primary dark:text-blue-400 shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:text-gray-700'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Filters */}
      <Card title="ফিল্টার">{renderFilters()}</Card>

      {/* Content */}
      {tab === 'return'   && renderReturn()}
      {tab === 'pl'      && renderPL()}
      {tab === 'ledger'  && renderLedger()}
      {tab === 'archive' && renderArchive()}
      {tab === 'top'     && renderTop()}
      {tab === 'promotions' && renderPromotions()}
      {['sales','attendance','commission','credit','expense'].includes(tab) && renderExisting()}
    </div>
  )
}
