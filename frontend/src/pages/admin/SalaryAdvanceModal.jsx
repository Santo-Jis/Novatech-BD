import { useState, useEffect } from 'react'
import api from '../../api/axios'
import toast from 'react-hot-toast'
import { FiX, FiTrash2 } from 'react-icons/fi'

const taka = (n) => '৳' + parseInt(n || 0).toLocaleString('en-IN')
const todayBD = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' })
const inputStyle = { width:'100%', border:'1px solid #e2e8f0', borderRadius:10, padding:'10px 12px', fontSize:13, outline:'none', boxSizing:'border-box', marginBottom:10, background:'#fff', color:'#1e293b' }

export default function SalaryAdvanceModal({ worker, month, year, onClose, onChanged }) {
  const prefix = `${year}-${String(month).padStart(2, '0')}`
  const lastDay = `${prefix}-${new Date(year, month, 0).getDate()}`
  const today = todayBD()
  const max = lastDay < today ? lastDay : today

  const [items, setItems]   = useState([])
  const [amount, setAmount] = useState('')
  const [date, setDate]     = useState(max)
  const [method, setMethod] = useState('cash')
  const [note, setNote]     = useState('')
  const [saving, setSaving] = useState(false)

  const load = () =>
    api.get(`/salary/advances?worker_id=${worker.worker_id}&month=${month}&year=${year}`)
      .then(res => setItems(res.data.data || []))
      .catch(() => toast.error('অগ্রিমের তালিকা আনা যায়নি।'))

  useEffect(() => { load() }, [])

  const total = items.reduce((s, a) => s + parseFloat(a.amount || 0), 0)

  const save = async () => {
    if (!(Number(amount) > 0)) return toast.error('টাকার পরিমাণ দিন।')
    setSaving(true)
    try {
      const res = await api.post('/salary/advances', {
        worker_id: worker.worker_id, amount: Number(amount),
        advance_date: date, payment_method: method, note,
      })
      toast.success(res.data.message)
      setAmount(''); setNote('')
      load(); onChanged()
    } catch (err) {
      toast.error(err.response?.data?.message || 'অগ্রিম রেকর্ড করা যায়নি।')
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id) => {
    if (!window.confirm('এই অগ্রিম বাতিল করবেন?')) return
    try {
      const res = await api.delete(`/salary/advances/${id}`)
      toast.success(res.data.message)
      load(); onChanged()
    } catch (err) {
      toast.error(err.response?.data?.message || 'বাতিল করা যায়নি।')
    }
  }

  return (
    <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.5)', zIndex:1000, display:'flex', alignItems:'flex-end', justifyContent:'center' }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background:'#fff', borderRadius:'20px 20px 0 0', padding:'20px 16px 36px', width:'100%', maxWidth:500, maxHeight:'90vh', overflowY:'auto' }}>
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:12 }}>
          <h3 style={{ fontWeight:700, fontSize:16, color:'#1e293b', margin:0 }}>অগ্রিম বেতন</h3>
          <button onClick={onClose} style={{ border:'none', background:'none', cursor:'pointer' }}><FiX size={20} color="#64748b" /></button>
        </div>
        <div style={{ fontSize:13, color:'#64748b', marginBottom:14 }}>
          {worker.name_bn} ({worker.employee_code}) · মূল বেতন {taka(worker.basic_salary)} · নেওয়া হয়েছে {taka(total)}
        </div>

        <input type="number" inputMode="numeric" min="1" value={amount} onChange={e => setAmount(e.target.value)} placeholder="টাকার পরিমাণ" style={inputStyle} />
        <input type="date" value={date} min={`${prefix}-01`} max={max} onChange={e => setDate(e.target.value)} style={inputStyle} />
        <select value={method} onChange={e => setMethod(e.target.value)} style={inputStyle}>
          <option value="cash">নগদ</option>
          <option value="bkash">বিকাশ</option>
          <option value="nagad">নগদ মোবাইল</option>
          <option value="bank">ব্যাংক ট্রান্সফার</option>
          <option value="rocket">রকেট</option>
        </select>
        <input value={note} onChange={e => setNote(e.target.value)} placeholder="কারণ / নোট" style={inputStyle} />
        <button onClick={save} disabled={saving} style={{ width:'100%', padding:13, borderRadius:12, background: saving ? '#93c5fd' : '#1d4ed8', color:'#fff', fontWeight:700, fontSize:14, border:'none', cursor:'pointer', marginBottom:14 }}>
          {saving ? 'সেভ হচ্ছে...' : 'অগ্রিম রেকর্ড করুন'}
        </button>

        {items.map(a => (
          <div key={a.id} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', borderTop:'1px solid #f1f5f9', padding:'8px 0' }}>
            <div style={{ fontSize:12, color:'#64748b' }}>
              {a.advance_date} {a.note ? `· ${a.note}` : ''}
              {a.created_by_name ? <div style={{ fontSize:10, color:'#94a3b8' }}>{a.created_by_name}</div> : null}
            </div>
            <div style={{ display:'flex', alignItems:'center', gap:10 }}>
              <span style={{ fontWeight:700, fontSize:13, color:'#1e293b' }}>{taka(a.amount)}</span>
              <button onClick={() => remove(a.id)} aria-label="বাতিল" style={{ border:'none', background:'none', cursor:'pointer' }}><FiTrash2 size={14} color="#dc2626" /></button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
