import { useState, useEffect, useCallback, useMemo } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { FiPlus, FiEdit2, FiTrash2, FiSlash, FiCheckCircle, FiBookOpen } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import Input, { Select, Textarea } from '../../components/ui/Input'
import Modal, { ConfirmModal } from '../../components/ui/Modal'
import Badge from '../../components/ui/Badge'
import { TYPE_LABEL, TYPE_OPTIONS, fmtBal, apiError, todayBD } from './accountingUtils'

const EMPTY = { code: '', name_bn: '', name_en: '', type: 'expense', parent_id: '', is_group: false, normal_side: '', cash_account: '', description: '' }
const CASH_OPTIONS = [
  { value: 'cash', label: 'নগদ' }, { value: 'bank', label: 'ব্যাংক' }, { value: 'bkash', label: 'bKash' },
  { value: 'nagad', label: 'Nagad' }, { value: 'rocket', label: 'Rocket' }, { value: 'sr_holding', label: 'SR-এর হাতের নগদ' },
]

export default function ChartOfAccounts() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [asOf, setAsOf] = useState(todayBD())
  const [typeFilter, setTypeFilter] = useState('')
  const [showInactive, setShowInactive] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(EMPTY)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const { data } = await api.get('/accounting/accounts/balances', { params: { as_of: asOf } })
      setRows(data.data || [])
    } catch (e) { toast.error(apiError(e, 'অ্যাকাউন্ট তালিকা আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [asOf])
  useEffect(() => { load() }, [load])

  // গাছের গভীরতা (code ক্রমে পিতা আগে আসে)
  const view = useMemo(() => {
    const byId = new Map(rows.map(r => [r.id, r]))
    const depth = (r) => { let d = 0; let c = r; while (c.parent_id && byId.has(c.parent_id) && d < 10) { d++; c = byId.get(c.parent_id) } return d }
    return rows
      .filter(r => (showInactive || r.is_active) && (!typeFilter || r.type === typeFilter))
      .map(r => ({ ...r, depth: typeFilter ? 0 : depth(r) }))
  }, [rows, typeFilter, showInactive])

  const groups = useMemo(() => rows.filter(r => r.is_group && r.is_active), [rows])
  const parentOptions = useMemo(() =>
    groups.filter(g => g.type === form.type && g.id !== editing?.id)
          .map(g => ({ value: g.id, label: `${g.code} — ${g.name_bn}` })), [groups, form.type, editing])

  const openNew = () => { setEditing(null); setForm(EMPTY); setFormOpen(true) }
  const openEdit = (r) => {
    setEditing(r)
    setForm({ code: r.code, name_bn: r.name_bn, name_en: r.name_en || '', type: r.type, parent_id: r.parent_id || '',
              is_group: r.is_group, normal_side: r.normal_side, cash_account: r.cash_account || '', description: r.description || '' })
    setFormOpen(true)
  }

  const save = async () => {
    if (!form.code.trim() || !form.name_bn.trim()) return toast.error('কোড ও বাংলা নাম দিন।')
    setSaving(true)
    try {
      if (editing) {
        const body = { name_bn: form.name_bn, name_en: form.name_en, description: form.description }
        if (!editing.is_system) {
          Object.assign(body, { code: form.code, parent_id: form.parent_id || null, cash_account: form.cash_account || null })
          if (form.type !== editing.type) body.type = form.type
        }
        await api.put(`/accounting/accounts/${editing.id}`, body)
        toast.success('অ্যাকাউন্ট হালনাগাদ হয়েছে।')
      } else {
        await api.post('/accounting/accounts', {
          code: form.code, name_bn: form.name_bn, name_en: form.name_en, type: form.type,
          parent_id: form.parent_id || null, is_group: form.is_group,
          normal_side: form.normal_side || undefined, cash_account: form.cash_account || null, description: form.description,
        })
        toast.success('অ্যাকাউন্ট তৈরি হয়েছে।')
      }
      setFormOpen(false); load()
    } catch (e) { toast.error(apiError(e)) }
    finally { setSaving(false) }
  }

  const toggleActive = async (r) => {
    try { await api.put(`/accounting/accounts/${r.id}`, { is_active: !r.is_active }); load() }
    catch (e) { toast.error(apiError(e)) }
  }
  const doDelete = async () => {
    try { await api.delete(`/accounting/accounts/${deleting.id}`); toast.success('অ্যাকাউন্ট মোছা হয়েছে।'); setDeleting(null); load() }
    catch (e) { toast.error(apiError(e)); setDeleting(null) }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-44"><Input type="date" label="ব্যালেন্সের তারিখ" value={asOf} onChange={e => setAsOf(e.target.value || todayBD())} /></div>
        <div className="w-48"><Select label="ধরন" value={typeFilter} onChange={e => setTypeFilter(e.target.value)} options={TYPE_OPTIONS} placeholder="সব ধরন" /></div>
        <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300 pb-3">
          <input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} /> নিষ্ক্রিয়ও দেখান
        </label>
        <div className="ml-auto"><Button icon={<FiPlus />} onClick={openNew}>নতুন অ্যাকাউন্ট</Button></div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-100 dark:border-slate-700 bg-white dark:bg-slate-800">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-gray-50 dark:bg-slate-700/50 text-xs text-gray-600 dark:text-gray-300">
              <th className="px-4 py-3 text-left">কোড</th><th className="px-4 py-3 text-left">অ্যাকাউন্ট</th>
              <th className="px-4 py-3 text-left">ধরন</th><th className="px-4 py-3 text-right">Debit</th>
              <th className="px-4 py-3 text-right">Credit</th><th className="px-4 py-3 text-right">ব্যালেন্স</th>
              <th className="px-4 py-3 text-right">কাজ</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-400">লোড হচ্ছে…</td></tr>
            ) : view.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-400">কোনো অ্যাকাউন্ট নেই।</td></tr>
            ) : view.map(r => (
              <tr key={r.id} className={`border-t border-gray-100 dark:border-slate-700 ${r.is_group ? 'bg-gray-50/60 dark:bg-slate-700/20 font-semibold' : ''} ${r.is_active ? '' : 'opacity-50'}`}>
                <td className="px-4 py-2.5 font-mono text-xs text-gray-500">{r.code}</td>
                <td className="px-4 py-2.5 text-gray-800 dark:text-gray-100" style={{ paddingLeft: 16 + r.depth * 20 }}>
                  {r.name_bn}
                  {r.name_en && <span className="ml-2 text-xs font-normal text-gray-400">{r.name_en}</span>}
                  {r.cash_account && <span className="ml-2"><Badge variant="info" size="xs" label={r.cash_account} /></span>}
                  {r.is_system && <span className="ml-2 text-[10px] text-gray-400">সিস্টেম</span>}
                </td>
                <td className="px-4 py-2.5 text-gray-600 dark:text-gray-300">{TYPE_LABEL[r.type]}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtBal(r.debit)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums">{fmtBal(r.credit)}</td>
                <td className="px-4 py-2.5 text-right tabular-nums font-semibold">{fmtBal(r.balance)}</td>
                <td className="px-4 py-2.5">
                  <div className="flex justify-end gap-1">
                    <Link to={`/accounting/ledger?account=${r.id}`} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500" title="লেজার দেখুন"><FiBookOpen /></Link>
                    <button onClick={() => openEdit(r)} className="p-1.5 rounded-lg hover:bg-blue-50 text-blue-600" title="সম্পাদনা"><FiEdit2 /></button>
                    {!r.is_system && (
                      <button onClick={() => toggleActive(r)} className="p-1.5 rounded-lg hover:bg-amber-50 text-amber-600" title={r.is_active ? 'নিষ্ক্রিয় করুন' : 'সক্রিয় করুন'}>
                        {r.is_active ? <FiSlash /> : <FiCheckCircle />}
                      </button>
                    )}
                    {!r.is_system && (
                      <button onClick={() => setDeleting(r)} className="p-1.5 rounded-lg hover:bg-red-50 text-red-500" title="মুছুন"><FiTrash2 /></button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-400">ব্যালেন্স শুধু পোস্টেড জার্নাল থেকে, অ্যাকাউন্টের স্বাভাবিক দিকে; বন্ধনীতে মানে উল্টো দিকের ব্যালেন্স। হেডারের ব্যালেন্স সব সাব-অ্যাকাউন্টের যোগফল।</p>

      <Modal isOpen={formOpen} onClose={() => setFormOpen(false)} title={editing ? 'অ্যাকাউন্ট সম্পাদনা' : 'নতুন অ্যাকাউন্ট'} size="lg"
        footer={<>
          <Button variant="ghost" onClick={() => setFormOpen(false)}>বাতিল</Button>
          <Button loading={saving} onClick={save}>সংরক্ষণ</Button>
        </>}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input label="কোড" required value={form.code} disabled={editing?.is_system} onChange={e => setForm(f => ({ ...f, code: e.target.value }))} hint="যেমন 6930" />
          <Select label="ধরন" required value={form.type} options={TYPE_OPTIONS} placeholder="ধরন"
            disabled={!!editing && editing.is_system}
            onChange={e => setForm(f => ({ ...f, type: e.target.value, parent_id: '', cash_account: '' }))} />
          <Input label="বাংলা নাম" required value={form.name_bn} onChange={e => setForm(f => ({ ...f, name_bn: e.target.value }))} />
          <Input label="ইংরেজি নাম" value={form.name_en} onChange={e => setForm(f => ({ ...f, name_en: e.target.value }))} />
          <Select label="পিতা (হেডার) অ্যাকাউন্ট" value={form.parent_id} options={parentOptions} placeholder="— কোনো পিতা নেই —"
            disabled={editing?.is_system} onChange={e => setForm(f => ({ ...f, parent_id: e.target.value }))} />
          {form.type === 'asset' && !form.is_group && (
            <Select label="নগদ/ব্যাংক সংযোগ" value={form.cash_account} options={CASH_OPTIONS} placeholder="— নেই —"
              disabled={editing?.is_system} onChange={e => setForm(f => ({ ...f, cash_account: e.target.value }))}
              hint="ধাপ ৪-এ ব্যাংক রিকনসিলিয়েশনের জন্য" />
          )}
          {!editing && (
            <>
              <Select label="স্বাভাবিক দিক" value={form.normal_side} placeholder="ধরন অনুযায়ী (ডিফল্ট)"
                options={[{ value: 'debit', label: 'Debit' }, { value: 'credit', label: 'Credit' }]}
                onChange={e => setForm(f => ({ ...f, normal_side: e.target.value }))} hint="শুধু contra অ্যাকাউন্টে বদলান (যেমন বিক্রয় ছাড়)" />
              <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 sm:pt-7">
                <input type="checkbox" checked={form.is_group} onChange={e => setForm(f => ({ ...f, is_group: e.target.checked, cash_account: '' }))} />
                হেডার (group) — এতে সরাসরি পোস্ট হবে না
              </label>
            </>
          )}
          <Textarea className="sm:col-span-2" label="বিবরণ" value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} />
        </div>
        {editing?.is_system && <p className="mt-3 text-xs text-amber-600">সিস্টেমের ডিফল্ট অ্যাকাউন্ট — শুধু নাম ও বিবরণ বদলানো যায়।</p>}
      </Modal>

      <ConfirmModal isOpen={!!deleting} onClose={() => setDeleting(null)} onConfirm={doDelete} danger
        title="অ্যাকাউন্ট মুছবেন?" confirmLabel="মুছুন"
        message={deleting ? `${deleting.code} — ${deleting.name_bn} মুছে যাবে। লেনদেন থাকলে মোছা যাবে না (তখন নিষ্ক্রিয় করুন)।` : ''} />
    </div>
  )
}
