import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { FiRefreshCw, FiCheckCircle } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import Input, { Select, Textarea } from '../../components/ui/Input'
import Modal from '../../components/ui/Modal'
import { fmtAmt, apiError } from './accountingUtils'

// Accounting Phase 3b — বিক্রয় ফেরতের নিষ্পত্তি
// ফেরত মাল হাতে আসার পর (রিকোয়েস্ট "সম্পন্ন") টাকার ভাগ: বাকি কমানো / নগদ ফেরত / পরের বিক্রয়ে সমন্বয় (ক্রেডিট ব্যালেন্স)
const METHOD_OPTIONS = [
  { value: 'cash', label: 'হাতে নগদ' }, { value: 'bkash', label: 'bKash' }, { value: 'nagad', label: 'Nagad' },
  { value: 'rocket', label: 'Rocket' }, { value: 'bank', label: 'ব্যাংক' },
]
const num = (v) => (v === '' || v === null || v === undefined ? 0 : Number(v) || 0)
const r2 = (v) => Math.round(v * 100) / 100

export default function ReturnSettlement() {
  const [tab, setTab] = useState('pending')
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [sel, setSel] = useState(null)
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try { const { data } = await api.get(`/accounting/returns${tab === 'done' ? '?settled=1' : ''}`); setRows(data.data || []) }
    catch (e) { toast.error(apiError(e, 'তথ্য আনা যায়নি।')) }
    finally { setLoading(false) }
  }, [tab])
  useEffect(() => { load() }, [load])

  const open = (r) => {
    const ps = r.proposed_split   // SR/ম্যানেজারের প্রস্তাব থাকলে সেটাই আগে বসে
    const due = ps ? num(ps.due) : Math.min(r.total_value, Math.max(0, r.current_credit))
    setSel(r)
    setForm({
      due: String(due), cash: String(ps ? num(ps.cash) : r2(r.total_value - due)), credit: String(ps ? num(ps.credit) : 0),
      method: (ps && ps.method) || 'cash', note: '',
      cond: r.items.map(i => ({ good_qty: String(i.qty), defective_qty: '0' })),
    })
  }

  const sum = form ? r2(num(form.due) + num(form.cash) + num(form.credit)) : 0
  const diff = sel ? r2(sel.total_value - sum) : 0
  const condOk = form && sel && sel.items.every((it, i) => num(form.cond[i].good_qty) + num(form.cond[i].defective_qty) === it.qty)
  const dueOk = form && sel && num(form.due) <= sel.current_credit + 0.005

  const save = async () => {
    setSaving(true)
    try {
      await api.post(`/accounting/returns/${sel.id}/settle`, {
        due: num(form.due), cash: num(form.cash), credit: num(form.credit), method: form.method, note: form.note,
        conditions: form.cond.map(c => ({ good_qty: num(c.good_qty), defective_qty: num(c.defective_qty) })),
      })
      toast.success('ফেরত নিষ্পত্তি হয়েছে।'); setSel(null); load()
    } catch (e) { toast.error(apiError(e)) } finally { setSaving(false) }
  }

  return (
    <div className="space-y-4 max-w-5xl">
      <section className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 p-4">
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <h2 className="font-semibold text-gray-800 dark:text-gray-100 mr-auto">বিক্রয় ফেরতের নিষ্পত্তি</h2>
          <div className="flex rounded-lg overflow-hidden border border-gray-200 dark:border-slate-600 text-sm">
            {[['pending', 'বাকি'], ['done', 'নিষ্পত্তি হয়েছে']].map(([k, l]) => (
              <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 ${tab === k ? 'bg-blue-600 text-white' : 'text-gray-500'}`}>{l}</button>
            ))}
          </div>
          <button onClick={load} className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500" title="রিফ্রেশ"><FiRefreshCw /></button>
        </div>
        <p className="text-xs text-gray-400 mb-3">
          SR-এর ফেরত রিকোয়েস্ট "সম্পন্ন" হলে এখানে আসে। টাকার ভাগ ঠিক করলে কাস্টমারের বাকি/ব্যালেন্স ও ক্যাশ বুক বদলায়; অটো-পোস্টিং চালু থাকলে জেনারেল লেজারেও যায়।
        </p>
        {loading ? <p className="text-sm text-gray-400 py-6 text-center">লোড হচ্ছে…</p>
          : rows.length === 0 ? <p className="text-sm text-gray-400 py-6 text-center">{tab === 'pending' ? 'নিষ্পত্তির অপেক্ষায় কোনো ফেরত নেই।' : 'কিছু নেই।'}</p>
          : (
            <div className="divide-y divide-gray-50 dark:divide-slate-700/50">
              {rows.map(r => (
                <div key={r.id} className="py-3 flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-gray-800 dark:text-gray-100">{r.shop_name}</div>
                    <div className="text-xs text-gray-400">
                      {r.sr_name || '—'} · {r.items.map(i => `${i.product_name} ×${i.qty}`).join(', ')}
                    </div>
                    {r.settled_at && (
                      <div className="text-xs text-emerald-600 mt-0.5">
                        বাকি কমেছে {fmtAmt(r.settle_due)} · নগদ ফেরত {fmtAmt(r.settle_cash)} · ক্রেডিট ব্যালেন্স {fmtAmt(r.settle_credit)}
                      </div>
                    )}
                  </div>
                  <div className="font-bold tabular-nums text-amber-600">{fmtAmt(r.total_value)}</div>
                  {!r.settled_at
                    ? <Button size="sm" onClick={() => open(r)}>নিষ্পত্তি</Button>
                    : <FiCheckCircle className="text-emerald-500" />}
                </div>
              ))}
            </div>
          )}
      </section>

      <Modal isOpen={!!sel} onClose={() => setSel(null)} size="lg" title={sel ? `${sel.shop_name} — ফেরত ${fmtAmt(sel.total_value)}` : ''}
        footer={<>
          <Button variant="ghost" onClick={() => setSel(null)}>বাতিল</Button>
          <Button loading={saving} disabled={Math.abs(diff) > 0.01 || !condOk || !dueOk} onClick={save}>নিষ্পত্তি করুন</Button>
        </>}>
        {sel && form && (
          <div className="space-y-5">
            <div>
              <div className="text-sm font-medium mb-2">১) ফেরত আসা মাল — ভালো / নষ্ট</div>
              {sel.items.map((it, i) => (
                <div key={i} className="grid grid-cols-[1fr_90px_90px] gap-2 items-end mb-2">
                  <div className="text-sm">{it.product_name} <span className="text-xs text-gray-400">(মোট {it.qty})</span></div>
                  <Input type="number" min="0" label={i === 0 ? 'ভালো' : undefined} value={form.cond[i].good_qty}
                    onChange={e => setForm(f => ({ ...f, cond: f.cond.map((c, k) => k === i ? { ...c, good_qty: e.target.value } : c) }))} />
                  <Input type="number" min="0" label={i === 0 ? 'নষ্ট' : undefined} value={form.cond[i].defective_qty}
                    onChange={e => setForm(f => ({ ...f, cond: f.cond.map((c, k) => k === i ? { ...c, defective_qty: e.target.value } : c) }))} />
                </div>
              ))}
              {!condOk && <p className="text-xs text-red-500">প্রতিটি পণ্যে ভালো + নষ্ট = মোট সংখ্যা হতে হবে।</p>}
              <p className="text-xs text-gray-400">ভালো মাল স্টকের মূল্যে ফিরবে; নষ্ট মালের কেনা দাম আগের বিক্রয়ে খরচ ধরা আছে, তাই সেটাই লোকসান।</p>
            </div>

            <div>
              <div className="text-sm font-medium mb-2">২) টাকার ভাগ <span className="text-xs text-gray-400">(যোগফল = {fmtAmt(sel.total_value)})</span></div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Input type="number" min="0" label={`বাকি কমানো (এখন বাকি ${fmtAmt(sel.current_credit)})`} value={form.due} onChange={e => setForm(f => ({ ...f, due: e.target.value }))} />
                <Input type="number" min="0" label="নগদ ফেরত" value={form.cash} onChange={e => setForm(f => ({ ...f, cash: e.target.value }))} />
                <Input type="number" min="0" label="পরের বিক্রয়ে সমন্বয়" value={form.credit} onChange={e => setForm(f => ({ ...f, credit: e.target.value }))} />
              </div>
              {num(form.cash) > 0 && (
                <div className="mt-3 w-48"><Select label="নগদ ফেরত যাবে" value={form.method} options={METHOD_OPTIONS} placeholder="বেছে নিন" onChange={e => setForm(f => ({ ...f, method: e.target.value }))} /></div>
              )}
              <p className={`text-xs mt-2 ${Math.abs(diff) <= 0.01 ? 'text-emerald-600' : 'text-red-500'}`}>
                {Math.abs(diff) <= 0.01 ? 'যোগফল মিলেছে।' : `এখনো ${fmtAmt(Math.abs(diff))} ${diff > 0 ? 'বাকি' : 'বেশি'}।`}
              </p>
              {!dueOk && <p className="text-xs text-red-500">কাস্টমারের বাকির ({fmtAmt(sel.current_credit)}) বেশি কাটা যায় না।</p>}
            </div>
            <Textarea label="নোট (ঐচ্ছিক)" value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} />
          </div>
        )}
      </Modal>
    </div>
  )
}
