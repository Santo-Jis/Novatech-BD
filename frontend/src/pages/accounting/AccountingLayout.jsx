import { NavLink, Outlet, Link } from 'react-router-dom'
import { FiBookOpen, FiList, FiFileText, FiArrowLeft, FiZap, FiUsers, FiCornerUpLeft, FiBarChart2, FiCheckSquare, FiLock, FiCheckCircle, FiArrowUpRight, FiDownload } from 'react-icons/fi'
import { useAuthStore } from '../../store/auth.store'
import ErrorBoundary from '../../components/ErrorBoundary'

// Accounting Phase 1 — হালকা শেল। Phase 0-তে পূর্ণ AccountantLayout বসলে এটি তার ভেতরে ঢুকে যাবে।
const tabs = [
  { to: '/accounting/accounts', icon: <FiList />,     label: 'অ্যাকাউন্ট তালিকা' },
  { to: '/accounting/journals', icon: <FiFileText />, label: 'জার্নাল ভাউচার' },
  { to: '/accounting/ledger',   icon: <FiBookOpen />, label: 'জেনারেল লেজার' },
  { to: '/accounting/autopost', icon: <FiZap />,      label: 'অটো-পোস্টিং' },
  { to: '/accounting/persons',  icon: <FiUsers />,    label: 'ব্যক্তির পাওনা' },
  { to: '/accounting/returns',  icon: <FiCornerUpLeft />, label: 'ফেরত নিষ্পত্তি' },
  { to: '/accounting/reports',  icon: <FiBarChart2 />, label: 'রিপোর্ট' },
  { to: '/accounting/reconcile', icon: <FiCheckSquare />, label: 'মিলানো' },
  { to: '/accounting/periods', icon: <FiLock />, label: 'মাস বন্ধ' },
  { to: '/accounting/collections', icon: <FiCheckCircle />, label: 'আদায় যাচাই' },
  { to: '/accounting/payables', icon: <FiArrowUpRight />, label: 'দেনা' },
  { to: '/accounting/loans', icon: <FiDownload />, label: 'ধার (আমাদের দেনা)' },
]

export default function AccountingLayout() {
  const { user } = useAuthStore()
  const home = user?.role === 'admin' ? '/admin/dashboard' : '/manager/dashboard'
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-slate-900">
      <header className="bg-white dark:bg-slate-800 border-b border-gray-100 dark:border-slate-700">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center gap-3">
          <Link to={home} className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-500" title="ড্যাশবোর্ডে ফিরুন">
            <FiArrowLeft />
          </Link>
          <div>
            <h1 className="font-bold text-gray-800 dark:text-gray-100 leading-tight">হিসাব (Accounting)</h1>
            <p className="text-xs text-gray-400">Double-entry · Chart of Accounts · General Ledger</p>
          </div>
        </div>
        <nav className="max-w-7xl mx-auto px-4 flex flex-wrap gap-x-1">
          {tabs.map(t => (
            <NavLink key={t.to} to={t.to}
              className={({ isActive }) => `flex items-center gap-2 px-3 py-2.5 text-sm whitespace-nowrap border-b-2 transition-colors ${
                isActive ? 'border-primary text-primary font-semibold' : 'border-transparent text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'}`}>
              {t.icon}{t.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="max-w-7xl mx-auto p-4">
        <ErrorBoundary><Outlet /></ErrorBoundary>
      </main>
    </div>
  )
}
