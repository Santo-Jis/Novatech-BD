import { useState, useEffect, useCallback } from 'react'
import api from '../../api/axios'
import { Card } from '../../components/ui/Badge'
import Button from '../../components/ui/Button'
import Input from '../../components/ui/Input'
import toast from 'react-hot-toast'
import { FiSave, FiPlus, FiTrash2 } from 'react-icons/fi'
import AdminCreditSettings from './AdminCreditSettings'
import ProductCommissionRates from './ProductCommissionRates'

export default function AdminSettings() {
  const [settings,        setSettings]        = useState({})
  const [grouped,         setGrouped]         = useState({})
  const [holidays,        setHolidays]        = useState([])
  const [loading,         setLoading]         = useState(true)
  const [saving,          setSaving]          = useState(false)
  const [newHoliday,      setNewHoliday]      = useState('')
  // ── Commission Slabs ────────────────────────────────────────
  const [commSlabs,       setCommSlabs]       = useState([])
  const [commLoading,     setCommLoading]     = useState(false)
  const [commSaving,      setCommSaving]      = useState(false)

  // ── SR ভিত্তিক আলাদা কমিশন রেট ─────────────────────────────
  // rate: সার্ভারে সেভ করা মান (null = কোম্পানির স্ল্যাব), draft: ইনপুট বক্সের লেখা
  const [srRates,         setSrRates]         = useState([])
  const [srLoading,       setSrLoading]       = useState(false)
  const [srSavingId,      setSrSavingId]      = useState(null)

  // ── Settings লোড ────────────────────────────────────────────
  useEffect(() => {
    api.get('/admin/settings').then(res => {
      const s = {}
      res.data.data.forEach(item => { s[item.key] = item.value })
      setSettings(s)
      if (res.data.grouped) setGrouped(res.data.grouped)
      try { setHolidays(JSON.parse(s.holidays || '[]')) } catch { setHolidays([]) }
    }).finally(() => setLoading(false))
  }, [])

  // ── Commission Settings লোড ─────────────────────────────────
  const loadCommSettings = useCallback(async () => {
    setCommLoading(true)
    try {
      const res = await api.get('/commission/settings')
      setCommSlabs(res.data.data || [])
    } catch { /* silent */ }
    finally { setCommLoading(false) }
  }, [])

  useEffect(() => { loadCommSettings() }, [loadCommSettings])

  const loadSrRates = useCallback(async () => {
    setSrLoading(true)
    try {
      const res = await api.get('/commission/worker-rates')
      setSrRates((res.data.data || []).map(r => ({ ...r, draft: r.rate === null ? '' : String(r.rate) })))
    } catch { /* silent — শুধু admin/accountant দেখতে পায় */ }
    finally { setSrLoading(false) }
  }, [])

  useEffect(() => { loadSrRates() }, [loadSrRates])

  // rate = সংখ্যা (সেট করো) অথবা null (কোম্পানির স্ল্যাবে ফিরে যাও)
  const saveSrRate = async (id, rate) => {
    setSrSavingId(id)
    try {
      const res = await api.put(`/commission/worker-rates/${id}`, { rate })
      toast.success(res.data.message || 'সেভ হয়েছে। ✅')
      setSrRates(prev => prev.map(r => r.id === id
        ? { ...r, rate, draft: rate === null ? '' : String(rate) }
        : r))
    } catch (err) {
      toast.error(err?.response?.data?.message || 'সমস্যা হয়েছে।')
    } finally { setSrSavingId(null) }
  }

  const set = (key, val) => setSettings(prev => ({ ...prev, [key]: val }))

  // ── Main Settings সেভ ───────────────────────────────────────
  const save = async () => {
    setSaving(true)
    try {
      const settingsArray = Object.entries(settings).map(([key, value]) => ({ key, value }))
      settingsArray.push({ key: 'holidays', value: JSON.stringify(holidays) })
      await api.put('/admin/settings', { settings: settingsArray })
      toast.success('সেটিংস সেভ হয়েছে।')
    } catch { toast.error('সমস্যা হয়েছে।') }
    finally { setSaving(false) }
  }

  const addHoliday = () => {
    if (!newHoliday) return
    setHolidays(prev => [...new Set([...prev, newHoliday])].sort())
    setNewHoliday('')
  }

  // ── Commission Slab সেভ ─────────────────────────────────────
  const saveCommSlabs = async () => {
    if (commSlabs.length === 0) return
    setCommSaving(true)
    try {
      await api.put('/commission/settings', { slabs: commSlabs })
      toast.success('কমিশন স্ল্যাব সেভ হয়েছে। ✅')
    } catch (err) {
      // ✅ FIX: backend-এর নির্দিষ্ট validation message (যেমন গ্যাপ/overlap
      // ধরা পড়লে) আগে জেনেরিক "সমস্যা হয়েছে"-এ চাপা পড়ে যেত — Admin জানতেই
      // পারতেন না ঠিক কোন রেঞ্জে সমস্যা হয়েছে।
      toast.error(err?.response?.data?.message || 'সমস্যা হয়েছে।')
    }
    finally { setCommSaving(false) }
  }

  if (loading) return <div className="h-96 bg-white rounded-2xl animate-pulse" />

  return (
    <div className="max-w-2xl space-y-5 animate-fade-in">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-800">সিস্টেম সেটিংস</h1>
        <Button onClick={save} loading={saving} icon={<FiSave />}>সেভ করুন</Button>
      </div>

      {/* Attendance */}
      <Card title="হাজিরা সেটিংস">
        <div className="grid grid-cols-2 gap-3">
          <Input label="চেক-ইন শুরু" type="time" value={settings.attendance_checkin_start || '09:00'}
            onChange={e => set('attendance_checkin_start', e.target.value)} />
          <Input label="লেট শুরু" type="time" value={settings.attendance_checkin_end || '10:00'}
            onChange={e => set('attendance_checkin_end', e.target.value)} />
          <Input label="পপআপ বন্ধ" type="time" value={settings.attendance_popup_cutoff || '14:30'}
            onChange={e => set('attendance_popup_cutoff', e.target.value)} />
          <Input label="চেক-আউট সময়" type="time" value={settings.attendance_checkout_time || '20:30'}
            onChange={e => set('attendance_checkout_time', e.target.value)} />
          <Input label="লেট কর্তন (মিনিট)" type="number" value={settings.late_deduction_interval || '10'}
            onChange={e => set('late_deduction_interval', e.target.value)}
            hint="প্রতি কত মিনিটে ১ ঘণ্টার বেতন কাটবে" />
        </div>
      </Card>

      {/* OTP & GPS */}
      <Card title="OTP ও GPS সেটিংস">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">OTP বাধ্যতামূলক</label>
            <div className="flex gap-3">
              {['true', 'false'].map(v => (
                <label key={v} className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="otp" value={v}
                    checked={settings.otp_required === v}
                    onChange={() => set('otp_required', v)}
                    className="accent-primary"
                  />
                  <span className="text-sm">{v === 'true' ? 'চালু' : 'বন্ধ'}</span>
                </label>
              ))}
            </div>
          </div>
          <Input label="OTP মেয়াদ (মিনিট)" type="number" value={settings.otp_expiry_minutes || '10'}
            onChange={e => set('otp_expiry_minutes', e.target.value)} />
          <Input label="GPS রেডিয়াস (মিটার)" type="number" value={settings.location_check_radius || '5'}
            onChange={e => set('location_check_radius', e.target.value)} />
          <div className="col-span-2 border-t border-gray-100 pt-3">
            <p className="text-sm font-semibold text-gray-800 mb-2">কম নগদে ছাড় (কাস্টমার বিলের চেয়ে কম দিলে)</p>
            <div className="flex gap-3 mb-1">
              {['true', 'false'].map(v => (
                <label key={v} className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="short_discount_enabled" value={v}
                    checked={(settings.short_discount_enabled || 'false') === v}
                    onChange={() => set('short_discount_enabled', v)} className="accent-primary" />
                  <span className="text-sm">{v === 'true' ? 'চালু' : 'বন্ধ'}</span>
                </label>
              ))}
            </div>
            <p className="text-xs text-gray-400">SR ছাড় বেছে নিলে ম্যানেজার অনুমোদন দেবে। অফার/প্রমো কোড থাকা বিক্রিতে ছাড় চলে না।</p>
          </div>
          <div className="col-span-2">
            <Input label="রাউন্ড অঙ্কের ধাপ (৳) — ০ = এই নিয়ম বন্ধ" type="number" min="0" value={settings.short_discount_round_step ?? '50'}
              onChange={e => set('short_discount_round_step', e.target.value)} />
            <p className="text-xs text-gray-400 mt-1">বিলকে শুধু নিচের নিকটতম এই ধাপের গুণিতক পর্যন্ত নামানো যাবে। ৫০ হলে: ৪০৫০ → কোনো ছাড় নয়, ৪০৭০ → সর্বোচ্চ ২০, ৪০৯৯ → সর্বোচ্চ ৪৯।</p>
          </div>
          <div className="col-span-2">
            <Input label="অতিরিক্ত ফ্ল্যাট সীমা (৳, প্রতি বিক্রিতে) — ০ = নেই" type="number" min="0" value={settings.max_short_discount || '0'}
              onChange={e => set('max_short_discount', e.target.value)} />
          </div>
          <div className="col-span-2">
            <Input label="বিলের সর্বোচ্চ কত % (০ = এই সীমা নেই)" type="number" min="0" max="100" value={settings.max_short_discount_pct ?? '1'}
              onChange={e => set('max_short_discount_pct', e.target.value)} />
            <p className="text-xs text-gray-400 mt-1">বিল যত ছোট, ছাড়ও তত ছোট। ১% হলে: ৪০৪০ টাকার বিলে সর্বোচ্চ ৪০, ১০৪০ টাকার বিলে সর্বোচ্চ ১০। রাউন্ড-অঙ্ক নিয়ম, ফ্ল্যাট সীমা আর % সীমা — তিনটার ছোটটাই খাটে (পূর্ণ টাকায় নিচে)।</p>
          </div>
          <div className="col-span-2">
            <Input label="ছাড় সর্বোচ্চ কত % লাভ থেকে (প্রতি বিক্রির লাভের)" type="number" min="0" max="100" value={settings.short_discount_profit_share_pct || '50'}
              onChange={e => set('short_discount_profit_share_pct', e.target.value)} />
            <p className="text-xs text-gray-400 mt-1">পুরো বিলের মোট লাভের (সব পণ্য মিলিয়ে গড়) এর বেশি % ছাড় হতে পারবে না। এই হিসাব শুধু সার্ভারে হয়; লাভের অঙ্ক SR বা ম্যানেজার কাউকে দেখানো হয় না। কোনো পণ্যের ক্রয়মূল্য না থাকলে এই সীমা খাটে না, শুধু উপরের সীমাগুলো খাটে।</p>
          </div>
        </div>
      </Card>

      {/* Weekly Off */}
      <Card title="সাপ্তাহিক ছুটি (গ্লোবাল)">
        <div className="space-y-2">
          <p className="text-xs text-gray-400">এই সেটিং সব টিমের জন্য ডিফল্ট। টিম-ভিত্তিক আলাদা ছুটি সেট করতে টিম ম্যানেজমেন্ট পেজে যান।</p>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">সাপ্তাহিক ছুটির দিন</label>
            <select
              value={settings.weekly_off_day ?? '5'}
              onChange={e => set('weekly_off_day', e.target.value)}
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:border-primary"
            >
              <option value="0">রবিবার</option>
              <option value="1">সোমবার</option>
              <option value="2">মঙ্গলবার</option>
              <option value="3">বুধবার</option>
              <option value="4">বৃহস্পতিবার</option>
              <option value="5">শুক্রবার</option>
              <option value="6">শনিবার</option>
            </select>
          </div>
        </div>
      </Card>

      {/* Holidays */}
      <Card title="সরকারি ছুটির তালিকা">
        <div className="flex gap-2 mb-3">
          <Input type="date" value={newHoliday} onChange={e => setNewHoliday(e.target.value)} className="flex-1" />
          <Button onClick={addHoliday} icon={<FiPlus />} size="sm">যোগ করুন</Button>
        </div>
        <div className="space-y-2 max-h-48 overflow-y-auto">
          {holidays.length === 0 ? (
            <p className="text-sm text-gray-400 text-center py-4">কোনো ছুটি নেই।</p>
          ) : holidays.map(h => (
            <div key={h} className="flex items-center justify-between px-3 py-2 bg-gray-50 rounded-lg">
              <span className="text-sm">{new Date(h).toLocaleDateString('bn-BD', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</span>
              <button onClick={() => setHolidays(prev => prev.filter(d => d !== h))}
                className="text-red-400 hover:text-red-600">
                <FiTrash2 className="text-sm" />
              </button>
            </div>
          ))}
        </div>
      </Card>

      {/* Company */}
      <Card title="কোম্পানি তথ্য">
        <div className="grid grid-cols-1 gap-3">
          <Input label="কোম্পানির নাম" value={settings.company_name || ''}
            onChange={e => set('company_name', e.target.value)} />
          <Input label="ঠিকানা" value={settings.company_address || ''}
            onChange={e => set('company_address', e.target.value)} />
          <Input label="ফোন" value={settings.company_phone || ''}
            onChange={e => set('company_phone', e.target.value)} />
          <Input label="ইমেইল" type="email" value={settings.company_email || ''}
            onChange={e => set('company_email', e.target.value)} />
        </div>
      </Card>

      {/* VAT */}
      <Card title="ভ্যাট / GST সেটিংস">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">ভ্যাট সিস্টেম</label>
            <div className="flex gap-3">
              {['true','false'].map(v => (
                <label key={v} className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="vat_enabled" value={v}
                    checked={settings.vat_enabled === v}
                    onChange={() => set('vat_enabled', v)}
                    className="accent-primary"
                  />
                  <span className="text-sm dark:text-gray-300">{v === 'true' ? 'চালু' : 'বন্ধ'}</span>
                </label>
              ))}
            </div>
          </div>
          <Input label="ডিফল্ট ভ্যাট হার (%)" type="number" value={settings.default_vat_rate || '0'}
            onChange={e => set('default_vat_rate', e.target.value)} />
          <Input label="সর্বোচ্চ ডিসকাউন্ট (%)" type="number" value={settings.max_discount_percent || '20'}
            onChange={e => set('max_discount_percent', e.target.value)} />
        </div>
      </Card>

      {/* SMS Template */}
      <Card title="SMS টেমপ্লেট">
        <div className="space-y-3">
          <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl p-3 text-xs text-blue-700">
            ব্যবহারযোগ্য ভ্যারিয়েবল: <code className="font-mono bg-blue-100 px-1 rounded">{"{shop}"}</code> <code className="font-mono bg-blue-100 px-1 rounded">{"{product}"}</code> <code className="font-mono bg-blue-100 px-1 rounded">{"{qty}"}</code> <code className="font-mono bg-blue-100 px-1 rounded">{"{total}"}</code> <code className="font-mono bg-blue-100 px-1 rounded">{"{otp_line}"}</code>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">বিল SMS টেমপ্লেট</label>
            <textarea rows={5}
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:border-primary font-mono resize-none"
              value={settings.sms_bill_template || 'ZovoriX\nদোকান: {shop}\nপণ্য: {product} x {qty} পিস\nডিসকাউন্ট: {disc}%\nমোট: {total}\n{otp_line}'}
              onChange={e => set('sms_bill_template', e.target.value)}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">লেট অ্যালার্ট বার্তা</label>
            <textarea rows={2}
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:border-primary resize-none"
              value={settings.sms_late_template || 'ZovoriX: আপনি এই মাসে ৩ বার দেরিতে উপস্থিত হয়েছেন।'}
              onChange={e => set('sms_late_template', e.target.value)}
            />
          </div>
        </div>
      </Card>

      {/* ✅ Commission Slab Settings (নতুন) */}
      <Card title="কমিশন স্ল্যাব সেটিংস">
        <div className="space-y-3">
          <p className="text-xs text-gray-400">
            SR-এর মাসিক বিক্রয় (৳) অনুযায়ী কমিশন শতাংশ নির্ধারণ করুন। সর্বোচ্চ খালি রাখলে সেটি "এর উপরে সব" বোঝাবে।
          </p>
          {commLoading ? (
            <div className="space-y-2">
              {[...Array(3)].map((_,i) => <div key={i} className="h-12 bg-gray-100 rounded-xl animate-pulse" />)}
            </div>
          ) : (
            <>
              {/* Header */}
              {commSlabs.length > 0 && (
                <div className="grid grid-cols-10 gap-2 px-1">
                  <p className="col-span-4 text-xs text-gray-500 font-medium">সর্বনিম্ন বিক্রয় (৳)</p>
                  <p className="col-span-3 text-xs text-gray-500 font-medium">সর্বোচ্চ (৳)</p>
                  <p className="col-span-2 text-xs text-gray-500 font-medium">হার (%)</p>
                  <p className="col-span-1"></p>
                </div>
              )}
              <div className="space-y-2">
                {commSlabs.map((slab, i) => (
                  <div key={i} className="grid grid-cols-10 gap-2 items-center">
                    <input
                      type="number" placeholder="০"
                      value={slab.slab_min ?? ''}
                      onChange={e => setCommSlabs(prev => prev.map((s, j) => j === i ? { ...s, slab_min: e.target.value } : s))}
                      className="col-span-4 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-primary"
                    />
                    <input
                      type="number" placeholder="সীমাহীন"
                      value={slab.slab_max ?? ''}
                      onChange={e => setCommSlabs(prev => prev.map((s, j) => j === i ? { ...s, slab_max: e.target.value } : s))}
                      className="col-span-3 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-primary"
                    />
                    <input
                      type="number" placeholder="%"
                      value={slab.rate ?? ''}
                      onChange={e => setCommSlabs(prev => prev.map((s, j) => j === i ? { ...s, rate: e.target.value } : s))}
                      className="col-span-2 border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-primary"
                    />
                    <button
                      onClick={() => setCommSlabs(prev => prev.filter((_, j) => j !== i))}
                      className="col-span-1 p-2 rounded-xl bg-red-50 text-red-500 hover:bg-red-100 flex items-center justify-center"
                    >
                      <FiTrash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex gap-2 pt-1">
                <button
                  onClick={() => setCommSlabs(prev => [...prev, { slab_min: '', slab_max: '', rate: '' }])}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gray-100 text-gray-600 text-sm hover:bg-gray-200"
                >
                  <FiPlus size={13} /> স্ল্যাব যোগ করুন
                </button>
                <button
                  onClick={saveCommSlabs}
                  disabled={commSaving || commSlabs.length === 0}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary text-white text-sm font-semibold disabled:opacity-60"
                >
                  {commSaving
                    ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    : <FiSave size={13} />}
                  স্ল্যাব সেভ করুন
                </button>
              </div>
            </>
          )}
        </div>
      </Card>

      {/* ✅ SR ভিত্তিক আলাদা কমিশন রেট */}
      <Card title="SR ভিত্তিক কমিশন রেট">
        <div className="space-y-3">
          <p className="text-xs text-gray-500">
            কোনো SR-এর জন্য নির্দিষ্ট শতাংশ (%) দিলে সে সব বিক্রয়ে সেই হারেই কমিশন পাবে, স্ল্যাব প্রযোজ্য হবে না।
            ঘর খালি থাকলে সে কোম্পানির স্ল্যাব অনুযায়ী পাবে। (নির্দিষ্ট প্রডাক্টে আলাদা রেট থাকলে নিচের "প্রডাক্ট ভিত্তিক কমিশন রেট" আগে প্রযোজ্য।) নতুন রেট পরের বিক্রয় থেকে কার্যকর হয়;
            আগে পরিশোধ হয়ে যাওয়া দিনের কমিশন বদলায় না।
          </p>
          {srLoading ? (
            <div className="space-y-2">
              {[...Array(3)].map((_, i) => <div key={i} className="h-14 bg-gray-100 rounded-xl animate-pulse" />)}
            </div>
          ) : srRates.length === 0 ? (
            <p className="text-sm text-gray-400 py-4 text-center">কোনো SR পাওয়া যায়নি।</p>
          ) : (
            <div className="space-y-2">
              {srRates.map(r => {
                const draftNum  = r.draft === '' ? null : Number(r.draft)
                const invalid   = draftNum !== null && (!Number.isFinite(draftNum) || draftNum < 0 || draftNum > 100)
                const changed   = draftNum !== r.rate
                const saving    = srSavingId === r.id
                return (
                  <div key={r.id} className="flex items-center gap-2 p-2.5 rounded-xl border border-gray-200 bg-white">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-gray-800 truncate">
                        {r.name}
                        {r.status !== 'active' && <span className="ml-1.5 text-[11px] font-normal text-gray-400">(নিষ্ক্রিয়)</span>}
                      </p>
                      <p className="text-xs text-gray-500">
                        {r.rate === null ? 'স্ল্যাব অনুযায়ী' : `নির্দিষ্ট ${r.rate}%`}
                        {r.employee_code ? ` · ${r.employee_code}` : ''}
                      </p>
                    </div>
                    <div className="relative w-24 flex-shrink-0">
                      <input
                        type="number" inputMode="decimal" min="0" max="100" step="0.1"
                        aria-label={`${r.name} এর কমিশন রেট`}
                        placeholder="স্ল্যাব"
                        value={r.draft}
                        onChange={e => setSrRates(prev => prev.map(x => x.id === r.id ? { ...x, draft: e.target.value } : x))}
                        className={`w-full border rounded-xl pl-3 pr-7 py-2 text-sm focus:outline-none focus:border-primary ${invalid ? 'border-red-400' : 'border-gray-200'}`}
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-400">%</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => saveSrRate(r.id, draftNum)}
                      disabled={!changed || invalid || saving}
                      className="flex-shrink-0 h-10 px-3 rounded-xl bg-primary text-white text-sm font-semibold disabled:opacity-40 flex items-center gap-1"
                    >
                      {saving
                        ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                        : <FiSave size={13} />}
                      সেভ
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </Card>

      {/* ✅ SR × প্রডাক্ট ভিত্তিক কমিশন রেট */}
      <ProductCommissionRates />

      {/* Credit Alert Settings */}
      <AdminCreditSettings />

      {/* Default Credit Limit */}
      <Card title="নতুন কাস্টমারের ডিফল্ট ক্রেডিট লিমিট">
        <div className="space-y-3">
          <p className="text-xs text-gray-400">নতুন কাস্টমার তৈরির সময় এই পরিমাণ credit limit স্বয়ংক্রিয়ভাবে সেট হবে।</p>
          <Input
            label="ডিফল্ট ক্রেডিট লিমিট (৳)"
            type="number"
            value={settings.default_credit_limit || '0'}
            onChange={e => set('default_credit_limit', e.target.value)}
            hint="০ = কোনো বাকি নেই, Manager সেট করবে"
          />
        </div>
      </Card>

      <div className="flex justify-end">
        <Button onClick={save} loading={saving} icon={<FiSave />} size="lg">সব সেটিংস সেভ করুন</Button>
      </div>
    </div>
  )
}
