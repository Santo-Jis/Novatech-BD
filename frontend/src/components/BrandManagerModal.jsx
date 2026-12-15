import { useEffect, useState, useCallback } from 'react'
import api from '../api/axios'
import toast from 'react-hot-toast'
import Modal from './ui/Modal'
import Button from './ui/Button'
import Input from './ui/Input'

// ব্র্যান্ড ও কোম্পানি: ব্র্যান্ডের নির্দিষ্ট তালিকা, প্রতিটির কোম্পানি (সাপ্লায়ার), নাম বদল ও মার্জ।
// "Cico Tech"/"cico tech" একই ব্র্যান্ড — সার্ভার বড়/ছোট হাত ও বাড়তি স্পেস ধরে না।
export default function BrandManagerModal({ isOpen, onClose, onChanged }) {
  const [brands, setBrands] = useState([])
  const [suppliers, setSuppliers] = useState([])
  const [loading, setLoading] = useState(false)
  const [newName, setNewName] = useState('')
  const [edits, setEdits] = useState({})          // id → বদলানো নাম (সেভের আগে)
  const [mergeFrom, setMergeFrom] = useState(null) // যে ব্র্যান্ড মার্জ হবে (id)
  const [mergeInto, setMergeInto] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [b, s] = await Promise.all([api.get('/brands?all=1'), api.get('/suppliers?is_active=true')])
      setBrands(b.data.data || []); setSuppliers(s.data.data || [])
    } catch { toast.error('ব্র্যান্ড তালিকা আনা যায়নি।') }
    finally { setLoading(false) }
  }, [])

  useEffect(() => { if (isOpen) { load(); setEdits({}); setMergeFrom(null); setMergeInto('') } }, [isOpen, load])

  const done = async (msg) => { if (msg) toast.success(msg); await load(); onChanged?.() }
  const errMsg = (e, fallback) => e?.response?.data?.message || fallback

  const add = async () => {
    if (!newName.trim()) return
    try { await api.post('/brands', { name: newName }); setNewName(''); await done('ব্র্যান্ড যোগ হয়েছে।') }
    catch (e) { toast.error(errMsg(e, 'ব্র্যান্ড যোগ করা যায়নি।')) }
  }
  const saveName = async (b) => {
    const name = edits[b.id]
    if (name === undefined || name.trim() === b.name) { setEdits(p => { const n = { ...p }; delete n[b.id]; return n }); return }
    try { await api.put(`/brands/${b.id}`, { name }); setEdits(p => { const n = { ...p }; delete n[b.id]; return n }); await done('নাম বদলানো হয়েছে।') }
    catch (e) { toast.error(errMsg(e, 'নাম বদলানো যায়নি।')) }
  }
  const setCompany = async (b, supplierId) => {
    try { await api.put(`/brands/${b.id}`, { supplier_id: supplierId || null }); await done() }
    catch (e) { toast.error(errMsg(e, 'কোম্পানি বসানো যায়নি।')) }
  }
  const toggleActive = async (b) => {
    try { await api.put(`/brands/${b.id}`, { is_active: !b.is_active }); await done() }
    catch (e) { toast.error(errMsg(e, 'আপডেট করা যায়নি।')) }
  }
  const doMerge = async () => {
    const from = brands.find(b => b.id === mergeFrom), into = brands.find(b => b.id === mergeInto)
    if (!from || !into) return
    if (!window.confirm(`"${from.name}"-এর ${from.product_count}টা পণ্য "${into.name}"-এ যাবে এবং "${from.name}" মুছে যাবে। ফেরানো যাবে না। এগোবেন?`)) return
    try {
      const res = await api.post(`/brands/${from.id}/merge`, { into_id: into.id })
      setMergeFrom(null); setMergeInto(''); await done(res.data.message)
    } catch (e) { toast.error(errMsg(e, 'মার্জ করা যায়নি।')) }
  }

  const noCompany = brands.filter(b => b.is_active && !b.supplier_id).length

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="🏷️ ব্র্যান্ড ও কোম্পানি" size="lg"
      footer={<Button variant="ghost" onClick={onClose}>বন্ধ করুন</Button>}>
      <div className="space-y-3 text-sm">
        <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
          প্রতিটি ব্র্যান্ডের কোম্পানি (সাপ্লায়ার) বসান — নষ্ট পণ্যের ক্লেইম ও হিসাব কোম্পানি ধরে করতে লাগবে।
          নাম বড়/ছোট হাতে বা বাড়তি স্পেসে আলাদা হয় না ("Cico Tech" = "cico tech")। একই ব্র্যান্ড দুই নামে থাকলে "মার্জ" করুন।
        </p>

        <div className="flex gap-2 items-end">
          <Input className="flex-1" label="নতুন ব্র্যান্ড" placeholder="যেমন: Oraimo" value={newName}
            onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()} />
          <Button onClick={add}>যোগ করুন</Button>
        </div>

        {loading && <p className="text-center text-gray-400 py-4">লোড হচ্ছে…</p>}
        {!loading && noCompany > 0 && (
          <p className="text-xs text-amber-600">⚠️ {noCompany}টা ব্র্যান্ডে কোম্পানি বসানো নেই।</p>
        )}

        <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-1">
          {brands.map(b => (
            <div key={b.id} className={`border rounded-xl p-3 space-y-2 border-gray-200 dark:border-slate-600 ${b.is_active ? '' : 'opacity-60'}`}>
              <div className="flex items-center gap-2">
                <input
                  className="flex-1 min-w-0 border rounded-lg px-2.5 py-1.5 text-sm font-semibold bg-white dark:bg-slate-800 dark:text-gray-100 border-gray-200 dark:border-slate-600"
                  value={edits[b.id] ?? b.name}
                  onChange={e => setEdits(p => ({ ...p, [b.id]: e.target.value }))}
                  onBlur={() => saveName(b)}
                  onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()}
                />
                <span className="text-xs text-gray-400 shrink-0">{b.product_count} পণ্য</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={b.supplier_id || ''}
                  onChange={e => setCompany(b, e.target.value)}
                  className="flex-1 min-w-[150px] border rounded-lg px-2.5 py-1.5 text-xs bg-white dark:bg-slate-800 dark:text-gray-100 border-gray-200 dark:border-slate-600"
                >
                  <option value="">— কোম্পানি বসানো নেই —</option>
                  {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <button type="button" className="text-xs text-blue-600 hover:underline" onClick={() => { setMergeFrom(b.id); setMergeInto('') }}>মার্জ</button>
                <button type="button" className="text-xs text-gray-500 hover:underline" onClick={() => toggleActive(b)}>{b.is_active ? 'নিষ্ক্রিয় করুন' : 'সক্রিয় করুন'}</button>
              </div>
              {mergeFrom === b.id && (
                <div className="flex flex-wrap items-center gap-2 bg-amber-50 dark:bg-slate-700/40 rounded-lg p-2">
                  <span className="text-xs">"{b.name}" মার্জ হবে →</span>
                  <select value={mergeInto} onChange={e => setMergeInto(e.target.value)}
                    className="flex-1 min-w-[140px] border rounded-lg px-2 py-1 text-xs bg-white dark:bg-slate-800 dark:text-gray-100 border-gray-200 dark:border-slate-600">
                    <option value="">কোনটার সাথে?</option>
                    {brands.filter(x => x.id !== b.id).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                  <Button size="sm" disabled={!mergeInto} onClick={doMerge}>মার্জ করুন</Button>
                  <button type="button" className="text-xs text-gray-500" onClick={() => setMergeFrom(null)}>বাতিল</button>
                </div>
              )}
            </div>
          ))}
          {!loading && brands.length === 0 && <p className="text-center text-gray-400 py-4">এখনো কোনো ব্র্যান্ড নেই।</p>}
        </div>
      </div>
    </Modal>
  )
}
