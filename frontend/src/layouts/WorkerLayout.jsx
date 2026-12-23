import { useState, useEffect, useRef } from 'react'
import ErrorBoundary from '../components/ErrorBoundary'
import NotificationBell from '../components/NotificationBell'
import ChatBell from '../components/ChatBell'
import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom'
import { useAuthStore } from '../store/auth.store'
import { useAppStore }  from '../store/app.store'
import { useCheckinStore } from '../store/checkin.store'
import {
  FiHome, FiMapPin, FiShoppingBag, FiDollarSign, FiUser,
  FiBell, FiMoon, FiSun, FiUsers, FiMenu, FiX, FiLogOut,
  FiClipboard, FiAlertTriangle, FiRefreshCw, FiTrendingUp, FiPackage, FiCreditCard, FiFileText, FiInbox, FiShoppingCart,
  FiTag, FiTruck, FiAward, FiLink
} from 'react-icons/fi'
import OfflineStatusBar from '../components/OfflineStatusBar'
import { useOffline } from '../store/useOffline'
import { retryFailed, initAutoSync } from '../api/syncService'
import { getPendingQueue } from '../api/offlineQueue'
import api from '../api/axios'
import { useLiveTracking } from '../hooks/useLiveTracking'
import { prefetchProducts } from '../api/prefetchProducts'
import { prefetchCustomers } from '../api/prefetchCustomers'
import { syncDailyData } from '../api/dailySync'

// ─── Bottom Navigation (সবসময় দেখা যাবে) ───────────────────
// "বিক্রয় করুন" সবচেয়ে বেশি ব্যবহৃত — সরাসরি BottomNav-এ রাখা হয়েছে
// স্টক → Hamburger menu-তে সরানো হয়েছে (কম ঘন ঘন দরকার হয়)
const bottomNav = [
  { path: '/worker/dashboard',  icon: <FiHome />,         label: 'হোম' },
  { path: '/worker/customers',  icon: <FiUsers />,        label: 'কাস্টমার' },
  { path: '/worker/order',      icon: <FiShoppingCart />, label: 'বিক্রয়', highlight: true },
  { path: '/worker/settlement', icon: <FiShoppingBag />,  label: 'হিসাব' },
  { path: '/worker/profile',    icon: <FiUser />,         label: 'প্রোফাইল' },
]

// ─── Hamburger Menu Items (গৌণ পৃষ্ঠা) ──────────────────────
const menuItems = [
  {
    icon: <FiLink />,
    label: 'কাস্টমার কানেক্ট (QR)',
    path: '/worker/connect-customer',
  },
  {
    icon: <FiMapPin />,
    label: 'রুট সিলেক্ট করুন',
    path: '/worker/route',
  },
  {
    icon: <FiPackage />,
    label: 'স্টক স্ট্যাটাস',
    path: '/worker/stock-status',
  },
  {
    icon: <FiClipboard />,
    label: 'অর্ডার দিন',
    path: '/worker/order',
  },
  {
    icon: <FiDollarSign />,
    label: 'কমিশন',
    path: '/worker/commission',
  },
  {
    icon: <FiCreditCard />,
    label: 'বেতন ইতিহাস',
    path: '/worker/salary-history',
  },
  {
    icon: <FiFileText />,
    label: 'মাসিক স্টেটমেন্ট',
    path: '/worker/statement',
  },
  {
    icon: <FiTrendingUp />,
    label: 'বিক্রয় ইতিহাস',
    path: '/worker/sales-history',
  },
  {
    icon: <FiRefreshCw />,
    label: 'রিটার্ন / রিপ্লেসমেন্ট',
    path: '/worker/return-history',
  },
  {
    icon: <FiInbox />,
    label: 'অনুমোদিত রিটার্ন',
    path: '/worker/my-return-requests',
  },
  {
    icon: <FiFileText />,
    label: 'দৈনিক খরচ জমা',
    path: '/worker/expense',
  },
  {
    icon: <FiFileText />,
    label: 'খরচের ইতিহাস',
    path: '/worker/expense-history',
  },
  {
    icon: <FiBell />,
    label: 'নোটিশ বোর্ড',
    path: '/worker/notices',
  },
  {
    icon: <FiTag />,
    label: 'চলমান অফার',
    path: '/worker/offers',
  },
  {
    icon: <FiTruck />,
    label: 'ডেলিভারি টাস্ক',
    path: '/worker/deliveries',
  },
  {
    icon: <FiAward />,
    label: 'লিডারবোর্ড',
    path: '/worker/leaderboard',
  },
]

export default function WorkerLayout() {
  const { user, logout }                                        = useAuthStore()
  const { notifications, darkMode, toggleDarkMode, selectedRoute, clearSelectedRoute } = useAppStore()
  const unread    = notifications.filter(n => !n.read).length
  const [menuOpen, setMenuOpen] = useState(false)
  const navigate  = useNavigate()
  const location  = useLocation()

  // ⚠️ SECURITY: outstanding_dues আর user store-এ নেই (localStorage expose হত)।
  // এখন আলাদা API থেকে আনা হচ্ছে — component state-এ থাকে, localStorage-এ না।
  const [outstandingDues, setOutstandingDues] = useState(0)
  // অফলাইনের জন্য পণ্য তালিকা আগে থেকেই cache করো
  useEffect(() => {
    prefetchProducts()
    window.addEventListener('online', prefetchProducts)
    return () => window.removeEventListener('online', prefetchProducts)
  }, [])
  // বাছাই করা রুটের কাস্টমার আগে থেকে cache করো (রুট বদলালে ও নেট ফিরলে)
  useEffect(() => {
    const run = () => prefetchCustomers(selectedRoute?.id)
    run()
    window.addEventListener('online', run)
    return () => window.removeEventListener('online', run)
  }, [selectedRoute?.id])

  useEffect(() => {
    api.get('/auth/my-sensitive-info')
      .then(res => setOutstandingDues(parseFloat(res.data?.data?.outstanding_dues || 0)))
      .catch(() => {})
  }, [user?.id])

  // ✅ লাইভ GPS ট্র্যাকিং — ব্যাকগ্রাউন্ডে চলে
  useLiveTracking()

  // ✅ চেক-ইন স্ট্যাটাস — শেয়ার্ড store থেকে (WorkerLayout/CustomerList/Settlement সবাই একই cache পড়ে)
  const checkedIn         = useCheckinStore(s => s.checkedIn)
  const fetchCheckinStatus = useCheckinStore(s => s.fetchStatus)
  const [showCheckinPopup, setShowCheckinPopup]  = useState(false)

  // ✅ আজকের সব ডেটা (রুট, কাস্টমার, পণ্য, স্টক, অফার, ড্যাশবোর্ড) ফোনে নামিয়ে রাখো —
  // অ্যাপ খুললে, চেক-ইন করলে, নেট ফিরলে, আর প্রতি ১০ মিনিটে (৩ ঘণ্টার পুরনো হলে)
  const prevCheckedIn = useRef(checkedIn)
  useEffect(() => {
    const justCheckedIn = prevCheckedIn.current === false && checkedIn === true
    prevCheckedIn.current = checkedIn
    syncDailyData({ maxAgeMs: justCheckedIn ? 0 : 3 * 3600 * 1000 })
  }, [checkedIn])
  useEffect(() => {
    const onOnline = () => syncDailyData({ maxAgeMs: 3600 * 1000 })
    window.addEventListener('online', onOnline)
    const t = setInterval(() => syncDailyData(), 10 * 60 * 1000)
    return () => { window.removeEventListener('online', onOnline); clearInterval(t) }
  }, [])

  // চেক-ইন-সুরক্ষিত route — ✅ F1: শুধু Order লাইভ-অনলি (checkin ছাড়া পুরো পেজ ব্লক)।
  // Customers ও Settlement আগে এখানে ছিল — এখন দুটোই view-allowed, action-blocked
  // (ওই পেজগুলোর ভেতরেই checkedIn চেক করে শুধু action বাটন disable করা হয়, পুরো পেজ না)।
  const PROTECTED_PATHS = [
    '/worker/order',
  ]

  // ✅ Sync engine চালু করো — একবারই, worker login করার পরে
  // online হলে auto-sync, stuck 'syncing' items reset, app open-এ pending check
  useEffect(() => {
    initAutoSync()
  }, [])

  // Route change-এ শুধু cache check — API call শুধু দরকার হলে (store নিজেই cache করে)
  useEffect(() => {
    fetchCheckinStatus()
  }, [location.pathname])

  // Route পরিবর্তনে popup দেখানো
  useEffect(() => {
    if (checkedIn === null) return  // loading — অপেক্ষা করো
    if (checkedIn === false) {
      const isProtected = PROTECTED_PATHS.some(p => location.pathname.startsWith(p))
      if (isProtected) setShowCheckinPopup(true)
    }
  }, [location.pathname, checkedIn])

  // Failed sync items ট্র্যাক করা
  const { isOnline } = useOffline()
  const [failedCount,  setFailedCount]  = useState(0)
  const [retrying,     setRetrying]     = useState(false)

  // Failed count লোড করো (online হলে বা mount হলে)
  useEffect(() => {
    const checkFailed = async () => {
      const items = await getPendingQueue()
      setFailedCount(items.filter(i => i.status === 'failed').length)
    }
    checkFailed()
  }, [isOnline])

  const handleRetry = async () => {
    setRetrying(true)
    await retryFailed()
    const items = await getPendingQueue()
    setFailedCount(items.filter(i => i.status === 'failed').length)
    setRetrying(false)
  }

  const handleNavigate = (path) => {
    navigate(path)
    setMenuOpen(false)
  }

  const handleLogout = () => {
    logout()
    // auth.store logout() নিজেই window.location.href = '/login' করে
  }

  return (
    <>
    <div className="min-h-screen bg-gray-50 dark:bg-slate-900 flex flex-col max-w-md mx-auto relative transition-colors">

      {/* ── ✅ চেক-ইন না করলে Popup ──────────────────────────── */}
      {showCheckinPopup && (
        <div className="fixed inset-0 z-[999] flex items-center justify-center bg-black/60 backdrop-blur-sm px-6">
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl p-6 w-full max-w-sm text-center">
            <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <FiAlertTriangle className="text-red-500 text-3xl" />
            </div>
            <h2 className="text-lg font-bold text-gray-800 dark:text-white mb-2">
              আগে চেক-ইন করুন!
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">
              ভিজিট, বিক্রয় বা অর্ডার করতে হলে প্রথমে আজকের চেক-ইন করা বাধ্যতামূলক।
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  setShowCheckinPopup(false)
                  navigate('/worker/dashboard')
                }}
                className="flex-1 py-2.5 border border-gray-200 dark:border-slate-600 text-gray-600 dark:text-gray-300 rounded-xl text-sm font-medium"
              >
                ফিরে যান
              </button>
              <button
                onClick={() => {
                  setShowCheckinPopup(false)
                  navigate('/worker/attendance')
                }}
                className="flex-1 py-2.5 bg-primary text-white rounded-xl text-sm font-bold"
              >
                চেক-ইন করুন 👆
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Header ─────────────────────────────────────────── */}
      <header className="bg-primary dark:bg-slate-800 text-white px-4 py-3 flex items-center justify-between sticky top-0 z-40 shadow-md transition-colors">
        <div className="flex items-center gap-3">
          {/* Hamburger */}
          <button
            onClick={() => setMenuOpen(true)}
            className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            aria-label="মেনু খুলুন"
          >
            <FiMenu className="text-xl" />
          </button>

          <div>
            <p className="font-bold text-sm leading-tight">{user?.name_bn}</p>
            <p className="text-white/60 text-xs">{user?.employee_code}</p>
            {selectedRoute && (
              <button
                onClick={() => { clearSelectedRoute(); navigate('/worker/route') }}
                className="flex items-center gap-1 mt-0.5"
              >
                <FiMapPin className="text-[10px] text-green-300" />
                <span className="text-[11px] text-green-300 font-medium leading-tight">
                  {selectedRoute.name}
                </span>
                <FiX className="text-[10px] text-white/40 hover:text-white transition-colors" />
              </button>
            )}
            {!selectedRoute && (
              <button
                onClick={() => navigate('/worker/route')}
                className="flex items-center gap-1 mt-0.5"
              >
                <FiMapPin className="text-[10px] text-yellow-300" />
                <span className="text-[11px] text-yellow-300 font-medium">রুট সিলেক্ট করুন</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* বকেয়া badge — user store থেকে নয়, API state থেকে */}
          {outstandingDues > 0 && (
            <div className="bg-red-500 text-white text-xs px-2 py-0.5 rounded-full font-medium">
              বকেয়া ৳{outstandingDues.toLocaleString('bn-BD')}
            </div>
          )}

          {/* Dark mode toggle */}
          <button
            onClick={toggleDarkMode}
            className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            aria-label="থিম পরিবর্তন"
          >
            {darkMode ? <FiSun className="text-lg" /> : <FiMoon className="text-lg" />}
          </button>

          {/* Notification bell (নতুন — broadcast notification, read-tracking সহ) */}
          <NotificationBell />

          {/* ✅ চ্যাট — কাস্টমার + সাপোর্ট থ্রেড */}
          <ChatBell basePath="/worker" />

          {/* Notification bell (পুরনো — notice board) */}
          <button
            onClick={() => navigate('/worker/notices')}
            className="relative p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            aria-label="নোটিফিকেশন"
          >
            <FiBell className="text-xl" />
            {unread > 0 && (
              <span className="absolute -top-0.5 -right-0.5 w-4 h-4 bg-red-400 text-white text-[10px] font-bold rounded-full flex items-center justify-center">
                {unread > 9 ? '9+' : unread}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* ── Hamburger Sidebar ──────────────────────────────── */}
      {menuOpen && (
        <div className="fixed inset-0 z-50 flex">
          {/* Backdrop */}
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setMenuOpen(false)}
          />

          {/* Panel */}
          <div className="relative w-72 bg-white dark:bg-slate-800 h-full shadow-2xl flex flex-col">

            {/* Panel header */}
            <div className="bg-primary dark:bg-slate-700 text-white px-5 py-5 flex items-center justify-between">
              <div>
                <p className="font-bold text-base">{user?.name_bn}</p>
                <p className="text-white/60 text-xs mt-0.5">{user?.employee_code}</p>
                {user?.role && (
                  <p className="text-white/50 text-xs">
                    {user.role === 'worker' ? 'SR / ফিল্ড ওয়ার্কার' : user.role}
                  </p>
                )}
              </div>
              <button
                onClick={() => setMenuOpen(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 transition-colors"
                aria-label="মেনু বন্ধ করুন"
              >
                <FiX className="text-xl" />
              </button>
            </div>

            {/* Menu items */}
            <nav className="flex-1 py-3 overflow-y-auto">
              {menuItems.map((item) => (
                <button
                  key={item.path}
                  onClick={() => handleNavigate(item.path)}
                  className="w-full flex items-center gap-4 px-5 py-3.5 text-gray-700 dark:text-gray-200 hover:bg-primary/5 dark:hover:bg-slate-700 transition-colors text-left"
                >
                  <span className="text-xl text-primary dark:text-blue-400">{item.icon}</span>
                  <span className="font-medium text-sm">{item.label}</span>
                </button>
              ))}
            </nav>

            {/* Logout */}
            <div className="border-t border-gray-100 dark:border-slate-700 p-4">
              <button
                onClick={handleLogout}
                className="w-full flex items-center gap-4 px-4 py-3 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-xl transition-colors"
              >
                <FiLogOut className="text-xl" />
                <span className="font-medium text-sm">লগআউট</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Offline Status Bar ─────────────────────────────── */}
      <OfflineStatusBar />

      {/* ── Failed Sync Banner ─────────────────────────────── */}
      {failedCount > 0 && isOnline && (
        <div className="bg-red-50 border-b border-red-200 px-4 py-2 flex items-center gap-2 text-xs">
          <FiAlertTriangle size={13} className="text-red-500 flex-shrink-0" />
          <span className="flex-1 text-red-700 font-medium">
            {failedCount}টি ডেটা পাঠানো যায়নি
          </span>
          <button
            onClick={handleRetry}
            disabled={retrying}
            className="flex items-center gap-1 bg-red-500 text-white px-3 py-1 rounded-lg font-semibold disabled:opacity-60"
          >
            <FiRefreshCw size={11} className={retrying ? 'animate-spin' : ''} />
            {retrying ? 'চেষ্টা হচ্ছে...' : 'আবার পাঠান'}
          </button>
        </div>
      )}

      {/* ── Main Content ───────────────────────────────────── */}
      <main className="flex-1 overflow-auto pb-20">
        {/* key — অন্য পেজে গেলে error স্ক্রিন সরে যাবে */}
        <ErrorBoundary key={location.pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>

      {/* ── Bottom Navigation ──────────────────────────────── */}
      <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-md bg-white dark:bg-slate-800 border-t border-gray-200 dark:border-slate-700 flex z-40 shadow-lg transition-colors">
        {bottomNav.map((item) => (
          <NavLink
            key={item.path}
            to={item.path}
            className={({ isActive }) =>
              `flex-1 flex flex-col items-center justify-center py-2.5 gap-0.5 transition-colors relative
               ${item.highlight
                 ? 'text-white'
                 : isActive
                   ? 'text-primary dark:text-blue-400'
                   : 'text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300'
               }`
            }
          >
            {({ isActive }) => (
              <>
                {/* বিক্রয় বোতাম — highlighted pill */}
                {item.highlight ? (
                  <span className={
                    `flex flex-col items-center justify-center w-14 h-10 rounded-2xl transition-transform
                     bg-primary shadow-md shadow-primary/40 ${isActive ? 'scale-110' : 'scale-100'}`
                  }>
                    <span className="text-xl text-white">{item.icon}</span>
                  </span>
                ) : (
                  <span className={`text-xl transition-transform ${isActive ? 'scale-110' : ''}`}>
                    {item.icon}
                  </span>
                )}
                <span className={`text-xs font-medium ${
                  item.highlight
                    ? 'text-primary font-bold'
                    : isActive ? 'text-primary dark:text-blue-400' : ''
                }`}>
                  {item.label}
                </span>
                {isActive && !item.highlight && (
                  <span className="absolute bottom-0 w-8 h-0.5 bg-primary dark:bg-blue-400 rounded-full" />
                )}
              </>
            )}
          </NavLink>
        ))}
      </nav>
    </div>
  </>
  )
}
