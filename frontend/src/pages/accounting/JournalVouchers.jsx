import { useState, useEffect, useCallback, useMemo } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { FiPlus, FiTrash2, FiEye, FiRotateCcw, FiCheck, FiEdit2, FiX } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import Input, { Select, Textarea } from '../../components/ui/Input'
import Modal, { ConfirmModal } from '../../components/ui/Modal'
import Badge from '../../components/ui/Badge'
import { Pagination } from '../../components/ui/Table'
import { TYPE_LABEL, TYPE_ORDER, VOUCHER_LABEL, fmtAmt, apiError, todayBD, fiscalStart } from './accountingUtils'

const emptyLine = () => ({ account_id: '', debit: '', credit: '', description: '' })
const newForm = () => ({ entry_date: todayBD(), voucher_type: 'journal', description: '', lines: [emptyLine(), emptyLine()] })
const num = (v) => Math.round((parseFloat(v) || 0) * 100)

function StatusBadge({ j }) {
  if (j.status === 'draft') return <Badge variant="pending" label="ড্রাফট" />
  if (j.is_reversed || j.reversed_by_id) return <Badge variant="archived" label="উল্টানো হয়েছে" />
  if (j.voucher_type === 'reversal') return <Badge variant="warning" label="উল্টো এন্ট্রি" />
  return <Badge variant="approved" label="পোস্টেড" />
}

export default function JournalVouchers() {
  const [accounts, setAccounts] = useState([])
  const [list, setList] = useState([])
  const [pg, setPg] = useState({ page: 1, totalPages: 1, total: 0 })
  const [loading, setLoading] = useState(true)
  const [f, setF] = useState({ from: fiscalStart(todayBD()), to: todayBD(), status: '', type: '', q: '' })

  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState(newForm())
  const [saving, setSaving] = useState(false)

  const [detail, setDetail] = useState(null)
  const [reverseFor, setReverseFor] = useState(null)
  const [rv, setRv] = useState({ entry_date: todayBD(), reason: '' })
  const [deleting, setDeleting] = useState(null)

  useEffect(() => {
    api.get('/accounting/accounts').then(({ data }) => setAccounts(data.data || [])).catch(e => toast.error(apiError(e)))
  }, [])

  const load = useCallback(async (page = 1) => {
    setLoading(true)
    try {
      const { data } = await api.get('/accounting/journals', {
        params: { from: f.from || undefined, to: f.to || undefined, status: f.status || undefined, type: f.type || undefined, q: f.q || undefined, page, limit: 30 },
      })
      setList(data.data || []); setPg(data.pagination || { page: 1, totalPages: 1, total: 0 })
    } catch (e) { toast.error(apiError(e, 'জার্নাল তালিকা আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [f])
  useEffect(() => { load(1) }, [load])

  // পোস্টযোগ্য অ্যাকাউন্ট, ধরন অনুযায়ী গ্রুপ করা
  const postable = useMemo(() => accounts.filter(a => !a.is_group && a.is_active), [accounts])
  const grouped = useMemo(() => TYPE_ORDER.map(t => ({ type: t, items: postable.filter(a => a.type === t) })).filter(g => g.items.length), [postable])

  const totals = useMemo(() => {
    const d = form.lines.reduce((s, l) => s + num(l.debit), 0)
    const c = form.lines.reduce((s, l) => s + num(l.credit), 0)
    return { d: d / 100, c: c / 100, diff: (d - c) / 100, balanced: d === c && d > 0 }
  }, [form.lines])

  const setLine = (i, patch) => setForm(s => ({ ...s, lines: s.lines.map((l, k) => {
    if (k !== i) return l
    const n = { ...l, ...patch }
    // এক লাইনে একসাথে Debit ও Credit নয় — একটিতে লিখলে অন্যটি খালি
    if (patch.debit !== undefined && patch.debit !== '') n.credit = ''
    if (patch.credit !== undefined && patch.credit !== '') n.debit = ''
    return n
  }) }))
  const addLine = () => setForm(s => ({ ...s, lines: [...s.lines, emptyLine()] }))
  const delLine = (i) => setForm(s => ({ ...s, lines: s.lines.length > 2 ? s.lines.filter((_, k) => k !== i) : s.lines }))
  // বাকি অঙ্ক দিয়ে সমতুল করার শর্টকাট
  const balanceLine = (i) => {
    const others = form.lines.reduce((s, l, k) => k === i ? s : s + num(l.debit) - num(l.credit), 0)
    if (others === 0) return
    setLine(i, others > 0 ? { credit: (others / 100).toFixed(2), debit: '' } : { debit: (-others / 100).toFixed(2), credit: '' })
  }

  const openNew = () => { setEditingId(null); setForm(newForm()); setFormOpen(true) }
  const openEdit = async (j) => {
    try {
      const { data } = await api.get(`/accounting/journals/${j.id}`)
      const d = data.data
      setEditingId(d.id)
      setForm({ entry_date: d.entry_date, voucher_type: d.voucher_type, description: d.description || '',
        lines: d.lines.map(l => ({ account_id: l.account_id, debit: l.debit > 0 ? String(l.debit) : '', credit: l.credit > 0 ? String(l.credit) : '', description: l.description || '' })) })
      setDetail(null); setFormOpen(true)
    } catch (e) { toast.error(apiError(e)) }
  }

  const submit = async (post) => {
    if (!totals.balanced) return toast.error(totals.d === 0 && totals.c === 0 ? 'অঙ্ক দিন।' : `সমতুল নয় — পার্থক্য ${fmtAmt(Math.abs(totals.diff))}`)
    if (form.lines.some(l => !l.account_id)) return toast.error('প্রতিটি লাইনে অ্যাকাউন্ট বেছে নিন।')
    setSaving(true)
    const body = {
      entry_date: form.entry_date, voucher_type: form.voucher_type, description: form.description,
      lines: form.lines.map(l => ({ account_id: l.account_id, debit: num(l.debit) / 100, credit: num(l.credit) / 100, description: l.description })),
    }
    try {
      if (editingId) {
        await api.put(`/accounting/journals/${editingId}`, body)
        if (post) await api.post(`/accounting/journals/${editingId}/post`)
        toast.success(post ? 'জার্নাল পোস্ট হয়েছে।' : 'ড্রাফট হালনাগাদ হয়েছে।')
      } else {
        const { data } = await api.post('/accounting/journals', { ...body, post })
        toast.success(data.message || 'সংরক্ষিত হয়েছে।')
      }
      setFormOpen(false); load(pg.page)
    } catch (e) { toast.error(apiError(e)) }
    finally { setSaving(false) }
  }

  const openDetail = async (j) => {
    try { const { data } = await api.get(`/accounting/journals/${j.id}`); setDetail(data.data) }
    catch (e) { toast.error(apiError(e)) }
  }
  const postDraft = async (j) => {
    try { const { data } = await api.post(`/accounting/journals/${j.id}/post`); toast.success(data.message); setDetail(null); load(pg.page) }
    catch (e) { toast.error(apiError(e)) }
  }
  const doReverse = async () => {
    try {
      const { data } = await api.post(`/accounting/journals/${reverseFor.id}/reverse`, { entry_date: rv.entry_date, reason: rv.reason })
      toast.success(data.message); setReverseFor(null); setDetail(null); load(pg.page)
    } catch (e) { toast.error(apiError(e)) }
  }
  const doDelete = async () => {
    try { await api.delete(`/accounting/journals/${deleting.id}`); toast.success('ড্রাফট মোছা হয়েছে।'); setDeleting(null); setDetail(null); load(pg.page) }
    catch (e) { toast.error(apiError(e)); setDeleting(null) }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-40"><Input type="date" label="থেকে" value={f.from} onChange={e => setF(s => ({ ...s, from: e.target.value }))} /></div>
        <div className="w-40"><Input type="date" label="পর্যন্ত" value={f.to} onChange={e => setF(s => ({ ...s, to: e.target.value }))} /></div>
        <div className="w-36"><Select label="অবস্থা" value={f.status} placeholder="সব" onChange={e => setF(s => ({ ...s, status: e.target.value }))}
          options={[{ value: 'draft', label: 'ড্রাফট' }, { value: 'posted', label: 'পোস্টেড' }]} /></div>
        <div className="w-44"><Select label="ধরন" value={f.type} placeholder="সব" onChange={e => setF(s => ({ ...s, type: e.target.value }))}
          options={Object.entries(VOUCHER_LABEL).map(([value, label]) => ({ value, label }))} /></div>
        <div className="w-52"><Input label="খুঁজুন" placeholder="ভাউচার নং / বিবরণ" value={f.q} onChange={e => setF(s => ({ ...s, q: e.target.value }))} /></div>
        <div className="ml-auto"><Button icon={<FiPlus />} onClick={openNew}>নতুন ভাউচার</Button></div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-100 dark:border-slate-700 bg-white dark:bg-slate-800">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-gray-50 dark:bg-slate-700/50 text-xs text-gray-600 dark:text-gray-300">
              <th className="px-4 py-3 text-left">ভাউচার নং</th><th className="px-4 py-3 text-left">তারিখ</th>
              <th className="px-4 py-3 text-left">ধরন</th><th className="px-4 py-3 text-left">বিবরণ</th>
              <th className="px-4 py-3 text-right">অঙ্ক</th><th className="px-4 py-3 text-left">অবস্থা</th><th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {loading ? <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-400">লোড হচ্ছে…</td></tr>
              : list.length === 0 ? <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-400">কোনো জার্নাল নেই।</td></tr>
              : list.map(j => (
                <tr key={j.id} className="border-t border-gray-100 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-700/30">
                  <td className="px-4 py-2.5 font-mono text-xs">{j.voucher_no || <span className="text-gray-400">—</span>}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap">{j.entry_date}</td>
                  <td className="px-4 py-2.5">{VOUCHER_LABEL[j.voucher_type] || j.voucher_type}</td>
                  <td className="px-4 py-2.5 max-w-xs truncate text-gray-600 dark:text-gray-300">{j.description || '—'}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{fmtAmt(j.total)}</td>
                  <td className="px-4 py-2.5"><StatusBadge j={j} /></td>
                  <td className="px-4 py-2.5 text-right">
                    <button onClick={() => openDetail(j)} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500" title="বিস্তারিত"><FiEye /></button>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <Pagination page={pg.page} totalPages={pg.totalPages} onChange={(p) => load(p)} />

      {/* ── নতুন / ড্রাফট সম্পাদনা ── */}
      <Modal isOpen={formOpen} onClose={() => setFormOpen(false)} size="xl" title={editingId ? 'ড্রাফট সম্পাদনা' : 'নতুন জার্নাল ভাউচার'}
        footer={<>
          <Button variant="ghost" onClick={() => setFormOpen(false)}>বাতিল</Button>
          <Button variant="outline" loading={saving} onClick={() => submit(false)}>ড্রাফট সংরক্ষণ</Button>
          <Button loading={saving} disabled={!totals.balanced} onClick={() => submit(true)} icon={<FiCheck />}>সংরক্ষণ ও পোস্ট</Button>
        </>}>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
          <Input type="date" label="তারিখ" required value={form.entry_date} onChange={e => setForm(s => ({ ...s, entry_date: e.target.value }))} />
          <Select label="ভাউচারের ধরন" value={form.voucher_type} placeholder="ধরন"
            onChange={e => setForm(s => ({ ...s, voucher_type: e.target.value }))}
            options={[{ value: 'journal', label: 'জার্নাল' }, { value: 'adjustment', label: 'সমন্বয়' }, { value: 'opening', label: 'ওপেনিং ব্যালেন্স' }]} />
          <Textarea rows={1} label="বিবরণ" value={form.description} onChange={e => setForm(s => ({ ...s, description: e.target.value }))} />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-xs text-gray-500 text-left">
              <th className="py-2 pr-2 w-[34%]">অ্যাকাউন্ট</th><th className="py-2 pr-2 w-32 text-right">Debit</th>
              <th className="py-2 pr-2 w-32 text-right">Credit</th><th className="py-2 pr-2">লাইনের বিবরণ</th><th className="w-16" />
            </tr></thead>
            <tbody>
              {form.lines.map((l, i) => (
                <tr key={i} className="align-top">
                  <td className="pr-2 pb-2">
                    <select value={l.account_id} onChange={e => setLine(i, { account_id: e.target.value })}
                      className="w-full border rounded-xl px-2 py-2.5 text-sm bg-white dark:bg-slate-800 dark:text-gray-100 dark:border-slate-600 border-gray-200">
                      <option value="">— অ্যাকাউন্ট বেছে নিন —</option>
                      {grouped.map(g => (
                        <optgroup key={g.type} label={TYPE_LABEL[g.type]}>
                          {g.items.map(a => <option key={a.id} value={a.id}>{a.code} — {a.name_bn}</option>)}
                        </optgroup>
                      ))}
                    </select>
                  </td>
                  <td className="pr-2 pb-2"><input type="number" min="0" step="0.01" value={l.debit} onChange={e => setLine(i, { debit: e.target.value })}
                    className="w-full border rounded-xl px-2 py-2.5 text-sm text-right tabular-nums bg-white dark:bg-slate-800 dark:text-gray-100 dark:border-slate-600 border-gray-200" /></td>
                  <td className="pr-2 pb-2"><input type="number" min="0" step="0.01" value={l.credit} onChange={e => setLine(i, { credit: e.target.value })}
                    className="w-full border rounded-xl px-2 py-2.5 text-sm text-right tabular-nums bg-white dark:bg-slate-800 dark:text-gray-100 dark:border-slate-600 border-gray-200" /></td>
                  <td className="pr-2 pb-2"><input value={l.description} onChange={e => setLine(i, { description: e.target.value })}
                    className="w-full border rounded-xl px-2 py-2.5 text-sm bg-white dark:bg-slate-800 dark:text-gray-100 dark:border-slate-600 border-gray-200" /></td>
                  <td className="pb-2 whitespace-nowrap">
                    <button type="button" onClick={() => balanceLine(i)} className="p-1.5 text-xs text-primary hover:underline" title="বাকি অঙ্ক দিয়ে সমতুল করুন">=</button>
                    <button type="button" onClick={() => delLine(i)} className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg" title="লাইন মুছুন"><FiTrash2 /></button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-gray-200 dark:border-slate-600 font-semibold">
                <td className="py-2 pr-2"><button type="button" onClick={addLine} className="text-primary text-sm flex items-center gap-1"><FiPlus />লাইন যোগ</button></td>
                <td className="py-2 pr-2 text-right tabular-nums">{fmtAmt(totals.d)}</td>
                <td className="py-2 pr-2 text-right tabular-nums">{fmtAmt(totals.c)}</td>
                <td colSpan={2} className={`py-2 text-sm ${totals.balanced ? 'text-emerald-600' : 'text-red-500'}`}>
                  {totals.balanced ? '✓ সমতুল' : `পার্থক্য: ${fmtAmt(Math.abs(totals.diff))} (${totals.diff > 0 ? 'Debit বেশি' : 'Credit বেশি'})`}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Modal>

      {/* ── বিস্তারিত ── */}
      <Modal isOpen={!!detail} onClose={() => setDetail(null)} size="xl"
        title={detail ? `${detail.voucher_no || 'ড্রাফট ভাউচার'} · ${detail.entry_date}` : ''}
        footer={detail && (<>
          {detail.status === 'draft' && <>
            <Button variant="danger" size="sm" icon={<FiTrash2 />} onClick={() => setDeleting(detail)}>মুছুন</Button>
            <Button variant="outline" size="sm" icon={<FiEdit2 />} onClick={() => openEdit(detail)}>সম্পাদনা</Button>
            <Button size="sm" icon={<FiCheck />} onClick={() => postDraft(detail)}>পোস্ট করুন</Button>
          </>}
          {detail.status === 'posted' && detail.voucher_type !== 'reversal' && !detail.reversed_by_id && (
            <Button variant="outline" size="sm" icon={<FiRotateCcw />} onClick={() => { setRv({ entry_date: todayBD(), reason: '' }); setReverseFor(detail) }}>উল্টো এন্ট্রি দিন</Button>
          )}
          <Button variant="ghost" size="sm" icon={<FiX />} onClick={() => setDetail(null)}>বন্ধ</Button>
        </>)}>
        {detail && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-gray-600 dark:text-gray-300">
              <span><StatusBadge j={detail} /></span>
              <span>ধরন: {VOUCHER_LABEL[detail.voucher_type]}</span>
              <span>পিরিয়ড: {detail.period_name || '—'}</span>
              <span>তৈরি: {detail.created_by_name || '—'}</span>
              {detail.posted_by_name && <span>পোস্ট: {detail.posted_by_name}</span>}
            </div>
            {detail.description && <p className="text-gray-700 dark:text-gray-200">{detail.description}</p>}
            {detail.reverses_voucher_no && <p className="text-amber-600">এটি {detail.reverses_voucher_no}-এর উল্টো এন্ট্রি।</p>}
            {detail.reversed_by_voucher_no && <p className="text-amber-600">এটি {detail.reversed_by_voucher_no} দ্বারা উল্টানো হয়েছে।</p>}
            <table className="w-full">
              <thead><tr className="text-xs text-gray-500 text-left border-b border-gray-100 dark:border-slate-700">
                <th className="py-2">অ্যাকাউন্ট</th><th className="py-2 text-right">Debit</th><th className="py-2 text-right">Credit</th><th className="py-2 pl-3">বিবরণ</th>
              </tr></thead>
              <tbody>
                {detail.lines.map(l => (
                  <tr key={l.id} className="border-b border-gray-50 dark:border-slate-700/50">
                    <td className="py-2"><Link className="hover:underline" to={`/accounting/ledger?account=${l.account_id}`}>{l.account_code} — {l.account_name}</Link></td>
                    <td className="py-2 text-right tabular-nums">{fmtAmt(l.debit, true)}</td>
                    <td className="py-2 text-right tabular-nums">{fmtAmt(l.credit, true)}</td>
                    <td className="py-2 pl-3 text-gray-500">{l.description || ''}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className="py-2">মোট</td>
                  <td className="py-2 text-right tabular-nums">{fmtAmt(detail.total)}</td>
                  <td className="py-2 text-right tabular-nums">{fmtAmt(detail.total)}</td><td />
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      {/* ── রিভার্সাল ── */}
      <Modal isOpen={!!reverseFor} onClose={() => setReverseFor(null)} size="sm" title="উল্টো এন্ট্রি"
        footer={<><Button variant="ghost" onClick={() => setReverseFor(null)}>বাতিল</Button><Button onClick={doReverse}>উল্টো এন্ট্রি পোস্ট করুন</Button></>}>
        <p className="text-sm text-gray-600 dark:text-gray-300 mb-3">
          {reverseFor?.voucher_no}-এর Debit/Credit অদলবদল করে নতুন ভাউচার তৈরি হবে। মূল ভাউচার অক্ষত থাকবে।
        </p>
        <div className="space-y-3">
          <Input type="date" label="উল্টো এন্ট্রির তারিখ" value={rv.entry_date} onChange={e => setRv(s => ({ ...s, entry_date: e.target.value }))}
            hint="মূল তারিখের পিরিয়ড বন্ধ থাকলে চলতি তারিখ দিন" />
          <Textarea label="কারণ" rows={2} value={rv.reason} onChange={e => setRv(s => ({ ...s, reason: e.target.value }))} />
        </div>
      </Modal>

      <ConfirmModal isOpen={!!deleting} onClose={() => setDeleting(null)} onConfirm={doDelete} danger
        title="ড্রাফট মুছবেন?" confirmLabel="মুছুন" message="এই ড্রাফট ভাউচার মুছে যাবে।" />
    </div>
  )
}
