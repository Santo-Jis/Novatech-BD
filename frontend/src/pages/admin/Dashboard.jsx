import { useState, useEffect, useRef } from 'react'
import FreeCashCard from '../../components/FreeCashCard'
import { useNavigate } from 'react-router-dom'
import api from '../../api/axios'
import toast from 'react-hot-toast'
import { KPICard, Card } from '../../components/ui/Badge'
import Badge from '../../components/ui/Badge'
import { SalesChart, AttendancePieChart } from '../../components/charts/Charts'
import { DetailModal, fmtMoney, fmtNum } from '../../components/healthUi'
import BroadcastEmailModal from '../../components/BroadcastEmailModal'
import CommissionSummaryCard from '../../components/CommissionSummaryCard'

// পুরোনো বিস্তারিত কার্ড — এখন "বিস্তারিত বিশ্লেষণ" ভাঁজের ভেতরে, খুললে তবেই লোড হয়
import SeatUsage from '../../components/SeatUsage'
import ActionListCard from '../../components/ActionListCard'
import TargetPlanCard from '../../components/TargetPlanCard'
import FinanceHealthCard from '../../components/FinanceHealthCard'
import InventoryHealthCard from '../../components/InventoryHealthCard'
import CustomerInsightsCard from '../../components/CustomerInsightsCard'
import SrIntegrityCard from '../../components/SrIntegrityCard'
import VisitPlanCard from '../../components/VisitPlanCard'
import PurchasePlanCard from '../../components/PurchasePlanCard'
import SeasonalityCard from '../../components/SeasonalityCard'
import ReceivablesHealthCard from '../../components/ReceivablesHealthCard'
import PayablesCard from '../../components/PayablesCard'
import SrPerformanceCard from '../../components/SrPerformanceCard'

import {
  FiRefreshCw, FiChevronRight, FiChevronDown, FiUserPlus, FiCheckSquare,
  FiBarChart2, FiSettings, FiMail, FiTruck, FiAlertTriangle, FiCheckCircle,
} from 'react-icons/fi'

// ============================================================
// AdminDashboard — v3 (নতুন তথ্য-কাঠামো)
// ─────────────────────────────────────────────────────────────
// আগের ভার্সনে ~২০টা কার্ড ও ~২৩টা API কল একসাথে চলতো, আর আজকের বিক্রি/নীট আয়
// ছিল ১৩টা কার্ডের নিচে। এখন:
//  • ওপরে "এখনই করতে হবে" — সব জরুরি বিষয় এক বক্সে, টাকার অঙ্কসহ, জরুরি আগে।
//  • তারপর ১–৭ ক্রমে সেকশন: আজকের অবস্থা → মাসের লক্ষ্য → টাকার হিসাব →
//    স্টক ও ক্রয় → দোকান ও SR → আজকের ভিজিট → দ্রুত কাজ।
//  • প্রতিটা এন্ডপয়েন্ট একবারই ফেচ হয় এবং আলাদাভাবে ব্যর্থ হতে পারে
//    (একটা ব্যর্থ হলে বাকিরা চুপচাপ ০ দেখায় না — আগে Promise.all-এ তাই হতো)।
//  • রিফ্রেশ বাটন এখন সবকিছু (কার্ডসহ) আবার আনে।
//  • ডার্ক মোড, বাংলা সংখ্যা (bn-BD), ৪৪px টাচ-টার্গেট।
//  • ট্রেন্ড চার্ট/AI ইনসাইট/শীর্ষ তালিকা/কমিশন → "ট্রেন্ড ও র‍্যাঙ্কিং" ভাঁজে।
//  • আগের সব বিস্তারিত কার্ড (টার্গেট প্রয়োগ, ঋতু, ইত্যাদি) → "বিস্তারিত বিশ্লেষণ" ভাঁজে।
//  ব্যাকএন্ড অপরিবর্তিত — সব এন্ডপয়েন্ট আগে থেকেই ছিল।
// ============================================================

// ---------- তারিখ হেল্পার ----------
// ⚠️ toISOString() UTC দেয় — ঢাকায় (UTC+6) রাত ১২টা–ভোর ৬টায় তারিখ এক দিন পিছিয়ে যেত
// (যেমন মাসের ১ তারিখ → আগের মাসের ৩০)। তাই ডিভাইসের স্থানীয় তারিখ নেওয়া হয়।
const pad2 = (n) => String(n).padStart(2, '0')
const toISO = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`

// 'YYYY-MM-DD' → স্থানীয় Date
const fromISO = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d) }

// custom = { from, to } — "তারিখ" ট্যাবে মালিকের বেছে নেওয়া নির্দিষ্ট সময়কাল
function rangeDates(range, custom) {
  if (range === 'custom' && custom?.from && custom?.to) return { from: custom.from, to: custom.to }
  const t = new Date()
  if (range === 'today') return { from: toISO(t), to: toISO(t) }
  if (range === 'week') {
    const from = new Date(t); from.setDate(from.getDate() - 6)
    return { from: toISO(from), to: toISO(t) }
  }
  return { from: toISO(new Date(t.getFullYear(), t.getMonth(), 1)), to: toISO(t) }
}

// আগের সমতুল্য পিরিয়ড — trend % বের করার জন্য
function prevRangeDates(range, custom) {
  if (range === 'custom' && custom?.from && custom?.to) {
    // একই দৈর্ঘ্যের ঠিক আগের সময়কাল (যেমন ৫–১১ তারিখ হলে ২৮ নভেম্বর–৪ ডিসেম্বর)
    const f = fromISO(custom.from), t2 = fromISO(custom.to)
    const n = Math.round((t2 - f) / 86400000) + 1
    const pTo = new Date(f); pTo.setDate(pTo.getDate() - 1)
    const pFrom = new Date(pTo); pFrom.setDate(pFrom.getDate() - (n - 1))
    return { from: toISO(pFrom), to: toISO(pTo) }
  }
  const t = new Date()
  if (range === 'today') {
    const y = new Date(t); y.setDate(y.getDate() - 1)
    return { from: toISO(y), to: toISO(y) }
  }
  if (range === 'week') {
    const to = new Date(t);   to.setDate(to.getDate() - 7)
    const from = new Date(t); from.setDate(from.getDate() - 13)
    return { from: toISO(from), to: toISO(to) }
  }
  const dayNum = t.getDate()
  const prevMonthFirst   = new Date(t.getFullYear(), t.getMonth() - 1, 1)
  const prevMonthLastDay = new Date(t.getFullYear(), t.getMonth(), 0).getDate()
  const prevMonthTo      = new Date(t.getFullYear(), t.getMonth() - 1, Math.min(dayNum, prevMonthLastDay))
  return { from: toISO(prevMonthFirst), to: toISO(prevMonthTo) }
}

// বিক্রয় ট্রেন্ড চার্ট — সবসময় মাল্টি-ডে ভিউ
function chartDates(range, custom) {
  if (range === 'custom' && custom?.from && custom?.to) {
    // নির্বাচিত সময়কাল, তবে চার্টে সর্বোচ্চ শেষ ৬০ দিন
    const end = fromISO(custom.to)
    const limit = new Date(end); limit.setDate(limit.getDate() - 59)
    const start = fromISO(custom.from)
    return { from: toISO(start < limit ? limit : start), to: custom.to }
  }
  const t = new Date()
  const days = range === 'today' ? 7 : range === 'week' ? 14 : 30
  const from = new Date(t); from.setDate(from.getDate() - (days - 1))
  return { from: toISO(from), to: toISO(t) }
}

const RANGE_OPTIONS = [
  { key: 'today', label: 'আজ',        title: 'আজকের অবস্থা',      trendLabel: 'গতকালের তুলনায়' },
  { key: 'week',  label: 'এই সপ্তাহ', title: 'এই সপ্তাহের অবস্থা', trendLabel: 'আগের সপ্তাহের তুলনায়' },
  { key: 'month', label: 'এই মাস',    title: 'এই মাসের অবস্থা',    trendLabel: 'গত মাসের একই সময়ের তুলনায়' },
  { key: 'custom', label: 'তারিখ',     title: 'নির্বাচিত সময়ের অবস্থা', trendLabel: 'আগের সমান সময়ের তুলনায়' },
]

// prev===null মানে তুলনার ঐতিহাসিক ডেটা নেই — trend লুকানো থাকবে, আন্দাজি সংখ্যা নয়
// ⚠️ ভাগ |prev| দিয়ে: আগে prev নেগেটিভ হলে (যেমন গত মাসে লোকসান −২,৬৫০ → এ মাসে লাভ
// +৪,২৮৭) চিহ্ন উল্টে "↓ ২৬২%" দেখাত, অথচ আসলে উন্নতি হয়েছে।
function pctChange(cur, prev) {
  if (prev === null || prev === undefined) return null
  if (prev === 0) return cur > 0 ? 100 : cur < 0 ? -100 : null
  return Math.round(((cur - prev) / Math.abs(prev)) * 100)
}

const num = (v) => parseFloat(v || 0) || 0

// ---------- ডেটা হুক: প্রতিটা এন্ডপয়েন্ট আলাদা, একটা ব্যর্থ হলে বাকিরা অক্ষত ----------
function useEndpoint(url, params, nonce = 0) {
  const [s, setS] = useState({ data: null, loading: true, failed: false })
  const key = JSON.stringify(params || {})
  useEffect(() => {
    let alive = true
    setS(p => ({ ...p, loading: true, failed: false })) // আগের ডেটা রেখে — ঝিলিক নেই
    api.get(url, { params })
      .then(r => { if (alive) setS({ data: r.data?.data ?? null, loading: false, failed: false }) })
      .catch(() => { if (alive) setS({ data: null, loading: false, failed: true }) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, key, nonce])
  return s
}

// ============================================================
// মূল পেজ
// ============================================================
export default function AdminDashboard() {
  const navigate = useNavigate()

  const [range, setRange]                 = useState('today')
  // "তারিখ" ট্যাব: ডিফল্ট = এই মাসের ১ তারিখ → আজ
  const [custom, setCustom]               = useState(() => ({ from: toISO(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), to: toISO(new Date()) }))
  const todayIso = toISO(new Date())
  const onCustomFrom = (v) => { if (v) setCustom(c => ({ from: v, to: c.to < v ? v : c.to })) }
  const onCustomTo   = (v) => { if (v) setCustom(c => ({ from: c.from > v ? v : c.from, to: v })) }
  const [nonce, setNonce]                 = useState(0)       // রিফ্রেশ কী — বাড়লে সবাই আবার ফেচ করে
  const [broadcastOpen, setBroadcastOpen] = useState(false)
  const [detail, setDetail]               = useState(null)    // DetailModal type
  const [moreOpen, setMoreOpen]           = useState(false)
  const [legacyOpen, setLegacyOpen]       = useState(false)
  const legacyRef = useRef(null)

  const cur  = rangeDates(range, custom)
  const prev = prevRangeDates(range, custom)
  const meta = RANGE_OPTIONS.find(r => r.key === range)

  const stats    = useEndpoint('/admin/stats', cur, nonce)
  const prevStat = useEndpoint('/admin/stats', prev, nonce)
  const seatsRes = useEndpoint('/employees/seats', null, nonce)
  const promoRes = useEndpoint('/promotions/dashboard-summary', null, nonce)
  const recv     = useEndpoint('/reports/receivables-health', null, nonce)
  const pay      = useEndpoint('/reports/payables-health', null, nonce)
  const inv      = useEndpoint('/reports/inventory-health', rangeDates('month'), nonce)
  const plan     = useEndpoint('/reports/purchase-plan', null, nonce)
  const target   = useEndpoint('/reports/plan-targets', null, nonce)
  const cust     = useEndpoint('/reports/customer-insights', null, nonce)
  const srPerf   = useEndpoint('/reports/sr-performance', null, nonce)
  const srInt    = useEndpoint('/reports/sr-integrity', null, nonce)
  const visit    = useEndpoint('/reports/visit-plan', null, nonce)
  const cashBal  = useEndpoint('/admin/cash-balance', null, nonce)
  const wallet   = useEndpoint('/admin/wallet', { page: 1, limit: 1 }, nonce)
  const persons  = useEndpoint('/accounting/persons', null, nonce)
  const loans    = useEndpoint('/accounting/loans', null, nonce)
  const [billDues, setBillDues] = useState(null)   // বকেয়া মাসিক খরচ; null = জানা নেই
  useEffect(() => {
    let alive = true
    api.get('/expense/company', { params: { limit: 1 } })
      .then(r => { if (alive) setBillDues(r.data?.dues ?? null) })
      .catch(() => { if (alive) setBillDues(null) })
    return () => { alive = false }
  }, [nonce])

  const refreshing = [stats, prevStat, seatsRes, promoRes, recv, pay, inv, plan, target, cust, srPerf, srInt, visit, cashBal, wallet].some(x => x.loading)
  const refresh = () => { if (!refreshing) setNonce(n => n + 1) }

  const openLegacy = () => {
    setLegacyOpen(true)
    setTimeout(() => legacyRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
  }

  // ---------- মূল সংখ্যা ----------
  const kpi = stats.data
  const curSales   = num(kpi?.sales?.total_sales)
  const curExpense = num(kpi?.expenses?.total_expense)
  // নেট মুনাফা: P&L থেকে (ক্রয়মূল্য, বেতন, মাসিক খরচ দিন হিসেবে ভাগ); P&L না এলে আগের "বিক্রি − খরচ"
  const hasPL      = kpi?.profit?.net_profit != null
  const curNet     = hasPL ? num(kpi.profit.net_profit) : curSales - curExpense
  const curDues    = num(kpi?.customers?.total_outstanding)
  const cashSales   = num(kpi?.sales?.cash_sales)
  const creditSales = num(kpi?.sales?.credit_sales)

  const pk = prevStat.data
  const prevSales   = pk?.sales?.total_sales    != null ? num(pk.sales.total_sales)    : null
  const prevExpense = pk?.expenses?.total_expense != null ? num(pk.expenses.total_expense) : null
  const prevNet     = hasPL
    ? (pk?.profit?.net_profit != null ? num(pk.profit.net_profit) : null)
    : (prevSales !== null && prevExpense !== null ? prevSales - prevExpense : null)
  const prevDues    = pk?.history?.total_outstanding != null ? num(pk.history.total_outstanding) : null

  const salesTrend = pctChange(curSales, prevSales)
  const netTrend   = pctChange(curNet, prevNet)
  const duesTrend  = pctChange(curDues, prevDues)

  // ---------- জরুরি তালিকা ----------
  const pending        = kpi?.pending || {}
  const totalPending   = ['pending_orders', 'pending_settlements', 'pending_employees', 'pending_edits']
    .reduce((s, k) => s + parseInt(pending[k] || 0), 0)
  const pendingReturns = parseInt(pending.pending_returns || 0)
  const outOfStock     = parseInt(kpi?.products?.out_of_stock || 0)

  const seats     = seatsRes.data?.seats || []
  const liveSeats = seats.filter(s => s.live && !s.unlimited)
  const fullSeat  = liveSeats.find(s => s.remaining <= 0)
  const nearSeat  = !fullSeat && liveSeats.find(s => s.limit > 0 && s.used / s.limit >= 0.85)
  const seatAlert = fullSeat || nearSeat

  const tr  = recv.data?.collections_in_transit
  const lim = recv.data?.credit_limits
  const pt  = pay.data?.totals
  const promo = promoRes.data

  const walletBal = wallet.data ? Number(wallet.data.balance_paisa || 0) / 100 : null
  const cashBalance = cashBal.data ? num(cashBal.data.balance) : null
  const pendingReturnsValue = num(pending.pending_returns_value)

  const urgent = [
    wallet.data?.low_balance && {
      key: 'wallet', sev: walletBal <= 0 ? 'critical' : 'warning', badge: fmtMoney(walletBal),
      title: walletBal <= 0 ? 'SMS/Email ওয়ালেট শেষ — SMS/OTP বন্ধ' : 'SMS/Email ওয়ালেটে ব্যালেন্স কম',
      sub: 'শেষ হলে SMS/OTP যাবে না · রিচার্জ করুন', path: '/admin/billing',
    },
    cashBalance !== null && cashBalance < 0 && {
      key: 'cashneg', sev: 'critical', badge: '!',
      title: `ক্যাশ ব্যালেন্স ঋণাত্মক: −${fmtMoney(Math.abs(cashBalance))}`,
      sub: 'খরচ বা আদায়ের এন্ট্রি মিলিয়ে দেখুন', path: '/admin/company-expenses',
    },
    outOfStock > 0 && {
      key: 'oos', sev: 'critical', badge: fmtNum(outOfStock),
      title: `${fmtNum(outOfStock)}টি পণ্যের স্টক নেই`, sub: 'নতুন অর্ডার দিন', modal: 'stock_zero',
    },
    tr?.total > 0 && {
      key: 'transit', sev: tr.oldest_days >= 3 ? 'critical' : 'warning', badge: fmtNum(tr.count),
      title: `${fmtMoney(tr.total)} আদায় বাকি — SR জমা দেয়নি`,
      sub: `${fmtNum(tr.count)}টি · সবচেয়ে পুরোনো ${fmtNum(tr.oldest_days ?? 0)} দিন`, modal: 'transit',
    },
    pt?.overdue > 0 && {
      key: 'payable', sev: 'critical', badge: fmtNum(pt.overdue_suppliers),
      title: `সাপ্লায়ারের ${fmtMoney(pt.overdue)} মেয়াদ পেরিয়েছে`, sub: 'পরিশোধ করুন', modal: 'payable_pos',
    },
    seatAlert && {
      key: 'seat', sev: fullSeat ? 'critical' : 'warning', badge: `${fmtNum(seatAlert.used)}/${fmtNum(seatAlert.limit)}`,
      title: `${seatAlert.label} সিট ${fullSeat ? 'শেষ' : 'প্রায় শেষ'}`,
      sub: `${fmtNum(Math.round((seatAlert.used / seatAlert.limit) * 100))}% ব্যবহৃত · সিট বাড়ান`, path: '/admin/employees',
    },
    totalPending > 0 && {
      key: 'pending', sev: 'warning', badge: fmtNum(totalPending), title: `${fmtNum(totalPending)}টি অনুমোদন বাকি`,
      sub: [
        pending.pending_employees   > 0 && `কর্মচারী ${fmtNum(pending.pending_employees)}`,
        pending.pending_orders      > 0 && `অর্ডার ${fmtNum(pending.pending_orders)}`,
        pending.pending_settlements > 0 && `হিসাব ${fmtNum(pending.pending_settlements)}`,
        pending.pending_edits       > 0 && `এডিট ${fmtNum(pending.pending_edits)}`,
      ].filter(Boolean).join(' · '), path: '/admin/pending',
    },
    pendingReturns > 0 && {
      key: 'returns', sev: 'warning', badge: fmtNum(pendingReturns),
      title: `${fmtNum(pendingReturns)}টি রিটার্ন রিকোয়েস্ট`,
      sub: `পর্যালোচনার অপেক্ষায়${pendingReturnsValue > 0 ? ` · মোট ${fmtMoney(pendingReturnsValue)}` : ''}`, path: '/admin/portal-returns',
    },
    promo?.pending_approval_count > 0 && {
      key: 'promo', sev: 'warning', badge: fmtNum(promo.pending_approval_count),
      title: `${fmtNum(promo.pending_approval_count)}টি প্রমোশন অনুমোদনের অপেক্ষায়`,
      sub: 'লাইভ হওয়ার আগে দেখুন', path: '/admin/promotions',
    },
    lim && lim.over_count + lim.near_count > 0 && {
      key: 'credit', sev: 'warning', badge: fmtNum(lim.over_count + lim.near_count),
      title: `${fmtNum(lim.over_count + lim.near_count)}টি দোকান ক্রেডিট সীমার কাছে/ছাড়িয়ে`,
      sub: lim.over_count > 0 ? `${fmtNum(lim.over_count)}টি সীমা ছাড়িয়েছে` : 'নতুন বাকি দেওয়ার আগে দেখুন', modal: 'dues',
    },
  ].filter(Boolean).sort((a, b) => (a.sev === 'critical' ? 0 : 1) - (b.sev === 'critical' ? 0 : 1))

  const urgentLoading = [stats, recv, pay, seatsRes].some(x => x.loading) && urgent.length === 0
  const openItem = (it) => it.modal ? setDetail(it.modal) : navigate(it.path)

  // ---------- মাসের লক্ষ্য ----------
  const b = target.data && !target.data.restricted ? target.data.breakeven : null
  // "মাসের লক্ষ্য"-এর হিসাব কত দিনের ডেটায় — অ্যাডমিন নিজে ঠিক করে (৭–৯০)
  const winSet = target.data && !target.data.restricted ? target.data.window?.window_setting : null
  const [winDraft, setWinDraft] = useState('')
  const [winSaving, setWinSaving] = useState(false)
  const winValue = winDraft !== '' ? winDraft : String(winSet?.days ?? '')
  const winChanged = winSet && winDraft !== '' && parseInt(winDraft, 10) !== winSet.days
  const saveWindow = async () => {
    const d = parseInt(winDraft, 10)
    if (!winSet || !(d >= winSet.min && d <= winSet.max)) { toast.error(`দিন ${winSet?.min}–${winSet?.max}-এর মধ্যে দিন`); return }
    setWinSaving(true)
    try {
      const { data } = await api.put('/reports/plan-targets/window', { days: d })
      toast.success(data.message)
      setWinDraft('')
      setNonce(n => n + 1)
    } catch (e) {
      toast.error(e.response?.data?.message || 'সেভ করা যায়নি')
    } finally { setWinSaving(false) }
  }
  const TARGET_STATUS = {
    reached:   { text: 'ব্রেক-ইভেন পূর্ণ হয়েছে 🎉', cls: 'text-green-600' },
    on_track:  { text: 'এই গতিতে ব্রেক-ইভেন হবে', cls: 'text-green-600' },
    behind:    { text: 'এই গতিতে ব্রেক-ইভেন হবে না — গতি বাড়াতে হবে', cls: 'text-red-600' },
    no_margin: { text: 'মার্জিন শূন্য/ঋণাত্মক', cls: 'text-red-600' },
  }
  const tStatus = b && TARGET_STATUS[b.status]
  const tPct = b && b.feasible && b.breakeven_revenue > 0 ? Math.min(100, (b.mtd_revenue / b.breakeven_revenue) * 100) : 0

  // ---------- বকেয়ার বয়স বার (অংশগুলোর যোগফল থেকেই শতাংশ — তাই বার সবসময় লেজেন্ডের সাথে মেলে) ----------
  const aging = recv.data?.aging
  const AGE_COLOR = { d0_30: 'bg-green-500', d31_60: 'bg-yellow-400', d61_90: 'bg-orange-500', d90p: 'bg-red-600' }
  const ageParts = aging ? [
    ...aging.buckets.map(x => ({ key: x.key, label: x.label, amount: x.amount, cls: AGE_COLOR[x.key] })),
    { key: 'unk', label: 'বয়স অজানা', amount: aging.unexplained || 0, cls: 'bg-gray-400' },
  ].filter(p => p.amount > 0) : []
  const ageSum = ageParts.reduce((s, p) => s + p.amount, 0)

  // ---------- ইনভেন্টরি / ক্রয় ----------
  const iv = inv.data?.inventory
  const ps = plan.data && !plan.data.restricted && plan.data.window?.ready ? plan.data.summary : null
  const urgentNames = ps && ps.urgent_count > 0
    ? (plan.data.rows || []).slice(0, Math.min(2, ps.urgent_count)).map(r => r.name).join(', ') + (ps.urgent_count > 2 ? '…' : '')
    : ''

  // ---------- দোকান ও SR ----------
  const ca = cust.data?.ready ? cust.data.activity : null
  const cc = cust.data?.ready ? cust.data.concentration : null
  const sc = srPerf.data?.counts
  const st = srPerf.data?.target
  const flagged = srInt.data && srInt.data.checked > 0 ? srInt.data.flagged || [] : []
  const seatSummary = seats.filter(s => s.live).map(s => `${s.label} ${fmtNum(s.used)}${s.unlimited ? '' : `/${fmtNum(s.limit)}`}`).join(' · ')

  // ---------- ভিজিট ----------
  const vReady = visit.data?.window?.ready
  const vs = vReady ? visit.data.summary : null
  const vRows = vReady ? (visit.data.groups || []).flatMap(g => g.rows || []).sort((x, y) => (y.due || 0) - (x.due || 0)).slice(0, 3) : []
  const V_LABEL = { reorder: 'অর্ডারের সময়', collect: 'আদায়', both: 'অর্ডার ও আদায়', lapsed: 'হারিয়ে যাচ্ছে', new: 'নতুন' }

  const quickActions = [
    { label: 'নতুন কর্মচারী',   icon: <FiUserPlus />,    path: '/admin/employees/new' },
    { label: 'পেন্ডিং অনুমোদন', icon: <FiCheckSquare />, path: '/admin/pending' },
    { label: 'ক্রয় অর্ডার',    icon: <FiTruck />,       path: '/admin/purchase-orders' },
    { label: 'রিপোর্ট',         icon: <FiBarChart2 />,   path: '/admin/reports' },
    { label: 'সবাইকে Email',    icon: <FiMail />,        action: () => setBroadcastOpen(true) },
    { label: 'সেটিংস',          icon: <FiSettings />,    path: '/admin/settings' },
  ]

  return (
    <div className="space-y-4 animate-fade-in max-w-5xl mx-auto">

      {/* হেডার */}
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 dark:text-white">অ্যাডমিন ড্যাশবোর্ড</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
            {new Date().toLocaleDateString('bn-BD', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
          </p>
        </div>
        <button
          onClick={refresh}
          disabled={refreshing}
          className="flex items-center gap-2 px-4 min-h-[44px] bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl text-sm text-gray-600 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors disabled:opacity-70"
        >
          <FiRefreshCw className={refreshing ? 'animate-spin' : ''} />
          রিফ্রেশ
        </button>
      </div>

      {/* এখনই করতে হবে */}
      <section
        aria-label="এখনই করতে হবে"
        className={`rounded-2xl p-4 border ${urgent.some(u => u.sev === 'critical')
          ? 'bg-red-50 dark:bg-red-900/15 border-red-200 dark:border-red-900/50'
          : urgent.length > 0
            ? 'bg-amber-50 dark:bg-amber-900/15 border-amber-200 dark:border-amber-900/50'
            : 'bg-white dark:bg-slate-800 border-gray-100 dark:border-slate-700'}`}
      >
        <div className="flex items-baseline justify-between">
          <h2 className={`font-bold text-base ${urgent.some(u => u.sev === 'critical') ? 'text-red-700 dark:text-red-300' : 'text-gray-800 dark:text-white'}`}>
            এখনই করতে হবে{urgent.length > 0 ? ` (${fmtNum(urgent.length)})` : ''}
          </h2>
          {urgent.length > 0 && <span className="text-xs text-gray-500 dark:text-gray-400">জরুরি আগে</span>}
        </div>

        {urgentLoading ? (
          <div className="mt-3 space-y-2">{[0, 1, 2].map(i => <div key={i} className="h-12 bg-white/70 dark:bg-slate-700/50 rounded-xl animate-pulse" />)}</div>
        ) : urgent.length === 0 ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-green-700 dark:text-green-400"><FiCheckCircle /> এই মুহূর্তে জরুরি কিছু নেই।</p>
        ) : (
          <ul className="mt-2">
            {urgent.map(it => (
              <li key={it.key} className="border-t first:border-t-0 border-black/5 dark:border-white/10">
                <button
                  type="button" onClick={() => openItem(it)}
                  className="w-full min-h-[48px] flex items-center gap-3 py-2 text-left hover:bg-black/[0.03] dark:hover:bg-white/5 rounded-lg"
                >
                  <span className={`min-w-[38px] h-[38px] px-1.5 rounded-[10px] flex items-center justify-center text-sm font-bold bg-white dark:bg-slate-800 ${it.sev === 'critical' ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300'}`}>
                    {it.badge}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-semibold text-gray-800 dark:text-white">{it.title}</span>
                    {it.sub && <span className="block text-xs text-gray-500 dark:text-gray-400">{it.sub}</span>}
                  </span>
                  <FiChevronRight className="flex-shrink-0 text-gray-400" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ক্যাশ ব্যালেন্স — কোম্পানির হাতে থাকা নগদ */}
      <CashBalanceCard state={cashBal} onRetry={refresh} />
      <FreeCashCard cash={cashBalance} billDues={billDues} payables={pay.data} lenders={loans.data?.lenders} nonce={nonce} />

      {/* ১ · আজকের অবস্থা */}
      <Section step="১" title={meta.title} state={stats} onRetry={refresh}
        right={
          <div className="inline-flex bg-gray-100 dark:bg-slate-700 rounded-xl p-1 gap-1" role="tablist" aria-label="সময়কাল">
            {RANGE_OPTIONS.map(r => (
              <button key={r.key} role="tab" aria-selected={range === r.key} onClick={() => setRange(r.key)}
                className={`px-3 min-h-[36px] rounded-lg text-xs font-semibold transition-colors ${range === r.key ? 'bg-primary text-white' : 'text-gray-600 dark:text-gray-300'}`}>
                {r.label}
              </button>
            ))}
          </div>
        }
      >
        {range === 'custom' && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-gray-500 dark:text-gray-400">
              <span className="block mb-1">শুরুর তারিখ</span>
              <input type="date" value={custom.from} max={todayIso} onChange={e => onCustomFrom(e.target.value)}
                className="min-h-[40px] px-3 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm text-gray-800 dark:text-gray-100" />
            </label>
            <label className="text-xs text-gray-500 dark:text-gray-400">
              <span className="block mb-1">শেষ তারিখ</span>
              <input type="date" value={custom.to} max={todayIso} min={custom.from} onChange={e => onCustomTo(e.target.value)}
                className="min-h-[40px] px-3 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm text-gray-800 dark:text-gray-100" />
            </label>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Tile label={`${range === 'today' ? 'আজ' : range === 'week' ? 'সপ্তাহের' : range === 'month' ? 'মাসের' : 'নির্বাচিত সময়ের'} বিক্রি`} value={fmtMoney(curSales)}
            sub={`${fmtNum(parseInt(kpi?.sales?.invoice_count || 0))}টি ইনভয়েস · নগদ ${fmtMoney(cashSales)} · বাকি ${fmtMoney(creditSales)}`} trend={salesTrend} trendLabel={meta.trendLabel} />
          <Tile label={hasPL ? 'নেট মুনাফা' : 'বিক্রি − খরচ'} value={fmtMoney(curNet)} tone={curNet < 0 ? 'bad' : 'good'}
            sub={hasPL ? 'P&L অনুযায়ী · ক্রয়মূল্য, বেতন ও মাসিক খরচ দিন হিসেবে ধরা' : `খরচ ${fmtMoney(curExpense)} বাদে · পণ্যের ক্রয়মূল্য ধরা হয়নি`} trend={netTrend} trendLabel={meta.trendLabel} />
          <Tile label="মোট বকেয়া (আমি পাবো)" value={fmtMoney(curDues)} tone="warn"
            sub={`${fmtNum(kpi?.customers?.customers_with_dues || 0)}টি দোকান`} trend={duesTrend} trendLabel={meta.trendLabel} invert />
          <Tile label="সাপ্লায়ারকে দেনা" value={pay.data && !pay.data.restricted ? fmtMoney(pt?.total) : '—'} tone="bad"
            sub={pt ? `${fmtNum(pt.supplier_count)} জন সাপ্লায়ার` : undefined}
            onClick={pt?.total > 0 ? () => setDetail('payables') : undefined} />
          <Tile label={`${range === 'today' ? 'আজ' : range === 'week' ? 'সপ্তাহের' : range === 'month' ? 'মাসের' : 'নির্বাচিত সময়ের'} খরচ`}
            value={kpi?.expenses ? fmtMoney(curExpense) : '—'} sub="খরচের তালিকায় যোগ হওয়া"
            onClick={() => navigate('/admin/company-expenses')} />
          <Tile label="বকেয়া খরচ (দিতে হবে)" value={billDues ? fmtMoney(billDues.reduce((a, d) => a + num(d.amount), 0)) : '—'}
            sub={billDues ? `${fmtNum(billDues.length)}টি অপরিশোধিত` : undefined}
            onClick={() => navigate('/admin/company-expenses')} />
          <Tile label="ব্যক্তিগত পাওনা (আমি পাবো)" value={persons.data ? fmtMoney(num(persons.data.summary?.total)) : '—'} tone="warn"
            sub="এখন পর্যন্ত মোট" onClick={() => navigate('/accounting/persons')} />
          <Tile label="ব্যক্তিগত দেনা (দিতে হবে)" value={loans.data ? fmtMoney(num(loans.data.summary?.total)) : '—'} tone="bad"
            sub="এখন পর্যন্ত মোট" onClick={() => navigate('/accounting/loans')} />
        </div>
        <p className="text-[11px] text-gray-400">সময়কাল ট্যাব শুধু এই সেকশন ও র‍্যাঙ্কিং বদলায়; নিচের বাকি সেকশন “এখনকার অবস্থা”।</p>
      </Section>

      {/* ২ · মাসের লক্ষ্য */}
      {b && (
        <Section step="২" title="মাসের লক্ষ্য" state={target} onRetry={refresh}
          right={tStatus && <span className={`text-xs font-semibold ${tStatus.cls}`}>{b.status === 'behind' ? 'লক্ষ্যের পিছনে' : b.status === 'reached' ? 'লক্ষ্য পূর্ণ' : ''}</span>}
        >
          {winSet && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                <span>হিসাবের সময়কাল: শেষ</span>
                <input type="number" inputMode="numeric" min={winSet.min} max={winSet.max} value={winValue}
                  onChange={e => setWinDraft(e.target.value)}
                  className="w-16 min-h-[36px] px-2 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm text-gray-800 dark:text-gray-100" />
                <span>দিন</span>
                {[7, 14, 18, 30, 60, 90].map(n => (
                  <button key={n} type="button" onClick={() => setWinDraft(String(n))}
                    className={`min-h-[32px] px-2 rounded-full border text-xs ${parseInt(winValue, 10) === n ? 'bg-blue-50 border-blue-300 text-blue-700 dark:bg-blue-900/30 dark:border-blue-700 dark:text-blue-300' : 'border-gray-200 dark:border-slate-600'}`}>{n}</button>
                ))}
                {winChanged && (
                  <button type="button" onClick={saveWindow} disabled={winSaving}
                    className="min-h-[36px] px-3 rounded-lg bg-blue-600 text-white text-xs font-semibold disabled:opacity-50">{winSaving ? '...' : 'সংরক্ষণ'}</button>
                )}
              </div>
              <p className="text-[11px] text-gray-400">বর্তমান গতি, ব্রেক-ইভেন ও SR টার্গেট এই ক’দিনের বিক্রি-খরচের গড় থেকে ধরা হয় ({winSet.min}–{winSet.max} দিন, ডিফল্ট {winSet.default})।</p>
            </div>
          )}
          <div className="flex justify-between text-sm text-gray-700 dark:text-gray-200">
            <span>এ পর্যন্ত {fmtMoney(b.mtd_revenue)}</span>
            <span>ব্রেক-ইভেন {b.feasible ? fmtMoney(b.breakeven_revenue) : '—'}</span>
          </div>
          <Bar parts={[{ w: tPct, cls: b.status === 'behind' ? 'bg-red-500' : 'bg-primary' }]} total={100} label={`লক্ষ্যের ${fmtNum(Math.round(tPct))}% হয়েছে`} />
          <div className="grid grid-cols-2 gap-2">
            <Tile label="বাকি দিনে রোজ দরকার" value={b.feasible ? fmtMoney(b.per_day_needed) : '—'}
              sub={`বর্তমান গতি ${fmtMoney(b.daily_pace)}/দিন · বাকি ${fmtNum(b.days_left)} দিন`} />
            <Tile label="মাস শেষে আনুমানিক" value={b.feasible ? fmtMoney(b.projected) : '—'} tone={b.status === 'behind' ? 'bad' : undefined}
              sub={b.gap > 0 ? `ঘাটতি ${fmtMoney(b.gap)}` : undefined} />
          </div>
          {tStatus && <p className={`text-sm ${tStatus.cls}`}>{tStatus.text}</p>}
          {b.message && <p className="text-xs text-red-600">{b.message}</p>}
          {(target.data.sr_targets || []).length > 0 && (
            <button type="button" onClick={openLegacy} className="text-xs font-semibold text-primary min-h-[44px] text-left">SR-ভিত্তিক টার্গেট প্রস্তাব ও প্রয়োগ ›</button>
          )}
        </Section>
      )}

      {/* ৩ · টাকার হিসাব */}
      <Section step="৩" title="টাকার হিসাব" state={recv} onRetry={refresh}
        right={aging ? <span className="text-xs text-gray-500 dark:text-gray-400">মোট {fmtMoney(aging.total)}</span> : null}
      >
        {aging && aging.total > 0 && (
          <div>
            <p className="text-sm font-semibold text-gray-800 dark:text-white mb-1.5">বকেয়ার বয়স</p>
            <Bar parts={ageParts.map(p => ({ w: (p.amount / ageSum) * 100, cls: p.cls }))} total={100} label="বকেয়ার বয়স" />
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600 dark:text-gray-300">
              {ageParts.map(p => (
                <span key={p.key} className="flex items-center gap-1.5"><i className={`w-2 h-2 rounded-full inline-block ${p.cls}`} />{p.label} {fmtMoney(p.amount)}</span>
              ))}
            </div>
            {aging.unexplained > 0 && aging.total > 0 && aging.unexplained / aging.total >= 0.3 && (
              <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">
                বকেয়ার {fmtNum(Math.round((aging.unexplained / aging.total) * 100))}%-এর বয়স জানা নেই (পুরোনো ব্যালেন্স/ওপেনিং) — হিসাব মেলালে এখানে সঠিক বয়স দেখাবে।
              </p>
            )}
          </div>
        )}
        <div>
          {tr && tr.total > 0 && (
            <Row title="SR-এর হাতে, জমা হয়নি" sub={`${fmtNum(tr.count)}টি · সবচেয়ে পুরোনো ${fmtNum(tr.oldest_days ?? 0)} দিন`}
              value={fmtMoney(tr.total)} tone={tr.oldest_days >= 3 ? 'bad' : 'warn'} onClick={() => setDetail('transit')} />
          )}
          {lim && lim.over_count + lim.near_count > 0 && (
            <Row title="ক্রেডিট সীমার কাছে/ছাড়ানো"
              sub={`${lim.top.slice(0, 2).map(c => c.name).join(', ')}${lim.over_count + lim.near_count > 2 ? ` +${fmtNum(lim.over_count + lim.near_count - 2)}` : ''}`}
              value={lim.top[0] ? `${fmtNum(lim.top[0].used_pct)}%` : fmtNum(lim.over_count + lim.near_count)} tone="warn" onClick={() => setDetail('dues')} />
          )}
          {pt && (
            <Row title="সাপ্লায়ারকে গত ৩০ দিনে দিয়েছেন"
              sub={pt.overdue > 0 ? `মেয়াদ পেরিয়েছে ${fmtMoney(pt.overdue)}` : pt.due_soon > 0 ? `আগামী ৭ দিনে দিতে হবে ${fmtMoney(pt.due_soon)}` : 'মেয়াদোত্তীর্ণ নেই'}
              value={fmtMoney(pt.paid_30d)} onClick={() => setDetail('payables')} />
          )}
        </div>
      </Section>

      {/* ৪ · স্টক ও ক্রয় */}
      <Section step="৪" title="স্টক ও ক্রয়" state={inv} onRetry={refresh}>
        {iv && (
          <div className="grid grid-cols-2 gap-2">
            <Tile label="মোট স্টক মূল্য" value={fmtMoney(iv.stock.total.cost_value)} sub={`গুদামে ${fmtNum(iv.stock.warehouse.qty)} পিস`} onClick={() => setDetail('stock_all')} />
            <Tile label="৬০ দিন বিক্রি নেই" value={fmtMoney(iv.products.dead_stock.cost_value)} tone={iv.products.dead_stock.cost_value > 0 ? 'bad' : undefined}
              sub={`আটকে থাকা · ${fmtNum(iv.products.dead_stock.count)}টি পণ্য`} onClick={() => setDetail('stock_dead')} />
          </div>
        )}
        {ps && (
          <div>
            {ps.urgent_count > 0 && (
              <Row badge={fmtNum(ps.urgent_count)} badgeTone="bad" title="জরুরি কিনতে হবে" sub={urgentNames} onClick={() => setDetail('purchase_plan')} />
            )}
            <Row badge={fmtNum(ps.count)} title="মোট কেনা দরকার (পণ্য)" sub={`আনুমানিক খরচ ${fmtMoney(ps.total_cost)}${ps.without_cost > 0 ? ` · ${fmtNum(ps.without_cost)}টির ক্রয়মূল্য নেই` : ''}`}
              onClick={ps.count > 0 ? () => setDetail('purchase_plan') : undefined} />
          </div>
        )}
      </Section>

      {/* ৫ · দোকান ও SR টিম */}
      <Section step="৫" title="দোকান ও SR টিম" state={cust} onRetry={refresh} hideOnFail>
        <div className="grid grid-cols-2 gap-2">
          {ca && <Tile label="সক্রিয় দোকান" value={`${fmtNum(ca.active)}/${fmtNum(ca.total_customers)}`} sub={`${fmtNum(ca.active_pct)}% সক্রিয়`} onClick={() => setDetail('customers_top')} />}
          {cc && <Tile label="শীর্ষ ৫ দোকানের অংশ" value={`${fmtNum(cc.top5_pct)}%`} tone={cc.risk ? 'bad' : undefined}
            sub={cc.risk ? 'একজনের ওপর নির্ভরতা বেশি' : `শীর্ষ ১: ${fmtNum(cc.top1_pct)}%`} onClick={() => setDetail('customers_top')} />}
          {sc && <Tile label="আজ উপস্থিত" value={`${fmtNum(sc.present)}/${fmtNum(sc.total)}`} tone={sc.absent > 0 ? 'bad' : undefined}
            sub={`দেরি ${fmtNum(sc.late)} · অনুপস্থিত ${fmtNum(sc.absent)}`} onClick={() => setDetail('sr_today')} />}
          {st && <Tile label="মাসিক টার্গেট অর্জন" value={st.team_achieved_pct === null ? 'টার্গেট নেই' : `${fmtNum(st.team_achieved_pct)}%`}
            tone={st.team_achieved_pct !== null && st.team_achieved_pct < st.expected_pct * 0.7 ? 'bad' : undefined}
            sub={st.team_target > 0 ? `টার্গেট ${fmtMoney(st.team_target)}` : 'SR-এর টার্গেট সেট করুন'} onClick={() => setDetail('sr_today')} />}
        </div>
        <div>
          {seatSummary && <Row title="সিট ব্যবহার" sub={seatSummary} onClick={() => navigate('/admin/employees')} />}
          {flagged[0] && (
            <Row title={`নজর দিন: ${flagged[0].name}`} sub={flagged[0].flags?.[0]?.message || flagged[0].flags?.[0]?.label}
              tone="warn" onClick={() => setDetail('sr_integrity')} />
          )}
        </div>
      </Section>

      {/* ৬ · আজকের ভিজিট */}
      {vs && (
        <Section step="৬" title="আজকের ভিজিট" state={visit} onRetry={refresh} hideOnFail>
          <div className="grid grid-cols-2 gap-2">
            <Tile label="যাওয়া দরকার" value={`${fmtNum(vs.total)}টি দোকান`} />
            <Tile label="অর্ডারের সময় হয়েছে" value={fmtNum(vs.reorder + vs.both)} sub={vs.due_total > 0 ? `বকেয়া আদায় ${fmtMoney(vs.due_total)}` : undefined} />
          </div>
          {vRows.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">আজ বিশেষ কোনো দোকান নেই 👍</p>
          ) : (
            <div>
              {vRows.map(r => (
                <Row key={r.customer_id} title={r.name} sub={`${V_LABEL[r.category] || ''}${r.due > 0 ? ` · বকেয়া ${fmtMoney(r.due)}` : ''}`}
                  value={r.due > 0 ? fmtMoney(r.due) : undefined} tone="bad" onClick={() => setDetail('visit_plan')} />
              ))}
            </div>
          )}
          {vs.total > 0 && (
            <button type="button" onClick={() => setDetail('visit_plan')}
              className="w-full min-h-[44px] rounded-xl bg-primary/10 text-primary text-sm font-semibold hover:bg-primary/15">সব ভিজিট দেখুন</button>
          )}
        </Section>
      )}

      {/* ৭ · দ্রুত কাজ */}
      <div>
        <p className="text-xs font-bold text-primary dark:text-blue-300 tracking-wide mb-2 px-0.5">৭ · দ্রুত কাজ</p>
        <div className="grid grid-cols-3 gap-2">
          {quickActions.map(a => (
            <button key={a.label} type="button" onClick={() => a.action ? a.action() : navigate(a.path)}
              className="min-h-[64px] flex flex-col items-center justify-center gap-1 bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700 rounded-xl text-gray-700 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors">
              <span className="text-lg text-primary dark:text-blue-300">{a.icon}</span>
              <span className="text-xs font-semibold text-center leading-tight">{a.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ভাঁজ: ট্রেন্ড ও র‍্যাঙ্কিং */}
      <Fold title="ট্রেন্ড ও র‍্যাঙ্কিং" hint="বিক্রয় চার্ট, AI ইনসাইট, নোটিশ, শীর্ষ SR/পণ্য/দোকান, কমিশন" open={moreOpen} onToggle={() => setMoreOpen(o => !o)}>
        <MoreSection range={range} custom={custom} meta={meta} kpi={kpi} nonce={nonce} promo={promo} navigate={navigate} />
      </Fold>

      {/* ভাঁজ: বিস্তারিত বিশ্লেষণ (আগের কার্ডগুলো) */}
      <div ref={legacyRef}>
        <Fold title="বিস্তারিত বিশ্লেষণ" hint="আয়-ব্যয়, ইনভেন্টরি ও রিটার্ন, কাস্টমার চিত্র, SR নজর, ক্রয় পরামর্শ, মৌসুম, টার্গেট প্রয়োগ" open={legacyOpen} onToggle={() => setLegacyOpen(o => !o)}>
          <div className="space-y-4" key={nonce}>
            <ActionListCard />
            <SeatUsage />
            <TargetPlanCard />
            <FinanceHealthCard from={rangeDates('month').from} to={rangeDates('month').to} />
            <InventoryHealthCard from={rangeDates('month').from} to={rangeDates('month').to} />
            <ReceivablesHealthCard />
            <PayablesCard />
            <PurchasePlanCard />
            <CustomerInsightsCard />
            <SrPerformanceCard />
            <SrIntegrityCard />
            <VisitPlanCard />
            <SeasonalityCard />
          </div>
        </Fold>
      </div>

      {detail && <DetailModal type={detail} from={rangeDates('month').from} to={rangeDates('month').to} onClose={() => setDetail(null)} />}
      <BroadcastEmailModal isOpen={broadcastOpen} onClose={() => setBroadcastOpen(false)} />
    </div>
  )
}

// ============================================================
// "ট্রেন্ড ও র‍্যাঙ্কিং" — ভাঁজ খুললে তবেই এই ডেটা ফেচ হয়
// ============================================================
function MoreSection({ range, custom, meta, kpi, nonce, promo, navigate }) {
  const { from, to } = rangeDates(range, custom)
  const c = chartDates(range, custom)
  const sales    = useEndpoint('/reports/sales', { group_by: 'day', from: c.from, to: c.to }, nonce)
  const insights = useEndpoint('/ai/insights', { unread_only: false, limit: 5 }, nonce)
  const prods    = useEndpoint('/reports/top-products', { limit: 5, from, to }, nonce)
  const shops    = useEndpoint('/reports/top-shops', { limit: 5, from, to }, nonce)
  const noticeRs = useEndpoint('/notices/all', null, nonce)

  const chartData = [...(sales.data?.records || [])].reverse().map(s => ({
    date: new Date(s.date).toLocaleDateString('bn-BD', { month: 'short', day: 'numeric' }),
    total: num(s.total_sales),
  }))
  const notices = (Array.isArray(noticeRs.data) ? noticeRs.data : [])
    .filter(n => n.is_active && (!n.expires_at || new Date(n.expires_at) > new Date())).slice(0, 3)
  const insightList = insights.data?.insights || []
  const topSR = kpi?.top_workers || []
  const topProds = Array.isArray(prods.data) ? prods.data : []
  const topShops = Array.isArray(shops.data) ? shops.data : []

  const attendanceLabel = range === 'today' ? 'আজকের হাজিরা' : range === 'week' ? 'এই সপ্তাহের হাজিরা' : range === 'custom' ? 'নির্বাচিত সময়ের হাজিরা (সারসংক্ষেপ)' : 'এই মাসের হাজিরা (সারসংক্ষেপ)'
  const seeAll = (path) => <button onClick={() => navigate(path)} className="text-xs text-primary hover:underline min-h-[32px]">সব →</button>

  return (
    <div className="space-y-4">
      {promo && (
        <KPICard title="এই মাসে প্রমোশন ছাড়" value={fmtMoney(promo.discount_this_month)}
          subtitle={`${fmtNum(promo.active_count || 0)}টি সক্রিয় অফার · ${fmtNum(promo.redemptions_this_month || 0)}বার ব্যবহৃত`} color="secondary" />
      )}

      <Card title="বিক্রয় ট্রেন্ড" subtitle={`সাম্প্রতিক ${fmtNum(chartData.length)} দিন`}>
        {sales.failed ? <Failed /> : <SalesChart data={chartData} />}
      </Card>

      <Card title={attendanceLabel}>
        <AttendancePieChart data={{ present: parseInt(kpi?.attendance?.present || 0), late: parseInt(kpi?.attendance?.late || 0), absent: parseInt(kpi?.attendance?.absent || 0) }} />
      </Card>

      <Card title="AI ইনসাইটস" action={insightList.length > 0 && <button onClick={() => navigate('/admin/ai-insights')} className="text-sm text-primary hover:underline">সব দেখুন →</button>}>
        {insights.failed ? <Failed /> : insightList.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-4">এই মুহূর্তে কোনো নতুন ইনসাইট নেই।</p>
        ) : (
          <div className="space-y-3">
            {insightList.slice(0, 3).map(i => (
              <div key={i.id} className={`p-4 rounded-xl border-l-4 ${i.severity === 'critical' ? 'bg-red-50 dark:bg-red-900/20 border-red-500' : i.severity === 'warning' ? 'bg-amber-50 dark:bg-amber-900/20 border-amber-500' : 'bg-blue-50 dark:bg-blue-900/20 border-blue-500'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold text-gray-800 dark:text-white text-sm">{i.title}</p>
                    <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">{i.description}</p>
                  </div>
                  <Badge variant={i.severity} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="নোটিশ বোর্ড" action={seeAll('/admin/notices')}>
        {notices.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-4">কোনো সক্রিয় নোটিশ নেই।</p>
        ) : notices.map(n => (
          <div key={n.id} className="py-2 border-b last:border-0 border-gray-100 dark:border-slate-700">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-200">{n.title}</p>
            <p className="text-xs text-gray-400 mt-0.5">{new Date(n.created_at).toLocaleDateString('bn-BD', { day: 'numeric', month: 'short' })}</p>
          </div>
        ))}
      </Card>

      <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 px-0.5">সেরা পারফরমার — {meta.label}</p>
      <Card title="🏅 শীর্ষ SR" action={seeAll('/admin/reports')}>
        {topSR.length === 0 ? <p className="text-sm text-gray-400 text-center py-3">এই সময়ে কোনো বিক্রয় নেই।</p> :
          topSR.map((s, i) => <RankRow key={i} rank={i + 1} name={s.worker_name} sub={`${s.employee_code} · ${fmtNum(s.invoice_count)} Invoice`} value={fmtMoney(s.total_sales)} />)}
      </Card>
      <Card title="🏆 শীর্ষ পণ্য" action={seeAll('/admin/reports')}>
        {prods.failed ? <Failed /> : topProds.length === 0 ? <p className="text-sm text-gray-400 text-center py-3">এই সময়ে কোনো বিক্রয় নেই।</p> :
          topProds.map((p, i) => <RankRow key={i} rank={i + 1} name={p.product_name} sub={`${fmtNum(p.total_qty)} পিস`} value={fmtMoney(p.total_revenue)} />)}
      </Card>
      <Card title="🏪 শীর্ষ দোকান" action={seeAll('/admin/reports')}>
        {shops.failed ? <Failed /> : topShops.length === 0 ? <p className="text-sm text-gray-400 text-center py-3">এই সময়ে কোনো ক্রয় নেই।</p> :
          topShops.map((s, i) => <RankRow key={i} rank={i + 1} name={s.shop_name} sub={`${s.route_name || '—'} · ${fmtNum(s.order_count)} অর্ডার`} value={fmtMoney(s.total_purchase)} />)}
      </Card>

      <CommissionSummaryCard />
    </div>
  )
}

// ============================================================
// ছোট UI অংশ
// ============================================================
function CashBalanceCard({ state, onRetry }) {
  const [open, setOpen] = useState(false)
  const d = state?.data
  const loadingFirst = state?.loading && !d
  const failed = state?.failed && !d
  const bal = num(d?.balance)
  const negative = bal < 0

  return (
    <section aria-label="ক্যাশ ব্যালেন্স" className="space-y-2">
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-gray-100 dark:border-slate-700">
        {loadingFirst ? (
          <div className="h-20 bg-gray-100 dark:bg-slate-700 rounded-xl animate-pulse" />
        ) : failed ? (
          <Failed onRetry={onRetry} />
        ) : d ? (
          <>
            <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
              className="w-full min-h-[44px] flex items-start justify-between gap-3 text-left">
              <span>
                <span className="block text-xs font-bold text-primary dark:text-blue-300 tracking-wide">ক্যাশ ব্যালেন্স</span>
                <span className={`block text-3xl font-bold mt-1 ${negative ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}>
                  {negative ? '−' : ''}{fmtMoney(Math.abs(bal))}
                </span>
                <span className="block text-xs text-gray-500 dark:text-gray-400 mt-1">
                  আজ ঢুকেছে {fmtMoney(num(d.today?.cash_in))} · আজ নগদ খরচ {fmtMoney(num(d.today?.expense))}
                </span>
                {d.sr_holding !== undefined && num(d.sr_holding) !== 0 && (
                  <span className="block text-xs text-amber-600 dark:text-amber-400 mt-0.5">
                    এর মধ্যে SR-দের হাতে (সেটেলমেন্ট হয়নি) {fmtMoney(num(d.sr_holding))} · কোম্পানির হাতে {fmtMoney(num(d.company_cash))}
                  </span>
                )}
              </span>
              {open ? <FiChevronDown className="mt-1 flex-shrink-0 text-gray-400" /> : <FiChevronRight className="mt-1 flex-shrink-0 text-gray-400" />}
            </button>

            {open && (
              <div className="mt-3 pt-3 border-t border-gray-100 dark:border-slate-700 space-y-3">
                <div>
                  <p className="text-xs font-semibold text-green-700 dark:text-green-400 mb-1">নগদ ঢুকেছে — মোট {fmtMoney(num(d.total_in))}</p>
                  <Row title="নগদ বিক্রি" value={fmtMoney(num(d.in_parts?.cash_sales))} />
                  <Row title="বাকি আদায় (নগদ)" sub={`${fmtNum(d.collections_count || 0)}টি আদায়`} value={fmtMoney(num(d.in_parts?.collections))} />
                  <Row title="SR-এর ঘাটতি পরিশোধ" value={fmtMoney(num(d.in_parts?.shortage_payments))} />
                  {num(d.sr_settlement_net) > 0 && <Row title="সেটেলমেন্টে বেশি জমা" value={fmtMoney(num(d.sr_settlement_net))} />}
                </div>
                <div>
                  <p className="text-xs font-semibold text-red-700 dark:text-red-400 mb-1">নগদ বেরিয়েছে — মোট {fmtMoney(num(d.total_out))}</p>
                  <Row title="কোম্পানির নগদ খরচ" value={fmtMoney(num(d.out_parts?.expenses))} />
                  <Row title="সাপ্লায়ারকে নগদ পরিশোধ" value={fmtMoney(num(d.out_parts?.supplier_payments))} />
                  <Row title="নগদে বেতন" value={fmtMoney(num(d.out_parts?.salaries))} />
                  <Row title="নগদে অগ্রিম বেতন" value={fmtMoney(num(d.out_parts?.salary_advances))} />
                  {num(d.sr_settlement_net) < 0 && <Row title="সেটেলমেন্টে SR-এর নগদ ঘাটতি" value={fmtMoney(Math.abs(num(d.sr_settlement_net)))} />}
                </div>
                <p className="text-[11px] text-gray-400">
                  {d.since ? `${d.since} থেকে হিসাব শুরু; তার আগের লেনদেন ও শুরুর (opening) ব্যালেন্স ধরা হয়নি।` : 'শুরুর (opening) ব্যালেন্স ধরা হয়নি।'} শুধু নগদ — ব্যাংক/বিকাশ/চেক বাদ। প্রতিটা লেনদেন নিজের তারিখে ধরা হয়; SR-এর হাতে থাকা (এখনো সেটেলমেন্ট না হওয়া) নগদও মোটের মধ্যে ধরা — আলাদা ভাগ ক্যাশ-বুকে।
                </p>
              </div>
            )}
          </>
        ) : null}
      </div>
    </section>
  )
}

function Section({ step, title, right, state, onRetry, hideOnFail = false, children }) {
  const loadingFirst = state?.loading && !state?.data
  const failed = state?.failed && !state?.data
  if (failed && hideOnFail) return null
  return (
    <section className="space-y-2">
      <p className="text-xs font-bold text-primary dark:text-blue-300 tracking-wide px-0.5">{step} · {title}</p>
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-gray-100 dark:border-slate-700 space-y-3">
        {right && <div className="flex items-center justify-end">{right}</div>}
        {loadingFirst ? (
          <div className="space-y-2">{[0, 1].map(i => <div key={i} className="h-16 bg-gray-100 dark:bg-slate-700 rounded-xl animate-pulse" />)}</div>
        ) : failed ? (
          <Failed onRetry={onRetry} />
        ) : children}
      </div>
    </section>
  )
}

function Failed({ onRetry }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm text-gray-500 dark:text-gray-400 py-2">
      <span className="flex items-center gap-2"><FiAlertTriangle className="text-amber-500" /> ডেটা আনা যায়নি</span>
      {onRetry && <button type="button" onClick={onRetry} className="min-h-[44px] px-3 text-primary font-semibold">আবার চেষ্টা</button>}
    </div>
  )
}

const TONE = { bad: 'text-red-600 dark:text-red-400', good: 'text-green-600 dark:text-green-400', warn: 'text-amber-700 dark:text-amber-400' }

function Tile({ label, value, sub, tone, trend, trendLabel, invert = false, onClick }) {
  const good = invert ? trend < 0 : trend > 0
  const body = (
    <>
      <span className="text-xs text-gray-500 dark:text-gray-400 flex items-center justify-between gap-1">
        <span>{label}</span>{onClick && <FiChevronRight className="flex-shrink-0 text-gray-400" />}
      </span>
      <span className={`block text-xl font-bold mt-0.5 ${TONE[tone] || 'text-gray-800 dark:text-white'}`}>{value}</span>
      {sub && <span className="block text-xs text-gray-500 dark:text-gray-400 mt-0.5">{sub}</span>}
      {trend ? (
        <span className={`block text-xs font-medium mt-1 ${good ? 'text-green-600 dark:text-green-400' : 'text-red-500'}`}>
          {trend > 0 ? '↑' : '↓'} {fmtNum(Math.abs(trend))}% {trendLabel}
        </span>
      ) : null}
    </>
  )
  const cls = 'text-left w-full bg-gray-50 dark:bg-slate-700/50 rounded-xl px-3 py-2.5'
  return onClick
    ? <button type="button" onClick={onClick} className={`${cls} hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors`}>{body}</button>
    : <div className={cls}>{body}</div>
}

function Row({ title, sub, value, tone, badge, badgeTone, onClick }) {
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag type={onClick ? 'button' : undefined} onClick={onClick}
      className={`w-full flex items-center gap-3 py-2 text-left border-t first:border-t-0 border-gray-100 dark:border-slate-700 ${onClick ? 'min-h-[48px] hover:bg-gray-50 dark:hover:bg-slate-700/40 rounded-lg' : ''}`}>
      {badge !== undefined && (
        <span className={`min-w-[34px] h-[34px] px-1.5 rounded-[10px] flex items-center justify-center text-sm font-bold ${badgeTone === 'bad' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' : 'bg-primary/10 text-primary dark:text-blue-300'}`}>{badge}</span>
      )}
      <span className="flex-1 min-w-0">
        <span className="block text-sm font-semibold text-gray-800 dark:text-white">{title}</span>
        {sub && <span className="block text-xs text-gray-500 dark:text-gray-400">{sub}</span>}
      </span>
      {value !== undefined && <span className={`flex-shrink-0 text-sm font-bold ${TONE[tone] || 'text-gray-800 dark:text-white'}`}>{value}</span>}
      {onClick && value === undefined && <FiChevronRight className="flex-shrink-0 text-gray-400" />}
    </Tag>
  )
}

function Bar({ parts, total = 100, label }) {
  return (
    <div className="flex h-2.5 rounded-full overflow-hidden bg-gray-100 dark:bg-slate-700" role="img" aria-label={label}>
      {parts.map((p, i) => <div key={i} className={p.cls} style={{ width: `${(p.w / total) * 100}%` }} />)}
    </div>
  )
}

function Fold({ title, hint, open, onToggle, children }) {
  return (
    <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-100 dark:border-slate-700">
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="w-full min-h-[56px] flex items-center justify-between gap-3 px-4 py-3 text-left">
        <span>
          <span className="block text-sm font-bold text-gray-800 dark:text-white">{title}</span>
          <span className="block text-xs text-gray-500 dark:text-gray-400">{hint}</span>
        </span>
        <FiChevronDown className={`flex-shrink-0 text-gray-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="px-3 pb-3">{children}</div>}
    </div>
  )
}

function RankRow({ rank, name, sub, value }) {
  return (
    <div className="flex items-center gap-3 py-1.5">
      <span className="w-6 h-6 rounded-full bg-primary/10 text-primary dark:text-blue-300 text-xs font-bold flex items-center justify-center flex-shrink-0">{fmtNum(rank)}</span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-gray-800 dark:text-white truncate">{name}</p>
        <p className="text-xs text-gray-400">{sub}</p>
      </div>
      <span className="text-sm font-bold text-secondary dark:text-emerald-400 flex-shrink-0">{value}</span>
    </div>
  )
}
