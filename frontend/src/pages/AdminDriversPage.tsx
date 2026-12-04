import { useState, useEffect, useCallback, useRef } from 'react'
import {
  Users, CheckCircle2, XCircle, Clock, Search,
  Phone, Truck, Calendar, AlertTriangle, RefreshCw, ShieldCheck, Download
} from 'lucide-react'
import { adminSupabaseApi } from '../services/adminSupabaseApi'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import AdminLoadError from './AdminLoadError'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { vehicleTypeLabel } from '../lib/vehicleLabels'
import { useTruckCatalog } from '../lib/truckCatalog'
import SensitiveField from '../components/admin/SensitiveField'

interface Driver {
  id: string
  full_name: string
  phone: string
  pan_number: string | null
  vehicle_type: string
  home_city: string
  rc_number: string | null
  license_number: string | null
  aadhaar_last4: string | null
  bank_account: string | null
  ifsc_code: string | null
  upi_id: string | null
  status: 'pending' | 'approved' | 'rejected' | 'suspended'
  rating: number | null
  total_trips: number | null
  created_at: string
  approved_by: string | null
  approved_at: string | null
  rejection_reason: string | null
}

type Tab = 'pending' | 'approved' | 'rejected' | 'suspended'

const STATUS_COLORS: Record<Tab, string> = {
  pending: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400',
  approved: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400',
  suspended: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-400',
}

const TAB_ICONS: Record<Tab, React.ElementType> = {
  pending: Clock,
  approved: CheckCircle2,
  rejected: XCircle,
  suspended: AlertTriangle,
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

function vehicleLabel(type: string) {
  return vehicleTypeLabel(type)
}

export default function AdminDriversPage() {
  // Loads the cloud truck catalog once and re-renders when it arrives, so labels and payloads use it.
  useTruckCatalog()
  useEffect(() => {
    document.title = 'Admin Drivers - TruckOpti'
  }, [])
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>('pending')
  const [drivers, setDrivers] = useState<Driver[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [rejectModal, setRejectModal] = useState<{ driverId: string; name: string } | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState(false)
  // Offset for the next page: rows fetched for this tab, minus rows an action has since moved out of it.
  // Approve, reject and suspend move a row out of the tab, so the server has one row fewer before this offset.
  const nextOffsetRef = useRef(0)
  // Bumped on every first-page load (tab change or refresh). A response from an older first-page load is dropped.
  const requestRef = useRef(0)
  // Bumped on every first-page load and every row removal. A Load more response from before either is dropped.
  const pageTokenRef = useRef(0)

  const fetchDrivers = useCallback(async () => {
    const requestId = ++requestRef.current
    pageTokenRef.current += 1
    setLoading(true)
    setLoadingMore(false)
    setLoadMoreError(false)
    try {
      const page = await adminSupabaseApi.getDriversPage(tab, 0)
      if (requestId !== requestRef.current) return
      setDrivers(page.drivers as Driver[])
      setHasMore(page.hasMore)
      nextOffsetRef.current = page.drivers.length
      setLoadError(false)
    } catch (err: unknown) {
      if (requestId !== requestRef.current) return
      logger.error('[AdminDriversPage]', err)
      toast.error('Failed to load drivers.')
      setLoadError(true)
    } finally {
      if (requestId === requestRef.current) setLoading(false)
    }
  }, [tab])

  const loadMore = useCallback(async () => {
    const requestId = requestRef.current
    const pageToken = pageTokenRef.current
    setLoadingMore(true)
    setLoadMoreError(false)
    try {
      const page = await adminSupabaseApi.getDriversPage(tab, nextOffsetRef.current)
      if (requestId !== requestRef.current || pageToken !== pageTokenRef.current) return
      setDrivers(prev => [...prev, ...(page.drivers as Driver[])])
      setHasMore(page.hasMore)
      nextOffsetRef.current += page.drivers.length
    } catch (err: unknown) {
      if (requestId !== requestRef.current || pageToken !== pageTokenRef.current) return
      logger.error('[AdminDriversPage] loadMore', err)
      setLoadMoreError(true)
    } finally {
      if (requestId === requestRef.current && pageToken === pageTokenRef.current) setLoadingMore(false)
    }
  }, [tab])

  // Removes a row that an action moved out of the list it was loaded into. Loaded pages stay as they are and the
  // offset moves back by one. If the tab or list was reloaded while the action ran, the row is not in the new list, so nothing changes.
  // A Load more request still in flight is dropped, because its page was computed before the row left.
  const dropLoadedRow = (listRequest: number, driverId: string) => {
    if (listRequest !== requestRef.current) return
    pageTokenRef.current += 1
    setLoadingMore(false)
    setLoadMoreError(false)
    nextOffsetRef.current -= 1
    setDrivers(prev => prev.filter(d => d.id !== driverId))
  }

  useEffect(() => { fetchDrivers() }, [fetchDrivers])

  const handleApprove = async (driverId: string, driverName: string) => {
    const listRequest = requestRef.current
    setActionLoading(driverId)
    try {
      await adminSupabaseApi.approveDriver(driverId)
      toast.success(`${driverName} approved!`)
      dropLoadedRow(listRequest, driverId)
    } catch (error: unknown) {
      toast.error(toUserFacingErrorMessage(error, 'Approval failed'))
    } finally {
      setActionLoading(null)
    }
  }

  const handleRejectConfirm = async () => {
    if (!rejectModal) return
    const trimmedReason = rejectReason.trim()

    if (!trimmedReason) { toast.error('Enter a reason for rejection'); return }

    const rejectedDriverId = rejectModal.driverId

    const listRequest = requestRef.current
    setActionLoading(rejectedDriverId)
    try {
      await adminSupabaseApi.rejectDriver(rejectedDriverId, trimmedReason)
      toast.success(`${rejectModal.name} rejected`)
      dropLoadedRow(listRequest, rejectedDriverId)
      setRejectModal(null)
      setRejectReason('')
    } catch (error: unknown) {
      toast.error(toUserFacingErrorMessage(error, 'Rejection failed'))
    } finally {
      setActionLoading(null)
    }
  }

  const handleSuspend = async (driverId: string, driverName: string) => {
    const listRequest = requestRef.current
    setActionLoading(driverId)
    try {
      await adminSupabaseApi.suspendDriver(driverId)
      toast.success(`${driverName} suspended`)
      dropLoadedRow(listRequest, driverId)
    } catch (error: unknown) {
      toast.error(toUserFacingErrorMessage(error, 'Failed to suspend'))
    } finally {
      setActionLoading(null)
    }
  }

  const filtered = drivers.filter(d =>
    !search || d.full_name.toLowerCase().includes(search.toLowerCase()) ||
    d.phone.includes(search) || (d.home_city ?? '').toLowerCase().includes(search.toLowerCase())
  )

  const exportCSV = () => {
    // PAN is deliberately not exported: the list does not need tax IDs and the file leaves the screen.
    const headers = ['Name', 'Phone', 'Vehicle Type', 'Home City', 'RC Number', 'License Number', 'Status', 'Rating', 'Total Trips', 'Registered On']
    const rows = filtered.map(d => [
      d.full_name,
      d.phone,
      vehicleLabel(d.vehicle_type),
      d.home_city ?? '',
      d.rc_number ?? '',
      d.license_number ?? '',
      d.status,
      d.rating?.toString() ?? '',
      d.total_trips?.toString() ?? '',
      formatDate(d.created_at),
    ])
    const csv = [headers, ...rows]
      .map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `drivers_${tab}_${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
    toast.success(`Exported ${filtered.length} drivers`)
  }

  const tabs: Tab[] = ['pending', 'approved', 'rejected', 'suspended']

  return (
    <div className="max-w-4xl md:max-w-6xl mx-auto p-4 md:p-8 pb-8 md:pb-10 space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-primary-500" /> Driver Management
          </h1>
          <p className="text-sm text-slate-500 mt-1">Approve or reject driver registrations</p>
        </div>
        <div className="flex items-center gap-2">
          {filtered.length > 0 && (
            <button onClick={exportCSV}
              className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition-colors">
              <Download className="w-4 h-4" />
              CSV
            </button>
          )}
          <button aria-label="Refresh drivers" onClick={fetchDrivers} disabled={loading}
            className="p-2.5 rounded-xl bg-white dark:bg-slate-800 shadow-sm border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
            <RefreshCw className={`w-4 h-4 text-slate-500 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {tabs.map(t => {
          const Icon = TAB_ICONS[t]
          return (
            <button key={t} onClick={() => setTab(t)}
              className={`flex items-center gap-1.5 px-4 py-2 rounded-xl font-semibold text-sm whitespace-nowrap transition-colors ${tab === t
                ? 'bg-primary-600 text-white shadow-md shadow-primary-500/20'
                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                }`}>
              <Icon className="w-4 h-4" />
              {t.charAt(0).toUpperCase() + t.slice(1)}
            </button>
          )
        })}
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
        <input value={search} onChange={e => setSearch(e.target.value)}
          aria-label="Search drivers by name, phone or city"
          placeholder="Search by name, phone, city..."
          className="w-full pl-9 pr-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 focus:ring-2 focus:ring-primary-500 outline-none text-sm" />
      </div>
      {!loading && !loadError && hasMore && (
        <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
          {'Search and export cover the rows loaded so far. Load more to include the rest.'}
        </p>
      )}

      {/* List */}
      {loading ? (
        <div className="flex items-center justify-center h-48">
          <div className="w-8 h-8 border-2 border-primary-600 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : loadError ? (
        <AdminLoadError what="drivers" onRetry={fetchDrivers} />
      ) : filtered.length === 0 ? (
        <div className="text-center py-16 bg-white dark:bg-slate-800 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
          <Users className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <p className="text-slate-500 font-medium">{hasMore ? `No loaded ${tab} drivers match this search` : `No ${tab} drivers`}</p>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
            {tab === 'pending' ? 'New applications will appear here' : `No drivers with ${tab} status`}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map(driver => (
            <div key={driver.id} className="bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-700 p-4">
              <div className="flex items-start justify-between gap-3">
                {/* Avatar */}
                <div className="w-11 h-11 rounded-full bg-primary-100 dark:bg-primary-900/30 flex items-center justify-center flex-shrink-0">
                  <span className="font-bold text-primary-700 dark:text-primary-400 text-base">
                    {driver.full_name.charAt(0).toUpperCase()}
                  </span>
                </div>

                {/* Info */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-semibold text-slate-900 dark:text-white">{driver.full_name}</p>
                    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[driver.status]}`}>
                      {driver.status}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5 mt-1.5">
                    <span className="text-xs text-slate-500 flex items-center gap-1">
                      <Phone className="w-3 h-3" /> {driver.phone}
                    </span>
                    <span className="text-xs text-slate-500 flex items-center gap-1">
                      <Truck className="w-3 h-3" /> {vehicleLabel(driver.vehicle_type)}
                    </span>
                    <span className="text-xs text-slate-500 flex items-center gap-1">
                      <Calendar className="w-3 h-3" /> {formatDate(driver.created_at)}
                    </span>
                  </div>
                  {driver.home_city && (
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">📍 {driver.home_city}</p>
                  )}
                  {driver.pan_number && (
                    <div className="text-xs text-slate-600 dark:text-slate-400">
                      PAN: <SensitiveField label="PAN" table="drivers" subjectId={driver.id} field="pan_number" maskedValue={driver.pan_number} />
                    </div>
                  )}
                  {driver.rc_number && (
                    <p className="text-xs text-slate-600 dark:text-slate-400">RC: {driver.rc_number}</p>
                  )}
                  {driver.rejection_reason && (
                    <p className="text-xs text-red-500 mt-1 italic">Reason: {driver.rejection_reason}</p>
                  )}
                </div>
              </div>

              {/* Actions */}
              <div className="flex gap-2 mt-3 pt-3 border-t border-slate-100 dark:border-slate-700">
                <button
                  onClick={() => navigate(`/admin/drivers/${driver.id}`)}
                  className="px-3 py-2 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-medium hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors"
                >
                  Details
                </button>
                {(tab === 'pending' || tab === 'approved') && (
                  <>
                    {tab === 'pending' && (
                      <>
                        <button
                          onClick={() => handleApprove(driver.id, driver.full_name)}
                          disabled={actionLoading === driver.id}
                          className="flex-1 py-2 bg-emerald-500 text-white rounded-xl text-sm font-semibold hover:bg-emerald-600 disabled:opacity-50 transition-colors flex items-center justify-center gap-1.5">
                          {actionLoading === driver.id
                            ? <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                            : <><CheckCircle2 className="w-4 h-4" /> Approve</>
                          }
                        </button>
                        <button
                          onClick={() => { setRejectModal({ driverId: driver.id, name: driver.full_name }); setRejectReason('') }}
                          disabled={actionLoading === driver.id}
                          className="flex-1 py-2 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 rounded-xl text-sm font-semibold hover:bg-red-100 dark:hover:bg-red-900/30 disabled:opacity-50 transition-colors flex items-center justify-center gap-1.5">
                          <XCircle className="w-4 h-4" /> Reject
                        </button>
                      </>
                    )}
                    {tab === 'approved' && (
                      <button
                        onClick={() => handleSuspend(driver.id, driver.full_name)}
                        disabled={actionLoading === driver.id}
                        className="flex-1 py-2 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-400 rounded-xl text-sm font-semibold hover:bg-slate-200 dark:hover:bg-slate-600 disabled:opacity-50 transition-colors flex items-center justify-center gap-1.5">
                        <AlertTriangle className="w-4 h-4" /> Suspend
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {!loading && !loadError && hasMore && (
        <div className="pt-2 text-center">
          {loadMoreError ? (
            <div role="alert" className="space-y-2">
              <p className="text-sm text-red-600 dark:text-red-400">Could not load more drivers. The rows above are still here.</p>
              <button type="button" onClick={loadMore} disabled={loadingMore}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] min-w-[44px] px-4 py-2 rounded-xl text-sm font-medium bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-60 transition-colors">
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                Retry
              </button>
            </div>
          ) : (
            <button type="button" onClick={loadMore} disabled={loadingMore}
              className="w-full min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-60 transition-colors">
              {loadingMore ? 'Loading more...' : 'Load more'}
            </button>
          )}
        </div>
      )}

      {/* Reject Modal */}
      {rejectModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="driver-reject-title" className="bg-white dark:bg-slate-800 rounded-3xl shadow-2xl w-full max-w-md p-6">
            <h3 id="driver-reject-title" className="text-lg font-bold text-slate-900 dark:text-white mb-1">Reject Application</h3>
            <p className="text-sm text-slate-500 mb-1">Provide a reason for rejecting <strong>{rejectModal.name}</strong></p>
            <p className="text-xs text-slate-500 mb-4">The application moves to the Rejected tab and the reason is shown on the driver's record.</p>
            <label htmlFor="driver-reject-reason" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Reason for rejection (required)</label>
            <textarea
              id="driver-reject-reason"
              value={rejectReason}
              onChange={e => setRejectReason(e.target.value)}
              placeholder="e.g. Invalid documents, duplicate application..."
              rows={3}
              className="w-full px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-600 bg-slate-50 dark:bg-slate-700 focus:ring-2 focus:ring-red-400 outline-none text-sm resize-none"
            />
            <div className="flex gap-3 mt-4">
              <button onClick={() => setRejectModal(null)}
                className="flex-1 py-3 border border-slate-200 dark:border-slate-600 rounded-2xl font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
                Cancel
              </button>
              <button onClick={handleRejectConfirm} disabled={!!actionLoading}
                className="flex-1 py-3 bg-red-500 text-white rounded-2xl font-semibold hover:bg-red-600 disabled:opacity-50 transition-colors flex items-center justify-center gap-2">
                {actionLoading ? (
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <><XCircle className="w-4 h-4" /> Reject</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
