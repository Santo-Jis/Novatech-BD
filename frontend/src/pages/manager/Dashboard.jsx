import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../../api/axios'
import { KPICard, Card } from '../../components/ui/Badge'
import { SalesChart, AttendancePieChart } from '../../components/charts/Charts'
import Badge from '../../components/ui/Badge'
import { useAuthStore } from '../../store/auth.store'
import ActionListCard from '../../components/ActionListCard'
import SrPerformanceCard from '../../components/SrPerformanceCard'
import ReceivablesHealthCard from '../../components/ReceivablesHealthCard'
import VisitPlanCard from '../../components/VisitPlanCard'
import SrIntegrityCard from '../../components/SrIntegrityCard'
import CustomerInsightsCard from '../../components/CustomerInsightsCard'
import {
  FiUsers, FiShoppingBag, FiCheckSquare,
  FiAlertTriangle, FiRefreshCw, FiDollarSign, FiMapPin, FiTarget
} from 'react-icons/fi'

// ── Team Target Widget ────────────────────────────────────────
function TeamTargetWidget({ teamData, monthlySales }) {
  if (!teamData?.team) return null

  const team        = teamData.team
  const members     = teamData.members || []
  const teamTarget  = parseFloat(team.monthly_target || 0)

  // Commission report থেকে SR-ভিত্তিক বিক্রয়
  const salesMap = {}
  ;(monthlySales || []).forEach(s => { salesMap[s.worker_id] = parseFloat(s.total_sales || 0) })

  const totalAchieved = Object.values(salesMap).reduce((s, v) => s + v, 0)
  const pct           = teamTarget > 0 ? Math.min(100, Math.round((totalAchieved / teamTarget) * 100)) : 0
  const taka          = n => '৳' + Number(n || 0).toLocaleString('en-IN')

  const barColor = pct >= 100 ? 'bg-emerald-500'
                 : pct >= 70  ? 'bg-primary'
                 : pct >= 40  ? 'bg-amber-500'
                 : 'bg-red-400'

  return (
    <Card title="🎯 টিম লক্ষ্যমাত্রা">
      {/* Overall */}
      <div className="mb-4">
        <div className="flex justify-between items-center mb-1.5">
          <span className="text-xs text-gray-500">
            অর্জন: <span className="font-bold text-gray-700">{taka(totalAchieved)}</span>
          </span>
          <span className="text-xs font-bold text-gray-600">{pct}%</span>
        </div>
        <div className="w-full bg-gray-100 rounded-full h-3 overflow-hidden">
          <div className={`h-3 rounded-full transition-all duration-700 ${barColor}`}
            style={{ width: `${pct}%` }} />
        </div>
        <div className="flex justify-between mt-1">
          <span className="text-xs text-gray-400">লক্ষ্য: {taka(teamTarget)}</span>
          <span className={`text-xs font-semibold ${pct >= 100 ? 'text-emerald-600' : 'text-gray-500'}`}>
            {pct >= 100 ? '🏆 লক্ষ্য পূরণ!' : `বাকি: ${taka(teamTarget - totalAchieved)}`}
          </span>
        </div>
      </div>

      {/* Per SR breakdown */}
      {members.length > 0 && (
        <div className="space-y-2 border-t border-gray-100 pt-3">
          {members.map(sr => {
            const srTarget   = parseFloat(sr.monthly_target || 0)
            const srAchieved = salesMap[sr.id] || 0
            const srPct      = srTarget > 0 ? Math.min(100, Math.round((srAchieved / srTarget) * 100)) : null
            return (
              <div key={sr.id} className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-center mb-0.5">
                    <p className="text-xs font-semibold text-gray-700 truncate">{sr.name_bn}</p>
                    <span className="text-xs text-gray-500 flex-shrink-0 ml-2">{taka(srAchieved)}</span>
                  </div>
                  {srTarget > 0 ? (
                    <div className="w-full bg-gray-100 rounded-full h-1.5">
                      <div className={`h-1.5 rounded-full ${srPct >= 100 ? 'bg-emerald-400' : srPct >= 60 ? 'bg-primary/70' : 'bg-amber-400'}`}
                        style={{ width: `${srPct}%` }} />
                    </div>
                  ) : (
                    <p className="text-xs text-gray-300">লক্ষ্য নির্ধারিত নেই</p>
                  )}
                </div>
                {srPct !== null && (
                  <span className={`text-xs font-bold w-9 text-right flex-shrink-0 ${srPct >= 100 ? 'text-emerald-600' : 'text-gray-500'}`}>
                    {srPct}%
                  </span>
                )}
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}

export default function ManagerDashboard() {
  const navigate         = useNavigate()
  const { user }         = useAuthStore()
  const [kpi,        setKPI]        = useState(null)
  const [sales,      setSales]      = useState([])
  const [insights,   setInsights]   = useState([])
  const [teamData,   setTeamData]   = useState(null)
  const [monthlySales, setMonthlySales] = useState([])
  const [loading,    setLoading]    = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  const now   = new Date()
  const month = now.getMonth() + 1
  const year  = now.getFullYear()

  const fetchData = async () => {
    try {
      const [kpiRes, salesRes, insightRes, teamRes, commRes] = await Promise.all([
        api.get('/reports/kpi'),
        api.get('/reports/sales?group_by=day'),
        api.get('/ai/insights?limit=3', { silentPlanLock: true }).catch(() => ({ data: { data: {} } })), // Max-এর নিচে লক
        api.get('/teams/manager/my'),
        api.get(`/reports/commission?year=${year}&month=${month}`)
      ])
      setKPI(kpiRes.data.data)
      setSales(salesRes.data.data?.records || [])
      setInsights(insightRes.data.data?.insights || [])
      setTeamData(teamRes.data.data)
      setMonthlySales(commRes.data.data?.records || [])
    } catch (err) {
      console.error(err)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  useEffect(() => { fetchData() }, [])

  const refresh = () => { setRefreshing(true); fetchData() }

  if (loading) {
    return (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[...Array(6)].map((_, i) => (
          <div key={i} className="h-28 bg-white rounded-2xl animate-pulse border border-gray-100" />
        ))}
      </div>
    )
  }

  const pending = kpi?.pending_settlements || 0

  return (
    <div className="space-y-6 animate-fade-in">

      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">
            আস্‌সালামু আলাইকুম, {user?.name_bn}!
          </h1>
          <p className="text-sm text-gray-500 mt-0.5">
            {new Date().toLocaleDateString('bn-BD', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
          </p>
        </div>
        <button onClick={refresh}
          className="flex items-center gap-2 px-4 py-2 bg-white border border-gray-200 rounded-xl text-sm text-gray-600 hover:bg-gray-50">
          <FiRefreshCw className={refreshing ? 'animate-spin' : ''} />
          রিফ্রেশ
        </button>
      </div>

      {/* Pending Settlement Alert */}
      {pending > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <FiAlertTriangle className="text-amber-500 text-xl" />
            <p className="font-semibold text-amber-700 text-sm">
              {pending}টি হিসাব অনুমোদনের অপেক্ষায়
            </p>
          </div>
          <button onClick={() => navigate('/manager/settlements')}
            className="text-sm bg-amber-500 text-white px-4 py-2 rounded-xl hover:bg-amber-600">
            দেখুন
          </button>
        </div>
      )}

      {/* আজ কী করতে হবে + SR পারফরম্যান্স + অজমা আদায় (শুধু নিজের টিম) */}
      <ActionListCard />
      <SrPerformanceCard />
      <VisitPlanCard />
      <SrIntegrityCard />
      <CustomerInsightsCard />
      <ReceivablesHealthCard />

      {/* KPI */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KPICard
          title="আজকের বিক্রয়"
          value={`৳${parseInt(kpi?.sales?.total_sales || 0).toLocaleString()}`}
          subtitle={`${kpi?.sales?.total_invoices || 0}টি Invoice`}
          icon={<FiShoppingBag />}
          color="primary"
        />
        <KPICard
          title="সক্রিয় SR"
          value={kpi?.attendance?.present || 0}
          subtitle={`${kpi?.attendance?.absent || 0} অনুপস্থিত`}
          icon={<FiUsers />}
          color="secondary"
        />
        <KPICard
          title="মোট বকেয়া"
          value={`৳${parseInt(kpi?.credit?.total_outstanding || 0).toLocaleString()}`}
          subtitle={`${kpi?.credit?.customers_with_dues || 0}টি দোকান`}
          icon={<FiDollarSign />}
          color="accent"
        />
        <KPICard
          title="পেন্ডিং অর্ডার"
          value={kpi?.pending_orders || 0}
          subtitle="অনুমোদন প্রয়োজন"
          icon={<FiCheckSquare />}
          color="danger"
        />
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card title="বিক্রয় ট্রেন্ড (৭ দিন)" className="lg:col-span-2">
          <SalesChart
            data={sales.slice(0, 7).map(s => ({
              date:  new Date(s.date).toLocaleDateString('bn-BD', { month: 'short', day: 'numeric' }),
              total: parseFloat(s.total_amount || 0)
            })).reverse()}
          />
        </Card>

        <Card title="আজকের হাজিরা">
          <AttendancePieChart
            data={{
              present: parseInt(kpi?.attendance?.present || 0),
              late:    parseInt(kpi?.attendance?.late    || 0),
              absent:  parseInt(kpi?.attendance?.absent  || 0)
            }}
          />
          <button
            onClick={() => navigate('/manager/attendance')}
            className="mt-3 w-full text-center text-sm text-primary hover:underline"
          >
            বিস্তারিত দেখুন →
          </button>
        </Card>
      </div>

      {/* Team Target */}
      <TeamTargetWidget teamData={teamData} monthlySales={monthlySales} />

      {/* AI Insights */}
      {insights.length > 0 && (
        <Card title="🤖 AI ইনসাইটস">
          <div className="space-y-3">
            {insights.map(insight => (
              <div key={insight.id}
                className={`p-3 rounded-xl border-l-4 ${
                  insight.severity === 'critical' ? 'bg-red-50 border-red-500' :
                  insight.severity === 'warning'  ? 'bg-amber-50 border-amber-500' :
                  'bg-blue-50 border-blue-500'
                }`}
              >
                <p className="font-semibold text-sm text-gray-800">{insight.title}</p>
                <p className="text-xs text-gray-600 mt-0.5">{insight.description}</p>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Quick Actions */}
      <Card title="দ্রুত কার্যক্রম">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: 'অর্ডার অনুমোদন', icon: '📦', path: '/manager/orders',        color: 'bg-primary/10 text-primary' },
            { label: 'হিসাব অনুমোদন',  icon: '✅', path: '/manager/settlements',   color: 'bg-secondary/10 text-secondary' },
            { label: 'টিম রিপোর্ট',    icon: '📊', path: '/manager/reports',        color: 'bg-emerald-50 text-emerald-600' },
            { label: 'রুট ম্যানেজ',    icon: '🗺️', path: '/manager/routes',         color: 'bg-gray-100 text-gray-600' },
          ].map(action => (
            <button key={action.path} onClick={() => navigate(action.path)}
              className={`flex flex-col items-center gap-2 p-4 rounded-xl ${action.color} hover:opacity-80 transition-opacity`}>
              <span className="text-2xl">{action.icon}</span>
              <span className="text-xs font-semibold text-center">{action.label}</span>
            </button>
          ))}
        </div>
      </Card>
    </div>
  )
}
