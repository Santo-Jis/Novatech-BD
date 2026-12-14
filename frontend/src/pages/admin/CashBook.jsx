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
  { value: 'sr_holding', label: 'SR-এর হাতে' },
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
  { value: 'sr_settlement', label: 'SR সেটেলমেন্ট' },
  { value: 'person_lend', label: 'ব্যক্তিকে ধার' },
  { value: 'person_repay', label: 'ব্যক্তির ফেরত' },
  { value: 'sales_refund', label: 'বিক্রয় ফেরত (নগদ)' },
  { value: 'person_borrow', label: 'ব্যক্তির কাছ থেকে ধার' },
  { value: 'person_payback', label: 'ধার ফেরত দেওয়া' },
]

const monthStart = () => todayBD().slice(0, 8) + '01'
const newKey = () => (window.crypto?.randomUUID ? window.crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)
const emptyAdj = () => ({ account: 'cash', direction: 'in', amount: '', date: todayBD(), note: '' })

export default function CashBook({ canAdjust = true }) {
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

  // দিন বন্ধ
  const [closeStatus, setCloseStatus] = useState(null)
  const [closeOpen, setCloseOpen] = useState(false)
  const [closeDate, setCloseDate] = useState('')
  const [closeBal, setCloseBal] = useState(null)
  const [counts, setCounts] = useState({})
  const [closeNote, setCloseNote] = useState('')
  const [recon, setRecon] = useState(null)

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

  const fetchStatus = useCallback(async () => {
    try {
      const r = await api.get('/admin/cash-book/closes')
      setCloseStatus(r.data.data)
    } catch { /* স্ট্যাটাস না এলেও খাতা দেখা চলবে */ }
  }, [])
  useEffect(() => { fetchStatus() }, [fetchStatus])

  const loadPreview = async (d) => {
    setCloseBal(null)
    try {
      const r = await api.get('/admin/cash-book/closes/preview', { params: { date: d } })
      setCloseBal(r.data.data.balances)
    } catch (e) { toast.error(e.response?.data?.message || 'ব্যালেন্স আনা যায়নি।') }
  }
  const openClose = () => {
    const d = closeStatus?.next_closable
    if (!d) return
    setCloseDate(d); setCounts({}); setCloseNote(''); setCloseOpen(true); loadPreview(d)
  }
  const pickCloseDate = (d) => { setCloseDate(d); loadPreview(d) }

  const diffOf = (acc) => {
    const v = counts[acc]
    if (v === '' || v === undefined || closeBal == null) return null
    return Math.round((parseFloat(v) - closeBal[acc]) * 100) / 100
  }
  const anyDiff = ACCOUNTS.some(a => { const d = diffOf(a.value); return d !== null && !Number.isNaN(d) && d !== 0 })

  const submitClose = async () => {
    if (anyDiff && closeNote.trim().length < 5) return toast.error('ফারাক আছে — কারণ লিখুন (কমপক্ষে ৫ অক্ষর)।')
    setSaving(true)
    try {
      const r = await api.post('/admin/cash-book/closes', { date: closeDate, counts, note: closeNote })
      toast.success(r.data.message || 'দিন বন্ধ হয়েছে।')
      setCloseOpen(false)
      fetchStatus(); fetchData(1)
    } catch (e) {
      toast.error(e.response?.data?.message || 'বন্ধ করা যায়নি।')
      fetchStatus()
    } finally { setSaving(false) }
  }

  // মিলানো: পুরনো হিসাব-পদ্ধতি বনাম লেজার (শুধু admin; /admin/cash-balance admin-only)
  const reconcile = async () => {
    try {
      const r = await api.get('/admin/cash-balance')
      setRecon(r.data.data?.compare || r.data.compare || r.data.data || null)
      if (!(r.data.data?.compare || r.data.compare)) toast('তুলনার তথ্য পাওয়া যায়নি।', { icon: 'ℹ️' })
    } catch (e) { toast.error(e.response?.data?.message || 'মিলানো যায়নি।') }
  }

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
      <div className="max-w-xs text-xs text-gray-500">{r.worker_name ? <span className="font-medium text-gray-600">SR: {r.worker_name} · </span> : null}{v || '—'}{r.created_by_name ? <div className="text-gray-400">{r.created_by_name}</div> : null}</div>
    ) },
    { title: 'ঢোকা', dataIndex: 'amount', render: (v, r) => r.direction === 'in' ? <span className="font-semibold text-green-600">{fmtMoney(v)}</span> : '' },
    { title: 'বেরোনো', dataIndex: 'amount', render: (v, r) => r.direction === 'out' ? <span className="font-semibold text-red-600">{fmtMoney(v)}</span> : '' },
    { title: 'ব্যালেন্স', dataIndex: 'balance_after', render: (v) => <span className={`font-semibold ${v < 0 ? 'text-red-600' : ''}`}>{fmtMoney(v)}</span> },
    { title: '', dataIndex: 'id', render: (_, r) => (canAdjust && r.can_reverse) ? (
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
          {canAdjust && <Button variant="outline" onClick={reconcile}>মিলান</Button>}
          {canAdjust && <Button onClick={openAdj}><FiPlus className="mr-1" /> অ্যাডজাস্টমেন্ট</Button>}
        </div>
      </div>

      {closeStatus && (
        <div className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm ${closeStatus.pending_dates.length ? 'border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-900/20' : 'border-green-300 bg-green-50 text-green-700 dark:bg-green-900/20'}`}>
          <span>
            {closeStatus.pending_dates.length
              ? `🔓 ${closeStatus.pending_dates.length} দিনের হিসাব বন্ধ হয়নি (${fmtDate(closeStatus.pending_dates[0])} থেকে)।`
              : `🔒 গতকাল পর্যন্ত সব বন্ধ${closeStatus.last_closed ? ` (শেষ: ${fmtDate(closeStatus.last_closed)})` : ''}।`}
          </span>
          {closeStatus.pending_dates.length > 0 && <Button onClick={openClose}>দিন বন্ধ করুন</Button>}
        </div>
      )}

      {recon && (
        <div className={`rounded-xl border p-3 text-sm ${Math.abs(recon.diff || 0) < 0.01 ? 'border-green-300 bg-green-50 text-green-700' : 'border-red-300 bg-red-50 text-red-700'}`}>
          পুরনো পদ্ধতি {fmtMoney(recon.legacy_balance)} · লেজার {fmtMoney(recon.ledger_balance)} · ফারাক {fmtMoney(recon.diff)}
          {Math.abs(recon.diff || 0) < 0.01 ? ' ✓ মিলেছে' : ' — মেলেনি (ব্যাচ রাইট-অফ/কিস্তি ইত্যাদির কারণেও পুরনো পদ্ধতি আলাদা হতে পারে)'}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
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
      {summary && (summary.transfer_in > 0 || summary.transfer_out > 0) && (
        <p className="text-xs text-gray-500">
          SR সেটেলমেন্ট স্থানান্তর (আসল আয়-ব্যয় নয়, নগদ ↔ SR-এর হাতে): ঢুকেছে {fmtMoney(summary.transfer_in)} · বেরিয়েছে {fmtMoney(summary.transfer_out)}।
          শেষ ব্যালেন্স = শুরু + ঢোকা − বেরোনো + স্থানান্তর ঢোকা − স্থানান্তর বেরোনো।
        </p>
      )}
      {category && <p className="text-xs text-amber-600">ধরন ফিল্টার চালু — ব্যালেন্স কলাম পুরো অ্যাকাউন্টের, শুধু এই ধরনের নয়।</p>}

      <Table columns={columns} data={rows} loading={loading} emptyText="এই সময়ে কোনো এন্ট্রি নেই।" compact />
      <Pagination page={pagination.page} totalPages={pagination.totalPages} onChange={(p) => fetchData(p)} />

      {closeStatus?.recent?.length > 0 && (
        <details className="rounded-xl border border-gray-200 p-3 text-sm dark:border-slate-700">
          <summary className="cursor-pointer font-medium">সাম্প্রতিক দিন বন্ধ</summary>
          <div className="mt-2 space-y-2">
            {closeStatus.recent.map(c => (
              <div key={c.date} className="rounded-lg bg-gray-50 p-2 text-xs dark:bg-slate-800">
                <div className="font-semibold">{fmtDate(c.date)} <span className="font-normal text-gray-500">— {c.closed_by_name || '—'} ({c.closed_by_role || '—'})</span></div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                  {ACCOUNTS.map(a => c.accounts[a.value] && (
                    <span key={a.value}>{a.label}: {fmtMoney(c.accounts[a.value].expected)}
                      {c.accounts[a.value].difference ? <span className="text-red-600"> (ফারাক {fmtMoney(c.accounts[a.value].difference)})</span> : null}
                    </span>
                  ))}
                </div>
                {Object.values(c.accounts).find(x => x.note)?.note && <div className="mt-1 text-gray-500">{Object.values(c.accounts).find(x => x.note).note}</div>}
              </div>
            ))}
          </div>
        </details>
      )}

      <Modal isOpen={closeOpen} onClose={() => setCloseOpen(false)} title="🔒 দিন বন্ধ" size="lg"
        footer={<>
          <Button variant="outline" onClick={() => setCloseOpen(false)}>থাক</Button>
          <Button loading={saving} onClick={submitClose} disabled={!closeBal}>বন্ধ করুন</Button>
        </>}>
        <div className="space-y-4">
          <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-700 dark:bg-amber-900/20">
            বন্ধ করলে এই তারিখ পর্যন্ত সব হিসাব জমাট হয়ে যায়, ফেরানো যায় না। পরে এই দিনের কোনো এন্ট্রি এলে সেটা আজকের তারিখে বসবে।
          </p>
          <Select label="কোন তারিখ পর্যন্ত বন্ধ করবেন" value={closeDate} onChange={e => pickCloseDate(e.target.value)}
            options={(closeStatus?.pending_dates || []).map(d => ({ value: d, label: fmtDate(d) }))} />
          <div className="space-y-2">
            {ACCOUNTS.map(a => {
              const d = diffOf(a.value)
              return (
                <div key={a.value} className="grid grid-cols-3 items-end gap-2">
                  <div>
                    <div className="text-xs text-gray-500">{a.label} — খাতায়</div>
                    <div className="font-semibold">{closeBal ? fmtMoney(closeBal[a.value]) : '…'}</div>
                  </div>
                  <Input label="হাতে/অ্যাপে গুনে পাওয়া" type="number" step="0.01" value={counts[a.value] ?? ''}
                    onChange={e => setCounts(c => ({ ...c, [a.value]: e.target.value }))} placeholder="ঐচ্ছিক" />
                  <div className={`pb-2 text-sm font-semibold ${d ? 'text-red-600' : 'text-green-600'}`}>
                    {d === null || Number.isNaN(d) ? '' : d === 0 ? '✓ মিলেছে' : `ফারাক ${fmtMoney(d)}`}
                  </div>
                </div>
              )
            })}
          </div>
          <Textarea label={anyDiff ? 'ফারাকের কারণ *' : 'নোট (ঐচ্ছিক)'} rows={2} value={closeNote} maxLength={500} onChange={e => setCloseNote(e.target.value)} />
          {anyDiff && <p className="text-xs text-gray-500">ফারাক নিজে থেকে ঠিক হয় না। চাইলে বন্ধের পর অ্যাডজাস্টমেন্ট (আজকের তারিখে) দিয়ে সংশোধন করুন।</p>}
        </div>
      </Modal>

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
