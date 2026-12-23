import { useState, useMemo, useEffect } from 'react'
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom'
import { useAuthStore } from '../store/auth.store'
import { useAppStore } from '../store/app.store'
import api from '../api/axios'
import ErrorBoundary from '../components/ErrorBoundary'
import NotificationBell from '../components/NotificationBell'
import ChatBell from '../components/ChatBell'
import { FiHome, FiUsers, FiCheckSquare, FiBarChart2, FiCpu, FiSettings, FiPackage, FiBell, FiSend, FiMenu, FiX, FiLogOut, FiChevronDown, FiUser, FiMessageSquare, FiUserPlus, FiGrid, FiDollarSign, FiCreditCard, FiShield, FiRotateCcw, FiInbox, FiMapPin, FiSmartphone, FiShoppingCart, FiCalendar, FiTag, FiLink, FiTruck, FiClipboard, FiArchive, FiFileText, FiBox, FiVolume2, FiClock } from 'react-icons/fi'

// সবসময় দেখা যাবে — গ্রুপের বাইরে (ঘন ঘন ব্যবহার হয়)
const pinnedItems = [
  { path: '/admin/dashboard', icon: <FiHome />,          label: 'ড্যাশবোর্ড' },
  { path: '/admin/ai-chat',   icon: <FiMessageSquare />, label: 'AI চ্যাট' },
  { path: '/admin/notices',   icon: <FiBell />,          label: 'নোটিশ বোর্ড' },
  { path: '/admin/notifications', icon: <FiSend />,      label: 'নোটিফিকেশন পাঠান' },
]

// বাকি সব আইটেম বিষয়ভিত্তিক গ্রুপে ভাগ করা — collapsible sidebar-এর জন্য
const navGroups = [
  {
    key: 'hr-team',
    label: 'HR & Team',
    icon: <FiUsers />,
    items: [
      { path: '/admin/employees',        icon: <FiUsers />,       label: 'কর্মী তালিকা' },
      { path: '/admin/teams',            icon: <FiGrid />,        label: 'টিম ম্যানেজমেন্ট' },
      { path: '/admin/recruitment',      icon: <FiUserPlus />,    label: 'SR নিয়োগ' },
      { path: '/admin/pending',          icon: <FiCheckSquare />, label: 'অনুমোদন বাকি' },
      { path: '/admin/leave-management', icon: <FiCalendar />,    label: 'ছুটি ব্যবস্থাপনা' },
      { path: '/admin/approvals/settlements', icon: <FiCheckSquare />, label: 'সেটেলমেন্ট অনুমোদন' },
      { path: '/admin/approvals/orders',      icon: <FiClipboard />,   label: 'SR অর্ডার অনুমোদন' },
      { path: '/admin/approvals/expense',     icon: <FiDollarSign />,  label: 'SR খরচ অনুমোদন' },
      { path: '/admin/approvals/returns',     icon: <FiRotateCcw />,   label: 'SR রিটার্ন অনুমোদন' },
      { path: '/admin/approvals/credit',      icon: <FiCreditCard />,  label: 'ক্রেডিট অনুমোদন (SR)' },
    ],
  },
  {
    key: 'catalog-sales',
    label: 'Catalog & Sales',
    icon: <FiPackage />,
    items: [
      { path: '/admin/products',   icon: <FiPackage />, label: 'পণ্য' },
      { path: '/admin/suppliers',       icon: <FiTruck />,     label: 'সাপ্লায়ার' },
      { path: '/admin/purchase-orders', icon: <FiClipboard />, label: 'ক্রয় অর্ডার' },
      { path: '/admin/deliveries', icon: <FiSend />, label: 'ডেলিভারি বরাদ্দ' }, // ✅ NEW
      { path: '/admin/warehouses', icon: <FiBox />,      label: 'গুদাম' },
      { path: '/admin/batches',    icon: <FiArchive />,  label: 'ব্যাচ ও মেয়াদ' },
      { path: '/admin/price-lists', icon: <FiTag />,     label: 'মূল্য তালিকা' },
      { path: '/admin/promotions', icon: <FiTag />,     label: 'অফার / প্রমোশন' },
      { path: '/admin/company-posts', icon: <FiVolume2 />, label: 'কোম্পানির পোস্ট' },
      { path: '/admin/moderation', icon: <FiShield />, label: 'মডারেশন কিউ' },
      { path: '/admin/routes',     icon: <FiMapPin />,  label: 'রুট ম্যানেজমেন্ট' },
    ],
  },
  {
    key: 'customer-returns',
    label: 'Customer & Returns',
    icon: <FiRotateCcw />,
    items: [
      { path: '/admin/portal-returns',          icon: <FiRotateCcw />,    label: 'পোর্টাল রিটার্ন' },
      { path: '/admin/customer-order-requests', icon: <FiShoppingCart />, label: 'অর্ডার রিকোয়েস্ট' },
      { path: '/admin/portal-devices',          icon: <FiSmartphone />,   label: 'পোর্টাল ডিভাইস' },
      { path: '/admin/customer-requests',       icon: <FiInbox />,        label: 'কাস্টমার রিকোয়েস্ট' },
      { path: '/admin/network-discovery',       icon: <FiLink />,         label: 'নেটওয়ার্ক ও ডিসকভারি' },
    ],
  },
  {
    key: 'finance-payroll',
    label: 'Finance & Payroll',
    icon: <FiDollarSign />,
    items: [
      { path: '/admin/billing',         icon: <FiFileText />,   label: 'বিলিং' },
      { path: '/admin/commission-pay',  icon: <FiDollarSign />, label: 'কমিশন পরিশোধ' },
      { path: '/admin/salary-pay',      icon: <FiCreditCard />, label: 'বেতন পরিশোধ' },
      { path: '/admin/credit-settings', icon: <FiCreditCard />, label: 'ক্রেডিট সেটিংস' },
    ],
  },
  {
    key: 'reports-system',
    label: 'Reports & System',
    icon: <FiBarChart2 />,
    items: [
      { path: '/admin/reports',     icon: <FiBarChart2 />, label: 'রিপোর্ট' },
      { path: '/admin/company-expenses', icon: <FiDollarSign />, label: 'খরচের হিসাব' },
      { path: '/accounting/accounts', icon: <FiFileText />, label: 'হিসাব (Accounting)' },
      { path: '/admin/cash-book', icon: <FiFileText />, label: 'ক্যাশ-বুক' },
      { path: '/admin/ai-insights', icon: <FiCpu />,       label: 'AI বিশ্লেষণ' },
      { path: '/admin/audit-logs', icon: <FiShield />,    label: 'অডিট লগ' },
      { path: '/admin/wallet',     icon: <FiCreditCard />, label: 'ওয়ালেট' },
      { path: '/admin/settings',    icon: <FiSettings />,  label: 'সেটিংস' },
    ],
  },
]

function SidebarGroup({ group, isOpen, hasActiveItem, onToggle, onItemClick }) {
  return (
    <div className="mb-1">
      <button
        onClick={onToggle}
        className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm transition-all
          ${hasActiveItem ? 'text-white font-semibold bg-white/10' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}
      >
        <span className="flex items-center gap-3">
          <span className="text-lg flex-shrink-0">{group.icon}</span>
          <span>{group.label}</span>
        </span>
        <FiChevronDown className={`text-sm transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className="mt-1 ml-3 pl-3 border-l border-white/10 space-y-1">
          {group.items.map(item => (
            <NavLink key={item.path} to={item.path} onClick={onItemClick}
              className={({ isActive }) => `flex items-center gap-3 px-3 py-2 rounded-xl transition-all text-sm ${isActive ? 'bg-white/20 text-white font-semibold' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}>
              <span className="text-base flex-shrink-0">{item.icon}</span>
              <span>{item.label}</span>
            </NavLink>
          ))}
        </div>
      )}
    </div>
  )
}

export default function AdminLayout() {
  const { user, logout } = useAuthStore()
  const { allUnreadCount, darkMode, toggleDarkMode } = useAppStore()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()

  // ── ট্রায়াল-মেয়াদ গেট ──────────────────────────────────────
  // jobs/trialExpiry.job.js status='trial_expired' করে দিলে (বা
  // middlewares/auth.js-এ লাইভ trial_ends_at চেক ধরে ফেললে — backend
  // admin-কে ঢুকতে দেয়, কিন্তু ফ্রন্টএন্ডে এখানে পুরো প্যানেলের বদলে
  // শুধু আপগ্রেড CTA দেখানো হয়। হালকা এন্ডপয়েন্ট, প্রতি সেশনে একবার।
  // ⚠️ চেক শেষ হওয়ার আগে সাময়িক flash এড়াতে ডিফল্ট "ব্লকড না" ধরা
  // হয়েছে — আসল নিরাপত্তা backend-এই (non-admin role এমনিতেই ব্লক)।
  const [trialExpired, setTrialExpired] = useState(false)
  const [trialEndsAt, setTrialEndsAt] = useState(null)
  const [billing, setBilling] = useState({}) // পেইড মেয়াদ ও AI কোটার অবস্থা

  useEffect(() => {
    if (user?.role !== 'admin') return
    api.get('/admin/tenant-status')
      .then((res) => {
        const { status, trial_ends_at } = res.data.data
        setTrialExpired(status === 'trial_expired')
        setTrialEndsAt(trial_ends_at)
        setBilling(res.data.data)
      })
      .catch(() => {}) // চুপচাপ — নেটওয়ার্ক সমস্যায় পুরো প্যানেল ব্লক করা ঠিক না
  }, [user?.role])

  // যে গ্রুপে current route আছে সেটা বের করা
  const activeGroupKey = useMemo(() => {
    const g = navGroups.find(grp => grp.items.some(it => location.pathname.startsWith(it.path)))
    return g?.key || null
  }, [location.pathname])

  const [openGroupKey, setOpenGroupKey] = useState(activeGroupKey || navGroups[0].key)

  // route বদলালে সংশ্লিষ্ট গ্রুপ auto-open (accordion — একবারে একটাই খোলা থাকবে)
  useEffect(() => {
    if (activeGroupKey) setOpenGroupKey(activeGroupKey)
  }, [activeGroupKey])

  // ট্রায়াল শেষ — পুরো প্যানেলের বদলে শুধু আপগ্রেড স্ক্রিন (sidebar/nav-সহ
  // কিছুই দেখানো হয় না, "ভিতরে ঢুকতে হলে পেইডে যেতে হবে")
  const subExpired = billing.subscription_state === 'expired'
  const due = billing.due_installment
  const payDue = async () => {
    const trx = window.prompt(`bKash/Nagad 01309540282 নম্বরে ৳${due.total_amount.toLocaleString('bn-BD')} Send Money করে TrxID লিখুন`)
    if (!trx) return
    try {
      await api.post(`/admin/billing/invoices/${due.id}/pay`, { trx_id: trx })
      setBilling((b) => ({ ...b, due_installment: { ...due, trx_id: trx } }))
    } catch (err) {
      window.alert(err.response?.data?.message || 'জমা দেওয়া যায়নি।')
    }
  }
  const dueText = due && (due.trx_id
    ? `কিস্তির TrxID ${due.trx_id} যাচাই চলছে।`
    : `কিস্তি ৳${due.total_amount.toLocaleString('bn-BD')} বাকি। টাকা দিতে এখানে চাপুন।`)
  const lockFrom = due ? due.period_start : billing.subscription_ends_at
  const graceEnds = lockFrom
    ? new Date(new Date(lockFrom).getTime() + (billing.grace_days || 0) * 86400000)
    : null

  // রিনিউ পেজ (/book-plan) এই layout-এর বাইরে, তাই ওটা খোলা থাকে
  if (subExpired && due) {
    return (
      <div className="min-h-screen w-full bg-gray-50 dark:bg-slate-900 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white dark:bg-slate-800 rounded-2xl shadow-lg p-8 text-center">
          <h1 className="text-lg font-bold text-gray-800 dark:text-white mb-4">কিস্তি বাকি থাকায় অ্যাপ বন্ধ</h1>
          <button onClick={due.trx_id ? undefined : payDue} className="w-full bg-primary text-white font-medium py-3 rounded-xl mb-3">{dueText}</button>
          <button onClick={logout} className="text-sm text-gray-500 dark:text-gray-400 hover:underline">লগ-আউট করুন</button>
        </div>
      </div>
    )
  }

  if (trialExpired || subExpired) {
    return (
      <div className="min-h-screen w-full bg-gray-50 dark:bg-slate-900 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white dark:bg-slate-800 rounded-2xl shadow-lg p-8 text-center">
          <div className="w-16 h-16 rounded-full bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center mx-auto mb-4">
            <FiClock size={28} className="text-amber-600 dark:text-amber-400" />
          </div>
          <h1 className="text-lg font-bold text-gray-800 dark:text-white mb-2">{subExpired ? 'আপনার সাবস্ক্রিপশনের মেয়াদ শেষ' : 'আপনার ফ্রি ট্রায়াল শেষ হয়ে গেছে'}</h1>
          <p className="text-sm text-gray-600 dark:text-gray-300 mb-1">
            {subExpired
              ? `${new Date(billing.subscription_ends_at).toLocaleDateString('bn-BD')} তারিখে মেয়াদ শেষ হয়েছে, বাড়তি ${billing.grace_days.toLocaleString('bn-BD')} দিনও পার হয়েছে।`
              : trialEndsAt && `৩ মাসের ট্রায়াল ${new Date(trialEndsAt).toLocaleDateString('bn-BD')} তারিখে শেষ হয়েছে।`}
          </p>
          <p className="text-sm text-gray-600 dark:text-gray-300 mb-6">
            কাজ চালিয়ে যেতে একটা প্ল্যান বেছে নিন। আপনার সব ডেটা সুরক্ষিত আছে, আপগ্রেড করলেই আবার পুরোপুরি অ্যাক্সেস পাবেন।
          </p>
          <button
            onClick={() => navigate('/book-plan')}
            className="w-full bg-primary hover:bg-primary/90 text-white font-medium py-3 rounded-xl transition-colors mb-3"
          >
            প্ল্যান বেছে নিন
          </button>
          <button onClick={logout} className="text-sm text-gray-500 dark:text-gray-400 hover:underline">
            লগ-আউট করুন
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen w-full bg-gray-50 dark:bg-slate-900 transition-colors">

      {/* Overlay */}
      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/50 z-40" onClick={() => setSidebarOpen(false)} />
      )}

      {/* Sidebar */}
      <aside className={`fixed inset-y-0 left-0 z-50 w-64 bg-primary dark:bg-slate-800 flex flex-col transition-transform duration-300 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="h-16 flex items-center justify-between px-4 border-b border-white/10">
          <div>
            <p className="text-white font-bold text-sm leading-tight">ZovoriX</p>
            <p className="text-white/50 text-xs">Admin Panel</p>
          </div>
          <button onClick={() => setSidebarOpen(false)} className="text-white p-1">
            <FiX className="text-xl" />
          </button>
        </div>

        <nav className="flex-1 py-4 px-2 space-y-1 overflow-y-auto">
          {pinnedItems.map(item => (
            <NavLink key={item.path} to={item.path} onClick={() => setSidebarOpen(false)}
              className={({ isActive }) => `flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all text-sm ${isActive ? 'bg-white/20 text-white font-semibold' : 'text-white/70 hover:bg-white/10 hover:text-white'}`}>
              <span className="text-lg flex-shrink-0">{item.icon}</span>
              <span>{item.label}</span>
            </NavLink>
          ))}

          <div className="my-2 border-t border-white/10" />

          {navGroups.map(group => (
            <SidebarGroup
              key={group.key}
              group={group}
              isOpen={openGroupKey === group.key}
              hasActiveItem={group.items.some(it => location.pathname.startsWith(it.path))}
              onToggle={() => setOpenGroupKey(openGroupKey === group.key ? null : group.key)}
              onItemClick={() => setSidebarOpen(false)}
            />
          ))}
        </nav>

        <div className="p-4 border-t border-white/10">
          <button onClick={() => logout()} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-white/70 hover:bg-white/10 hover:text-white text-sm">
            <FiLogOut className="text-lg" />
            <span>লগআউট</span>
          </button>
        </div>
      </aside>

      {/* Header */}
      <header className="sticky top-0 z-30 h-14 bg-primary dark:bg-slate-800 flex items-center justify-between px-4 shadow-md">
        <div className="flex items-center gap-3">
          <button onClick={() => setSidebarOpen(true)} className="text-white p-1">
            <FiMenu className="text-xl" />
          </button>
          <span className="text-white font-bold text-sm">ZovoriX</span>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={toggleDarkMode} className="text-white/80 hover:text-white text-lg">
            {darkMode ? '☀️' : '🌙'}
          </button>
          <NotificationBell />
          <ChatBell basePath="/admin" />
          <div className="relative">
            <FiBell className="text-white text-xl" />
            {allUnreadCount > 0 && (
              <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 text-white text-xs rounded-full flex items-center justify-center">{allUnreadCount}</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center">
              <FiUser className="text-white text-sm" />
            </div>
            <span className="text-white text-sm font-medium">{user?.name_bn || user?.name_en || 'Admin'}</span>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="p-4">
        {billing.subscription_state === 'grace' && graceEnds && (
          <button onClick={due ? (due.trx_id ? undefined : payDue) : () => navigate('/book-plan')} className="w-full mb-3 rounded-xl bg-amber-100 text-amber-800 text-sm p-3 text-left">
            ⚠️ {due ? dueText : 'সাবস্ক্রিপশনের মেয়াদ শেষ।'} {graceEnds.toLocaleDateString('bn-BD')} এর পর অ্যাপ বন্ধ হয়ে যাবে।{!due && ' রিনিউ করতে এখানে চাপুন।'}
          </button>
        )}
        {billing.ai_quota_exhausted && (
          <div className="w-full mb-3 rounded-xl bg-amber-100 text-amber-800 text-sm p-3">
            ⚠️ এই মাসের ফ্রি AI কোটা শেষ। AI ব্যবহারের টাকা এখন ওয়ালেট থেকে কাটা হবে।
          </div>
        )}
        <ErrorBoundary>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  )
}
