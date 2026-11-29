// SupplierDetailModal.jsx
// একটা সাপ্লায়ারের বিস্তারিত — প্রোফাইল + payable ledger + কুইক স্ট্যাটস + সাম্প্রতিক ক্রয় আদেশ (drill-down)।
// গঠনগতভাবে PurchaseOrderDetailModal.jsx-এর প্যাটার্ন অনুসরণ করে (একই fmtDate/STATUS_CFG,
// একই loading skeleton, একই size="lg" + বর্ডার-টপ footer কনভেনশন)।
// Usage: <SupplierDetailModal supplierId={id} isOpen={open} onClose={fn} onEdit={(s)=>{}} onOpenPO={(poId)=>{}} onPay={(s)=>{}} />
//
// নোট: PO বা পেমেন্ট অ্যাকশনে ক্লিক করলে এই মোডাল বন্ধ করে পরেরটা খোলা হয় (একসাথে দুটো
// মোডাল স্ট্যাক না করে) — এই অ্যাপে এক সময়ে একটাই মোডাল খোলা থাকার কনভেনশন মেনে।

import { useState, useEffect } from 'react'
import api from '../api/axios'
import Modal from './ui/Modal'
import Button from './ui/Button'
import Badge from './ui/Badge'
import { Select } from './ui/Input'
import { SUPPLIER_TYPE_CFG } from './SupplierFormModal'
import { useAuthStore } from '../store/auth.store'
import SupplierLedgerModal from './SupplierLedgerModal'
import toast from 'react-hot-toast'
import { FiChevronDown, FiChevronUp, FiEdit, FiPhone, FiMail, FiMapPin, FiTruck, FiDollarSign, FiX, FiPlus, FiCheck, FiSearch, FiMessageCircle } from 'react-icons/fi'

const PO_STATUS_CFG = {
  draft:     { variant: 'gray',     label: 'ড্রাফট' },
  ordered:   { variant: 'info',     label: 'অর্ডার করা হয়েছে' },
  partial:   { variant: 'warning',  label: 'আংশিক গ্রহণ' },
  received:  { variant: 'approved', label: 'সম্পূর্ণ গ্রহণ' },
  cancelled: { variant: 'rejected', label: 'বাতিল' },
}

const PAYMENT_TERMS_LABELS = { cod: 'ক্যাশ অন ডেলিভারি (COD)', net_15: 'নেট ১৫ দিন', net_30: 'নেট ৩০ দিন', net_45: 'নেট ৪৫ দিন', net_60: 'নেট ৬০ দিন' }
const MFS_PROVIDER_LABELS  = { bkash: 'বিকাশ', nagad: 'নগদ', rocket: 'রকেট', upay: 'উপায়', other: 'অন্যান্য' }
const PAYMENT_METHOD_LABELS = { cash: 'ক্যাশ', bank_transfer: 'ব্যাংক ট্রান্সফার', cheque: 'চেক', bkash: 'বিকাশ', nagad: 'নগদ', other: 'অন্যান্য' }

const fmtDate = (d) => d ? new Date(d).toLocaleDateString('bn-BD', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'
const TERM_DAYS = { cod: 0, net_15: 15, net_30: 30, net_45: 45, net_60: 60 }
// বাংলাদেশি নম্বর → আন্তর্জাতিক ফরম্যাট (WhatsApp লিংকের জন্য)
const toIntlPhone = (raw) => {
  const d = String(raw || '').replace(/\D/g, '')
  if (!d) return ''
  if (d.startsWith('880')) return d
  if (d.startsWith('0')) return '88' + d
  return '880' + d
}
const fmtMoney = (v) => `৳${parseFloat(v || 0).toLocaleString()}`

const StatChip = ({ label, value }) => (
  <div className="bg-gray-50 dark:bg-slate-700/50 rounded-xl px-3 py-2.5">
    <p className="text-[11px] text-gray-400">{label}</p>
    <p className="text-sm font-bold text-gray-800 dark:text-gray-100 mt-0.5 truncate">{value}</p>
  </div>
)

const InfoRow = ({ label, value }) => !value ? null : (
  <div className="flex justify-between gap-3 text-sm py-1">
    <span className="text-gray-400 flex-shrink-0">{label}</span>
    <span className="text-gray-700 dark:text-gray-200 font-medium text-right">{value}</span>
  </div>
)

export default function SupplierDetailModal({ supplierId, isOpen, onClose, onEdit, onOpenPO, onPay }) {
  const [supplier, setSupplier] = useState(null)
  const [loading,  setLoading]  = useState(false)
  const [payments, setPayments] = useState([])
  const [showLedger, setShowLedger] = useState(false)
  const { user } = useAuthStore()
  const canVoid = ['admin', 'manager'].includes(user?.role)

  const [products,         setProducts]         = useState([])   // ড্রপডাউনের জন্য সব সক্রিয় পণ্য
  const [supplierProducts, setSupplierProducts] = useState([])   // এই সাপ্লায়ারের বিদ্যমান দাম-ম্যাপিং
  const [newMapping,       setNewMapping]       = useState({ product_id: '', unit_price: '', lead_time_days: '' })
  const [savingMapping,    setSavingMapping]    = useState(false)
  const [performance,      setPerformance]      = useState(null)
  const [spSearch,   setSpSearch]   = useState('')
  const [editingSp,  setEditingSp]  = useState(null)   // যে ম্যাপিং-এর দাম এডিট হচ্ছে (product_id)
  const [editPrice,  setEditPrice]  = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [history,    setHistory]    = useState([])   // এই সাপ্লায়ারের সব PO-আইটেম (পণ্য অনুযায়ী ইতিহাসের জন্য)
  const [histOpen,   setHistOpen]   = useState(null) // যে পণ্যের ইতিহাস খোলা (product_id)
  const [histSearch, setHistSearch] = useState('')
  const [poList,           setPoList]           = useState([])   // বকেয়ার সময়সীমা হিসাবের জন্য এই সাপ্লায়ারের PO

  const fetchSupplier = async () => {
    if (!supplierId) return
    setLoading(true)
    try {
      const res = await api.get(`/suppliers/${supplierId}`)
      setSupplier(res.data.data)
    } catch { /* Modal-এর ভিতরে toast দেখানোর বদলে খালি স্টেট রেখে দিলাম, নিচে fallback আছে */ }
    finally { setLoading(false) }
  }

  const fetchPayments = async () => {
    if (!supplierId) return
    try {
      const res = await api.get(`/suppliers/${supplierId}/payments?limit=10`)
      setPayments(res.data.data)
    } catch { /* পেমেন্ট হিস্ট্রি না এলেও বাকি ডিটেইল ভিউ কাজ করবে — silent fail */ }
  }

  const handleVoidPayment = async (p) => {
    const reason = window.prompt(`৳${parseFloat(p.amount).toLocaleString()} পেমেন্ট বাতিলের কারণ লিখুন:`)
    if (reason === null) return
    if (reason.trim().length < 3) { toast.error('কারণ লিখুন (কমপক্ষে ৩ অক্ষর)।'); return }
    try {
      const res = await api.post(`/suppliers/payments/${p.id}/void`, { reason: reason.trim() })
      toast.success(res.data.message || 'পেমেন্ট বাতিল হয়েছে।')
      fetchSupplier(); fetchPayments()
    } catch (err) { toast.error(err.response?.data?.message || 'বাতিলে সমস্যা হয়েছে।') }
  }

  const fetchProducts = async () => {
    try {
      const res = await api.get('/products?is_active=true')
      setProducts(res.data.data)
    } catch { /* প্রোডাক্ট ম্যাপিং সেকশন কাজ করবে না, বাকি ডিটেইল ভিউ ঠিক থাকবে */ }
  }

  const fetchSupplierProducts = async () => {
    if (!supplierId) return
    try {
      const res = await api.get(`/suppliers/${supplierId}/products`)
      setSupplierProducts(res.data.data)
    } catch { /* silent fail — বাকি ডিটেইল ভিউ কাজ করবে */ }
  }

  const fetchPerformance = async () => {
    if (!supplierId) return
    try {
      const res = await api.get(`/suppliers/${supplierId}/performance`)
      setPerformance(res.data.data)
    } catch { /* silent fail — বাকি ডিটেইল ভিউ কাজ করবে */ }
  }

  const fetchHistory = async () => {
    if (!supplierId) return
    try {
      const res = await api.get(`/suppliers/${supplierId}/purchase-history`)
      setHistory(res.data.data || [])
    } catch { /* ইতিহাস সেকশন খালি থাকবে, বাকি সব ঠিক থাকবে */ }
  }

  const fetchPoList = async () => {
    if (!supplierId) return
    try {
      const res = await api.get(`/purchase-orders?supplier_id=${supplierId}&limit=100`)
      setPoList(res.data.data || [])
    } catch { /* সময়সীমা সেকশন দেখাবে না, বাকি সব ঠিক থাকবে */ }
  }

  useEffect(() => {
    if (isOpen && supplierId) { fetchHistory(); fetchPoList(); fetchSupplier(); fetchPayments(); fetchProducts(); fetchSupplierProducts(); fetchPerformance() }
    if (!isOpen) { // মোডাল বন্ধ হলে পুরনো ডেটা মুছে দেওয়া — পরের সাপ্লায়ারের জন্য পুরনো তথ্য ঝলকে উঠবে না
      setSupplier(null); setHistory([]); setHistOpen(null); setHistSearch(''); setSpSearch(''); setEditingSp(null); setPoList([]); setPayments([]); setSupplierProducts([]); setPerformance(null)
      setNewMapping({ product_id: '', unit_price: '', lead_time_days: '' })
    }
  }, [isOpen, supplierId])

  // ড্রপডাউনে ইতিমধ্যে ম্যাপ করা পণ্য বাছাই করলে তার বর্তমান দাম/লিড টাইম প্রি-ফিল হবে — এডিট সহজ হবে
  const onMappingProductChange = (product_id) => {
    const existing = supplierProducts.find(sp => sp.product_id === product_id)
    setNewMapping({
      product_id,
      unit_price: existing ? String(existing.unit_price) : '',
      lead_time_days: existing ? String(existing.lead_time_days ?? '') : '',
    })
  }

  const handleAddMapping = async () => {
    if (!newMapping.product_id) { return }
    const price = parseFloat(newMapping.unit_price)
    if (!newMapping.unit_price || isNaN(price) || price < 0) { return }

    setSavingMapping(true)
    try {
      await api.post(`/suppliers/${supplierId}/products`, {
        product_id: newMapping.product_id,
        unit_price: price,
        lead_time_days: newMapping.lead_time_days || null,
      })
      setNewMapping({ product_id: '', unit_price: '', lead_time_days: '' })
      fetchSupplierProducts()
    } catch { /* সংক্ষিপ্ত ইনলাইন ফর্ম, ব্যর্থ হলে চুপচাপ — পরের অ্যাটেম্পটে আবার চেষ্টা করা যাবে */ }
    finally { setSavingMapping(false) }
  }

  // ইনলাইন দাম এডিট — একই POST (upsert) ব্যবহার, লিড টাইম ও নোট আগেরটাই থাকে
  const startEditPrice = (sp) => { setEditingSp(sp.product_id); setEditPrice(String(sp.unit_price)) }
  const handleSavePrice = async (sp) => {
    const price = parseFloat(editPrice)
    if (editPrice === '' || isNaN(price) || price < 0) { toast.error('সঠিক দাম দিন।'); return }
    setSavingEdit(true)
    try {
      await api.post(`/suppliers/${supplierId}/products`, {
        product_id: sp.product_id,
        unit_price: price,
        lead_time_days: sp.lead_time_days ?? null,
        notes: sp.notes ?? null,
      })
      toast.success('দাম আপডেট হয়েছে।')
      setEditingSp(null)
      fetchSupplierProducts()
    } catch (err) { toast.error(err.response?.data?.message || 'আপডেটে সমস্যা হয়েছে।') }
    finally { setSavingEdit(false) }
  }

  // পণ্য অনুযায়ী গ্রুপ: মোট গৃহীত পিছ, গড় দাম (গৃহীত পরিমাণ ধরে), সর্বনিম্ন/সর্বোচ্চ ও প্রতিটা ক্রয়
  const historyGroups = (() => {
    const map = new Map()
    history.forEach(r => {
      if (!map.has(r.product_id)) map.set(r.product_id, { product_id: r.product_id, name: r.product_name, sku: r.product_sku, unit: r.product_unit, rows: [] })
      map.get(r.product_id).rows.push(r)
    })
    return [...map.values()].map(g => {
      const received = g.rows.reduce((a, r) => a + (parseFloat(r.quantity_received) || 0), 0)
      const value    = g.rows.reduce((a, r) => a + (parseFloat(r.quantity_received) || 0) * parseFloat(r.unit_cost), 0)
      const costs    = g.rows.map(r => parseFloat(r.unit_cost))
      return { ...g, received, value, avg: received > 0 ? value / received : null, min: Math.min(...costs), max: Math.max(...costs), last: costs[0] }
    })
  })().filter(g => {
    const q = histSearch.trim().toLowerCase()
    return !q || (g.name || '').toLowerCase().includes(q) || (g.sku || '').toLowerCase().includes(q)
  })

  const spFiltered = supplierProducts.filter(sp => {
    const q = spSearch.trim().toLowerCase()
    return !q || (sp.product_name || '').toLowerCase().includes(q) || (sp.product_sku || '').toLowerCase().includes(q)
  })

  const handleDeleteMapping = async (productId) => {
    try {
      await api.delete(`/suppliers/${supplierId}/products/${productId}`)
      setSupplierProducts(prev => prev.filter(sp => sp.product_id !== productId))
    } catch { /* silent fail */ }
  }

  const typeCfg = supplier ? (SUPPLIER_TYPE_CFG[supplier.supplier_type] || SUPPLIER_TYPE_CFG.other) : null

  const completedCount = parseInt(supplier?.completed_po_count || 0, 10)
  const totalPurchased = parseFloat(supplier?.total_purchased || 0)
  const avgOrderValue  = completedCount > 0 ? totalPurchased / completedCount : 0
  const totalPayable   = Math.max(0, parseFloat(supplier?.total_payable || 0))
  const payCap         = Math.max(0, parseFloat(supplier?.payment_cap || 0))

  // বকেয়া PO ও সময়সীমা: সময়সীমা = PO-র অর্ডার তারিখ + পেমেন্ট শর্তের দিন
  const termDays = TERM_DAYS[supplier?.payment_terms] ?? 30
  const todayMs  = new Date().setHours(0, 0, 0, 0)
  const duePOs = poList
    .filter(po => ['ordered', 'partial', 'received'].includes(po.status))
    .map(po => {
      const due = Math.max(0, parseFloat(po.received_value || 0) - parseFloat(po.paid_amount || 0))
      const dueDate = po.order_date ? new Date(new Date(po.order_date).setHours(0, 0, 0, 0) + termDays * 86400000) : null
      const daysLeft = dueDate ? Math.round((dueDate.getTime() - todayMs) / 86400000) : null
      return { ...po, due, dueDate, daysLeft }
    })
    .filter(po => po.due > 0)
    .sort((a, b) => (a.dueDate?.getTime() || 0) - (b.dueDate?.getTime() || 0))
  const overdueTotal = duePOs.filter(po => po.daysLeft !== null && po.daysLeft < 0).reduce((sum, po) => sum + po.due, 0)
  const lastPayment  = payments.find(p => !p.voided_at)

  // ট্রেড লাইসেন্স মেয়াদ — উত্তীর্ণ/শীঘ্রই-উত্তীর্ণ হলে সতর্কতা চিহ্ন
  let licenseBadge = null
  if (supplier?.trade_license_expiry) {
    const days = Math.ceil((new Date(supplier.trade_license_expiry) - new Date()) / 86400000)
    if (days < 0)       licenseBadge = <Badge variant="critical" label="মেয়াদ উত্তীর্ণ" size="xs" />
    else if (days <= 30) licenseBadge = <Badge variant="warning" label={`${days} দিনে মেয়াদ শেষ`} size="xs" />
  }

  const hasBusinessInfo = supplier && (supplier.tin_number || supplier.bin_number || supplier.trade_license_no)
  const hasPaymentInfo  = supplier && (supplier.bank_name || supplier.bank_account_no || supplier.mfs_provider || supplier.payment_terms !== 'net_30')
  const locationLabel   = supplier && [supplier.district_name, supplier.division_name].filter(Boolean).join(', ')

  return (
    <>
    <Modal isOpen={isOpen} onClose={onClose} title={supplier ? supplier.name : 'সাপ্লায়ার বিস্তারিত'} size="lg">
      {loading || !supplier ? (
        <div className="space-y-3">
          {[...Array(4)].map((_, i) => <div key={i} className="h-12 bg-gray-100 dark:bg-slate-700 rounded-xl animate-pulse" />)}
        </div>
      ) : (
        <div className="space-y-5">

          {/* হেডার */}
          <div className="flex items-start justify-between flex-wrap gap-2">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 bg-primary/10 rounded-xl flex items-center justify-center flex-shrink-0">
                <FiTruck className="text-primary" />
              </div>
              <div>
                <p className="font-semibold text-gray-800 dark:text-gray-100">{supplier.name}</p>
                {supplier.contact_person && <p className="text-xs text-gray-400">{supplier.contact_person}</p>}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Badge variant={typeCfg.variant} label={typeCfg.label} size="xs" />
              <Badge variant={supplier.is_active ? 'active' : 'archived'} label={supplier.is_active ? 'সক্রিয়' : 'নিষ্ক্রিয়'} size="xs" />
            </div>
          </div>

          {/* বকেয়া — Payable Ledger-এর মূল হাইলাইট */}
          <div className={`rounded-xl px-4 py-3 flex items-center justify-between gap-3 ${totalPayable > 0 ? 'bg-red-50 dark:bg-red-950/30' : 'bg-green-50 dark:bg-green-950/30'}`}>
            <div>
              <p className={`text-xs ${totalPayable > 0 ? 'text-red-500' : 'text-green-600'}`}>মোট বকেয়া</p>
              <p className={`text-xl font-bold ${totalPayable > 0 ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`}>
                {totalPayable > 0 ? fmtMoney(totalPayable) : 'কোনো বকেয়া নেই'}
              </p>
            </div>
            <div className="flex flex-col gap-2 items-end">
              {(totalPayable > 0 || payCap > 0) && (
                <Button icon={<FiDollarSign />} onClick={() => onPay(supplier)}>পেমেন্ট করুন</Button>
              )}
              <Button size="sm" variant="outline" onClick={() => setShowLedger(true)}>📒 লেজার স্টেটমেন্ট</Button>
            </div>
          </div>

          {/* কুইক স্ট্যাটস */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <StatChip label="মোট PO" value={supplier.po_count} />
            <StatChip label="মোট ক্রয়" value={fmtMoney(totalPurchased)} />
            <StatChip label="গড় অর্ডার" value={fmtMoney(avgOrderValue)} />
            <StatChip label="সবশেষ অর্ডার" value={fmtDate(supplier.last_order_date)} />
          </div>

          {lastPayment && (
            <div className="grid grid-cols-2 gap-2">
              <StatChip label="শেষ পেমেন্ট" value={fmtMoney(lastPayment.amount)} />
              <StatChip label="শেষ পেমেন্টের তারিখ" value={fmtDate(lastPayment.created_at)} />
            </div>
          )}

          {/* বকেয়া PO ও পরিশোধের সময়সীমা */}
          {duePOs.length > 0 && (
            <section className="space-y-1.5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">বকেয়া PO ও সময়সীমা</p>
                {overdueTotal > 0 && <span className="text-[11px] font-semibold text-red-600">ওভারডিউ {fmtMoney(overdueTotal)}</span>}
              </div>
              {duePOs.map(po => {
                const overdue = po.daysLeft !== null && po.daysLeft < 0
                return (
                  <button
                    key={po.id} onClick={() => onOpenPO(po.id)}
                    className={`w-full flex items-center justify-between gap-2 p-2.5 rounded-xl border text-left ${overdue ? 'border-red-200 bg-red-50/60 dark:border-red-900 dark:bg-red-950/20' : 'border-gray-100 dark:border-slate-700'}`}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-700 dark:text-gray-200">{po.po_number}</p>
                      <p className="text-xs text-gray-400">
                        অর্ডার {fmtDate(po.order_date)}{po.dueDate ? ` · দেয় ${fmtDate(po.dueDate)}` : ''}
                      </p>
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className="text-sm font-semibold text-red-600">{fmtMoney(po.due)}</p>
                      {po.daysLeft !== null && (
                        <p className={`text-[11px] font-medium ${overdue ? 'text-red-600' : po.daysLeft <= 3 ? 'text-amber-600' : 'text-gray-400'}`}>
                          {overdue ? `${Math.abs(po.daysLeft)} দিন ওভারডিউ` : po.daysLeft === 0 ? 'আজ দেয়' : `${po.daysLeft} দিন বাকি`}
                        </p>
                      )}
                    </div>
                  </button>
                )
              })}
              <p className="text-[10px] text-gray-400">সময়সীমা = অর্ডার তারিখ + পেমেন্ট শর্ত ({PAYMENT_TERMS_LABELS[supplier.payment_terms] || 'নেট ৩০ দিন'})</p>
            </section>
          )}

          {/* যোগাযোগ ও ঠিকানা */}
          <section className="space-y-1 pt-1">
            {supplier.phone && (
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm flex items-center gap-2 text-gray-600 dark:text-gray-300"><FiPhone size={13} className="text-gray-400" />{supplier.phone}</p>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <a href={`tel:${supplier.phone}`} className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-slate-600 text-gray-600 dark:text-gray-200">
                    <FiPhone size={12} /> কল
                  </a>
                  <a href={`https://wa.me/${toIntlPhone(supplier.phone)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1.5 rounded-lg border border-green-200 dark:border-green-900 text-green-700 dark:text-green-400">
                    <FiMessageCircle size={12} /> WhatsApp
                  </a>
                </div>
              </div>
            )}
            {supplier.email && <p className="text-sm flex items-center gap-2 text-gray-600 dark:text-gray-300"><FiMail size={13} className="text-gray-400" />{supplier.email}</p>}
            {(locationLabel || supplier.address) && (
              <p className="text-sm flex items-start gap-2 text-gray-600 dark:text-gray-300">
                <FiMapPin size={13} className="text-gray-400 mt-0.5 flex-shrink-0" />
                <span>{[supplier.address, locationLabel].filter(Boolean).join(' — ')}</span>
              </p>
            )}
          </section>

          {/* ব্যবসায়িক তথ্য */}
          {hasBusinessInfo && (
            <section className="pt-3 border-t border-gray-100 dark:border-slate-700">
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1">ব্যবসায়িক তথ্য</p>
              <InfoRow label="TIN" value={supplier.tin_number} />
              <InfoRow label="BIN" value={supplier.bin_number} />
              <InfoRow
                label="ট্রেড লাইসেন্স"
                value={supplier.trade_license_no && (
                  <span className="inline-flex items-center gap-1.5">
                    {supplier.trade_license_no}
                    {supplier.trade_license_expiry && <span className="text-xs text-gray-400">({fmtDate(supplier.trade_license_expiry)})</span>}
                    {licenseBadge}
                  </span>
                )}
              />
            </section>
          )}

          {/* পেমেন্ট তথ্য */}
          {hasPaymentInfo && (
            <section className="pt-3 border-t border-gray-100 dark:border-slate-700">
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1">পেমেন্ট তথ্য</p>
              <InfoRow label="শর্ত" value={PAYMENT_TERMS_LABELS[supplier.payment_terms]} />
              <InfoRow label="ব্যাংক" value={[supplier.bank_name, supplier.bank_branch].filter(Boolean).join(' — ')} />
              <InfoRow label="অ্যাকাউন্ট নম্বর" value={supplier.bank_account_no} />
              <InfoRow label="MFS" value={supplier.mfs_provider && `${MFS_PROVIDER_LABELS[supplier.mfs_provider]}${supplier.mfs_number ? ' — ' + supplier.mfs_number : ''}`} />
            </section>
          )}

          {supplier.notes && (
            <div className="p-3 bg-gray-50 dark:bg-slate-700/50 rounded-xl text-xs text-gray-600 dark:text-gray-300">{supplier.notes}</div>
          )}

          {/* সরবরাহকৃত পণ্য ও দাম — PO ফর্মে অটো-সাজেস্ট হয় এই দাম থেকে */}
          <section className="pt-3 border-t border-gray-100 dark:border-slate-700 space-y-2">
            <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1">সরবরাহকৃত পণ্য ও দাম</p>

            {supplierProducts.length > 5 && (
              <div className="flex items-center gap-2 border border-gray-200 dark:border-slate-600 rounded-xl px-3 py-2 bg-white dark:bg-slate-800">
                <FiSearch size={14} className="text-gray-400 flex-shrink-0" />
                <input
                  value={spSearch} onChange={e => setSpSearch(e.target.value)}
                  placeholder={`${supplierProducts.length}টি পণ্যের মধ্যে খুঁজুন...`}
                  className="flex-1 text-sm bg-transparent focus:outline-none dark:text-gray-100"
                />
                {spSearch && <button onClick={() => setSpSearch('')} className="text-gray-400"><FiX size={14} /></button>}
              </div>
            )}

            {supplierProducts.length > 0 && (
              <div className="space-y-1.5">
                {spFiltered.length === 0 && <p className="text-xs text-gray-400 text-center py-3">কোনো পণ্য পাওয়া যায়নি।</p>}
                {spFiltered.map(sp => {
                  const stock  = parseFloat(sp.product_stock ?? 0)
                  const listed = parseFloat(sp.unit_price)
                  const last   = sp.last_purchase_price !== null && sp.last_purchase_price !== undefined ? parseFloat(sp.last_purchase_price) : null
                  const diff   = last !== null ? listed - last : 0
                  const editing = editingSp === sp.product_id
                  return (
                    <div key={sp.id} className="p-2.5 rounded-xl border border-gray-100 dark:border-slate-700 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-700 dark:text-gray-200">{sp.product_name}</p>
                          <p className="text-xs text-gray-400">
                            {sp.product_sku}
                            {sp.lead_time_days != null && ` · লিড টাইম ${sp.lead_time_days} দিন`}
                          </p>
                        </div>
                        <button onClick={() => handleDeleteMapping(sp.product_id)} className="p-1.5 rounded-lg hover:bg-red-50 text-red-400 flex-shrink-0" title="মুছুন">
                          <FiX size={14} />
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-gray-500">
                          স্টক: <span className={`font-semibold ${stock <= 0 ? 'text-red-500' : 'text-emerald-600'}`}>{stock.toLocaleString()} {sp.product_unit || 'পিছ'}</span>
                        </span>
                        {editing ? (
                          <span className="flex items-center gap-1.5">
                            <input
                              autoFocus type="number" min="0" step="0.01" inputMode="decimal"
                              value={editPrice} onChange={e => setEditPrice(e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') handleSavePrice(sp); if (e.key === 'Escape') setEditingSp(null) }}
                              className="w-24 border border-primary rounded-lg px-2 py-1 text-sm bg-white dark:bg-slate-800 dark:text-gray-100"
                            />
                            <button onClick={() => handleSavePrice(sp)} disabled={savingEdit} className="p-1.5 rounded-lg bg-primary text-white disabled:opacity-50"><FiCheck size={13} /></button>
                            <button onClick={() => setEditingSp(null)} className="p-1.5 rounded-lg border border-gray-200 dark:border-slate-600 text-gray-500"><FiX size={13} /></button>
                          </span>
                        ) : (
                          <button onClick={() => startEditPrice(sp)} className="flex items-center gap-1 text-sm font-semibold text-secondary" title="দাম বদলান">
                            {fmtMoney(sp.unit_price)} <FiEdit size={12} className="text-gray-400" />
                          </button>
                        )}
                      </div>

                      {last !== null && (
                        <p className="text-[11px] text-gray-400">
                          শেষ কেনা দাম: {fmtMoney(last)}{sp.last_purchase_date ? ` (${fmtDate(sp.last_purchase_date)})` : ''}
                          {diff !== 0 && (
                            <span className={`ml-1.5 font-semibold ${diff > 0 ? 'text-red-500' : 'text-emerald-600'}`}>
                              {diff > 0 ? `▲ তালিকার দাম ${fmtMoney(diff)} বেশি` : `▼ তালিকার দাম ${fmtMoney(Math.abs(diff))} কম`}
                            </span>
                          )}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            <div className="flex items-end gap-2 bg-gray-50 dark:bg-slate-700/40 rounded-xl p-2.5">
              <div className="flex-1">
                <Select
                  options={products.map(p => ({ value: p.id, label: `${p.name} (${p.sku})` }))}
                  value={newMapping.product_id}
                  onChange={e => onMappingProductChange(e.target.value)}
                />
              </div>
              <input
                type="number" min="0" step="0.01" placeholder="দাম (৳)"
                value={newMapping.unit_price}
                onChange={e => setNewMapping(prev => ({ ...prev, unit_price: e.target.value }))}
                className="w-24 border border-gray-200 dark:border-slate-600 rounded-xl px-2 py-2.5 text-sm bg-white dark:bg-slate-800"
              />
              <input
                type="number" min="0" placeholder="লিড টাইম (দিন)"
                value={newMapping.lead_time_days}
                onChange={e => setNewMapping(prev => ({ ...prev, lead_time_days: e.target.value }))}
                className="w-28 border border-gray-200 dark:border-slate-600 rounded-xl px-2 py-2.5 text-sm bg-white dark:bg-slate-800"
              />
              <Button size="sm" icon={<FiPlus />} onClick={handleAddMapping} loading={savingMapping}>যোগ</Button>
            </div>
          </section>

          {/* ক্রয়ের ইতিহাস — কোন পণ্য কত পিছ, কবে, কত দামে */}
          {history.length > 0 && (
            <section className="pt-3 border-t border-gray-100 dark:border-slate-700 space-y-2">
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">ক্রয়ের ইতিহাস (পণ্য অনুযায়ী)</p>

              <div className="flex items-center gap-2 border border-gray-200 dark:border-slate-600 rounded-xl px-3 py-2 bg-white dark:bg-slate-800">
                <FiSearch size={14} className="text-gray-400 flex-shrink-0" />
                <input
                  value={histSearch} onChange={e => setHistSearch(e.target.value)}
                  placeholder="পণ্যের নাম বা SKU খুঁজুন..."
                  className="flex-1 text-sm bg-transparent focus:outline-none dark:text-gray-100"
                />
                {histSearch && <button onClick={() => setHistSearch('')} className="text-gray-400"><FiX size={14} /></button>}
              </div>

              {historyGroups.length === 0 && <p className="text-xs text-gray-400 text-center py-3">কোনো পণ্য পাওয়া যায়নি।</p>}

              {historyGroups.map(g => {
                const open = histOpen === g.product_id
                return (
                  <div key={g.product_id} className="rounded-xl border border-gray-100 dark:border-slate-700 overflow-hidden">
                    <button
                      onClick={() => setHistOpen(open ? null : g.product_id)}
                      className="w-full flex items-center justify-between gap-2 p-2.5 text-left hover:bg-gray-50 dark:hover:bg-slate-700/50"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-700 dark:text-gray-200 truncate">{g.name}</p>
                        <p className="text-xs text-gray-400">
                          মোট আনা: <span className="font-semibold text-gray-600 dark:text-gray-300">{g.received.toLocaleString()} {g.unit || 'পিছ'}</span>
                          {g.avg !== null && <> · গড় {fmtMoney(g.avg.toFixed(2))}</>}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <span className="text-xs text-gray-500">{g.rows.length}বার</span>
                        {open ? <FiChevronUp size={15} className="text-gray-400" /> : <FiChevronDown size={15} className="text-gray-400" />}
                      </div>
                    </button>

                    {open && (
                      <div className="border-t border-gray-100 dark:border-slate-700 bg-gray-50/60 dark:bg-slate-700/20 p-2.5 space-y-2">
                        <div className="grid grid-cols-3 gap-1.5 text-center">
                          <div className="bg-white dark:bg-slate-800 rounded-lg py-1.5"><p className="text-[10px] text-gray-400">সর্বনিম্ন দাম</p><p className="text-xs font-bold text-emerald-600">{fmtMoney(g.min)}</p></div>
                          <div className="bg-white dark:bg-slate-800 rounded-lg py-1.5"><p className="text-[10px] text-gray-400">সর্বোচ্চ দাম</p><p className="text-xs font-bold text-red-500">{fmtMoney(g.max)}</p></div>
                          <div className="bg-white dark:bg-slate-800 rounded-lg py-1.5"><p className="text-[10px] text-gray-400">মোট খরচ</p><p className="text-xs font-bold text-gray-700 dark:text-gray-200">{fmtMoney(g.value)}</p></div>
                        </div>

                        <div className="space-y-1">
                          {g.rows.map((r, i) => {
                            const cost = parseFloat(r.unit_cost)
                            const prev = g.rows[i + 1] ? parseFloat(g.rows[i + 1].unit_cost) : null  // আগের (পুরনো) ক্রয়ের দাম
                            const delta = prev !== null ? cost - prev : 0
                            const rec = parseFloat(r.quantity_received) || 0
                            const ord = parseFloat(r.quantity_ordered) || 0
                            return (
                              <div key={`${r.po_id}-${i}`} className="flex items-center justify-between gap-2 text-xs bg-white dark:bg-slate-800 rounded-lg px-2.5 py-2">
                                <div className="min-w-0">
                                  <p className="font-medium text-gray-700 dark:text-gray-200">{fmtDate(r.order_date)}</p>
                                  <p className="text-[11px] text-gray-400 truncate">{r.po_number}</p>
                                </div>
                                <div className="text-right flex-shrink-0">
                                  <p className="font-semibold text-gray-700 dark:text-gray-200">
                                    {rec > 0 ? `${rec.toLocaleString()} পিছ` : `অর্ডার ${ord.toLocaleString()} (আসেনি)`}
                                    {rec > 0 && rec < ord && <span className="text-amber-500 font-normal"> / {ord.toLocaleString()}</span>}
                                  </p>
                                  <p className="text-secondary font-semibold">
                                    {fmtMoney(cost)}
                                    {delta !== 0 && <span className={`ml-1 text-[10px] ${delta > 0 ? 'text-red-500' : 'text-emerald-600'}`}>{delta > 0 ? '▲' : '▼'}{fmtMoney(Math.abs(delta))}</span>}
                                  </p>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </section>
          )}

          {/* পেমেন্ট হিস্ট্রি */}
          {payments.length > 0 && (
            <section className="pt-3 border-t border-gray-100 dark:border-slate-700 space-y-1.5">
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1">পেমেন্ট হিস্ট্রি</p>
              {payments.map(p => (
                <div key={p.id} className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border border-gray-100 dark:border-slate-700 ${p.voided_at ? 'opacity-60' : ''}`}>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-700 dark:text-gray-200">
                      {PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}
                      {p.reference_no && <span className="text-gray-400 font-normal"> — {p.reference_no}</span>}
                      {p.voided_at && <span className="ml-1.5 text-[10px] font-semibold text-red-500">বাতিল</span>}
                    </p>
                    <p className="text-xs text-gray-400">
                      {fmtDate(p.created_at)}{p.recorded_by_name ? ` · ${p.recorded_by_name}` : ''}
                      {p.po_numbers ? ` · ${p.po_numbers}` : ''}
                    </p>
                    {p.voided_at && p.void_reason && <p className="text-[11px] text-red-400">কারণ: {p.void_reason}</p>}
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className={`text-sm font-semibold ${p.voided_at ? 'line-through text-gray-400' : 'text-green-600 dark:text-green-400'}`}>{fmtMoney(p.amount)}</span>
                    {canVoid && !p.voided_at && (
                      <button onClick={() => handleVoidPayment(p)} className="text-[11px] text-red-500 border border-red-200 dark:border-red-900 rounded-lg px-2 py-0.5">বাতিল</button>
                    )}
                  </div>
                </div>
              ))}
            </section>
          )}

          {/* পারফরম্যান্স — অন-টাইম ডেলিভারি % ও গড় লিড টাইম, রিসিভ করা PO থেকে গণনা */}
          {performance && performance.total_received > 0 && (
            <section className="pt-3 border-t border-gray-100 dark:border-slate-700 space-y-2">
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1">পারফরম্যান্স</p>
              <div className="grid grid-cols-2 gap-2">
                <StatChip
                  label="অন-টাইম ডেলিভারি"
                  value={performance.on_time_pct !== null ? `${performance.on_time_pct}%` : 'তথ্য নেই'}
                />
                <StatChip
                  label="গড় লিড টাইম"
                  value={performance.avg_lead_time_days !== null ? `${performance.avg_lead_time_days} দিন` : 'তথ্য নেই'}
                />
              </div>
              {performance.with_expected > 0 && (
                <p className="text-[11px] text-gray-400">{performance.on_time_count}/{performance.with_expected}টা প্রত্যাশিত-তারিখসহ PO সময়মতো এসেছে</p>
              )}
            </section>
          )}

          {/* সাম্প্রতিক ক্রয় আদেশ */}
          {supplier.recent_purchase_orders?.length > 0 && (
            <section className="pt-3 border-t border-gray-100 dark:border-slate-700 space-y-1.5">
              <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1">সাম্প্রতিক ক্রয় আদেশ</p>
              {supplier.recent_purchase_orders.map(po => (
                <button
                  key={po.id}
                  onClick={() => onOpenPO(po.id)}
                  className="w-full flex items-center justify-between gap-2 p-2.5 rounded-xl border border-gray-100 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-700/50 text-left transition-colors"
                >
                  <div>
                    <p className="text-sm font-medium text-gray-700 dark:text-gray-200">{po.po_number}</p>
                    <p className="text-xs text-gray-400">{fmtDate(po.order_date)}</p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className="text-sm font-semibold text-secondary">{fmtMoney(po.total_amount)}</span>
                    <Badge variant={PO_STATUS_CFG[po.status]?.variant} label={PO_STATUS_CFG[po.status]?.label} size="xs" />
                  </div>
                </button>
              ))}
            </section>
          )}
        </div>
      )}

      {supplier && (
        <div className="flex items-center justify-end gap-2 mt-5 pt-4 border-t border-gray-100 dark:border-slate-700">
          <Button icon={<FiEdit />} onClick={() => onEdit(supplier)}>সম্পাদনা করুন</Button>
        </div>
      )}
    </Modal>

    {/* Modal-এর বাইরে (sibling) — ভেতরে বসালে animate-slide-up-এর transform fixed পজিশন ভাঙে */}
    <SupplierLedgerModal
      isOpen={showLedger}
      supplierId={supplierId}
      supplierName={supplier?.name}
      onClose={() => setShowLedger(false)}
    />
    </>
  )
}
