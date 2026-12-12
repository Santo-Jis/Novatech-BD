import { FiInfo } from 'react-icons/fi'

// ফেরতের টাকা কীভাবে নিষ্পত্তি হবে — SR (রিকোয়েস্টের সময়) ও ম্যানেজার (অনুমোদনের সময়) একই ঘর ব্যবহার করে।
// value: { mode: 'none'|'due'|'cash'|'credit'|'custom', due, cash, method }
const MODES = [
  { value: 'none',   label: 'হিসাব বিভাগ ঠিক করবে' },
  { value: 'due',    label: 'কাস্টমারের বাকি কমান' },
  { value: 'cash',   label: 'নগদ ফেরত দিন' },
  { value: 'credit', label: 'পরের বিক্রয়ে সমন্বয়' },
  { value: 'custom', label: 'ভাগ করে (২-৩টা একসাথে)' },
]
const METHODS = [
  { value: 'cash', label: 'হাতে নগদ' }, { value: 'bkash', label: 'bKash' }, { value: 'nagad', label: 'Nagad' },
  { value: 'rocket', label: 'Rocket' }, { value: 'bank', label: 'ব্যাংক' },
]
const num = (v) => (v === '' || v == null ? 0 : Number(v) || 0)

// ডেটাবেসে থাকা proposed_split থেকে ফর্মের মান বানায়
export function splitToPref(ps) {
  if (!ps || typeof ps !== 'object') return { mode: 'none' }
  const due = num(ps.due), cash = num(ps.cash), credit = num(ps.credit)
  const parts = [due, cash, credit].filter(x => x > 0).length
  if (parts === 1) return { mode: due > 0 ? 'due' : cash > 0 ? 'cash' : 'credit', method: ps.method || 'cash' }
  return { mode: 'custom', due: String(due), cash: String(cash), method: ps.method || 'cash' }
}

export default function ReturnSplitPicker({ total = 0, value, onChange, by = 'sr' }) {
  const v = value || { mode: 'none' }
  const set = (patch) => onChange({ ...v, ...patch })
  const showMethod = v.mode === 'cash' || (v.mode === 'custom' && num(v.cash) > 0)
  const rest = Math.round((total - num(v.due) - num(v.cash)) * 100) / 100
  return (
    <div className="bg-amber-50 border border-amber-100 rounded-2xl p-3 space-y-2.5">
      <div>
        <p className="text-sm font-semibold text-gray-700">
          ফেরতের টাকা কীভাবে মেটানো হবে?
          <span className="text-gray-400 font-normal ml-1">{by === 'manager' ? '(SR-এর প্রস্তাব বদলাতে পারেন)' : '(ঐচ্ছিক — ম্যানেজার বদলাতে পারবেন)'}</span>
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {MODES.map(m => (
          <button key={m.value} type="button" onClick={() => set({ mode: m.value })}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all
              ${v.mode === m.value ? 'bg-amber-500 text-white border-amber-500' : 'bg-white border-gray-200 text-gray-600'}`}>
            {m.label}
          </button>
        ))}
      </div>
      {v.mode === 'custom' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs text-gray-500">বাকি থেকে কাটা (৳)
            <input type="number" min="0" value={v.due ?? ''} onChange={e => set({ due: e.target.value })}
              className="mt-1 w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-white" />
          </label>
          <label className="text-xs text-gray-500">নগদ ফেরত (৳)
            <input type="number" min="0" value={v.cash ?? ''} onChange={e => set({ cash: e.target.value })}
              className="mt-1 w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-white" />
          </label>
          {total > 0 && (
            <p className={`col-span-2 text-xs ${rest < -0.01 ? 'text-red-500' : 'text-gray-500'}`}>
              {rest < -0.01 ? 'যোগফল মূল্যের বেশি হয়ে গেছে।' : `বাকি ৳${rest.toLocaleString('bn-BD')} পরের বিক্রয়ে সমন্বয় হবে।`}
            </p>
          )}
        </div>
      )}
      {showMethod && (
        <label className="block text-xs text-gray-500">নগদ কোন মাধ্যমে ফেরত
          <select value={v.method || 'cash'} onChange={e => set({ method: e.target.value })}
            className="mt-1 w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-white">
            {METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </label>
      )}
      <p className="text-[11px] text-gray-400 flex items-start gap-1"><FiInfo className="mt-0.5 flex-shrink-0" />
        এটি শুধু প্রস্তাব। মাল হাতে আসার পর হিসাব বিভাগ ভালো/নষ্ট মাল দেখে চূড়ান্ত করবে।</p>
    </div>
  )
}
