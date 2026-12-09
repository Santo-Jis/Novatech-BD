import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { FiRefreshCw, FiCheckCircle, FiAlertTriangle, FiPower } from 'react-icons/fi'
import api from '../../api/axios'
import Button from '../../components/ui/Button'
import Input from '../../components/ui/Input'
import { ConfirmModal } from '../../components/ui/Modal'
import { useAuthStore } from '../../store/auth.store'
import { fmtBal, apiError, todayBD } from './accountingUtils'

// Accounting Phase 2 — অটো-পোস্টিং: সুইচ, ব্যর্থ পোস্টিং ও ক্যাশ বুকের সাথে মিলানো
const EVENT_LABEL = { sale: 'বিক্রয়', cash_entry: 'ক্যাশ এন্ট্রি' }
const ACCOUNT_LABEL = { cash: 'হাতে নগদ', bank: 'ব্যাংক', bkash: 'bKash', nagad: 'Nagad', rocket: 'Rocket', sr_holding: 'SR-এর হাতে নগদ' }

const Card = ({ title, children, right }) => (
  <section className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700 p-4">
    <div className="flex items-center justify-between mb-3">
      <h2 className="font-semibold text-gray-800 dark:text-gray-100">{title}</h2>{right}
    </div>
    {children}
  </section>
)

export default function AutoPosting() {
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'
  const [settings, setSettings] = useState(null)
  const [failures, setFailures] = useState([])
  const [recon, setRecon] = useState(null)
  const [date, setDate] = useState(todayBD())
  const [confirm, setConfirm] = useState(null) // 'enable' | 'disable'
  const [saving, setSaving] = useState(false)
  const [retrying, setRetrying] = useState('')

  const load = useCallback(async () => {
    try {
      const [s, f, r] = await Promise.all([
        api.get('/accounting/autopost/settings'),
        api.get('/accounting/autopost/failures'),
        api.get('/accounting/autopost/reconciliation'),
      ])
      setSettings(s.data.data); setFailures(f.data.data || []); setRecon(r.data.data)
      if (s.data.data?.go_live_date) setDate(s.data.data.go_live_date)
    } catch (e) { toast.error(apiError(e, 'তথ্য আনা যায়নি।')) }
  }, [])
  useEffect(() => { load() }, [load])

  const save = async (enable) => {
    setSaving(true)
    try {
      const { data } = await api.put('/accounting/autopost/settings', { auto_post_enabled: enable, go_live_date: date })
      toast.success(data.message || 'সংরক্ষিত')
      setConfirm(null); load()
    } catch (e) { toast.error(apiError(e)) }
    finally { setSaving(false) }
  }

  const retry = async (id) => {
    setRetrying(id)
    try { await api.post(`/accounting/autopost/failures/${id}/retry`); toast.success('জার্নাল পোস্ট হয়েছে।'); load() }
    catch (e) { toast.error(apiError(e)) }
    finally { setRetrying('') }
  }

  if (!settings) return <div className="py-16 text-center text-gray-400 text-sm">লোড হচ্ছে…</div>
  const on = settings.auto_post_enabled
  const locked = !!settings.auto_journals // অটো-জার্নাল শুরু হলে তারিখ বদলানো যায় না

  return (
    <div className="space-y-4 max-w-4xl">
      <Card title="অটো-পোস্টিং"
        right={<span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${on ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-500'}`}>{on ? 'চালু' : 'বন্ধ'}</span>}>
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">
          চালু করলে বিক্রয়, আদায় ও খরচ আপনা-আপনি জার্নালে যায় (আয়, ছাড়, VAT, পণ্যের খরচ, নগদ/ব্যাংক)। বন্ধ থাকলে আগের মতোই শুধু ম্যানুয়াল ভাউচার।
          <b> Go-live তারিখ</b> বা তার পরের লেনদেন জার্নালে যায়; আগের অবস্থা <b>ওপেনিং ব্যালেন্স</b> ভাউচারে দিন (তারিখ: Go-live-এর আগের দিন)।
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-44"><Input type="date" label="Go-live তারিখ" value={date} disabled={locked || !isAdmin} onChange={e => setDate(e.target.value)} /></div>
          {isAdmin && (on
            ? <Button variant="ghost" icon={<FiPower />} onClick={() => setConfirm('disable')}>বন্ধ করুন</Button>
            : <Button icon={<FiPower />} disabled={!date} onClick={() => setConfirm('enable')}>চালু করুন</Button>)}
        </div>
        {!isAdmin && <p className="text-xs text-amber-600 mt-2">সুইচ বদলাতে পারবেন শুধু admin।</p>}
        {locked && <p className="text-xs text-gray-400 mt-2">অটো-জার্নাল শুরু হয়ে গেছে ({settings.auto_journals}টি), তাই Go-live তারিখ আর বদলানো যায় না।</p>}
        {!on && locked && (
          <p className="text-xs text-amber-600 mt-2 flex items-start gap-1">
            <FiAlertTriangle className="mt-0.5 shrink-0" />বন্ধ থাকাকালীন লেনদেন আপনা-আপনি জার্নালে ওঠে না এবং পরে চালু করলেও পুরনোগুলো যোগ হয় না — নিচের মিলানোতে ফাঁক দেখা যাবে; সেগুলো ম্যানুয়াল ভাউচারে দিন।
          </p>
        )}
      </Card>

      <Card title="ক্যাশ বুকের সাথে মিলানো"
        right={<button onClick={load} className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500" title="রিফ্রেশ"><FiRefreshCw /></button>}>
        {!recon?.go_live_date ? (
          <p className="text-sm text-gray-400">Go-live তারিখ ঠিক হলে এখানে অটো-জার্নাল ও ক্যাশ বুকের তুলনা আসবে।</p>
        ) : (
          <>
            <p className="text-xs text-gray-400 mb-2">{recon.go_live_date} থেকে নেট চলাচল। অটো-জার্নাল ঠিক থাকলে পার্থক্য ০।</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-gray-400 border-b border-gray-100 dark:border-slate-700">
                  <th className="py-2">হিসাব</th><th className="text-right">জেনারেল লেজার</th><th className="text-right">ক্যাশ বুক</th><th className="text-right">পার্থক্য</th>
                </tr></thead>
                <tbody>
                  {recon.rows.length === 0 && <tr><td colSpan={4} className="py-4 text-center text-gray-400">এখনও কোনো লেনদেন নেই।</td></tr>}
                  {recon.rows.map(r => (
                    <tr key={r.account} className="border-b border-gray-50 dark:border-slate-700/50">
                      <td className="py-2">{ACCOUNT_LABEL[r.account] || r.account}</td>
                      <td className="text-right tabular-nums">{fmtBal(r.gl_net)}</td>
                      <td className="text-right tabular-nums">{fmtBal(r.cash_book_net)}</td>
                      <td className={`text-right tabular-nums font-semibold ${r.difference === 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                        {r.difference === 0 ? <span className="inline-flex items-center gap-1"><FiCheckCircle />মিলেছে</span> : fmtBal(r.difference)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      <Card title={`ব্যর্থ পোস্টিং (${failures.length})`}>
        {failures.length === 0 ? (
          <p className="text-sm text-gray-400">কোনো ব্যর্থ পোস্টিং নেই। 👍</p>
        ) : (
          <>
            <p className="text-xs text-gray-400 mb-2">মূল লেনদেন (বিক্রয়/আদায়/খরচ) ঠিকই সম্পন্ন হয়েছে; শুধু জার্নালটি হয়নি। কারণ ঠিক করে (যেমন পিরিয়ড খোলা, অ্যাকাউন্ট সক্রিয় করা) "আবার চেষ্টা" চাপুন।</p>
            <div className="space-y-2">
              {failures.map(f => (
                <div key={f.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-100 dark:border-amber-900/40 bg-amber-50/50 dark:bg-amber-900/10 p-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-gray-800 dark:text-gray-100">
                      {EVENT_LABEL[f.event] || f.event} <span className="text-xs text-gray-400 font-normal">{f.source_table}/{String(f.source_id).slice(0, 8)}…</span>
                    </div>
                    <div className="text-xs text-red-600 break-words">{f.error_message}</div>
                    <div className="text-[11px] text-gray-400">চেষ্টা {f.attempts} বার · {new Date(f.last_attempt_at).toLocaleString('bn-BD')}</div>
                  </div>
                  <Button size="sm" variant="ghost" loading={retrying === f.id} onClick={() => retry(f.id)}>আবার চেষ্টা</Button>
                </div>
              ))}
            </div>
          </>
        )}
      </Card>

      <ConfirmModal isOpen={confirm === 'enable'} onClose={() => setConfirm(null)}
        title="অটো-পোস্টিং চালু করবেন?" confirmLabel={saving ? 'অপেক্ষা করুন…' : 'চালু করুন'} onConfirm={() => save(true)}
        message={`${date} তারিখ থেকে বিক্রয়, আদায় ও খরচ আপনা-আপনি জার্নালে যাবে। Go-live তারিখ একবার জার্নাল তৈরি হলে আর বদলানো যায় না। এর আগে ওপেনিং ব্যালেন্স ভাউচার দিয়েছেন তো?`} />
      <ConfirmModal isOpen={confirm === 'disable'} onClose={() => setConfirm(null)} danger
        title="অটো-পোস্টিং বন্ধ করবেন?" confirmLabel={saving ? 'অপেক্ষা করুন…' : 'বন্ধ করুন'} onConfirm={() => save(false)}
        message="বন্ধ থাকাকালীন লেনদেন জার্নালে উঠবে না এবং পরে চালু করলেও পুরনোগুলো আপনা-আপনি যোগ হবে না। আগের জার্নালগুলো অক্ষত থাকবে।" />
    </div>
  )
}
