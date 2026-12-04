import { useAgencyAccess } from '../hooks/useAgencyAccess'
import { useState, useEffect, useCallback, useRef } from 'react'
import {
  Users, Truck, Star, RefreshCw, AlertTriangle,
  Phone, MapPin, CheckCircle2, XCircle, Wallet, ShieldAlert, FileText
} from 'lucide-react'
import {
  agencyDriversApi,
  isAgencyDenial,
  type AgencyAssignedDriver,
  type DriverEmployment,
  type EmployedDriver,
} from '../services/agencyPortalApi'
import { useAuthStore } from '../stores/authStore'
import DriverInvitationsPanel from '../components/DriverInvitationsPanel'
import SensitiveField from '../components/admin/SensitiveField'
import { WhatsAppUpdateControl } from '../components/WhatsAppUpdateControl'
import { messagingConsentApi, type MessagingConsentRow } from '../services/messagingConsentApi'
import { buildDriverNoticeMessage } from '../lib/whatsappLink'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { vehicleTypeLabel } from '../lib/vehicleLabels'
import { useTruckCatalog } from '../lib/truckCatalog'

interface AssignedDriver {
  id: string
  full_name: string
  phone: string
  vehicle_type: string
  home_city: string | null
  rating: number | null
  total_trips: number | null
  is_online: boolean
  active_job_id: string | null
  truck_id: string | null
  truck_rc_number: string | null
}

interface AgencyTruck {
  id: string
  vehicle_type: string
  rc_number: string
}

type DriverStatusFilter = 'all' | 'online' | 'offline' | 'on_trip'

export default function AgencyDriversPage() {
  // Loads the cloud truck catalog once and re-renders when it arrives, so labels and payloads use it.
  useTruckCatalog()
  const access = useAgencyAccess()
  const canManageFleet = access.hasScope(['fleet_manager'])
  const canPay = access.hasScope(['finance'])
  // Full licence numbers: agency owner and finance scope only (the server enforces the same rule).
  const canRevealLicence = access.hasScope(['finance'])
  // WhatsApp click-to-send consent (#70 step 1): dispatcher, fleet manager and owner record or revoke.
  const canManageConsent = access.hasScope(['dispatcher', 'fleet_manager'])
  const [consents, setConsents] = useState<MessagingConsentRow[]>([])
  const loadConsents = useCallback(async () => {
    try {
      setConsents(await messagingConsentApi.listConsents())
    } catch (e) {
      logger.error('[AgencyDriversPage] consent load failed:', e)
      setConsents([])
    }
  }, [])
  useEffect(() => { loadConsents() }, [loadConsents])
  useEffect(() => {
    document.title = 'Agency Drivers - TruckOpti'
  }, [])

  const { user } = useAuthStore()
  const [drivers, setDrivers] = useState<AssignedDriver[]>([])
  const [trucks, setTrucks] = useState<AgencyTruck[]>([])
  const [employments, setEmployments] = useState<DriverEmployment[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [denied, setDenied] = useState<string | null>(null)
  const [endingId, setEndingId] = useState<string | null>(null)
  const [assignModal, setAssignModal] = useState<{ driverId: string; driverName: string } | null>(null)
  const [payModal, setPayModal] = useState<{ driverId: string; driverName: string } | null>(null)
  const [payAmount, setPayAmount] = useState('')
  const [payNote, setPayNote] = useState('')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<DriverStatusFilter>('all')
  const [selectedTruckId, setSelectedTruckId] = useState('')
  const driverNameFor = (driverId: string) => drivers.find(d => d.id === driverId)?.full_name ?? 'this driver'
  const needle = query.trim().toLowerCase()
  const visibleDrivers = drivers.filter(driver =>
    (statusFilter === 'all'
      || (statusFilter === 'online' && driver.is_online)
      || (statusFilter === 'offline' && !driver.is_online)
      || (statusFilter === 'on_trip' && !!driver.active_job_id)) &&
    (needle === ''
      || driver.full_name.toLowerCase().includes(needle)
      || driver.phone.toLowerCase().includes(needle)
      || (driver.home_city ?? '').toLowerCase().includes(needle))
  )
  const freeTrucks = trucks.filter(t => !drivers.some(d => d.truck_id === t.id))
  const noTruckCount = drivers.filter(d => !d.truck_id).length
  const [saving, setSaving] = useState(false)
  // One idempotency key per open pay dialog: created when the dialog opens,
  // kept across failed retries (so a retry is safe), cleared when the dialog
  // closes or the request succeeds.
  const payIdempotencyKeyRef = useRef<string | null>(null)

  const fetchData = useCallback(async () => {
    if (!user?.id) return
    setLoading(true)
    setLoadError(false)
    setDenied(null)
    try {
      // The roster is every ACTIVE employed driver (agency_employed_drivers RPC), so a
      // driver without a truck is listed. The snapshot supplies the trucks and the live
      // presence (online / on trip), which the RPC does not carry.
      const [snapshotResult, rosterResult] = await Promise.allSettled([
        agencyDriversApi.getSnapshot(),
        agencyDriversApi.listEmployedDrivers(),
      ])
      if (rosterResult.status === 'rejected' && isAgencyDenial(rosterResult.reason)) {
        setDenied(toUserFacingErrorMessage(rosterResult.reason, 'Your agency account cannot manage driver records yet.'))
        setDrivers([])
        setTrucks([])
        setEmployments([])
        return
      }
      if (rosterResult.status === 'rejected' || snapshotResult.status === 'rejected') {
        logger.error('[AgencyDriversPage] fetchData', rosterResult.status === 'rejected' ? rosterResult.reason : snapshotResult)
        toast.error('Failed to load drivers')
        setLoadError(true)
        setDrivers([])
        setTrucks([])
        setEmployments([])
        return
      }
      const snapshot = snapshotResult.value
      const presence = new Map<string, AgencyAssignedDriver>(snapshot.drivers.map(d => [d.id, d]))
      setTrucks(snapshot.trucks as AgencyTruck[])
      setDrivers(rosterResult.value.map(e => toRosterDriver(e, presence.get(e.driver_id))))
      // TO-144-D1: RLS-scoped employment records. A controlled agency denial
      // (approval/profile) renders the denied state; any other failure is the
      // retryable error state — the roster above still shows.
      try {
        const records = await agencyDriversApi.listEmployments()
        setEmployments(records ?? [])
      } catch (empError) {
        logger.error('[AgencyDriversPage] listEmployments', empError)
        if (isAgencyDenial(empError)) {
          setDenied(toUserFacingErrorMessage(empError, 'Your agency account cannot manage driver records yet.'))
        } else {
          setLoadError(true)
        }
        setEmployments([])
      }
    } catch (error) {
      logger.error('[AgencyDriversPage] fetchData', error)
      toast.error('Failed to load drivers')
      setLoadError(true)
      setDrivers([])
      setTrucks([])
      setEmployments([])
    } finally {
      setLoading(false)
    }
  }, [user?.id])

  useEffect(() => { fetchData() }, [fetchData])

  const handleEndEmployment = async (employment: DriverEmployment) => {
    setEndingId(employment.id)
    try {
      const result = await agencyDriversApi.endEmployment(employment.id, employment.version)
      if (result.ok && result.state === 'already_ended') {
        toast.success('Employment already ended')
      } else if (result.ok) {
        toast.success('Employment ended')
      }
      // One refetch in every outcome; a version conflict surfaces ONE
      // message with the refreshed record — never an auto-retry loop.
      try {
        const records = await agencyDriversApi.listEmployments()
        setEmployments(records ?? [])
      } catch (refetchError) {
        logger.error('[AgencyDriversPage] listEmployments', refetchError)
      }
      if (!result.ok && result.error === 'version_conflict') {
        toast.error('This record changed elsewhere. Showing the latest version.')
      }
      if (!result.ok && result.error === 'driver_has_active_assignment') {
        toast.error('This driver has an active assignment. Release it before ending employment.')
      }
    } catch (e) {
      logger.error('[AgencyDriversPage] handleEndEmployment', e)
      if (isAgencyDenial(e)) {
        setDenied(toUserFacingErrorMessage(e, 'Your agency account cannot manage driver records yet.'))
      } else {
        toast.error(toUserFacingErrorMessage(e, 'Failed to end employment'))
      }
    } finally {
      setEndingId(null)
    }
  }

  const handleAssignTruck = async () => {
    if (!assignModal || !selectedTruckId) return
    setSaving(true)
    try {
      await agencyDriversApi.assignTruckToDriver(selectedTruckId, assignModal.driverId)
      toast.success(`Truck assigned to ${assignModal.driverName}`)
      setAssignModal(null)
      setSelectedTruckId('')
      fetchData()
    } catch (_error) {
      toast.error('Failed to assign truck')
    }
    setSaving(false)
  }

  const handleUnassign = async (truckId: string, driverName: string) => {
    try {
      await agencyDriversApi.unassignTruck(truckId)
      toast.success(`${driverName} unassigned from truck`)
      // The driver stays on the roster (still employed) and moves to the "No truck yet" state.
      fetchData()
    } catch (_error) {
      toast.error('Failed to unassign')
    }
  }

  const handlePayDriver = async () => {
    if (!payModal || !payAmount) return
    const amount = parseFloat(payAmount)
    if (isNaN(amount) || amount < 1) {
      toast.error('Enter a valid amount (min ₹1)')
      return
    }
    const decimals = payAmount.split('.')[1]
    if (decimals && decimals.length > 2) {
      toast.error('Enter an amount with at most two decimals')
      return
    }
    // A failure keeps this key so a retry with the same dialog can only ever
    // create one payout server-side.
    const idempotencyKey = payIdempotencyKeyRef.current ?? crypto.randomUUID()
    payIdempotencyKeyRef.current = idempotencyKey
    setSaving(true)
    try {
      await agencyDriversApi.createPayout(payModal.driverId, amount, payNote || undefined, idempotencyKey)
    } catch (error) {
      logger.error('[AgencyDrivers] pay:', error)
      toast.error(toUserFacingErrorMessage(error, 'Payment failed'))
      setSaving(false)
      return
    }
    toast.success('Payment request submitted for admin review')
    payIdempotencyKeyRef.current = null
    setPayModal(null)
    setPayAmount('')
    setPayNote('')
    setSaving(false)
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" data-testid="drivers-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-label="Loading drivers" />
      </div>
    )
  }

  return (
    <div className="p-4 md:p-8 space-y-4 max-w-7xl mx-auto">
      {/* Denied state: a controlled agency denial is distinct from load errors */}
      {denied && (
        <div role="alert" data-testid="drivers-denied" className="flex items-start gap-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800/40 rounded-2xl p-4">
          <ShieldAlert size={18} className="text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-red-700 dark:text-red-300">Action not permitted</p>
            <p className="text-xs text-red-600 dark:text-red-400 mt-0.5">{denied}</p>
          </div>
        </div>
      )}

      {/* Error state: employment load failure with retry — distinct from empty */}
      {loadError && (
        <div role="alert" data-testid="drivers-error" className="text-center py-8 bg-white dark:bg-slate-800 rounded-2xl border border-red-200 dark:border-red-800/40">
          <AlertTriangle size={32} className="text-red-400 mx-auto mb-3" />
          <p className="text-sm text-slate-600 dark:text-slate-300 font-medium">We couldn't load driver records.</p>
          <button
            onClick={fetchData}
            className="mt-3 inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-semibold"
          >
            <RefreshCw size={14} />
            Retry
          </button>
        </div>
      )}
      {/* Assign Truck Modal */}
      {assignModal && (
        <div
          className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
          onKeyDown={e => { if (e.key === 'Escape') setAssignModal(null) }}
        >
          <div role="dialog" aria-modal="true" aria-labelledby="assign-truck-title" className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-sm shadow-xl">
            <h3 id="assign-truck-title" className="font-bold text-slate-800 dark:text-slate-100 mb-1">Assign truck</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-4">
              Assigning a truck to <strong>{assignModal.driverName}</strong>
            </p>
            {freeTrucks.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400 mb-4" data-testid="assign-no-free-trucks">
                No unassigned trucks. Add a truck on the Fleet page first.
              </p>
            ) : (
              <>
                <label htmlFor="assign-truck-select" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Truck</label>
                <select
                  id="assign-truck-select"
                  value={selectedTruckId}
                  onChange={e => setSelectedTruckId(e.target.value)}
                  className="w-full border border-slate-200 dark:border-slate-600 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 mb-4"
                >
                  <option value="">— Select a truck —</option>
                  {freeTrucks.map(t => (
                    <option key={t.id} value={t.id}>
                      {vehicleTypeLabel(t.vehicle_type)} · {t.rc_number}
                    </option>
                  ))}
                </select>
              </>
            )}
            <div className="flex gap-3">
              <button
                onClick={() => setAssignModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 text-sm font-medium"
              >
                Cancel
              </button>
              <button
                disabled={!selectedTruckId || saving}
                onClick={handleAssignTruck}
                className="flex-1 py-2.5 bg-indigo-600 text-white rounded-xl text-sm font-semibold disabled:opacity-60"
              >
                {saving ? 'Assigning...' : 'Assign'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pay Driver Modal */}
      {payModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-800 rounded-2xl p-6 w-full max-w-sm shadow-xl">
            <h3 className="font-bold text-slate-800 dark:text-slate-100 mb-1">
              {'Pay Driver'}
            </h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-4">
              {'Recording payment for'}{' '}
              <strong>{payModal.driverName}</strong>
            </p>
            <div className="space-y-4 mb-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  {'Amount (₹)'} *
                </label>
                <input
                  type="number"
                  min="1"
                  value={payAmount}
                  onChange={e => setPayAmount(e.target.value)}
                  placeholder={'Enter amount'}
                  className="w-full border border-slate-200 dark:border-slate-600 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  {'Note (optional)'}
                </label>
                <input
                  type="text"
                  value={payNote}
                  onChange={e => setPayNote(e.target.value)}
                  placeholder={'Monthly salary'}
                  className="w-full border border-slate-200 dark:border-slate-600 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100"
                />
              </div>
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => { payIdempotencyKeyRef.current = null; setPayModal(null); setPayAmount(''); setPayNote('') }}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 text-sm font-medium"
              >
                {'Cancel'}
              </button>
              <button
                disabled={!payAmount || saving}
                onClick={handlePayDriver}
                className="flex-1 py-2.5 bg-green-600 text-white rounded-xl text-sm font-semibold disabled:opacity-60"
              >
                {saving ? ('Processing...') : ('Record Payment')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Drivers</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {drivers.length} employed, {noTruckCount} with no truck yet
          </p>
        </div>
      </div>

      {/* Search and status filter: the roster can grow past one screen */}
      {drivers.length > 0 && (
        <div className="flex flex-wrap items-end gap-3" data-testid="drivers-filters">
          <div className="flex-1 min-w-[12rem]">
            <label htmlFor="drivers-search" className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Search by name, phone or city</label>
            <input
              id="drivers-search"
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm"
            />
          </div>
          <div>
            <label htmlFor="drivers-status-filter" className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Status</label>
            <select
              id="drivers-status-filter"
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value as DriverStatusFilter)}
              className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm"
            >
              <option value="all">All drivers</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="on_trip">On trip</option>
            </select>
          </div>
        </div>
      )}

      {/* Employed drivers (with or without a truck) */}
      {drivers.length > 0 && visibleDrivers.length === 0 && (
        <p className="text-center text-sm text-slate-500 dark:text-slate-400 py-6" data-testid="drivers-no-matches">
          No drivers match these filters.
        </p>
      )}
      {drivers.length === 0 ? (
        <div className="text-center py-12" data-testid="drivers-empty">
          <Users size={48} className="text-slate-300 mx-auto mb-4" />
          <p className="text-slate-500 dark:text-slate-400 text-sm font-medium">No employed drivers yet</p>
          <p className="text-slate-600 dark:text-slate-400 text-xs mt-1">Drivers appear here once they accept an invitation and their employment is active.</p>
        </div>
      ) : (
        visibleDrivers.map(driver => (
          <div key={driver.id} className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center flex-shrink-0">
                <Users size={20} className="text-indigo-600" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-slate-800 dark:text-slate-100">{driver.full_name}</p>
                  <span className={`text-xs px-2 py-0.5 rounded-full flex-shrink-0 ml-2 ${driver.is_online
                    ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                    : 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-400'
                    }`}>
                    {driver.is_online ? 'Online' : 'Offline'}
                  </span>
                </div>
                <div className="flex items-center gap-3 mt-1 text-xs text-slate-600 dark:text-slate-400">
                  <span className="flex items-center gap-1"><Phone size={10} />{driver.phone}</span>
                  {driver.home_city && <span className="flex items-center gap-1"><MapPin size={10} />{driver.home_city}</span>}
                </div>
                <div className="flex items-center gap-3 mt-1 text-xs text-slate-500">
                  <span className="flex items-center gap-1">
                    <Star size={10} className="text-amber-400" />
                    {driver.rating?.toFixed(1) ?? '—'}
                  </span>
                  <span className="flex items-center gap-1">
                    <Truck size={10} />
                    {driver.total_trips ?? 0} trips
                  </span>
                  {driver.active_job_id ? (
                    <span className="text-blue-600 dark:text-blue-400 font-medium">On Trip</span>
                  ) : (
                    <span className="text-green-600 dark:text-green-400">Available</span>
                  )}
                </div>
                <div className="mt-2 text-xs">
                  {driver.truck_id ? (
                    <span className="text-slate-600 dark:text-slate-300" data-testid="driver-truck">Truck · {driver.truck_rc_number ?? 'assigned'}</span>
                  ) : (
                    <span
                      data-testid="driver-no-truck"
                      className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 font-medium"
                    >
                      No truck yet
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="mt-3">
              <WhatsAppUpdateControl
                idPrefix={`driver-${driver.id}`}
                phone={driver.phone}
                subjectType="driver"
                purpose="trip"
                message={buildDriverNoticeMessage(driver.full_name)}
                consents={consents}
                canManage={canManageConsent}
                onChanged={loadConsents}
              />
            </div>

            <div className="flex gap-2 mt-3">
              <a
                href={`tel:${driver.phone}`}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-medium"
              >
                <Phone size={12} />
                Call
              </a>
              <button
                disabled={!canPay}
                title={canPay ? undefined : access.deniedTitle}
                onClick={() => {
                  payIdempotencyKeyRef.current = crypto.randomUUID()
                  setPayModal({ driverId: driver.id, driverName: driver.full_name })
                }}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-400 rounded-xl text-xs font-medium disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <Wallet size={12} />
                {'Pay'}
              </button>
              {driver.truck_id ? (
                <button
                  disabled={!canManageFleet}
                  title={canManageFleet ? undefined : access.deniedTitle}
                  onClick={() => handleUnassign(driver.truck_id!, driver.full_name)}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 border border-red-200 dark:border-red-800/40 text-red-600 dark:text-red-400 rounded-xl text-xs font-medium disabled:opacity-60"
                >
                  <XCircle size={12} />
                  Unassign Truck
                </button>
              ) : (
                <button
                  disabled={!canManageFleet}
                  title={canManageFleet ? undefined : access.deniedTitle}
                  aria-label={`Assign truck to ${driver.full_name}`}
                  onClick={() => { setSelectedTruckId(''); setAssignModal({ driverId: driver.id, driverName: driver.full_name }) }}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 rounded-xl text-xs font-medium disabled:opacity-60"
                >
                  <CheckCircle2 size={12} />
                  Assign truck
                </button>
              )}
            </div>
          </div>
        ))
      )}

      {/* Unassigned Trucks */}
      {trucks.some(t => !drivers.find(d => d.truck_id === t.id)) && (
        <div className="bg-amber-50 dark:bg-amber-900/20 rounded-2xl p-4 border border-amber-200 dark:border-amber-800/40">
          <div className="flex items-center gap-2 mb-2">
            <AlertTriangle size={16} className="text-amber-600" />
            <span className="text-sm font-semibold text-amber-800 dark:text-amber-300">Unassigned Trucks</span>
          </div>
          {trucks.filter(t => !drivers.find(d => d.truck_id === t.id)).map(t => (
            <div key={t.id} className="flex items-center justify-between py-1.5 text-sm text-amber-700 dark:text-amber-400">
              <span>{vehicleTypeLabel(t.vehicle_type)} · {t.rc_number}</span>
              <span className="text-xs">No driver</span>
            </div>
          ))}
        </div>
      )}

      {/* Driver invitations (TO-144-D2, Stitch Roster edit eac990fe) */}
      <DriverInvitationsPanel />

      {/* Employment Records (TO-144-D1): RLS-scoped, licence window + expected-version end */}
      <div data-testid="employments-panel">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">Employment Records</h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">{employments.filter(e => e.status === 'active').length} active</p>
        </div>

        {employments.filter(e => e.status === 'active').length === 0 && !loadError ? (
          <div className="text-center py-8" data-testid="employments-empty">
            <FileText size={36} className="text-slate-300 mx-auto mb-3" />
            <p className="text-slate-500 dark:text-slate-400 text-sm">No employment records yet.</p>
            <p className="text-slate-600 dark:text-slate-400 text-xs mt-1">Licence and employment records appear here once drivers are onboarded.</p>
          </div>
        ) : (
          employments.filter(e => e.status === 'active').map(emp => {
            const licenceStatus = emp.licence_expiry ? expiryStatus(emp.licence_expiry) : 'ok'
            return (
              <div key={emp.id} className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm" data-testid="employment-card">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center flex-shrink-0">
                    <FileText size={20} className="text-indigo-600" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      {canRevealLicence && emp.licence_masked ? (
                        <div className="min-w-0 flex-1 font-semibold text-slate-800 dark:text-slate-100 text-sm">
                          <SensitiveField
                            label={`licence number for ${driverNameFor(emp.driver_id)}`}
                            maskedValue={emp.licence_masked}
                            reveal={(reason) => agencyDriversApi.revealEmploymentLicence(emp.id, reason)}
                          />
                        </div>
                      ) : (
                        <p className="font-semibold text-slate-800 dark:text-slate-100 text-sm truncate">
                          {emp.licence_masked || 'Employment record'}
                        </p>
                      )}
                      <span className={`text-xs px-2 py-0.5 rounded-full flex-shrink-0 ml-2 ${licenceStatus === 'expired'
                        ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                        : licenceStatus === 'soon'
                          ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
                          : 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                        }`}>
                        {emp.licence_expiry
                          ? `Licence · ${new Date(emp.licence_expiry).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })}`
                          : 'Active'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      {emp.licence_class && `Class: ${emp.licence_class}`}
                      {emp.licence_class && emp.contact_phone && ' · '}
                      {emp.contact_phone}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => handleEndEmployment(emp)}
                  disabled={endingId === emp.id || !canManageFleet}
                  title={canManageFleet ? undefined : access.deniedTitle}
                  aria-label={emp.licence_masked ? `End employment record ${emp.licence_masked}` : 'End employment record'}
                  className="mt-3 w-full flex items-center justify-center gap-1.5 py-2 border border-red-200 dark:border-red-800/40 text-red-600 dark:text-red-400 rounded-xl text-xs font-medium disabled:opacity-60"
                >
                  <XCircle size={12} />
                  {endingId === emp.id ? 'Ending...' : 'End Employment'}
                </button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

/** Roster row: profile and truck from the employed-drivers RPC, presence from the snapshot when it knows the driver. */
function toRosterDriver(employed: EmployedDriver, presence: AgencyAssignedDriver | undefined): AssignedDriver {
  return {
    id: employed.driver_id,
    full_name: employed.full_name,
    phone: employed.phone,
    vehicle_type: employed.vehicle_type,
    home_city: employed.home_city,
    rating: employed.rating,
    total_trips: employed.total_trips,
    is_online: presence?.is_online ?? false,
    active_job_id: presence?.active_job_id ?? null,
    truck_id: employed.truck_id,
    truck_rc_number: employed.truck_rc_number,
  }
}

function expiryStatus(dateStr: string | null): 'ok' | 'soon' | 'expired' {
  if (!dateStr) return 'ok'
  const days = Math.ceil((new Date(dateStr).getTime() - Date.now()) / 86400000)
  if (days < 0) return 'expired'
  if (days < 30) return 'soon'
  return 'ok'
}
