import { useState, useEffect, useCallback } from 'react'
import api from '../../api/axios'
import Table, { Pagination } from '../../components/ui/Table'
import Button from '../../components/ui/Button'
import Input, { Select, Textarea } from '../../components/ui/Input'
import Modal from '../../components/ui/Modal'
import Badge from '../../components/ui/Badge'
import PurchaseOrderDetailModal from '../../components/PurchaseOrderDetailModal'
import toast from 'react-hot-toast'
import { FiPlus, FiEye, FiTrash2, FiPackage, FiX, FiSearch, FiCheck, FiSend, FiEdit2, FiCopy, FiMoreVertical, FiFileText, FiMessageCircle } from 'react-icons/fi'

const STATUS_CFG = {
  draft:     { variant: 'gray',     label: 'ড্রাফট' },
  ordered:   { variant: 'info',     label: 'অর্ডার করা হয়েছে' },
  partial:   { variant: 'warning',  label: 'আংশিক গ্রহণ' },
  received:  { variant: 'approved', label: 'সম্পূর্ণ গ্রহণ' },
  cancelled: { variant: 'rejected', label: 'বাতিল' },
}

const STATUS_OPTIONS = [
  { value: 'draft',     label: 'ড্রাফট' },
  { value: 'ordered',   label: 'অর্ডার করা হয়েছে' },
  { value: 'partial',   label: 'আংশিক গ্রহণ' },
  { value: 'ordered,partial', label: 'পথে থাকা (অর্ডার + আংশিক)' }, // কার্ড থেকেও এই মান বসে
  { value: 'received',  label: 'সম্পূর্ণ গ্রহণ' },
  { value: 'cancelled', label: 'বাতিল' },
]

const PAYMENT_OPTIONS = [
  { value: 'due',     label: 'বাকি আছে' },
  { value: 'advance', label: 'অগ্রিম দেওয়া' },
  { value: 'settled', label: 'পরিশোধিত' },
]

const taka = (n) => `৳${Number(n || 0).toLocaleString()}`

// ঢাকার দেশি নম্বর → আন্তর্জাতিক ফরম্যাট (wa.me-র জন্য); নম্বর না থাকলে ফাঁকা
const toIntlPhone = (raw) => {
  const d = String(raw || '').replace(/\D/g, '')
  if (!d) return ''
  if (d.startsWith('880')) return d
  if (d.startsWith('0')) return '88' + d
  return '880' + d
}
const ymd = (d) => (d ? String(d).slice(0, 10) : '') // date কলাম → YYYY-MM-DD (input[type=date]-এর জন্য)

// অ্যাকশন-শিটের একটা সারি
function ActionRow({ icon, label, onClick, tone, busy, disabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`w-full flex items-center gap-3 px-3 py-3 rounded-xl border text-sm font-medium text-left disabled:opacity-60 ${
        tone === 'primary'
          ? 'bg-primary text-white border-primary'
          : 'border-gray-200 dark:border-slate-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-slate-700/40'
      }`}
    >
      <span className="text-base flex-shrink-0">{icon}</span>
      <span className="flex-1">{label}{busy ? ' …' : ''}</span>
    </button>
  )
}

// তালিকার ওপরের ক্লিকযোগ্য সামারি কার্ড — চাপলে সংশ্লিষ্ট ফিল্টার চালু/বন্ধ হয়
function SummaryCard({ title, value, sub, tone = 'gray', active, onClick }) {
  const TONES = {
    red:   'text-red-600',
    amber: 'text-amber-600',
    blue:  'text-blue-600',
    gray:  'text-gray-800 dark:text-gray-100',
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className={`text-left rounded-xl border p-3 bg-white dark:bg-slate-800 transition-shadow hover:shadow-sm ${
        active ? 'border-primary ring-2 ring-primary/30' : 'border-gray-200 dark:border-slate-700'
      }`}
    >
      <p className="text-xs text-gray-500 dark:text-gray-400">{title}</p>
      <p className={`text-lg font-bold leading-tight ${TONES[tone] || TONES.gray}`}>{value}</p>
      <p className="text-[11px] text-gray-400">{sub}</p>
    </button>
  )
}

const fmtDate = (d) => d ? new Date(d).toLocaleDateString('bn-BD', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'

const CURRENCY_OPTIONS = [
  { value: 'BDT', label: 'BDT (৳)' },
  { value: 'USD', label: 'USD ($)' },
  { value: 'EUR', label: 'EUR (€)' },
  { value: 'CNY', label: 'CNY (¥)' },
  { value: 'INR', label: 'INR (₹)' },
  { value: 'GBP', label: 'GBP (£)' },
  { value: 'OTHER', label: 'অন্যান্য' },
]

const ALLOCATION_OPTIONS = [
  { value: 'value',    label: 'মূল্য অনুযায়ী (দামি আইটেম বেশি ভাগ পাবে)' },
  { value: 'quantity', label: 'পরিমাণ অনুযায়ী' },
  { value: 'equal',    label: 'সমান ভাগে' },
]

export default function AdminPurchaseOrders() {
  const [pos,        setPos]        = useState([])
  const [loading,    setLoading]    = useState(true)
  const [pagination, setPagination] = useState({ page: 1, limit: 30, total: 0 })
  const [statusFilter, setStatusFilter] = useState('')
  const [supplierFilter, setSupplierFilter] = useState('')
  const [search, setSearch] = useState('')
  const [payFilter, setPayFilter] = useState('')       // due | advance | settled
  const [overdueOnly, setOverdueOnly] = useState(false) // শুধু প্রত্যাশিত তারিখ পেরোনো
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [summary, setSummary] = useState(null)          // ওপরের কার্ডের ডেটা
  const [editingId, setEditingId] = useState(null)      // null = নতুন PO; নইলে এডিট হচ্ছে এমন ড্রাফটের id
  const [actionPo, setActionPo] = useState(null)        // ⋮ অ্যাকশন-শিটে খোলা PO সারি
  const [busyKey, setBusyKey] = useState('')            // চলমান কাজ, যেমন 'pdf:<id>'
  const [waShare, setWaShare] = useState(null)          // WhatsApp প্রিভিউ { po_number, text, url, hasPhone }

  const [suppliers, setSuppliers] = useState([])
  const [products,  setProducts]  = useState([])
  const [warehouses, setWarehouses] = useState([]) // ✅ মাল্টি-ওয়্যারহাউজ ধাপ ৪
  const [mapLoading, setMapLoading] = useState(false)       // সাপ্লায়ারের পণ্য-ম্যাপিং লোড হচ্ছে কিনা
  const [showAllProducts, setShowAllProducts] = useState(false) // true হলে সাপ্লায়ার-ফিল্টার ছাড়াই সব পণ্য দেখাবে
  const [supplierProductMap, setSupplierProductMap] = useState({}) // { product_id: {unit_price, lead_time_days} } — বর্তমানে বাছাই করা সাপ্লায়ারের দাম-ম্যাপিং

  const [createOpen, setCreateOpen] = useState(false)
  const [form, setForm] = useState({ supplier_id: '', warehouse_id: '', order_date: '', expected_date: '', notes: '', currency: 'BDT', exchange_rate: '1', cost_allocation_method: 'value' })
  const [items, setItems] = useState([])
  const [pickerOpen, setPickerOpen] = useState(false)   // ✅ একসাথে একাধিক পণ্য বাছাইয়ের প্যানেল
  const [pickerSearch, setPickerSearch] = useState('')
  const [pickerSel, setPickerSel] = useState([])          // বাছাই করা product_id-র তালিকা
  const [saving, setSaving] = useState(false)

  const [detailId, setDetailId] = useState(null)

  const fetchPOs = useCallback(async (page = 1) => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ page, limit: pagination.limit })
      if (statusFilter)   params.set('status', statusFilter)
      if (supplierFilter) params.set('supplier_id', supplierFilter)
      if (search)         params.set('search', search)
      if (payFilter)      params.set('payment', payFilter)
      if (overdueOnly)    params.set('overdue', '1')
      if (fromDate)       params.set('from', fromDate)
      if (toDate)         params.set('to', toDate)
      const res = await api.get(`/purchase-orders?${params.toString()}`)
      setPos(res.data.data)
      setPagination(res.data.pagination)
    } catch { toast.error('তথ্য আনতে সমস্যা হয়েছে।') }
    finally { setLoading(false) }
  }, [statusFilter, supplierFilter, search, payFilter, overdueOnly, fromDate, toDate, pagination.limit])

  const fetchSummary = useCallback(async () => {
    try {
      const res = await api.get('/purchase-orders/summary')
      setSummary(res.data.data)
    } catch { /* কার্ড না এলেও তালিকা স্বাভাবিক কাজ করবে */ }
  }, [])

  const fetchSuppliers = async () => {
    try {
      const res = await api.get('/suppliers?is_active=true')
      setSuppliers(res.data.data)
    } catch { /* ফিল্টার/ফর্ম কাজ করবে না, কিন্তু পেজ ভাঙবে না */ }
  }

  // warehouse_id দিলে প্রতিটি পণ্যে warehouse_stock_qty (ওই গুদামের স্টক) আসে
  const fetchProducts = async (warehouseId = '') => {
    try {
      const qs = new URLSearchParams({ is_active: 'true' })
      if (warehouseId) qs.set('warehouse_id', warehouseId)
      const res = await api.get(`/products?${qs.toString()}`)
      setProducts(res.data.data)
    } catch { /* একইভাবে সামলানো */ }
  }

  // ✅ মাল্টি-ওয়্যারহাউজ ধাপ ৪
  const fetchWarehouses = async () => {
    try {
      const res = await api.get('/warehouses?is_active=true')
      setWarehouses(res.data.data)
    } catch { /* ফর্মে গুদাম ড্রপডাউন খালি থাকবে, বাকি সব কাজ করবে */ }
  }

  useEffect(() => { fetchSuppliers(); fetchWarehouses(); fetchSummary() }, [])
  // গুদাম বদলালে সেই গুদামের স্টক সহ পণ্য আবার আনা হবে
  useEffect(() => { fetchProducts(form.warehouse_id) }, [form.warehouse_id])
  useEffect(() => { fetchPOs(1) }, [statusFilter, supplierFilter, search, payFilter, overdueOnly, fromDate, toDate])

  // সাপ্লায়ার বদলালে সেই সাপ্লায়ারের দাম-ম্যাপিং লোড — item row-এ পণ্য বাছাইয়ের সময় auto-suggest-এ ব্যবহৃত হবে
  useEffect(() => {
    setShowAllProducts(false)
    if (!form.supplier_id) { setSupplierProductMap({}); setMapLoading(false); return }
    let cancelled = false
    setMapLoading(true)
    ;(async () => {
      try {
        const res = await api.get(`/suppliers/${form.supplier_id}/products`)
        if (cancelled) return
        const map = {}
        res.data.data.forEach(sp => { map[sp.product_id] = { unit_price: sp.unit_price, lead_time_days: sp.lead_time_days } })
        setSupplierProductMap(map)
      } catch { if (!cancelled) setSupplierProductMap({}) /* ম্যাপিং না এলেও generic cost_price ফলব্যাক কাজ করবে */ }
      finally { if (!cancelled) setMapLoading(false) }
    })()
    return () => { cancelled = true }
  }, [form.supplier_id])

  const supplierOptions = suppliers.map(s => ({ value: s.id, label: s.name }))
  const warehouseOptions = warehouses.map(w => ({ value: w.id, label: w.name })) // ✅ মাল্টি-ওয়্যারহাউজ ধাপ ৪

  // ── Create Modal হ্যান্ডলার ──
  const openCreate = () => {
    // ডিফল্ট গুদাম প্রি-সিলেক্ট করা থাকবে (না দিলেও ব্যাকএন্ড এমনিতেই ডিফল্ট বসিয়ে দেয়,
    // কিন্তু ফর্মে দেখানো থাকলে অ্যাডমিন সহজে বদলে নিতে পারবে)
    const defaultWarehouseId = warehouses.find(w => w.is_default)?.id || ''
    setForm({ supplier_id: '', warehouse_id: defaultWarehouseId, order_date: '', expected_date: '', notes: '', currency: 'BDT', exchange_rate: '1', cost_allocation_method: 'value' })
    setItems([])
    setPickerOpen(false); setPickerSearch(''); setPickerSel([])
    setSupplierProductMap({})
    setShowAllProducts(false)
    setEditingId(null)
    setCreateOpen(true)
  }

  // ── বিদ্যমান PO থেকে ফর্ম ভরা (এডিট ও কপি দুটোর জন্য) ──
  const fetchPoDetail = async (id) => {
    const res = await api.get(`/purchase-orders/${id}`)
    return res.data.data
  }

  const fillFormFromPo = (d, { copy }) => {
    const defaultWarehouseId = warehouses.find(w => w.is_default)?.id || ''
    setForm({
      supplier_id: d.supplier_id || '',
      warehouse_id: d.warehouse_id || defaultWarehouseId,
      order_date: copy ? '' : ymd(d.order_date),
      expected_date: copy ? '' : ymd(d.expected_date),
      notes: copy ? '' : (d.notes || ''),
      currency: d.currency || 'BDT',
      exchange_rate: String(d.exchange_rate ?? 1),
      cost_allocation_method: d.cost_allocation_method || 'value',
    })
    setItems((d.items || []).map(it => ({
      product_id: it.product_id,
      quantity_ordered: String(it.quantity_ordered ?? ''),
      unit_cost: String(it.unit_cost ?? ''),
      foreign_unit_cost: it.foreign_unit_cost != null ? String(it.foreign_unit_cost) : '',
      // সক্রিয় পণ্যের তালিকায় না থাকলেও (নিষ্ক্রিয়/পুরোনো) নাম দেখানোর জন্য
      _name: it.product_name, _sku: it.sku, _unit: it.unit,
    })))
    setPickerOpen(false); setPickerSearch(''); setPickerSel([])
    setShowAllProducts(false)
  }

  const openEdit = async (po) => {
    setBusyKey(`edit:${po.id}`)
    try {
      const d = await fetchPoDetail(po.id)
      if (d.status !== 'draft') { toast.error('শুধু ড্রাফট PO এডিট করা যায়।'); fetchPOs(pagination.page); return }
      fillFormFromPo(d, { copy: false })
      setEditingId(po.id)
      setActionPo(null)
      setCreateOpen(true)
    } catch (err) {
      toast.error(err.response?.data?.message || 'PO লোড করতে সমস্যা হয়েছে।')
    } finally { setBusyKey('') }
  }

  const openCopy = async (po) => {
    setBusyKey(`copy:${po.id}`)
    try {
      const d = await fetchPoDetail(po.id)
      fillFormFromPo(d, { copy: true })
      setEditingId(null)
      setActionPo(null)
      setCreateOpen(true)
      toast.success('কপি করা হয়েছে — তারিখ ও পরিমাণ দেখে ড্রাফট সেভ করুন।')
    } catch (err) {
      toast.error(err.response?.data?.message || 'PO লোড করতে সমস্যা হয়েছে।')
    } finally { setBusyKey('') }
  }

  // ── লিস্ট থেকেই সরাসরি অর্ডার করা (ড্রাফট → অর্ডার) ──
  const handleQuickPlaceOrder = async (po) => {
    if (!window.confirm(`"${po.po_number}" এখনই "${po.supplier_name}"-কে অর্ডার করবেন?\nঅর্ডার করার পর আর এডিট করা যাবে না।`)) return
    setBusyKey(`place:${po.id}`)
    try {
      const res = await api.post(`/purchase-orders/${po.id}/place-order`)
      toast.success(res.data.message || 'অর্ডার করা হয়েছে।')
      fetchPOs(pagination.page)
      fetchSummary()
    } catch (err) {
      toast.error(err.response?.data?.message || 'অর্ডার করতে সমস্যা হয়েছে।')
    } finally { setBusyKey(''); setActionPo(null) }
  }

  // ── PDF: মোবাইলে শেয়ার-শিট (WhatsApp ইত্যাদি), না থাকলে ডাউনলোড ──
  const handlePdf = async (po) => {
    setBusyKey(`pdf:${po.id}`)
    try {
      const res = await api.get(`/purchase-orders/${po.id}/pdf`, { responseType: 'blob' })
      const blob = new Blob([res.data], { type: 'application/pdf' })
      const fileName = `${po.po_number}.pdf`
      const file = typeof File !== 'undefined' ? new File([blob], fileName, { type: 'application/pdf' }) : null
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: po.po_number }); setActionPo(null); return }
        catch (e) { if (e && e.name === 'AbortError') return /* ব্যবহারকারী নিজে বাতিল করেছেন */ }
      }
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = fileName
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => window.URL.revokeObjectURL(url), 1500)
      setActionPo(null)
    } catch {
      toast.error('PDF তৈরি করতে সমস্যা হয়েছে।')
    } finally { setBusyKey('') }
  }

  // ── WhatsApp: মেসেজ বানিয়ে প্রিভিউ দেখাই; "খুলুন" একটা সত্যিকারের লিংক (পপআপ-ব্লকে আটকায় না) ──
  const handleWhatsApp = async (po) => {
    setBusyKey(`wa:${po.id}`)
    try {
      const d = await fetchPoDetail(po.id)
      const lines = (d.items || []).map((it, i) => {
        const q = Number(it.quantity_ordered) || 0
        const c = Number(it.unit_cost) || 0
        return `${i + 1}. ${it.product_name} — ${q.toLocaleString()} × ${taka(c)} = ${taka(q * c)}`
      })
      const text = [
        `*ক্রয় অর্ডার ${d.po_number}*`,
        `সাপ্লায়ার: ${d.supplier_name}`,
        `অর্ডারের তারিখ: ${fmtDate(d.order_date)}`,
        d.expected_date ? `প্রত্যাশিত ডেলিভারি: ${fmtDate(d.expected_date)}` : null,
        '',
        ...lines,
        '',
        `*মোট: ${taka(d.total_amount)}*`,
        d.notes ? `\nনোট: ${d.notes}` : null,
      ].filter(x => x !== null).join('\n')
      const phone = toIntlPhone(d.supplier_phone)
      setWaShare({ po_number: d.po_number, text, hasPhone: !!phone, url: `https://wa.me/${phone}?text=${encodeURIComponent(text)}` })
      setActionPo(null)
    } catch (err) {
      toast.error(err.response?.data?.message || 'PO লোড করতে সমস্যা হয়েছে।')
    } finally { setBusyKey('') }
  }

  const copyWaText = async () => {
    try { await navigator.clipboard.writeText(waShare.text); toast.success('মেসেজ কপি হয়েছে।') }
    catch { toast.error('কপি করা যায়নি।') }
  }

  const setItemField = (idx, key, value) => {
    setItems(prev => prev.map((it, i) => i === idx ? { ...it, [key]: value } : it))
  }

  const removeItemRow = (idx) => setItems(prev => prev.filter((_, i) => i !== idx))

  // স্টক: গুদাম বাছা থাকলে ওই গুদামের স্টক, নইলে মোট স্টক
  const stockOf = (p) => {
    if (!p) return 0
    if (form.warehouse_id && p.warehouse_stock_qty !== undefined && p.warehouse_stock_qty !== null) return Number(p.warehouse_stock_qty) || 0
    return Number(p.stock) || 0
  }
  const stockLabel = form.warehouse_id ? 'এই গুদামে স্টক' : 'বর্তমান স্টক'

  // দাম: আগে সাপ্লায়ার-নির্দিষ্ট দর, না থাকলে পণ্যের cost_price
  const defaultCostOf = (p) => {
    const sp = supplierProductMap[p.id]
    if (sp && sp.unit_price !== undefined && sp.unit_price !== null) return sp.unit_price
    return p.cost_price ? p.cost_price : ''
  }

  const togglePick = (id) => setPickerSel(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])

  // বাছাই করা সব পণ্য একবারে তালিকায় যোগ
  const addPickedProducts = () => {
    if (pickerSel.length === 0) return
    setItems(prev => {
      const existing = new Set(prev.map(it => it.product_id))
      const added = pickerSel
        .filter(id => !existing.has(id))
        .map(id => {
          const p = products.find(x => x.id === id)
          return { product_id: id, quantity_ordered: '', unit_cost: p ? defaultCostOf(p) : '', foreign_unit_cost: '' }
        })
      return [...prev, ...added]
    })
    setPickerSel([]); setPickerSearch(''); setPickerOpen(false)
  }

  // সাপ্লায়ারের ম্যাপ করা পণ্য আছে কিনা; থাকলে ডিফল্টে শুধু সেগুলোই দেখানো হবে
  const mappedCount = Object.keys(supplierProductMap).length
  const hasMapping = mappedCount > 0
  const filterBySupplier = hasMapping && !showAllProducts
  const pickerList = products.filter(p => {
    if (filterBySupplier && supplierProductMap[p.id] === undefined) return false
    const q = pickerSearch.trim().toLowerCase()
    if (!q) return true
    return (p.name || '').toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q)
  })

  const itemsTotal = items.reduce((sum, it) => {
    const q = parseFloat(it.quantity_ordered) || 0
    const c = parseFloat(it.unit_cost) || 0
    return sum + (q * c)
  }, 0)

  const handleCreate = async () => {
    if (!form.supplier_id) { toast.error('সাপ্লায়ার বাছাই করুন।'); return }
    if (items.length === 0) { toast.error('অন্তত একটি পণ্য যোগ করুন।'); return }
    const missingQty = items.find(it => !it.quantity_ordered || parseInt(it.quantity_ordered, 10) <= 0)
    if (missingQty) {
      const p = products.find(x => x.id === missingQty.product_id)
      toast.error(`"${p?.name || 'পণ্য'}"-এর পরিমাণ দিন।`)
      return
    }
    const validItems = items
    if (form.currency !== 'BDT' && (!form.exchange_rate || parseFloat(form.exchange_rate) <= 0)) {
      toast.error('বিদেশি মুদ্রার জন্য সঠিক এক্সচেঞ্জ রেট দিন।')
      return
    }

    setSaving(true)
    try {
      const payload = {
        ...form,
        exchange_rate: parseFloat(form.exchange_rate) || 1,
        items: validItems.map(it => ({
          product_id: it.product_id,
          quantity_ordered: parseInt(it.quantity_ordered, 10),
          unit_cost: parseFloat(it.unit_cost) || 0,
          foreign_unit_cost: it.foreign_unit_cost ? parseFloat(it.foreign_unit_cost) : null,
        }))
      }
      const res = editingId
        ? await api.put(`/purchase-orders/${editingId}`, payload)
        : await api.post('/purchase-orders', payload)
      toast.success(res.data.message)
      setCreateOpen(false)
      fetchPOs(editingId ? pagination.page : 1)
      setEditingId(null)
      fetchSummary()
    } catch (err) {
      toast.error(err.response?.data?.message || (editingId ? 'আপডেট করতে সমস্যা হয়েছে।' : 'তৈরি করতে সমস্যা হয়েছে।'))
    } finally { setSaving(false) }
  }

  const handleDeleteDraft = async (po) => {
    if (!window.confirm(`ড্রাফট PO "${po.po_number}" মুছে ফেলতে চান?`)) return
    try {
      await api.delete(`/purchase-orders/${po.id}`)
      toast.success('মুছে ফেলা হয়েছে।')
      fetchPOs(pagination.page)
      fetchSummary()
    } catch (err) { toast.error(err.response?.data?.message || 'সমস্যা হয়েছে।') }
  }

  const columns = [
    {
      title: 'PO নাম্বার',
      render: (_, row) => (
        <div>
          <p className="font-mono font-semibold text-sm text-gray-800 dark:text-gray-100">{row.po_number}</p>
          <p className="text-xs text-gray-400">{fmtDate(row.order_date)}</p>
        </div>
      )
    },
    { title: 'সাপ্লায়ার', render: (_, row) => <span className="text-sm text-gray-700 dark:text-gray-200">{row.supplier_name}</span> },
    {
      title: 'মূল্য / আইটেম',
      render: (_, row) => (
        <div>
          <p className="font-semibold text-secondary">৳{parseFloat(row.total_amount).toLocaleString()}</p>
          <p className="text-xs text-gray-400">{Number(row.item_count) > 0 ? `${row.item_count} আইটেম` : 'ম্যানুয়াল এন্ট্রি'}</p>
          {['ordered', 'partial', 'received'].includes(row.status) && (() => {
            const received = parseFloat(row.received_value || 0)
            const paid     = parseFloat(row.paid_amount || 0)
            const due      = Math.max(0, received - paid)
            const advance  = Math.max(0, paid - received)
            const hasItems = Number(row.item_count) > 0 // আইটেম-ছাড়া PO = সফটওয়্যারের আগের ম্যানুয়াল এন্ট্রি; এদের বাকি/অগ্রিম দেখানো হয় না
            if (due > 0)                  return <p className="text-xs text-red-500">বাকি ৳{due.toLocaleString()}</p>
            if (advance > 0 && hasItems)  return <p className="text-xs text-blue-600">অগ্রিম ৳{advance.toLocaleString()}</p>
            if (received === 0 && paid === 0) return <p className="text-xs text-gray-400">মাল আসেনি</p>
            return <p className="text-xs text-emerald-600">পরিশোধিত ✓</p>
          })()}
        </div>
      )
    },
    {
      title: 'অবস্থা',
      render: (_, row) => (
        <div>
          <Badge variant={STATUS_CFG[row.status]?.variant} label={STATUS_CFG[row.status]?.label} size="xs" />
          {row.status === 'draft' && (
            <button
              type="button"
              onClick={() => handleQuickPlaceOrder(row)}
              disabled={!!busyKey}
              className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-primary disabled:opacity-50"
            >
              <FiSend size={11} /> {busyKey === `place:${row.id}` ? 'অর্ডার হচ্ছে…' : 'অর্ডার করুন'}
            </button>
          )}
          {['ordered', 'partial'].includes(row.status) && (() => {
            const qo = parseFloat(row.qty_ordered || 0)
            const qr = parseFloat(row.qty_received || 0)
            const exp = row.expected_date ? String(row.expected_date).slice(0, 10) : null
            const todayBD = new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10) // ঢাকার আজকের তারিখ
            const daysLate = exp ? Math.floor((Date.parse(todayBD) - Date.parse(exp)) / 86400000) : 0
            return (
              <div className="mt-1 space-y-0.5">
                {row.status === 'partial' && qo > 0 && (
                  <p className="text-[11px] text-blue-600">{qr}/{qo} পিস এসেছে</p>
                )}
                {exp && daysLate > 0 && <p className="text-[11px] font-semibold text-red-500">{daysLate} দিন দেরি</p>}
                {exp && daysLate <= 0 && <p className="text-[11px] text-gray-400">প্রত্যাশিত {fmtDate(row.expected_date)}</p>}
              </div>
            )
          })()}
        </div>
      )
    },
    {
      title: 'কার্যক্রম',
      render: (_, row) => (
        <div className="flex gap-1">
          <button onClick={() => setDetailId(row.id)} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500" title="বিস্তারিত">
            <FiEye size={15} />
          </button>
          <button onClick={() => setActionPo(row)} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500" title="আরও অ্যাকশন">
            <FiMoreVertical size={15} />
          </button>
          {row.status === 'draft' && (
            <button onClick={() => handleDeleteDraft(row)} className="p-1.5 rounded-lg hover:bg-red-50 text-red-500" title="ডিলিট">
              <FiTrash2 size={15} />
            </button>
          )}
        </div>
      )
    }
  ]

  const totalPages = Math.max(1, Math.ceil(pagination.total / pagination.limit))

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-2xl font-bold text-gray-800 dark:text-gray-100">ক্রয় অর্ডার (Purchase Order)</h1>
        <Button icon={<FiPlus />} onClick={openCreate}>নতুন PO</Button>
      </div>

      {/* সামারি কার্ড — চাপলে ফিল্টার চালু/বন্ধ */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <SummaryCard
            title="মোট বাকি"
            value={taka(summary.total_due)}
            sub={`${summary.due_po_count}টি PO-তে`}
            tone={Number(summary.total_due) > 0 ? 'red' : 'gray'}
            active={payFilter === 'due'}
            onClick={() => setPayFilter(v => v === 'due' ? '' : 'due')}
          />
          <SummaryCard
            title="ড্রাফট"
            value={`${summary.draft_count}টি`}
            sub={taka(summary.draft_amount)}
            tone="amber"
            active={statusFilter === 'draft'}
            onClick={() => setStatusFilter(v => v === 'draft' ? '' : 'draft')}
          />
          <SummaryCard
            title="পথে থাকা"
            value={`${summary.in_transit_count}টি`}
            sub={taka(summary.in_transit_amount)}
            tone="blue"
            active={statusFilter === 'ordered,partial'}
            onClick={() => setStatusFilter(v => v === 'ordered,partial' ? '' : 'ordered,partial')}
          />
          <SummaryCard
            title="দেরিতে"
            value={`${summary.overdue_count}টি`}
            sub="প্রত্যাশিত তারিখ পেরিয়েছে"
            tone={Number(summary.overdue_count) > 0 ? 'red' : 'gray'}
            active={overdueOnly}
            onClick={() => setOverdueOnly(v => !v)}
          />
        </div>
      )}

      {/* ফিল্টার */}
      <div className="flex flex-wrap gap-3 items-end">
        <Input placeholder="PO নম্বর বা সাপ্লায়ার খুঁজুন..." value={search} onChange={e => setSearch(e.target.value)} className="min-w-[200px] flex-1" />
        <Select
          options={STATUS_OPTIONS}
          placeholder="সব অবস্থা"
          value={statusFilter}
          onChange={e => setStatusFilter(e.target.value)}
          className="w-48"
        />
        <Select
          options={supplierOptions}
          placeholder="সব সাপ্লায়ার"
          value={supplierFilter}
          onChange={e => setSupplierFilter(e.target.value)}
          className="w-56"
        />
        <Select
          options={PAYMENT_OPTIONS}
          placeholder="পেমেন্ট: সব"
          value={payFilter}
          onChange={e => setPayFilter(e.target.value)}
          className="w-44"
        />
        <Input label="অর্ডার তারিখ — থেকে" type="date" value={fromDate} max={toDate || undefined} onChange={e => setFromDate(e.target.value)} className="w-44" />
        <Input label="পর্যন্ত" type="date" value={toDate} min={fromDate || undefined} onChange={e => setToDate(e.target.value)} className="w-44" />
        {(statusFilter || supplierFilter || search || payFilter || overdueOnly || fromDate || toDate) && (
          <button
            type="button"
            onClick={() => { setStatusFilter(''); setSupplierFilter(''); setSearch(''); setPayFilter(''); setOverdueOnly(false); setFromDate(''); setToDate('') }}
            className="flex items-center gap-1 text-sm text-red-500 hover:text-red-600 px-2 py-2"
          >
            <FiX /> ফিল্টার মুছুন
          </button>
        )}
      </div>

      <Table columns={columns} data={pos} loading={loading} emptyText="কোনো Purchase Order নেই।" />
      <Pagination page={pagination.page} totalPages={totalPages} onChange={(p) => fetchPOs(p)} />

      {/* ══════ CREATE MODAL ══════ */}
      <Modal isOpen={createOpen} onClose={() => setCreateOpen(false)} title={editingId ? '✏️ ড্রাফট PO সম্পাদনা' : '➕ নতুন Purchase Order'} size="lg">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="সাপ্লায়ার *"
              options={supplierOptions}
              value={form.supplier_id}
              onChange={e => setForm(prev => ({ ...prev, supplier_id: e.target.value }))}
            />
            <Select
              label="গুদাম"
              options={warehouseOptions}
              value={form.warehouse_id}
              onChange={e => setForm(prev => ({ ...prev, warehouse_id: e.target.value }))}
              hint="না বাছলে ডিফল্ট গুদাম বসবে"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Select
              label="মুদ্রা"
              options={CURRENCY_OPTIONS}
              value={form.currency}
              onChange={e => setForm(prev => ({ ...prev, currency: e.target.value, exchange_rate: e.target.value === 'BDT' ? '1' : prev.exchange_rate }))}
            />
            {form.currency !== 'BDT' && (
              <Input
                label={`১ ${form.currency} = কত ৳`}
                type="number" step="0.0001" min="0"
                value={form.exchange_rate}
                onChange={e => setForm(prev => ({ ...prev, exchange_rate: e.target.value }))}
                placeholder="যেমন: ১২২.৫"
              />
            )}
          </div>
          {form.currency !== 'BDT' && (
            <p className="text-[11px] text-gray-400 -mt-2">
              নিচে পণ্যের দাম (৳) BDT-তেই দিন — বিদেশি মুদ্রার দামটা শুধু রেফারেন্সের জন্য প্রতি আইটেমে আলাদাভাবে লিখতে পারবেন
            </p>
          )}

          <Select
            label="অতিরিক্ত খরচ বণ্টন পদ্ধতি (শিপমেন্ট/কাস্টমস ইত্যাদি পরে যোগ করলে)"
            options={ALLOCATION_OPTIONS}
            value={form.cost_allocation_method}
            onChange={e => setForm(prev => ({ ...prev, cost_allocation_method: e.target.value }))}
          />

          <div className="grid grid-cols-2 gap-3">
            <Input label="অর্ডার তারিখ" type="date" value={form.order_date} onChange={e => setForm(prev => ({ ...prev, order_date: e.target.value }))} />
            <Input label="প্রত্যাশিত ডেলিভারি" type="date" value={form.expected_date} onChange={e => setForm(prev => ({ ...prev, expected_date: e.target.value }))} />
          </div>

          <Textarea label="নোট" value={form.notes} onChange={e => setForm(prev => ({ ...prev, notes: e.target.value }))} rows={2} />

          {/* Line items */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                পণ্য তালিকা {items.length > 0 && <span className="text-xs text-gray-400">({items.length}টি)</span>}
              </label>
              <button
                type="button"
                onClick={() => { if (!form.supplier_id) { toast.error('আগে সাপ্লায়ার বাছাই করুন।'); return } setPickerOpen(o => !o) }}
                className="text-xs text-white bg-primary px-3 py-1.5 rounded-lg font-medium flex items-center gap-1 hover:opacity-90"
              >
                <FiPlus size={12} /> পণ্য যোগ করুন
              </button>
            </div>

            {/* ── একাধিক পণ্য বাছাইয়ের প্যানেল ── */}
            {pickerOpen && (
              <div className="border border-primary/30 rounded-xl mb-3 overflow-hidden bg-white dark:bg-slate-800">
                <div className="p-2 border-b border-gray-100 dark:border-slate-700 flex items-center gap-2">
                  <FiSearch className="text-gray-400 flex-shrink-0 ml-1" size={14} />
                  <input
                    autoFocus
                    value={pickerSearch}
                    onChange={e => setPickerSearch(e.target.value)}
                    placeholder="পণ্যের নাম বা SKU খুঁজুন..."
                    className="flex-1 text-sm bg-transparent focus:outline-none dark:text-gray-100"
                  />
                  <button type="button" onClick={() => { setPickerOpen(false); setPickerSel([]) }} className="p-1 text-gray-400"><FiX size={14} /></button>
                </div>

                {/* সাপ্লায়ার ফিল্টারের অবস্থা */}
                {!mapLoading && (
                  <div className="px-3 py-1.5 text-[11px] flex items-center justify-between bg-gray-50 dark:bg-slate-700/40 border-b border-gray-100 dark:border-slate-700">
                    {hasMapping ? (
                      <>
                        <span className="text-gray-500">
                          {showAllProducts ? `সব পণ্য দেখানো হচ্ছে (${products.length}টি)` : `এই সাপ্লায়ারের ${mappedCount}টি পণ্য দেখানো হচ্ছে`}
                        </span>
                        <button type="button" onClick={() => setShowAllProducts(v => !v)} className="text-primary font-semibold">
                          {showAllProducts ? 'শুধু এই সাপ্লায়ারের' : 'সব পণ্য দেখান'}
                        </button>
                      </>
                    ) : (
                      <span className="text-amber-600">এই সাপ্লায়ারের কোনো পণ্য ম্যাপ করা নেই, তাই সব পণ্য দেখানো হচ্ছে।</span>
                    )}
                  </div>
                )}

                <div className="max-h-64 overflow-y-auto divide-y divide-gray-100 dark:divide-slate-700">
                  {mapLoading && <p className="text-xs text-gray-400 text-center py-6">সাপ্লায়ারের পণ্য লোড হচ্ছে...</p>}
                  {!mapLoading && pickerList.length === 0 && <p className="text-xs text-gray-400 text-center py-6">কোনো পণ্য পাওয়া যায়নি।</p>}
                  {!mapLoading && pickerList.map(p => {
                    const already = items.some(it => it.product_id === p.id)
                    const checked = pickerSel.includes(p.id)
                    const stock   = stockOf(p)
                    const cost    = defaultCostOf(p)
                    const isSupplierPrice = supplierProductMap[p.id] !== undefined
                    return (
                      <button
                        type="button" key={p.id} disabled={already}
                        onClick={() => togglePick(p.id)}
                        className={`w-full flex items-center gap-3 px-3 py-2.5 text-left ${already ? 'opacity-40' : 'hover:bg-gray-50 dark:hover:bg-slate-700/50'} ${checked ? 'bg-primary/5' : ''}`}
                      >
                        <span className={`w-5 h-5 rounded-md border flex items-center justify-center flex-shrink-0 ${checked || already ? 'bg-primary border-primary text-white' : 'border-gray-300 dark:border-slate-500'}`}>
                          {(checked || already) && <FiCheck size={12} />}
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className="block text-sm font-medium text-gray-800 dark:text-gray-100 truncate">{p.name}</span>
                          <span className="block text-[11px] text-gray-400 truncate">{p.sku}{already && ' · যোগ করা হয়েছে'}</span>
                        </span>
                        <span className="text-right flex-shrink-0">
                          <span className={`block text-xs font-semibold ${stock <= 0 ? 'text-red-500' : p.is_low_stock ? 'text-amber-500' : 'text-emerald-600'}`}>
                            স্টক: {stock.toLocaleString()}
                          </span>
                          <span className="block text-[11px] text-gray-500">
                            {cost !== '' ? `৳${parseFloat(cost).toLocaleString()}` : 'দাম নেই'}{isSupplierPrice && cost !== '' && ' ✓'}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>

                <div className="p-2 border-t border-gray-100 dark:border-slate-700 flex items-center justify-between bg-gray-50 dark:bg-slate-700/40">
                  <span className="text-xs text-gray-500">{pickerSel.length}টি বাছাই করা হয়েছে</span>
                  <button
                    type="button" onClick={addPickedProducts} disabled={pickerSel.length === 0}
                    className="text-xs font-semibold text-white bg-primary px-4 py-1.5 rounded-lg disabled:opacity-40"
                  >
                    তালিকায় যোগ করুন
                  </button>
                </div>
              </div>
            )}

            {/* ── যোগ করা পণ্যগুলো ── */}
            {items.length === 0 && !pickerOpen && (
              <p className="text-xs text-gray-400 text-center py-5 border border-dashed border-gray-200 dark:border-slate-600 rounded-xl">
                এখনো কোনো পণ্য যোগ করা হয়নি। "পণ্য যোগ করুন" চাপুন — একসাথে অনেকগুলো বাছাই করা যাবে।
              </p>
            )}

            <div className="space-y-2">
              {items.map((item, idx) => {
                const p = products.find(x => x.id === item.product_id)
                const stock = stockOf(p)
                const lineTotal = (parseFloat(item.quantity_ordered) || 0) * (parseFloat(item.unit_cost) || 0)
                const isSupplierPrice = supplierProductMap[item.product_id] &&
                  parseFloat(item.unit_cost) === parseFloat(supplierProductMap[item.product_id].unit_price)
                return (
                  <div key={item.product_id} className="bg-gray-50 dark:bg-slate-700/40 rounded-xl p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-gray-800 dark:text-gray-100 truncate">{p?.name || item._name || 'পণ্য'}</p>
                        <p className="text-[11px] text-gray-400 truncate">
                          {p?.sku ?? item._sku} · {stockLabel}:{' '}
                          <span className={`font-semibold ${stock <= 0 ? 'text-red-500' : p?.is_low_stock ? 'text-amber-500' : 'text-emerald-600'}`}>
                            {stock.toLocaleString()} {p?.unit || item._unit || 'পিছ'}
                          </span>
                          {p?.is_low_stock && stock > 0 && <span className="text-amber-500"> (কম)</span>}
                        </p>
                      </div>
                      <button type="button" onClick={() => removeItemRow(idx)} className="p-1.5 rounded-lg hover:bg-red-50 text-red-400 flex-shrink-0">
                        <FiX size={15} />
                      </button>
                    </div>

                    <div className={`grid gap-2 ${form.currency !== 'BDT' ? 'grid-cols-3' : 'grid-cols-2'}`}>
                      <div>
                        <label className="text-[10px] text-gray-500 block mb-0.5">পরিমাণ</label>
                        <input
                          type="number" min="1" inputMode="numeric" placeholder="0"
                          value={item.quantity_ordered}
                          onChange={e => setItemField(idx, 'quantity_ordered', e.target.value)}
                          className="w-full border border-gray-200 dark:border-slate-600 rounded-xl px-2.5 py-2 text-sm bg-white dark:bg-slate-800 dark:text-gray-100"
                        />
                      </div>
                      {form.currency !== 'BDT' && (
                        <div>
                          <label className="text-[10px] text-gray-500 block mb-0.5">দর ({form.currency})</label>
                          <input
                            type="number" min="0" step="0.0001" placeholder="রেফারেন্স"
                            value={item.foreign_unit_cost}
                            onChange={e => setItemField(idx, 'foreign_unit_cost', e.target.value)}
                            className="w-full border border-gray-200 dark:border-slate-600 rounded-xl px-2.5 py-2 text-sm bg-white dark:bg-slate-800 dark:text-gray-100"
                            title={`মূল মুদ্রায় (${form.currency}) দাম — শুধু রেফারেন্স, হিসাবে ব্যবহার হয় না`}
                          />
                        </div>
                      )}
                      <div>
                        <label className="text-[10px] text-gray-500 block mb-0.5">ইউনিট দর (৳)</label>
                        <input
                          type="number" min="0" step="0.01" inputMode="decimal" placeholder="0"
                          value={item.unit_cost}
                          onChange={e => setItemField(idx, 'unit_cost', e.target.value)}
                          className="w-full border border-gray-200 dark:border-slate-600 rounded-xl px-2.5 py-2 text-sm bg-white dark:bg-slate-800 dark:text-gray-100"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[10px] text-primary">{isSupplierPrice ? '✓ সাপ্লায়ার-নির্দিষ্ট দর' : ''}</span>
                      <span className="text-gray-500">মোট: <span className="font-semibold text-secondary">৳{lineTotal.toLocaleString()}</span></span>
                    </div>
                  </div>
                )
              })}
            </div>

            {items.length > 0 && (
              <div className="flex justify-end mt-2 text-sm">
                <p className="text-gray-500 dark:text-gray-400">সর্বমোট: <span className="font-bold text-secondary">৳{itemsTotal.toLocaleString()}</span></p>
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 mt-5 pt-4 border-t border-gray-100 dark:border-slate-700">
          <Button variant="ghost" onClick={() => setCreateOpen(false)}>বাতিল</Button>
          <Button icon={<FiPackage />} onClick={handleCreate} loading={saving}>{editingId ? 'পরিবর্তন সেভ করুন' : 'ড্রাফট হিসেবে সেভ করুন'}</Button>
        </div>
      </Modal>

      {/* ══════ ⋮ অ্যাকশন-শিট (কুইক অ্যাকশন) ══════ */}
      <Modal
        isOpen={!!actionPo}
        onClose={() => { if (!busyKey) setActionPo(null) }}
        title={actionPo ? `${actionPo.po_number} · ${actionPo.supplier_name}` : ''}
        size="sm"
      >
        {actionPo && (
          <div className="space-y-2">
            {actionPo.status === 'draft' && (
              <ActionRow tone="primary" icon={<FiSend />} label="সাপ্লায়ারকে অর্ডার করুন"
                busy={busyKey === `place:${actionPo.id}`} disabled={!!busyKey}
                onClick={() => handleQuickPlaceOrder(actionPo)} />
            )}
            {actionPo.status === 'draft' && (
              <ActionRow icon={<FiEdit2 />} label="এডিট করুন"
                busy={busyKey === `edit:${actionPo.id}`} disabled={!!busyKey}
                onClick={() => openEdit(actionPo)} />
            )}
            {['ordered', 'partial', 'received'].includes(actionPo.status) && (
              <ActionRow icon={<FiPackage />} label="মাল গ্রহণ / পেমেন্ট (বিস্তারিত খুলুন)" disabled={!!busyKey}
                onClick={() => { setDetailId(actionPo.id); setActionPo(null) }} />
            )}
            <ActionRow icon={<FiCopy />} label="কপি করে নতুন PO বানান"
              busy={busyKey === `copy:${actionPo.id}`} disabled={!!busyKey}
              onClick={() => openCopy(actionPo)} />
            <ActionRow icon={<FiFileText />} label="PDF ডাউনলোড / শেয়ার"
              busy={busyKey === `pdf:${actionPo.id}`} disabled={!!busyKey}
              onClick={() => handlePdf(actionPo)} />
            <ActionRow icon={<FiMessageCircle />} label="WhatsApp-এ সাপ্লায়ারকে পাঠান"
              busy={busyKey === `wa:${actionPo.id}`} disabled={!!busyKey}
              onClick={() => handleWhatsApp(actionPo)} />
          </div>
        )}
      </Modal>

      {/* ══════ WhatsApp মেসেজ প্রিভিউ ══════ */}
      <Modal isOpen={!!waShare} onClose={() => setWaShare(null)} title={waShare ? `WhatsApp · ${waShare.po_number}` : ''} size="md">
        {waShare && (
          <div className="space-y-3">
            <p className="text-xs text-gray-500">
              {waShare.hasPhone
                ? 'নিচের মেসেজটি সাপ্লায়ারের WhatsApp-এ খুলবে — পাঠানোর আগে দেখে নিন।'
                : 'এই সাপ্লায়ারের ফোন নম্বর সেভ করা নেই। WhatsApp খুলে আপনি কন্টাক্ট বেছে নেবেন।'}
            </p>
            <pre className="whitespace-pre-wrap break-words text-sm bg-gray-50 dark:bg-slate-700/40 rounded-xl p-3 max-h-64 overflow-y-auto font-sans text-gray-800 dark:text-gray-100">{waShare.text}</pre>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" onClick={copyWaText}>কপি করুন</Button>
              <a
                href={waShare.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setWaShare(null)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-green-600 text-white text-sm font-semibold"
              >
                <FiMessageCircle /> WhatsApp খুলুন
              </a>
            </div>
          </div>
        )}
      </Modal>

      {/* ══════ DETAIL / RECEIVE MODAL ══════ */}
      <PurchaseOrderDetailModal
        poId={detailId}
        isOpen={!!detailId}
        onClose={() => setDetailId(null)}
        onChanged={() => { fetchPOs(pagination.page); fetchSummary() }}
      />
    </div>
  )
}
