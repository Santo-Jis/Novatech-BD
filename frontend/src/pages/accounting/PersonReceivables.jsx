import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { FiPlus, FiRefreshCw, FiArrowUpRight, FiArrowDownLeft, FiList, FiAlertTriangle, FiCheckCircle } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import Input, { Select, Textarea } from '../../components/ui/Input'
import Modal from '../../components/ui/Modal'
import { fmtAmt, apiError, todayBD } from './accountingUtils'

// Accounting Phase 3 — ব্যক্তির পাওনা: ব্যক্তি / SR / Ex-SR-কে ধার দেওয়া ও ফেরত নেওয়া
const KIND_LABEL = { person: 'ব্যক্তি', sr: 'SR', ex_sr: 'Ex SR' }
const KIND_OPTIONS = Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }))
const METHOD_OPTIONS = [
  { value: 'cash', label: 'হাতে নগদ' }, { value: 'bkash', label: 'bKash' }, { value: 'nagad', label: 'Nagad' },
  { value: 'rocket', label: 'Rocket' }, { value: 'bank', label: 'ব্যাংক' },
]
const TYPE_LABEL = { opening: 'শুরুর বাকি', lend: 'ধার দেওয়া', repay: 'ফেরত পাওয়া' }

const emptyPerson = () => ({ name: '', kind: 'person', phone: '', note: '', opening_balance: '', opening_date: todayBD() })
const emptyEntry = () => ({ old: false, amount: '', method: 'cash', entry_date: todayBD(), note: '' })

const Stat = ({ label, value, tone = '' }) => (
  <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 p-4">
    <div className="text-xs text-gray-400">{label}</div>
    <div className={`text-xl font-bold tabular-nums mt-1 ${tone || 'text-gray-800 dark:text-gray-100'}`}>{fmtAmt(value)}</div>
  </div>
)

export default function PersonReceivables() {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [kind, setKind] = useState('')
  const [personForm, setPersonForm] = useState(null)       // null | {…}
  const [entryFor, setEntryFor] = useState(null)           // { person, type }
  const [entryForm, setEntryForm] = useState(emptyEntry())
  const [detail, setDetail] = useState(null)               // person detail with entries
  const [voiding, setVoiding] = useState(null)             // entry
  const [voidReason, setVoidReason] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try { const { data: r } = await api.get('/accounting/persons'); setData(r.data) }
    catch (e) { toast.error(apiError(e, 'তথ্য আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  const openDetail = async (p) => {
    try { const { data: r } = await api.get(`/accounting/persons/${p.id}`); setDetail(r.data) }
    catch (e) { toast.error(apiError(e)) }
  }

  const savePerson = async () => {
    setSaving(true)
    try {
      await api.post('/accounting/persons', {
        ...personForm, opening_balance: personForm.opening_balance === '' ? 0 : Number(personForm.opening_balance),
      })
      toast.success('যোগ হয়েছে।'); setPersonForm(null); load()
    } catch (e) { toast.error(apiError(e)) } finally { setSaving(false) }
  }

  const saveEntry = async () => {
    setSaving(true)
    try {
      await api.post(`/accounting/persons/${entryFor.person.id}/entries`, {
        entry_type: entryFor.type === 'lend' && entryForm.old ? 'opening' : entryFor.type, amount: Number(entryForm.amount), method: entryForm.method,
        entry_date: entryForm.entry_date, note: entryForm.note,
      })
      toast.success(entryFor.type === 'lend' ? 'ধার লেখা হয়েছে।' : 'ফেরত লেখা হয়েছে।')
      setEntryFor(null); setEntryForm(emptyEntry()); load()
      if (detail && detail.id === entryFor.person.id) openDetail(entryFor.person)
    } catch (e) { toast.error(apiError(e)) } finally { setSaving(false) }
  }

  const doVoid = async () => {
    setSaving(true)
    try {
      await api.post(`/accounting/person-entries/${voiding.id}/void`, { reason: voidReason })
      toast.success('এন্ট্রি বাতিল হয়েছে।'); setVoiding(null); setVoidReason(''); load()
      if (detail) openDetail(detail)
    } catch (e) { toast.error(apiError(e)) } finally { setSaving(false) }
  }

  if (loading && !data) return <div className="py-16 text-center text-gray-400 text-sm">লোড হচ্ছে…</div>
  const s = data?.summary || { total: 0, by_kind: {}, gl_balance: null, difference: null }
  const rows = (data?.persons || []).filter(p => !kind || p.kind === kind)

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="মোট পাওনা" value={s.total} tone="text-amber-600" />
        <Stat label="ব্যক্তি" value={s.by_kind.person} />
        <Stat label="SR" value={s.by_kind.sr} />
        <Stat label="Ex SR" value={s.by_kind.ex_sr} />
      </div>

      {s.gl_balance !== null && (
        <div className={`text-xs rounded-xl px-3 py-2 flex items-start gap-2 ${s.difference === 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
          {s.difference === 0 ? <FiCheckCircle className="mt-0.5 shrink-0" /> : <FiAlertTriangle className="mt-0.5 shrink-0" />}
          <span>
            {s.difference === 0
              ? `জেনারেল লেজারের 1440 অ্যাকাউন্টের সাথে হুবহু মিলেছে (${fmtAmt(s.gl_balance)})।`
              : `জেনারেল লেজারের 1440 অ্যাকাউন্টে ${fmtAmt(s.gl_balance)}, এই তালিকায় ${fmtAmt(s.total)} — পার্থক্য ${fmtAmt(s.difference)}। ওপেনিং ব্যালেন্স ভাউচার পোস্ট হয়নি বা অটো-পোস্টিং বন্ধ থাকাকালীন এন্ট্রি হলে এমন হয়; ভাউচার/সমন্বয় দিয়ে মেলান।`}
          </span>
        </div>
      )}

      <section className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 p-4">
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <h2 className="font-semibold text-gray-800 dark:text-gray-100 mr-auto">ব্যক্তির পাওনা</h2>
          <div className="w-36"><Select value={kind} onChange={e => setKind(e.target.value)} options={KIND_OPTIONS} placeholder="সব ধরন" /></div>
          <button onClick={load} className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500" title="রিফ্রেশ"><FiRefreshCw /></button>
          <Button icon={<FiPlus />} onClick={() => setPersonForm(emptyPerson())}>নতুন ব্যক্তি</Button>
        </div>

        {rows.length === 0 ? (
          <p className="text-sm text-gray-400 py-6 text-center">কেউ নেই। "নতুন ব্যক্তি" চেপে শুরু করুন।</p>
        ) : (
          <div className="divide-y divide-gray-50 dark:divide-slate-700/50">
            {rows.map(p => (
              <div key={p.id} className="py-3 flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-gray-800 dark:text-gray-100">{p.name}
                    <span className="ml-2 text-[11px] px-2 py-0.5 rounded-full bg-gray-100 dark:bg-slate-700 text-gray-500">{KIND_LABEL[p.kind]}</span>
                  </div>
                  <div className="text-xs text-gray-400">{p.phone || '—'}{p.last_entry_date ? ` · শেষ লেনদেন ${String(p.last_entry_date).slice(0, 10)}` : ''}</div>
                </div>
                <div className={`font-bold tabular-nums ${p.balance > 0 ? 'text-amber-600' : 'text-gray-400'}`}>{fmtAmt(p.balance)}</div>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" icon={<FiArrowUpRight />} onClick={() => { setEntryForm(emptyEntry()); setEntryFor({ person: p, type: 'lend' }) }}>ধার দিলাম</Button>
                  <Button size="sm" variant="ghost" icon={<FiArrowDownLeft />} disabled={p.balance <= 0}
                    onClick={() => { setEntryForm({ ...emptyEntry(), amount: String(p.balance) }); setEntryFor({ person: p, type: 'repay' }) }}>ফেরত পেলাম</Button>
                  <Button size="sm" variant="ghost" icon={<FiList />} onClick={() => openDetail(p)}>হিসাব</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* নতুন ব্যক্তি */}
      <Modal isOpen={!!personForm} onClose={() => setPersonForm(null)} title="নতুন ব্যক্তি" size="lg"
        footer={<>
          <Button variant="ghost" onClick={() => setPersonForm(null)}>বাতিল</Button>
          <Button loading={saving} disabled={!personForm?.name?.trim()} onClick={savePerson}>সংরক্ষণ</Button>
        </>}>
        {personForm && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input label="নাম" required value={personForm.name} onChange={e => setPersonForm(f => ({ ...f, name: e.target.value }))} />
            <Select label="ধরন" value={personForm.kind} options={KIND_OPTIONS} placeholder="ধরন" onChange={e => setPersonForm(f => ({ ...f, kind: e.target.value }))} />
            <Input label="মোবাইল" value={personForm.phone} onChange={e => setPersonForm(f => ({ ...f, phone: e.target.value }))} />
            <Input type="number" min="0" label="শুরুর বাকি (থাকলে)" value={personForm.opening_balance}
              onChange={e => setPersonForm(f => ({ ...f, opening_balance: e.target.value }))}
              hint="আগে থেকে যা পাওনা। শুধু এই তালিকায় বসে — ক্যাশ বুকে নয়" />
            {Number(personForm.opening_balance) > 0 && (
              <Input type="date" label="শুরুর বাকির তারিখ" value={personForm.opening_date} onChange={e => setPersonForm(f => ({ ...f, opening_date: e.target.value }))} />
            )}
            <Textarea className="sm:col-span-2" label="নোট" value={personForm.note} onChange={e => setPersonForm(f => ({ ...f, note: e.target.value }))} />
          </div>
        )}
      </Modal>

      {/* ধার / ফেরত */}
      <Modal isOpen={!!entryFor} onClose={() => setEntryFor(null)} size="md"
        title={entryFor ? `${entryFor.person.name} — ${entryFor.type === 'lend' ? 'ধার দিলাম' : 'ফেরত পেলাম'}` : ''}
        footer={<>
          <Button variant="ghost" onClick={() => setEntryFor(null)}>বাতিল</Button>
          <Button loading={saving} disabled={!(Number(entryForm.amount) > 0)} onClick={saveEntry}>নিশ্চিত করুন</Button>
        </>}>
        {entryFor && (
          <div className="space-y-4">
            <p className="text-xs text-gray-400">
              বর্তমান বাকি: <b>{fmtAmt(entryFor.person.balance)}</b>। {entryForm.old ? 'শুধু পাওনা বাড়বে, ক্যাশ বদলাবে না।' : <>এটি ক্যাশ বুকে {entryFor.type === 'lend' ? 'বেরোনো' : 'ঢোকা'} টাকা হিসেবে লেখা হবে;
              অটো-পোস্টিং চালু থাকলে জেনারেল লেজারেও যাবে।</>}
            </p>
            {entryFor.type === 'lend' && (
              <label className="flex items-start gap-2 text-sm text-gray-700 dark:text-gray-200">
                <input type="checkbox" className="mt-1" checked={entryForm.old} onChange={e => setEntryForm(f => ({ ...f, old: e.target.checked }))} />
                <span>পুরোনো ধার (সিস্টেম চালুর আগে দেওয়া) — ক্যাশ থেকে কাটবে না</span>
              </label>
            )}
            <Input type="number" min="0" label="অঙ্ক (টাকা)" required value={entryForm.amount} onChange={e => setEntryForm(f => ({ ...f, amount: e.target.value }))} />
            {!entryForm.old && (
              <Select label={entryFor.type === 'lend' ? 'কোথা থেকে দিলেন' : 'কোথায় পেলেন'} value={entryForm.method} options={METHOD_OPTIONS} placeholder="বেছে নিন"
                onChange={e => setEntryForm(f => ({ ...f, method: e.target.value }))} />
            )}
            <Input type="date" label="তারিখ" value={entryForm.entry_date} max={todayBD()} onChange={e => setEntryForm(f => ({ ...f, entry_date: e.target.value }))} />
            <Textarea label="নোট (ঐচ্ছিক)" value={entryForm.note} onChange={e => setEntryForm(f => ({ ...f, note: e.target.value }))} />
          </div>
        )}
      </Modal>

      {/* হিসাব */}
      <Modal isOpen={!!detail} onClose={() => setDetail(null)} size="lg" title={detail ? `${detail.name} — হিসাব` : ''}>
        {detail && (
          <div>
            <div className="text-sm mb-3">বর্তমান বাকি: <b className="text-amber-600 tabular-nums">{fmtAmt(detail.balance)}</b></div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-400 border-b border-gray-100 dark:border-slate-700">
                  <th className="py-2">তারিখ</th><th>ধরন</th><th className="text-right">অঙ্ক</th><th className="text-right">বাকি</th><th></th>
                </tr></thead>
                <tbody>
                  {detail.entries.map(e => (
                    <tr key={e.id} className={`border-b border-gray-50 dark:border-slate-700/50 ${e.voided_at ? 'opacity-50 line-through' : ''}`}>
                      <td className="py-2 whitespace-nowrap">{String(e.entry_date).slice(0, 10)}</td>
                      <td>{TYPE_LABEL[e.entry_type]}{e.note ? <span className="text-xs text-gray-400"> · {e.note}</span> : null}</td>
                      <td className={`text-right tabular-nums ${e.entry_type === 'repay' ? 'text-emerald-600' : ''}`}>{e.entry_type === 'repay' ? '−' : '+'}{fmtAmt(e.amount)}</td>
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
