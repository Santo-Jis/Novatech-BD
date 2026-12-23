import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { FiPlus, FiRefreshCw, FiArrowDownLeft, FiArrowUpRight, FiList, FiAlertTriangle, FiCheckCircle } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import Input, { Select, Textarea } from '../../components/ui/Input'
import Modal from '../../components/ui/Modal'
import { fmtAmt, apiError, todayBD } from './accountingUtils'

// Accounting Phase 4g — ব্যক্তির কাছ থেকে নেওয়া ধার (আমাদের দেনা): ধার নেওয়া ও ফেরত দেওয়া
const METHOD_OPTIONS = [
  { value: 'cash', label: 'হাতে নগদ' }, { value: 'bkash', label: 'bKash' }, { value: 'nagad', label: 'Nagad' },
  { value: 'rocket', label: 'Rocket' }, { value: 'bank', label: 'ব্যাংক' },
]
const TYPE_LABEL = { opening_due: 'শুরুর দেনা', borrow: 'ধার নিলাম', payback: 'ফেরত দিলাম' }
const LOAN_TYPES = Object.keys(TYPE_LABEL)

const emptyParty = () => ({ name: '', phone: '', note: '', opening_due: '', opening_date: todayBD() })
const emptyEntry = () => ({ amount: '', method: 'cash', entry_date: todayBD(), note: '' })

const Stat = ({ label, value, tone = '' }) => (
  <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 p-4">
    <div className="text-xs text-gray-400">{label}</div>
    <div className={`text-xl font-bold tabular-nums mt-1 ${tone || 'text-gray-800 dark:text-gray-100'}`}>{fmtAmt(value)}</div>
  </div>
)

export default function LoanPayables() {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [partyForm, setPartyForm] = useState(null)
  const [entryFor, setEntryFor] = useState(null)   // { person, type }
  const [entryForm, setEntryForm] = useState(emptyEntry())
  const [detail, setDetail] = useState(null)
  const [voiding, setVoiding] = useState(null)
  const [voidReason, setVoidReason] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try { const { data: r } = await api.get('/accounting/loans'); setData(r.data) }
    catch (e) { toast.error(apiError(e, 'তথ্য আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  const openDetail = async (p) => {
    try { const { data: r } = await api.get(`/accounting/persons/${p.id}`); setDetail({ ...r.data, entries: r.data.entries.filter(e => LOAN_TYPES.includes(e.entry_type)) }) }
    catch (e) { toast.error(apiError(e)) }
  }

  const saveParty = async () => {
    setSaving(true)
    try {
      await api.post('/accounting/loans', { ...partyForm, opening_due: partyForm.opening_due === '' ? 0 : Number(partyForm.opening_due) })
      toast.success('যোগ হয়েছে।'); setPartyForm(null); load()
    } catch (e) { toast.error(apiError(e)) } finally { setSaving(false) }
  }

  const saveEntry = async () => {
    setSaving(true)
    try {
      await api.post(`/accounting/loans/${entryFor.person.id}/entries`, {
        entry_type: entryFor.type, amount: Number(entryForm.amount), method: entryForm.method,
        entry_date: entryForm.entry_date, note: entryForm.note,
      })
      toast.success(entryFor.type === 'borrow' ? 'ধার লেখা হয়েছে।' : 'ফেরত লেখা হয়েছে।')
      setEntryFor(null); setEntryForm(emptyEntry()); load()
      if (detail && detail.id === entryFor.person.id) openDetail(entryFor.person)
    } catch (e) { toast.error(apiError(e)) } finally { setSaving(false) }
  }

  const doVoid = async () => {
    setSaving(true)
    try {
      await api.post(`/accounting/loan-entries/${voiding.id}/void`, { reason: voidReason })
      toast.success('এন্ট্রি বাতিল হয়েছে।'); setVoiding(null); setVoidReason(''); load()
      if (detail) openDetail(detail)
    } catch (e) { toast.error(apiError(e)) } finally { setSaving(false) }
  }

  if (loading && !data) return <div className="py-16 text-center text-gray-400 text-sm">লোড হচ্ছে…</div>
  const s = data?.summary || { total: 0, gl_balance: null, difference: null }
  const rows = data?.lenders || []
  const totalBorrowed = rows.reduce((a, r) => a + r.total_borrowed, 0)
  const totalPaid = rows.reduce((a, r) => a + r.total_paid, 0)

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="grid grid-cols-3 gap-3">
        <Stat label="এখন মোট দেনা" value={s.total} tone="text-rose-600" />
        <Stat label="মোট ধার নেওয়া" value={totalBorrowed} />
        <Stat label="মোট ফেরত দেওয়া" value={totalPaid} tone="text-emerald-600" />
      </div>

      {s.gl_balance !== null && (
        <div className={`text-xs rounded-xl px-3 py-2 flex items-start gap-2 ${s.difference === 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
          {s.difference === 0 ? <FiCheckCircle className="mt-0.5 shrink-0" /> : <FiAlertTriangle className="mt-0.5 shrink-0" />}
          <span>
            {s.difference === 0
              ? `জেনারেল লেজারের 2510 অ্যাকাউন্টের সাথে হুবহু মিলেছে (${fmtAmt(s.gl_balance)})।`
              : `জেনারেল লেজারের 2510 অ্যাকাউন্টে ${fmtAmt(s.gl_balance)}, এই তালিকায় ${fmtAmt(s.total)} — পার্থক্য ${fmtAmt(s.difference)}। "শুরুর দেনা" শুধু এই তালিকায় বসে; লেজারে মেলাতে জার্নাল ভাউচারে Dr 3100 (মূলধন) / Cr 2510 দিন।`}
          </span>
        </div>
      )}

      <section className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 p-4">
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <h2 className="font-semibold text-gray-800 dark:text-gray-100 mr-auto">যাদের কাছে আমরা ঋণী</h2>
          <button onClick={load} className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500" title="রিফ্রেশ"><FiRefreshCw /></button>
          <Button icon={<FiPlus />} onClick={() => setPartyForm(emptyParty())}>নতুন ধারদাতা</Button>
        </div>

        {rows.length === 0 ? (
          <p className="text-sm text-gray-400 py-6 text-center">কেউ নেই। কেউ ব্যবসায় ধার দিলে "নতুন ধারদাতা" চেপে লিখুন।</p>
        ) : (
          <div className="divide-y divide-gray-50 dark:divide-slate-700/50">
            {rows.map(p => (
              <div key={p.id} className="py-3 flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-gray-800 dark:text-gray-100">{p.name}</div>
                  <div className="text-xs text-gray-400">
                    {p.phone || '—'} · নিয়েছি {fmtAmt(p.total_borrowed)} · ফেরত দিয়েছি {fmtAmt(p.total_paid)}
                    {p.last_entry_date ? ` · শেষ লেনদেন ${String(p.last_entry_date).slice(0, 10)}` : ''}
                  </div>
                  <label className="text-xs text-gray-400">ফেরতের তারিখ{' '}
                    <input type="date" defaultValue={p.loan_due_date || ''} className="bg-transparent border rounded px-1"
                      onChange={async e => {
                        try { await api.put(`/accounting/loans/${p.id}/due-date`, { due_date: e.target.value }); toast.success('তারিখ রাখা হয়েছে।') }
                        catch { toast.error('তারিখ সংরক্ষণ করা যায়নি।') }
                      }} />
                  </label>
                </div>
                <div className={`font-bold tabular-nums ${p.balance > 0 ? 'text-rose-600' : 'text-gray-400'}`}>{fmtAmt(p.balance)}</div>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" icon={<FiArrowDownLeft />} onClick={() => { setEntryForm(emptyEntry()); setEntryFor({ person: p, type: 'borrow' }) }}>ধার নিলাম</Button>
                  <Button size="sm" variant="ghost" icon={<FiArrowUpRight />} disabled={p.balance <= 0}
                    onClick={() => { setEntryForm({ ...emptyEntry(), amount: String(p.balance) }); setEntryFor({ person: p, type: 'payback' }) }}>ফেরত দিলাম</Button>
                  <Button size="sm" variant="ghost" icon={<FiList />} onClick={() => openDetail(p)}>হিসাব</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <Modal isOpen={!!partyForm} onClose={() => setPartyForm(null)} title="নতুন ধারদাতা" size="lg"
        footer={<>
          <Button variant="ghost" onClick={() => setPartyForm(null)}>বাতিল</Button>
          <Button loading={saving} disabled={!partyForm?.name?.trim()} onClick={saveParty}>সংরক্ষণ</Button>
        </>}>
        {partyForm && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label="নাম" required value={partyForm.name} onChange={e => setPartyForm(f => ({ ...f, name: e.target.value }))} />
            <Input label="মোবাইল" value={partyForm.phone} onChange={e => setPartyForm(f => ({ ...f, phone: e.target.value }))} />
            <Input type="number" min="0" label="আগে থেকে যা দেনা (থাকলে)" value={partyForm.opening_due}
              onChange={e => setPartyForm(f => ({ ...f, opening_due: e.target.value }))}
              hint="অ্যাপ চালুর আগে নেওয়া ধার। শুধু এই তালিকায় বসে — ক্যাশ বুকে নয়" />
            {Number(partyForm.opening_due) > 0 && (
              <Input type="date" label="তারিখ" value={partyForm.opening_date} onChange={e => setPartyForm(f => ({ ...f, opening_date: e.target.value }))} />
            )}
            <Textarea className="sm:col-span-2" label="নোট" value={partyForm.note} onChange={e => setPartyForm(f => ({ ...f, note: e.target.value }))} />
          </div>
        )}
      </Modal>

      <Modal isOpen={!!entryFor} onClose={() => setEntryFor(null)} size="md"
        title={entryFor ? `${entryFor.person.name} — ${entryFor.type === 'borrow' ? 'ধার নিলাম' : 'ফেরত দিলাম'}` : ''}
        footer={<>
          <Button variant="ghost" onClick={() => setEntryFor(null)}>বাতিল</Button>
          <Button loading={saving} disabled={!(Number(entryForm.amount) > 0)} onClick={saveEntry}>নিশ্চিত করুন</Button>
        </>}>
        {entryFor && (
          <div className="space-y-4">
            <p className="text-xs text-gray-400">
              বর্তমান দেনা: <b>{fmtAmt(entryFor.person.balance)}</b>। এটি ক্যাশ বুকে {entryFor.type === 'borrow' ? 'ঢোকা' : 'বেরোনো'} টাকা হিসেবে লেখা হবে;
              অটো-পোস্টিং চালু থাকলে জেনারেল লেজারেও যাবে।
            </p>
            <Input type="number" min="0" label="অঙ্ক (টাকা)" required value={entryForm.amount} onChange={e => setEntryForm(f => ({ ...f, amount: e.target.value }))} />
            <Select label={entryFor.type === 'borrow' ? 'কোথায় পেলেন' : 'কোথা থেকে দিলেন'} value={entryForm.method} options={METHOD_OPTIONS} placeholder="বেছে নিন"
              onChange={e => setEntryForm(f => ({ ...f, method: e.target.value }))} />
            <Input type="date" label="তারিখ" value={entryForm.entry_date} max={todayBD()} onChange={e => setEntryForm(f => ({ ...f, entry_date: e.target.value }))} />
            <Textarea label="নোট (ঐচ্ছিক)" value={entryForm.note} onChange={e => setEntryForm(f => ({ ...f, note: e.target.value }))} />
          </div>
        )}
      </Modal>

      <Modal isOpen={!!detail} onClose={() => setDetail(null)} size="lg" title={detail ? `${detail.name} — ধারের হিসাব` : ''}>
        {detail && (
          <div>
            <div className="text-sm mb-3">বর্তমান দেনা: <b className="text-rose-600 tabular-nums">{fmtAmt(detail.loan_balance)}</b></div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-400 border-b border-gray-100 dark:border-slate-700">
                  <th className="py-2">তারিখ</th><th>ধরন</th><th className="text-right">অঙ্ক</th><th className="text-right">দেনা</th><th></th>
                </tr></thead>
                <tbody>
                  {detail.entries.map(e => (
                    <tr key={e.id} className={`border-b border-gray-50 dark:border-slate-700/50 ${e.voided_at ? 'opacity-50 line-through' : ''}`}>
                      <td className="py-2 whitespace-nowrap">{String(e.entry_date).slice(0, 10)}</td>
                      <td>{TYPE_LABEL[e.entry_type]}{e.note ? <span className="text-xs text-gray-400"> · {e.note}</span> : null}</td>
                      <td className={`text-right tabular-nums ${e.entry_type === 'payback' ? 'text-emerald-600' : ''}`}>{e.entry_type === 'payback' ? '−' : '+'}{fmtAmt(e.amount)}</td>
                      <td className="text-right tabular-nums">{e.voided_at ? '' : fmtAmt(e.running_balance)}</td>
                      <td className="text-right">
                        {!e.voided_at && <button className="text-xs text-red-500 hover:underline" onClick={() => { setVoidReason(''); setVoiding(e) }}>বাতিল</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>

      <Modal isOpen={!!voiding} onClose={() => setVoiding(null)} size="sm" title="এন্ট্রি বাতিল"
        footer={<>
          <Button variant="ghost" onClick={() => setVoiding(null)}>থাক</Button>
          <Button loading={saving} disabled={!voidReason.trim()} onClick={doVoid}>বাতিল করুন</Button>
        </>}>
        <p className="text-xs text-gray-400 mb-3">ক্যাশ বুকে উল্টো এন্ট্রি যাবে (মুছবে না)। ভুলে লেখা হলে বাতিল করে সঠিকটা আবার লিখুন।</p>
        <Textarea label="বাতিলের কারণ" required value={voidReason} onChange={e => setVoidReason(e.target.value)} />
      </Modal>
    </div>
  )
}
