import { useState, useEffect, useCallback } from 'react'
import {
  Building2, Briefcase, Truck, TrendingUp,
  AlertTriangle, RefreshCw, CheckCircle2, Clock,
  ChevronRight, BarChart3
} from 'lucide-react'
import { agencyDashboardApi } from '../services/agencyPortalApi'
import { agencyProfileLocalApi, cartonsLocalApi, trucksLocalApi } from '../services/localApi'
import { isSupabaseConfigured } from '../lib/supabase'
import { useAuthStore } from '../stores/authStore'
import { useNavigate } from 'react-router-dom'
import { formatCurrency } from '../utils/formatters'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'

interface LocalWorkspaceSummary {
  companyName: string
  contactName: string | null
  truckCount: number
  cartonCount: number
}

interface AgencyRecord {
  id: string
  company_name: string
  status: 'pending' | 'approved' | 'rejected' | 'suspended'
  rating: number
  total_jobs: number
  fleet_size: number | null
  city: string | null
  gstin: string | null
}

interface JobSummary {
  active: number
  today: number
  pending: number
  thirtyDayRevenue: number
  thirtyDayJobs: number
}

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

export default function AgencyDashboardPage() {
  useEffect(() => {
    document.title = 'Agency Dashboard - TruckOpti'
  }, [])

  const { user } = useAuthStore()
  const navigate = useNavigate()
  const [agency, setAgency] = useState<AgencyRecord | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [summary, setSummary] = useState<JobSummary>({
    active: 0, today: 0, pending: 0, thirtyDayRevenue: 0, thirtyDayJobs: 0
  })
  const [localWorkspace, setLocalWorkspace] = useState<LocalWorkspaceSummary | null>(null)

  const fetchSnapshot = useCallback(async () => {
    if (!user?.id) return

    setLoading(true)
    setLoadError(false)

    // Device-local (no cloud backend): the agency portal's edge data does not
    // exist here. Show the workspace that DOES exist on this device instead of
    // a failed cloud fetch ("nothing found") that contradicts the setup the
    // user just completed on /local-start.
    if (!isSupabaseConfigured) {
      try {
        const profile = await agencyProfileLocalApi.current()
        if (profile) {
          const [trucks, cartons] = await Promise.all([
            trucksLocalApi.getAll(),
            cartonsLocalApi.getAll(),
          ])
          setLocalWorkspace({
            companyName: profile.company_name,
            contactName: profile.contact_name,
            truckCount: trucks.length,
            cartonCount: cartons.length,
          })
        } else {
          setLocalWorkspace(null)
        }
      } catch (error) {
        logger.error('[AgencyDashboardPage] local workspace load', error)
        setLocalWorkspace(null)
      } finally {
        setLoading(false)
      }
      return
    }

    try {
      const snapshot = await agencyDashboardApi.getSnapshot()
      setAgency(snapshot.agency as AgencyRecord | null)
      setSummary(snapshot.summary)
    } catch (error) {
      logger.error('[AgencyDashboardPage] fetchSnapshot', error)
      toast.error('Failed to load dashboard summary')
      // A failed call is NOT "no agency": keep it distinct so the user gets a
      // retryable error state instead of the registration prompt.
      setLoadError(true)
      setAgency(null)
      setSummary({
        active: 0,
        today: 0,
        pending: 0,
        thirtyDayRevenue: 0,
        thirtyDayJobs: 0,
      })
    } finally {
      setLoading(false)
    }
  }, [user?.id])

  useEffect(() => {
    fetchSnapshot()
  }, [fetchSnapshot])

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <RefreshCw className="animate-spin text-indigo-600" size={32} />
      </div>
    )
  }

  // Device-local workspace dashboard (no cloud backend configured).
  if (!isSupabaseConfigured) {
    if (!localWorkspace) {
      return (
        <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
          <Building2 size={64} className="text-slate-300 mb-4" />
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">
            Set up this device
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mb-6 text-sm">
            Create your company workspace on this device to start managing trucks and cartons offline.
          </p>
          <button
            onClick={() => navigate('/local-start')}
            className="bg-indigo-600 text-white px-6 py-3 rounded-xl font-semibold"
          >
            Set up this device
          </button>
        </div>
      )
    }

    return (
      <div className="p-4 space-y-4 max-w-2xl mx-auto md:max-w-5xl md:p-8">
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center">
              <Building2 size={24} className="text-indigo-600 dark:text-indigo-400" />
            </div>
            <div className="flex-1 min-w-0">
              <h1 className="font-bold text-slate-800 dark:text-slate-100 truncate text-lg">
                {localWorkspace.companyName}
              </h1>
              <p className="text-sm text-slate-500 dark:text-slate-400 truncate">
                {localWorkspace.contactName || 'Device-local workspace'}
              </p>
            </div>
            <span className="text-xs px-2.5 py-1 rounded-full font-medium flex-shrink-0 bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300">
              On this device
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-900/20 p-4">
          <p className="text-sm text-blue-800 dark:text-blue-300">
            Your data is stored on this device. Agency portal features that need the
            cloud (jobs, dispatch, billing, rate cards) require a connected account.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
            <div className="flex items-center gap-2 mb-2">
              <Truck size={16} className="text-blue-500" />
              <span className="text-xs text-slate-500 dark:text-slate-400">Vehicles</span>
            </div>
            <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{localWorkspace.truckCount}</p>
          </div>
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
            <div className="flex items-center gap-2 mb-2">
              <BarChart3 size={16} className="text-emerald-500" />
              <span className="text-xs text-slate-500 dark:text-slate-400">Cartons</span>
            </div>
            <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{localWorkspace.cartonCount}</p>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-3">Quick Actions</h2>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => navigate('/management/trucks')}
              className="flex items-center gap-2 py-3 px-3 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 rounded-xl text-sm font-medium"
            >
              <Truck size={16} />
              Manage fleet
            </button>
            <button
              onClick={() => navigate('/management/cartons')}
              className="flex items-center gap-2 py-3 px-3 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400 rounded-xl text-sm font-medium"
            >
              <BarChart3 size={16} />
              Manage Cartons
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
        <div role="alert" data-testid="agency-dashboard-error" className="flex flex-col items-center">
          <AlertTriangle size={48} className="text-red-400 mb-4" aria-hidden="true" />
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">
            We could not load your dashboard. Try again.
          </h1>
          <p className="text-slate-600 dark:text-slate-400 mb-6 text-sm">
            Check your connection and try again.
          </p>
          <button
            onClick={fetchSnapshot}
            className={`inline-flex items-center gap-2 min-h-[44px] px-6 py-3 bg-indigo-600 text-white rounded-xl font-semibold ${FOCUS_RING}`}
          >
            <RefreshCw size={16} aria-hidden="true" />
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (!agency) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
        <Building2 size={64} className="text-slate-300 mb-4" />
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">
          No Agency Profile Found
        </h1>
        <p className="text-slate-500 dark:text-slate-400 mb-6 text-sm">
          Register your transport agency to access the agency portal.
        </p>
        <button
          onClick={() => navigate('/agency/register')}
          className="bg-indigo-600 text-white px-6 py-3 rounded-xl font-semibold"
        >
          Register Your Agency
        </button>
      </div>
    )
  }

  const statusConfig = {
    pending: { label: 'Verification Pending', color: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400' },
    approved: { label: 'Verified ✓', color: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400' },
    rejected: { label: 'Application Rejected', color: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400' },
    suspended: { label: 'Account Suspended', color: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-400' },
  }
  const statusInfo = statusConfig[agency.status]

  return (
    <div className="p-4 space-y-4 max-w-2xl mx-auto md:max-w-5xl md:p-8">
      {/* Status Banner */}
      {agency.status !== 'approved' && (
        <div className={`rounded-2xl p-4 ${statusInfo.color}`}>
          <div className="flex items-start gap-3">
            <AlertTriangle size={20} className="flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">{statusInfo.label}</p>
              <p className="text-sm mt-1 opacity-80">
                {agency.status === 'pending'
                  ? 'Your application is under review. We\'ll notify you within 24–48 hours.'
                  : agency.status === 'rejected'
                    ? 'Contact support to reapply or resolve issues.'
                    : 'Contact support for more information.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Agency Header Card */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-5 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center">
            <Building2 size={24} className="text-indigo-600 dark:text-indigo-400" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="font-bold text-slate-800 dark:text-slate-100 truncate text-lg">
              {agency.company_name}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {agency.city || 'India'} {agency.gstin ? `• GSTIN: ${agency.gstin}` : ''}
            </p>
          </div>
          <span className={`text-xs px-2.5 py-1 rounded-full font-medium flex-shrink-0 ${statusInfo.color}`}>
            {statusInfo.label}
          </span>
        </div>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center gap-2 mb-2">
            <Briefcase size={16} className="text-blue-500" />
            <span className="text-xs text-slate-500 dark:text-slate-400">Active Jobs</span>
          </div>
          <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{summary.active}</p>
        </div>
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center gap-2 mb-2">
            <CheckCircle2 size={16} className="text-green-500" />
            <span className="text-xs text-slate-500 dark:text-slate-400">Jobs Today</span>
          </div>
          <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{summary.today}</p>
        </div>
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center gap-2 mb-2">
            <Clock size={16} className="text-amber-500" />
            <span className="text-xs text-slate-500 dark:text-slate-400">Pending</span>
          </div>
          <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{summary.pending}</p>
        </div>
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center gap-2 mb-2">
            <TrendingUp size={16} className="text-emerald-500" />
            <span className="text-xs text-slate-500 dark:text-slate-400">Last 30 Days</span>
          </div>
          <p className="text-xl font-bold text-slate-800 dark:text-slate-100">
            {formatCurrency(summary.thirtyDayRevenue)}
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{summary.thirtyDayJobs} jobs completed</p>
        </div>
      </div>

      {/* Fleet Overview */}
      <div
        className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm flex items-center gap-4 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-750 transition-colors"
        onClick={() => navigate('/agency/fleet')}
      >
        <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center">
          <Truck size={20} className="text-blue-600 dark:text-blue-400" />
        </div>
        <div className="flex-1">
          <p className="font-semibold text-slate-800 dark:text-slate-100">Fleet</p>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {agency.fleet_size != null ? `${agency.fleet_size} vehicles registered` : 'Set up your fleet'}
          </p>
        </div>
        <ChevronRight size={18} className="text-slate-400" />
      </div>

      {/* Quick Actions */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-3">Quick Actions</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          <button
            onClick={() => navigate('/agency/jobs')}
            className="flex items-center gap-2 py-3 px-3 bg-indigo-50 dark:bg-indigo-900/20 text-indigo-700 dark:text-indigo-400 rounded-xl text-sm font-medium"
          >
            <Briefcase size={16} />
            View Jobs
          </button>
          <button
            onClick={() => navigate('/agency/fleet')}
            className="flex items-center gap-2 py-3 px-3 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 rounded-xl text-sm font-medium"
          >
            <Truck size={16} />
            Manage Fleet
          </button>
          <button
            onClick={() => navigate('/agency/billing')}
            className="flex items-center gap-2 py-3 px-3 bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 rounded-xl text-sm font-medium"
          >
            <BarChart3 size={16} />
            Earnings
          </button>
          <button
            onClick={() => navigate('/agency/rates')}
            className="flex items-center gap-2 py-3 px-3 bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 rounded-xl text-sm font-medium"
          >
            <TrendingUp size={16} />
            Rate card
          </button>
        </div>
      </div>

      {agency.total_jobs > 0 && (
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm flex items-center gap-4">
          <BarChart3 size={20} className="text-slate-400 flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              {agency.total_jobs} total jobs completed
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-400">Rating: {agency.rating?.toFixed(1) || '—'} ★</p>
          </div>
        </div>
      )}
    </div>
  )
}
