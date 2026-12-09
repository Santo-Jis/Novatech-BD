import { useState, useMemo, useEffect } from 'react'
import { Outlet, NavLink, useLocation } from 'react-router-dom'
import { useAuthStore } from '../store/auth.store'
import { useAppStore } from '../store/app.store'
import ErrorBoundary from '../components/ErrorBoundary'
import NotificationBell from '../components/NotificationBell'
import ChatBell from '../components/ChatBell'
import {
  FiHome, FiUsers, FiShoppingCart, FiCheckSquare, FiInbox,
  FiCalendar, FiMapPin, FiUser, FiBell, FiSend, FiMenu, FiX,
  FiLogOut, FiMessageSquare, FiList, FiFileText,
  FiRefreshCw, FiShield, FiDollarSign, FiCreditCard,
  FiBarChart2, FiBookOpen, FiChevronDown, FiTarget, FiLink, FiTag, FiPackage
} from 'react-icons/fi'

// সবসময় দেখা যাবে — গ্রুপের বাইরে (ঘন ঘন ব্যবহার হয়)
const pinnedItems = [
  { path: '/manager/dashboard', icon: <FiHome />,          label: 'ড্যাশবোর্ড' },
  { path: '/manager/ai-chat',   icon: <FiMessageSquare />, label: 'AI চ্যাট' },
  { path: '/manager/notices',   icon: <FiBell />,          label: 'নোটিশ' },
  { path: '/manager/notifications', icon: <FiSend />,      label: 'নোটিফিকেশন পাঠান' },
]

// বাকি সব আইটেম বিষয়ভিত্তিক গ্রুপে ভাগ করা — collapsible sidebar-এর জন্য
const baseNavGroups = [
  {
    key: 'team-field',
    label: 'Team & Field',
    icon: <FiUsers />,
    items: [
      { path: '/manager/team',           icon: <FiUsers />,      label: 'আমার টিম' },
      { path: '/manager/attendance',     icon: <FiCalendar />,   label: 'হাজিরা' },
      { path: '/manager/live-tracking',  icon: <FiMapPin />,     label: 'লাইভ ট্র্যাকিং' },
      { path: '/manager/trail-history',  icon: <FiMapPin />,     label: 'Trail History' },
      { path: '/manager/visit-order',    icon: <FiList />,       label: 'Visit ক্রম' },
      { path: '/manager/routes',         icon: <FiMapPin />,     label: 'রুট' },
      { path: '/manager/coverage',       icon: <FiTarget />,     label: 'কাভারেজ' },
      { path: '/manager/portal-devices', icon: <FiShield />,     label: 'পোর্টাল Device' },
    ],
  },
  {
    key: 'sales-orders',
    label: 'Sales & Orders',
    icon: <FiShoppingCart />,
    items: [
      { path: '/manager/orders',            icon: <FiShoppingCart />, label: 'অর্ডার' },
      { path: '/manager/order-ledger',      icon: <FiFileText />,     label: 'অর্ডার লেজার' },
      { path: '/manager/customers',         icon: <FiUser />,         label: 'কাস্টমার' },
      { path: '/manager/customer-requests', icon: <FiInbox />,        label: 'কাস্টমার রিকোয়েস্ট' },
      { path: '/manager/network-discovery', icon: <FiLink />,         label: 'নেটওয়ার্ক ও ডিসকভারি' },
      { path: '/manager/promotions',        icon: <FiTag />,          label: 'অফার / প্রমোশন' }, // ← Phase ৩
    ],
  },
  {
    key: 'finance',
    label: 'Finance',
    icon: <FiDollarSign />,
    items: [
      { path: '/manager/settlements',      icon: <FiCheckSquare />, label: 'হিসাব' },
      { path: '/manager/sr-ledger',        icon: <FiFileText />,    label: 'SR Ledger' },
      { path: '/manager/credit-approvals', icon: <FiCreditCard />,  label: 'Credit Approvals' },
      { path: '/manager/short-discounts', icon: <FiCheckSquare />, label: 'ছাড় অনুমোদন' },
      { path: '/manager/expense',          icon: <FiFileText />,    label: 'খরচ অনুমোদন' },
    ],
  },
  {
    key: 'returns',
    label: 'Returns',
    icon: <FiRefreshCw />,
    items: [
      { path: '/manager/returns',        icon: <FiRefreshCw />, label: 'রিটার্ন অনুমোদন' },
      { path: '/manager/portal-returns', icon: <FiRefreshCw />, label: 'পোর্টাল রিটার্ন' },
      { path: '/manager/deliveries', icon: <FiPackage />, label: 'ডেলিভারি বরাদ্দ' }, // ✅ NEW
      { path: '/manager/return-receiving', icon: <FiPackage />, label: 'সেটেলমেন্ট ফেরত গ্রহণ' },
    ],
  },
  {
    key: 'reports-hr',
    label: 'Reports & HR',
    icon: <FiBarChart2 />,
    items: [
      { path: '/manager/reports',         icon: <FiBarChart2 />,  label: 'রিপোর্ট' },
      { path: '/manager/commission/team', icon: <FiDollarSign />, label: 'টিম কমিশন' },
      { path: '/manager/salary-sheet',    icon: <FiBookOpen />,   label: 'বেতন শীট' },
      { path: '/manager/cash-book',       icon: <FiBookOpen />,   label: 'ক্যাশ-বুক', onlyRoles: ['accountant'] },
    ],
  },
]

function NotificationPanel({ onClose }) {
  const { notifications, unreadCount, aiUnreadCount, markAllRead, markNotificationRead, aiInsights } = useAppStore()

  const allItems = [
    ...notifications.map(n => ({ ...n, type: 'push' })),
    ...aiInsights.filter(i => !i.is_read).slice(0, 5).map(i => ({
      id:      i.id,
      title:   i.title || 'AI Insight',
      body:    i.content,
      read:    i.is_read,
      type:    'ai',
      created_at: i.created_at
    }))
  ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-80 bg-white dark:bg-slate-800 h-full shadow-2xl flex flex-col animate-slide-in-right">
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-slate-700">
          <h2 className="font-bold text-gray-800 dark:text-white text-sm">🔔 নোটিফিকেশন</h2>
          <div className="flex items-center gap-2">
            {(unreadCount + aiUnreadCount) > 0 && (
              <button onClick={markAllRead}
                className="text-xs text-primary hover:underline">সব পড়া</button>
            )}
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
              <FiX />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-gray-100 dark:divide-slate-700">
          {allItems.length === 0 ? (
            <div className="text-center py-12 text-gray-400">
              <FiBell className="text-3xl mx-auto mb-2 opacity-30" />
              <p className="text-sm">কোনো নোটিফিকেশন নেই</p>
            </div>
          ) : allItems.map(item => (
            <div key={item.id}
              onClick={() => item.type === 'push' && markNotificationRead(item.id)}
              className={`px-4 py-3 cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors
                ${!item.read ? 'bg-blue-50/60 dark:bg-blue-900/20' : ''}`}>
              <div className="flex items-start gap-2">
                <span className="text-base flex-shrink-0 mt-0.5">
                  {item.type === 'ai' ? '🤖' : '🔔'}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-gray-800 dark:text-white truncate">
                    {item.title}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 line-clamp-2 mt-0.5">
                    {item.body}
                  </p>
                  {item.created_at && (
                    <p className="text-xs text-gray-400 mt-1">
                      {new Date(item.created_at).toLocaleString('bn-BD')}
                    </p>
                  )}
                </div>
                {!item.read && (
                  <span className="w-2 h-2 bg-primary rounded-full flex-shrink-0 mt-1.5" />
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="p-3 border-t border-gray-100 dark:border-slate-700 text-center">
          <p className="text-xs text-gray-400">সর্বশেষ ৫০টি নোটিফিকেশন</p>
        </div>
      </div>
    </div>
  )
}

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

// ✅ Accounting Phase 1 — শুধু accountant রোলে দেখা যায় (Phase 0-তে আলাদা Accountant প্যানেল হবে)
const accountingGroup = {
  key: 'accounting',
  label: 'হিসাব (Accounting)',
  icon: <FiBookOpen />,
  items: [
    { path: '/accounting/accounts', icon: <FiFileText />, label: 'অ্যাকাউন্ট তালিকা' },
    { path: '/accounting/journals', icon: <FiFileText />, label: 'জার্নাল ভাউচার' },
    { path: '/accounting/ledger',   icon: <FiBookOpen />, label: 'জেনারেল লেজার' },
  ],
}

export default function ManagerLayout() {
  const { user, logout }                       = useAuthStore()
  const { unreadCount, aiUnreadCount, darkMode, toggleDarkMode } = useAppStore()
  const allUnreadCount                         = unreadCount + aiUnreadCount   // computed locally
  const [sidebarOpen,      setSidebarOpen]     = useState(false)
  const [notifPanelOpen,   setNotifPanelOpen]  = useState(false)
  const location = useLocation()

  // ✅ Accounting Phase 1 — accountant হলে সবার ওপরে হিসাব গ্রুপ
  const navGroups = useMemo(
    () => (user?.role === 'accountant' ? [accountingGroup, ...baseNavGroups] : baseNavGroups),
    [user?.role]
  )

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

  return (
    <div className="min-h-screen w-full bg-gray-50 dark:bg-slate-900 transition-colors">

      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/50 z-40" onClick={() => setSidebarOpen(false)} />
      )}

      <aside className={`fixed inset-y-0 left-0 z-50 w-64 bg-primary dark:bg-slate-800 flex flex-col transition-transform duration-300 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="h-16 flex items-center justify-between px-4 border-b border-white/10">
          <div>
            <p className="text-white font-bold text-sm">ZovoriX</p>
            <p className="text-white/50 text-xs">Manager Panel</p>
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

          {navGroups.map(g => ({ ...g, items: g.items.filter(it => !it.onlyRoles || it.onlyRoles.includes(user?.role)) })).map(group => (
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
          <ChatBell basePath="/manager" />
          <button onClick={() => setNotifPanelOpen(true)} className="relative text-white">
            <FiBell className="text-xl" />
            {allUnreadCount > 0 && (
              <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 text-white text-xs rounded-full flex items-center justify-center">
                {allUnreadCount > 99 ? '99+' : allUnreadCount}
              </span>
            )}
          </button>
          <span className="text-white text-sm font-medium">{user?.name_bn || user?.name_en || 'Manager'}</span>
        </div>
      </header>

      {notifPanelOpen && <NotificationPanel onClose={() => setNotifPanelOpen(false)} />}

      <main className="p-4">
        <ErrorBoundary>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  )
}
