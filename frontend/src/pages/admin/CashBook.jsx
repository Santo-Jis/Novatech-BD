import { useState, useEffect, useCallback } from 'react'
import api from '../../api/axios'
import Table, { Pagination } from '../../components/ui/Table'
import Button from '../../components/ui/Button'
import Input, { Select, Textarea } from '../../components/ui/Input'
import Modal from '../../components/ui/Modal'
import Badge from '../../components/ui/Badge'
import toast from 'react-hot-toast'
import { FiPlus, FiDownload, FiRotateCcw } from 'react-icons/fi'
import { fmtMoney, fmtDate, todayBD } from '../../components/expenses/expenseConstants'

const ACCOUNTS = [
  { value: 'cash', label: 'নগদ' },
  { value: 'bkash', label: 'bKash' },
  { value: 'nagad', label: 'Nagad' },
  { value: 'rocket', label: 'Rocket' },
  { value: 'bank', label: 'ব্যাংক' },
]
const CATEGORIES = [
  { value: 'cash_sale', label: 'নগদ বিক্রি' },
  { value: 'collection', label: 'বাকি আদায় (SR)' },
  { value: 'credit_payment', label: 'বাকি পরিশোধ' },
  { value: 'shortage_payment', label: 'SR ঘাটতি পরিশোধ' },
  { value: 'expense', label: 'খরচ' },
  { value: 'supplier_payment', label: 'সাপ্লায়ার পেমেন্ট' },
  { value: 'salary', label: 'বেতন' },
  { value: 'salary_advance', label: 'অগ্রিম বেতন' },
  { value: 'opening', label: 'শুরুর ব্যালেন্স' },
  { value: 'adjustment', label: 'ম্যানুয়াল অ্যাডজাস্টমেন্ট' },
]

const monthStart = () => todayBD().slice(0, 8) + '01'
const newKey = () => (window.crypto?.randomUUID ? window.crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)
const emptyAdj = () => ({ account: 'cash', direction: 'in', amount: '', date: todayBD(), note: '' })

export default function CashBook() {
  const [account, setAccount] = useState('cash')
  const [from, setFrom] = useState(monthStart())
  const [to, setTo] = useState(todayBD())
  const [category, setCategory] = useState('')
  const [rows, setRows] = useState([])
  const [summary, setSummary] = useState(null)
  const [balances, setBalances] = useState({})
  const [ledgerStart, setLedgerStart] = useState('')
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1 })
  const [loading, setLoading] = useState(true)

  const [adjOpen, setAdjOpen] = useState(false)
  const [adj, setAdj] = useState(emptyAdj())
  const [adjKey, setAdjKey] = useState(newKey())
  const [saving, setSaving] = useState(false)
  const [reversing, setReversing] = useState(null)
  const [reason, setReason] = useState('')

  const params = useCallback((page) => {
    const p = { account, from, to }
    if (category) p.category = category
    if (page) p.page = page
    return p
  }, [account, from, to, category])

  const fetchData = useCallback(async (page = 1) => {
    if (from > to) { toast.error('শুরুর তারিখ শেষের তারিখের পরে হতে পারে না।'); return }
    setLoading(true)
    try {
      const r = await api.get('/admin/cash-book', { params: params(page) })
      setRows(r.data.data || [])
      setSummary(r.data.summary)
      setBalances(r.data.accounts || {})
      setLedgerStart(r.data.ledger_start || '')
      setPagination(r.data.pagination || { page: 1, totalPages: 1 })
    } catch (e) {
      toast.error(e.response?.data?.message || 'ক্যাশ-বুক লোড করা যায়নি।')
    } finally {
      setLoading(false)
    }
  }, [params, from, to])

  useEffect(() => { fetchData(1) }, [fetchData])

  const download = async () => {
    try {
      const r = await api.get('/admin/cash-book/export', { params: params(), responseType: 'blob' })
      const url = URL.createObjectURL(r.data)
      const a = document.createElement('a')
      a.href = url
      a.download = `cash-book-${account}-${from}_${to}.csv`
      document.body.appendChild(a); a.click(); a.remove()
      URL.revokeObjectURL(url)
      if (r.headers?.['x-truncated']) toast('অনেক এন্ট্রি — প্রথম ২০,০০০টি নামানো হয়েছে। সময়কাল ছোট করুন।', { icon: '⚠️' })
    } catch (e) {
      toast.error('CSV নামানো যায়নি।')
    }
  }

  const openAdj = () => { setAdj({ ...emptyAdj(), account }); setAdjKey(newKey()); setAdjOpen(true) }

  const saveAdj = async () => {
    const amount = parseFloat(adj.amount)
    if (!(amount > 0)) return toast.error('সঠিক পরিমাণ দিন।')
    if (adj.note.trim().length < 5) return toast.error('কারণ লিখুন (কমপক্ষে ৫ অক্ষর)।')
    setSaving(true)
    try {
      // একই key দিয়ে আবার চাপলেও দুইবার জমা হয় না
      const r = await api.post('/admin/cash-book/adjustments', { ...adj, amount, idempotency_key: adjKey })
      toast.success(r.data.message || 'জমা হয়েছে।')
      setAdjOpen(false)
      fetchData(1)
    } catch (e) {
      toast.error(e.response?.data?.message || 'জমা হয়নি।')
    } finally {
      setSaving(false)
    }
  }

  const doReverse = async () => {
    if (reason.trim().length < 5) return toast.error('কারণ লিখুন (কমপক্ষে ৫ অক্ষর)।')
    setSaving(true)
    try {
      const r = await api.post(`/admin/cash-book/adjustments/${reversing.id}/reverse`, { reason })
      toast.success(r.data.message || 'বাতিল হয়েছে।')
      setReversing(null); setReason('')
      fetchData(pagination.page)
    } catch (e) {
      toast.error(e.response?.data?.message || 'বাতিল হয়নি।')
    } finally {
      setSaving(false)
    }
  }

  const columns = [
    { title: 'তারিখ', dataIndex: 'entry_date', render: (v) => fmtDate(v) },
    { title: 'ধরন', dataIndex: 'category_label', render: (v, r) => (
      <div className="flex flex-wrap items-center gap-1">
        <span>{v}</span>
        {r.is_reversal && <Badge variant="warning">উল্টো এন্ট্রি</Badge>}
      </div>
    ) },
    { title: 'বিবরণ', dataIndex: 'note', render: (v, r) => (
      <div className="max-w-xs text-xs text-gray-500">{v || '—'}{r.created_by_name ? <div className="text-gray-400">{r.created_by_name}</div> : null}</div>
    ) },
    { title: 'ঢোকা', dataIndex: 'amount', render: (v, r) => r.direction === 'in' ? <span className="font-semibold text-green-600">{fmtMoney(v)}</span> : '' },
    { title: 'বেরোনো', dataIndex: 'amount', render: (v, r) => r.direction === 'out' ? <span className="font-semibold text-red-600">{fmtMoney(v)}</span> : '' },
    { title: 'ব্যালেন্স', dataIndex: 'balance_after', render: (v) => <span className={`font-semibold ${v < 0 ? 'text-red-600' : ''}`}>{fmtMoney(v)}</span> },
    { title: '', dataIndex: 'id', render: (_, r) => r.can_reverse ? (
      <button type="button" onClick={() => { setReversing(r); setReason('') }} className="flex items-center gap-1 text-xs text-red-500 hover:underline">
        <FiRotateCcw /> বাতিল
      </button>
    ) : null },
  ]

  const card = (label, value, tone = '') => (
    <div className="rounded-xl border border-gray-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-800">
      <div className="text-xs text-gray-500">{label}</div>
      <div className={`mt-1 text-lg font-bold ${tone}`}>{fmtMoney(value)}</div>
    </div>
  )

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-800 dark:text-gray-100">📒 ক্যাশ-বুক</h1>
          <p className="text-xs text-gray-500">প্রতিটি টাকার আসা-যাওয়ার অপরিবর্তনীয় খাতা{ledgerStart ? ` (হিসাব শুরু: ${fmtDate(ledgerStart)})` : ''}।</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={download}><FiDownload className="mr-1" /> CSV</Button>
          <Button onClick={openAdj}><FiPlus className="mr-1" /> অ্যাডজাস্টমেন্ট</Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {ACCOUNTS.map(a => (
          <button key={a.value} type="button" onClick={() => setAccount(a.value)}
            className={`rounded-xl border p-3 text-left transition ${account === a.value ? 'border-primary bg-primary/5' : 'border-gray-200 bg-white dark:border-slate-700 dark:bg-slate-800'}`}>
            <div className="text-xs text-gray-500">{a.label}</div>
            <div className={`mt-1 font-bold ${(balances[a.value] || 0) < 0 ? 'text-red-600' : ''}`}>{fmtMoney(balances[a.value])}</div>
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Input label="থেকে" type="date" max={to} value={from} onChange={e => setFrom(e.target.value)} />
        <Input label="পর্যন্ত" type="date" max={todayBD()} value={to} onChange={e => setTo(e.target.value)} />
        <div className="col-span-2">
          <Select label="ধরন" value={category} onChange={e => setCategory(e.target.value)} options={CATEGORIES} placeholder="সব ধরন" />
        </div>
      </div>

      {summary && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {card('শুরুর ব্যালেন্স', summary.opening)}
          {card('মোট ঢোকা', summary.total_in, 'text-green-600')}
          {card('মোট বেরোনো', summary.total_out, 'text-red-600')}
          {card('শেষ ব্যালেন্স', summary.closing, summary.closing < 0 ? 'text-red-600' : '')}
        </div>
      )}
      {category && <p className="text-xs text-amber-600">ধরন ফিল্টার চালু — ব্যালেন্স কলাম পুরো অ্যাকাউন্টের, শুধু এই ধরনের নয়।</p>}

      <Table columns={columns} data={rows} loading={loading} emptyText="এই সময়ে কোনো এন্ট্রি নেই।" compact />
      <Pagination page={pagination.page} totalPages={pagination.totalPages} onChange={(p) => fetchData(p)} />

      <Modal isOpen={adjOpen} onClose={() => setAdjOpen(false)} title="➕ ম্যানুয়াল অ্যাডজাস্টমেন্ট"
        footer={<>
          <Button variant="outline" onClick={() => setAdjOpen(false)}>বাতিল</Button>
          <Button loading={saving} onClick={saveAdj}>জমা দিন</Button>
        </>}>
        <div className="space-y-4">
          <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-700 dark:bg-amber-900/20">
            এন্ট্রি মোছা বা বদলানো যায় না। ভুল হলে উল্টো এন্ট্রি দিয়ে বাতিল করতে হয়। কারণ বাধ্যতামূলক।
          </p>
          <div className="grid grid-cols-2 gap-3">
            <Select label="অ্যাকাউন্ট *" value={adj.account} onChange={e => setAdj(a => ({ ...a, account: e.target.value }))} options={ACCOUNTS} />
            <Select label="দিক *" value={adj.direction} onChange={e => setAdj(a => ({ ...a, direction: e.target.value }))}
              options={[{ value: 'in', label: 'ঢুকেছে (+)' }, { value: 'out', label: 'বেরিয়েছে (−)' }]} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="পরিমাণ (৳) *" type="number" min="0" step="0.01" value={adj.amount} onChange={e => setAdj(a => ({ ...a, amount: e.target.value }))} />
            <Input label="তারিখ *" type="date" min={ledgerStart || undefined} max={todayBD()} value={adj.date} onChange={e => setAdj(a => ({ ...a, date: e.target.value }))} />
          </div>
          <Textarea label="কারণ *" rows={3} value={adj.note} maxLength={500} onChange={e => setAdj(a => ({ ...a, note: e.target.value }))} placeholder="যেমন: ১ ডিসেম্বরের শুরুর নগদ — ক্যাশবাক্সে গোনা" />
        </div>
      </Modal>

      <Modal isOpen={!!reversing} onClose={() => setReversing(null)} title="অ্যাডজাস্টমেন্ট বাতিল"
        footer={<>
          <Button variant="outline" onClick={() => setReversing(null)}>থাক</Button>
          <Button variant="danger" loading={saving} onClick={doReverse}>উল্টো এন্ট্রি দিন</Button>
        </>}>
        {reversing && (
          <div className="space-y-3">
            <p className="text-sm">{fmtDate(reversing.entry_date)} — {reversing.direction === 'in' ? '+' : '−'}{fmtMoney(reversing.amount)}। আজকের তারিখে উল্টো এন্ট্রি লেখা হবে।</p>
            <Textarea label="কারণ *" rows={3} value={reason} onChange={e => setReason(e.target.value)} />
          </div>
        )}
      </Modal>
    </div>
  )
}
