import { useState } from 'react'
import toast from 'react-hot-toast'
import api from '../../api/axios'
import Button from '../ui/Button'
import Input, { Select } from '../ui/Input'
import Modal from '../ui/Modal'
import { PAYMENT_METHODS, fmtMoney, fmtDate, todayBD } from './expenseConstants'

export default function DuesPanel({ dues, onPaid }) {
  const [item, setItem] = useState(null)
  const [date, setDate] = useState('')
  const [method, setMethod] = useState('cash')
  const [amount, setAmount] = useState('')
  const [saving, setSaving] = useState(false)
  if (!dues.length) return null
  const setDue = async (id, due_date) => {
    try { await api.put(`/expense/company/${id}/due-date`, { due_date }); onPaid() }
    catch { toast.error('তারিখ সংরক্ষণ করা যায়নি।') }
  }
  const total = dues.reduce((s, d) => s + Number(d.amount), 0)

  const open = d => { setItem(d); setDate(todayBD()); setMethod(d.payment_method || 'cash'); setAmount(String(Number(d.amount))) }
  const pay = async () => {
    setSaving(true)
    try {
      await api.put(`/expense/company/${item.id}/pay`, { paid_date: date, payment_method: method, amount })
      toast.success('পরিশোধ ধরা হয়েছে।')
      setItem(null)
      onPaid()
    } catch (e) {
      toast.error(e.response?.data?.message || 'পরিশোধ সংরক্ষণ করা যায়নি।')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="rounded-2xl border border-amber-300 bg-amber-50 dark:bg-slate-800 p-4 space-y-2">
      <p className="font-bold text-sm text-amber-800 dark:text-amber-300">বকেয়া খরচ: {fmtMoney(total)}</p>
      {dues.map(d => (
        <div key={d.id} className="flex items-center justify-between gap-2 text-sm dark:text-gray-200">
          <span>{d.expense_type} · {fmtDate(d.date)} · {Number(d.total) > Number(d.amount) ? `বাকি ${fmtMoney(Number(d.amount))} / ${fmtMoney(Number(d.total))}` : fmtMoney(Number(d.amount))}</span>
          <input type="date" aria-label="শেষ তারিখ" title="শেষ তারিখ" className="bg-transparent border rounded px-1 text-xs"
            value={String(d.due_date || d.date).slice(0, 10)} onChange={e => setDue(d.id, e.target.value)} />
          <Button onClick={() => open(d)}>পরিশোধ করেছি</Button>
        </div>
      ))}
      <Modal isOpen={!!item} onClose={() => setItem(null)} title="বকেয়া পরিশোধ">
        <div className="space-y-3">
          <Input label="কত টাকা দিলেন" type="number" min="0" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} />
          <Input label="পরিশোধের তারিখ" type="date" max={todayBD()} value={date} onChange={e => setDate(e.target.value)} />
          <Select label="মাধ্যম" value={method} onChange={e => setMethod(e.target.value)} options={PAYMENT_METHODS} />
          <Button onClick={pay} disabled={saving || !(Number(amount) > 0) || Number(amount) > Number(item?.amount)}>{saving ? 'হচ্ছে…' : 'নিশ্চিত করুন'}</Button>
        </div>
      </Modal>
    </div>
  )
}
