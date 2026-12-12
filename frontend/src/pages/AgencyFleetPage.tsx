import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Truck, Plus, AlertTriangle, RefreshCw,
  FileCheck, Clock, XCircle, ChevronRight, ShieldAlert,
  CheckCircle2, Wrench, Pencil
} from 'lucide-react'
import { logger } from '../utils/logger'
import toast from 'react-hot-toast'
import { agencyFleetApi, isAgencyDenial, type FleetVehicle, type VehiclePatch } from '../services/agencyPortalApi'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { subscriptionInfoFromError } from '../lib/subscriptionGuard'
import type { SubscriptionErrorInfo } from '../lib/billingState'
import { SubscriptionLimitPrompt, useBillingGate } from '../components/billing/BillingGate'
import { useVehicleTypes, vehicleTypeLabel } from '../lib/vehicleLabels'
import { payloadPrefill, validatePayloadKg } from '../lib/fleetPayload'
import { normaliseRcNumber, rcNumberProblem } from '../lib/rcNumber'
import { useAgencyAccess } from '../hooks/useAgencyAccess'
import { useLatestOdometers } from '../hooks/useServiceDue'
import { describeServiceDue, indiaToday, serviceDue, serviceFormFrom, validateServiceForm, type ServiceForm } from '../lib/serviceSchedule'

type FleetStatusFilter = 'all' | 'available' | 'on_trip' | 'maintenance'

/** Same precedence the status chip uses: maintenance block wins, then availability. */
function truckStatus(truck: FleetVehicle): Exclude<FleetStatusFilter, 'all'> {
  if (truck.maintenance_blocked) return 'maintenance'
  return truck.is_available ? 'available' : 'on_trip'
}

/** Shared keyboard-focus styling for every interactive control (2f54d59c refresh). */
const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

/** Status chips pair an icon with the label so status is never color alone (2f54d59c refresh). */
const DEFAULT_VEHICLE_TYPE = 'eicher_14ft'

/** A fresh Add Truck form: the default model with its catalog payload prefilled. */
function emptyAddForm() {
  return {
    vehicle_type: DEFAULT_VEHICLE_TYPE,
    rc_number: '',
    payload_kg: payloadPrefill(DEFAULT_VEHICLE_TYPE, '', false),
    insurance_expiry: '',
    fitness_expiry: '',
    permit_expiry: '',
    puc_expiry: '',
  }
}

const STATUS_CHIPS = {
  maintenance: { icon: Wrench, classes: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
  onTrip: { icon: Truck, classes: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400' },
  available: { icon: CheckCircle2, classes: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
} as const

function expiryStatus(dateStr: string | null): 'ok' | 'soon' | 'expired' {
  if (!dateStr) return 'ok'
  const days = Math.ceil((new Date(dateStr).getTime() - Date.now()) / 86400000)
  if (days < 0) return 'expired'
  if (days < 30) return 'soon'
  return 'ok'
}

/** Names the most urgent expiring document so the alert says what to renew (2f54d59c refresh). */
function firstDocAlert(truck: FleetVehicle): string | null {
  const docs: { label: string; expiry: string | null }[] = [
    { label: 'Insurance', expiry: truck.insurance_expiry },
    { label: 'Fitness', expiry: truck.fitness_expiry },
    { label: 'Permit', expiry: truck.permit_expiry },
    { label: 'PUC', expiry: truck.puc_expiry },
  ]
  let best: { label: string; days: number } | null = null
  for (const doc of docs) {
    if (!doc.expiry) continue
    const days = Math.ceil((new Date(doc.expiry).getTime() - Date.now()) / 86400000)
    if (days < 30 && (best === null || days < best.days)) best = { label: doc.label, days }
  }
  if (!best) return null
  return best.days < 0
    ? `${best.label} expired ${Math.abs(best.days)} day${Math.abs(best.days) === 1 ? '' : 's'} ago`
    : `${best.label} expires in ${best.days} day${best.days === 1 ? '' : 's'}`
}

export default function AgencyFleetPage() {
  const vehicleTypes = useVehicleTypes()
  useEffect(() => {
    document.title = 'Fleet Management - TruckOpti'
  }, [])

  const navigate = useNavigate()
  const access = useAgencyAccess()
  // OPS-1: the owner, a dispatcher or a fleet manager may correct a payload (the server checks the same).
  const canEditPayload = access.hasScope(['dispatcher', 'fleet_manager'])
  const [trucks, setTrucks] = useState<FleetVehicle[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [denied, setDenied] = useState<string | null>(null)
  const gate = useBillingGate()
  const [limitInfo, setLimitInfo] = useState<SubscriptionErrorInfo | null>(null)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<FleetStatusFilter>('all')
  const [showAdd, setShowAdd] = useState(false)
  const needle = query.trim().toLowerCase()
  const visibleTrucks = trucks.filter(truck =>
    (statusFilter === 'all' || truckStatus(truck) === statusFilter) &&
    (needle === '' ||
      truck.rc_number.toLowerCase().includes(needle) ||
      vehicleTypeLabel(truck.vehicle_type).toLowerCase().includes(needle))
  )
  const [addForm, setAddForm] = useState(emptyAddForm)
  // Once the user types a payload, changing the model no longer overwrites it.
  const [payloadTouched, setPayloadTouched] = useState(false)
  const [payloadError, setPayloadError] = useState<string | null>(null)
  const [rcError, setRcError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [editingPayloadId, setEditingPayloadId] = useState<string | null>(null)
  const [editPayloadValue, setEditPayloadValue] = useState('')
  const [editPayloadError, setEditPayloadError] = useState<string | null>(null)
  const [savingPayloadId, setSavingPayloadId] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  // #137: service schedule editor and the latest odometer per truck (from fuel fills).
  const odometers = useLatestOdometers()
  const today = indiaToday()
  const [editingServiceId, setEditingServiceId] = useState<string | null>(null)
  const [serviceForm, setServiceForm] = useState<ServiceForm>({ intervalKm: '', intervalMonths: '', lastServiceOn: '', lastServiceKm: '' })
  const [serviceError, setServiceError] = useState<string | null>(null)
  const [savingServiceId, setSavingServiceId] = useState<string | null>(null)

  const fetchData = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    setDenied(null)
    try {
      const vehicles = await agencyFleetApi.listVehicles()
      setTrucks(vehicles ?? [])
    } catch (e) {
      logger.error('[AgencyFleetPage]', e)
      if (isAgencyDenial(e)) {
        setDenied(toUserFacingErrorMessage(e, 'Your agency account cannot manage the fleet yet.'))
      } else {
        setLoadError(true)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchData() }, [fetchData])

  const handleAddTruck = async () => {
    // OPS-16: one spelling per vehicle, and only real registration numbers.
    const rcProblem = rcNumberProblem(addForm.rc_number)
    if (rcProblem) {
      setRcError(rcProblem)
      document.getElementById('fleet-rc-number')?.focus()
      return
    }
    setRcError(null)
    const payload = validatePayloadKg(addForm.payload_kg)
    if (!payload.ok) {
      setPayloadError(payload.message)
      document.getElementById('fleet-payload')?.focus()
      return
    }
    setPayloadError(null)
    setSaving(true)
    try {
      const result = await agencyFleetApi.createVehicle({
        rc_number: normaliseRcNumber(addForm.rc_number),
        vehicle_type: addForm.vehicle_type,
        payload_kg: payload.value,
        insurance_expiry: addForm.insurance_expiry || undefined,
        fitness_expiry: addForm.fitness_expiry || undefined,
        permit_expiry: addForm.permit_expiry || undefined,
        puc_expiry: addForm.puc_expiry || undefined,
      })
      if (result.ok && result.state === 'idempotent_replay') {
        toast.success('This vehicle is already in your fleet')
      } else if (result.ok) {
        toast.success('Vehicle added to fleet')
      }
      setShowAdd(false)
      setAddForm(emptyAddForm())
      setPayloadTouched(false)
      await fetchData()
    } catch (e) {
      logger.error('[AgencyFleetPage] handleAddTruck failed:', e)
      const limit = subscriptionInfoFromError(e)
      if (limit) {
        setShowAdd(false)
        setLimitInfo(limit)
      } else if (isAgencyDenial(e)) {
        setDenied(toUserFacingErrorMessage(e, 'Your agency account cannot manage the fleet yet.'))
      } else {
        toast.error(toUserFacingErrorMessage(e, 'Failed to add truck'))
      }
    } finally {
      setSaving(false)
    }
  }

  const openPayloadEditor = (truck: FleetVehicle) => {
    setEditingPayloadId(truck.id)
    setEditPayloadValue(truck.payload_kg != null ? String(truck.payload_kg) : payloadPrefill(truck.vehicle_type, '', false))
    setEditPayloadError(null)
  }

  const closePayloadEditor = () => {
    setEditingPayloadId(null)
    setEditPayloadError(null)
  }

  const handleSavePayload = async (truck: FleetVehicle) => {
    const payload = validatePayloadKg(editPayloadValue)
    if (!payload.ok) {
      setEditPayloadError(payload.message)
      return
    }
    setEditPayloadError(null)
    setSavingPayloadId(truck.id)
    try {
      const result = await agencyFleetApi.setPayload(truck.id, truck.version, payload.value)
      if (result.ok) {
        toast.success(`Payload of ${truck.rc_number} set to ${payload.value} kg`)
        closePayloadEditor()
      }
      // Single refetch in every outcome; a version conflict shows ONE message with the refreshed row.
      await fetchData()
      if (!result.ok && result.error === 'version_conflict') {
        closePayloadEditor()
        toast.error('This vehicle was updated elsewhere. Showing the latest version.')
      }
    } catch (e) {
      logger.error('[AgencyFleetPage] handleSavePayload failed:', e)
      if (isAgencyDenial(e)) {
        setDenied(toUserFacingErrorMessage(e, 'Your agency account cannot manage the fleet yet.'))
      } else {
        setEditPayloadError(toUserFacingErrorMessage(e, 'Failed to update payload'))
      }
    } finally {
      setSavingPayloadId(null)
    }
  }

  const openServiceEditor = (truck: FleetVehicle) => {
    setEditingServiceId(truck.id)
    setServiceForm(serviceFormFrom(truck))
    setServiceError(null)
  }

  const closeServiceEditor = () => {
    setEditingServiceId(null)
    setServiceError(null)
  }

  const handleSaveService = async (truck: FleetVehicle) => {
    const checked = validateServiceForm(serviceForm, today)
    if (!checked.ok) {
      setServiceError(checked.message)
      return
    }
    setServiceError(null)
    setSavingServiceId(truck.id)
    try {
      const result = await agencyFleetApi.setService(truck.id, truck.version, checked.value)
      if (result.ok) {
        toast.success(`Service schedule of ${truck.rc_number} saved`)
        closeServiceEditor()
      }
      // Single refetch in every outcome; a version conflict shows ONE message with the refreshed row.
      await fetchData()
      if (!result.ok && result.error === 'version_conflict') {
        closeServiceEditor()
        toast.error('This vehicle was updated elsewhere. Showing the latest version.')
      }
    } catch (e) {
      logger.error('[AgencyFleetPage] handleSaveService failed:', e)
      if (isAgencyDenial(e)) {
        setDenied(toUserFacingErrorMessage(e, 'Your agency account cannot manage the fleet yet.'))
      } else {
        setServiceError(toUserFacingErrorMessage(e, 'Failed to save the service schedule'))
      }
    } finally {
      setSavingServiceId(null)
    }
  }

  const handleToggleAvailability = async (truck: FleetVehicle) => {
    if (truck.version == null) return
    setTogglingId(truck.id)
    try {
      const patch: VehiclePatch = { is_available: !truck.is_available }
      const result = await agencyFleetApi.updateVehicle(truck.id, truck.version, patch)
      if (result.ok) {
        toast.success(`Vehicle ${result.vehicle.rc_number} marked ${result.vehicle.is_available ? 'available' : 'unavailable'}`)
      }
      // Single refetch in every outcome; a version conflict surfaces ONE
      // message with the refreshed row — never an auto-retry loop.
      await fetchData()
      if (!result.ok && result.error === 'version_conflict') {
        toast.error('This vehicle was updated elsewhere. Showing the latest version.')
      } else if (!result.ok && result.error === 'truck_in_approved_plan') {
        toast.error(result.message)
      }
    } catch (e) {
      logger.error('[AgencyFleetPage] handleToggleAvailability failed:', e)
      if (isAgencyDenial(e)) {
        setDenied(toUserFacingErrorMessage(e, 'Your agency account cannot manage the fleet yet.'))
      } else {
        toast.error(toUserFacingErrorMessage(e, 'Failed to update vehicle'))
      }
    } finally {
      setTogglingId(null)
    }
  }

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="fleet-loading">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-label="Loading fleet" />
        <span className="sr-only">Loading fleet…</span>
      </div>
    )
  }

  return (
    <div className="p-4 md:p-8 space-y-4 max-w-2xl md:max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Fleet Management</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {trucks.length} vehicles registered
          </p>
        </div>
        <button
          onClick={() => { setLimitInfo(null); setShowAdd(true) }}
          disabled={!gate.canWrite}
          title={gate.writeTitle}
          className={`flex items-center gap-2 min-h-[44px] bg-indigo-600 text-white px-4 py-2 rounded-xl text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
        >
          <Plus size={16} aria-hidden="true" />
          Add vehicle
        </button>
      </div>

      {limitInfo && <SubscriptionLimitPrompt info={limitInfo} onDismiss={() => setLimitInfo(null)} />}

      {/* Denied state: a controlled agency denial (approval / profile) is distinct */}
      {denied && (
        <div role="alert" data-testid="fleet-denied" className="flex items-start gap-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800/40 rounded-2xl p-4">
          <ShieldAlert size={18} className="text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="text-sm font-semibold text-red-700 dark:text-red-300">Action not permitted</p>
            <p className="text-xs text-red-600 dark:text-red-400 mt-0.5">{denied}</p>
          </div>
        </div>
      )}

      {/* Error state: load failure with retry — distinct from empty */}
      {loadError && (
        <div role="alert" data-testid="fleet-error" className="text-center py-10 bg-white dark:bg-slate-800 rounded-2xl border border-red-200 dark:border-red-800/40">
          <AlertTriangle size={36} className="text-red-400 mx-auto mb-3" aria-hidden="true" />
          <p className="text-sm text-slate-600 dark:text-slate-300 font-medium">We couldn't load your fleet.</p>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">Check your connection and try again.</p>
          <button
            onClick={fetchData}
            className={`mt-4 inline-flex items-center gap-2 min-h-[44px] px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-semibold ${FOCUS_RING}`}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {/* Add Truck Form */}
      {showAdd && (
        <div className="bg-white dark:bg-slate-800 rounded-2xl p-5 shadow-sm border border-indigo-200 dark:border-indigo-800/40 space-y-4">
          <h3 className="font-semibold text-slate-800 dark:text-slate-100">Add New Vehicle</h3>
          <div>
            <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1" htmlFor="fleet-vehicle-type">Vehicle Type</label>
            <select
              id="fleet-vehicle-type"
              value={addForm.vehicle_type}
              onChange={e => {
                const vehicleType = e.target.value
                setAddForm(f => ({ ...f, vehicle_type: vehicleType, payload_kg: payloadPrefill(vehicleType, f.payload_kg, payloadTouched) }))
              }}
              className={`w-full min-h-[44px] border border-slate-200 dark:border-slate-600 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 ${FOCUS_RING}`}
            >
              {vehicleTypes.map(({ code: val, label }) => (
                <option key={val} value={val}>{label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1" htmlFor="fleet-rc-number">RC Number *</label>
            <input
              id="fleet-rc-number"
              placeholder="MH12AB1234"
              value={addForm.rc_number}
              aria-invalid={rcError ? true : undefined}
              aria-describedby={rcError ? 'fleet-rc-error' : undefined}
              onChange={e => {
                const value = e.target.value.toUpperCase()
                setRcError(null)
                setAddForm(f => ({ ...f, rc_number: value }))
              }}
              className={`w-full min-h-[44px] border ${rcError ? 'border-red-400 dark:border-red-500' : 'border-slate-200 dark:border-slate-600'} rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 ${FOCUS_RING}`}
            />
            {rcError && (
              <p id="fleet-rc-error" role="alert" className="text-xs text-red-600 dark:text-red-400 mt-1">{rcError}</p>
            )}
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1" htmlFor="fleet-payload">Payload (kg) *</label>
            <input
              id="fleet-payload"
              type="text"
              inputMode="decimal"
              required
              placeholder="4000"
              value={addForm.payload_kg}
              aria-invalid={payloadError ? true : undefined}
              aria-describedby={payloadError ? 'fleet-payload-help fleet-payload-error' : 'fleet-payload-help'}
              onChange={e => {
                const value = e.target.value
                setPayloadTouched(true)
                setPayloadError(null)
                setAddForm(f => ({ ...f, payload_kg: value }))
              }}
              className={`w-full min-h-[44px] border ${payloadError ? 'border-red-400 dark:border-red-500' : 'border-slate-200 dark:border-slate-600'} rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 ${FOCUS_RING}`}
            />
            <p id="fleet-payload-help" className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              The rated payload from the RC book. Filled in from the model; change it if your truck differs. Load planning uses it.
            </p>
            {payloadError && (
              <p id="fleet-payload-error" role="alert" className="text-xs text-red-600 dark:text-red-400 mt-1">{payloadError}</p>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1" htmlFor="fleet-insurance">Insurance Expiry</label>
              <input
                id="fleet-insurance"
                type="date"
                value={addForm.insurance_expiry}
                onChange={e => setAddForm(f => ({ ...f, insurance_expiry: e.target.value }))}
                className={`w-full min-h-[44px] border border-slate-200 dark:border-slate-600 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 ${FOCUS_RING}`}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1" htmlFor="fleet-fitness">Fitness Expiry</label>
              <input
                id="fleet-fitness"
                type="date"
                value={addForm.fitness_expiry}
                onChange={e => setAddForm(f => ({ ...f, fitness_expiry: e.target.value }))}
                className={`w-full min-h-[44px] border border-slate-200 dark:border-slate-600 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 ${FOCUS_RING}`}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1" htmlFor="fleet-permit">Permit Expiry</label>
              <input
                id="fleet-permit"
                type="date"
                value={addForm.permit_expiry}
                onChange={e => setAddForm(f => ({ ...f, permit_expiry: e.target.value }))}
                className={`w-full min-h-[44px] border border-slate-200 dark:border-slate-600 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 ${FOCUS_RING}`}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1" htmlFor="fleet-puc">PUC Expiry</label>
              <input
                id="fleet-puc"
                type="date"
                value={addForm.puc_expiry}
                onChange={e => setAddForm(f => ({ ...f, puc_expiry: e.target.value }))}
                className={`w-full min-h-[44px] border border-slate-200 dark:border-slate-600 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 ${FOCUS_RING}`}
              />
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <button
              onClick={() => { setShowAdd(false); setPayloadError(null); setRcError(null) }}
              className={`flex-1 min-h-[44px] py-2.5 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl text-sm font-semibold ${FOCUS_RING}`}
            >
              Cancel
            </button>
            <button
              disabled={saving}
              onClick={handleAddTruck}
              className={`flex-1 min-h-[44px] py-2.5 bg-indigo-600 text-white rounded-xl text-sm font-semibold disabled:opacity-60 ${FOCUS_RING}`}
            >
              {saving ? 'Adding...' : 'Add vehicle'}
            </button>
          </div>
        </div>
      )}

      {/* Truck List */}
      {trucks.length === 0 && !showAdd && !loadError && (
        <div className="text-center py-12" data-testid="fleet-empty">
          <Truck size={48} className="text-slate-300 mx-auto mb-4" aria-hidden="true" />
          <p className="text-slate-500 dark:text-slate-400 text-sm">
            No vehicles added yet. Add your first truck to get started.
          </p>
        </div>
      )}

      {/* Search and status filter: the fleet can grow past one screen */}
      {trucks.length > 0 && (
        <div className="flex flex-wrap items-end gap-3" data-testid="fleet-filters">
          <div className="flex-1 min-w-[12rem]">
            <label htmlFor="fleet-search" className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Search by vehicle or RC number</label>
            <input
              id="fleet-search"
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="e.g. Eicher or KA05"
              className={`w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm ${FOCUS_RING}`}
            />
          </div>
          <div>
            <label htmlFor="fleet-status-filter" className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Status</label>
            <select
              id="fleet-status-filter"
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value as FleetStatusFilter)}
              className={`min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm ${FOCUS_RING}`}
            >
              <option value="all">All statuses</option>
              <option value="available">Available</option>
              <option value="on_trip">On Trip</option>
              <option value="maintenance">Maintenance</option>
            </select>
          </div>
        </div>
      )}

      {/* Fleet grid: 2 columns on wide desktop, single column below (2f54d59c refresh) */}
      {trucks.length > 0 && visibleTrucks.length === 0 && (
        <p className="text-center text-sm text-slate-500 dark:text-slate-400 py-8" data-testid="fleet-no-matches">
          No vehicles match these filters.
        </p>
      )}
      {visibleTrucks.length > 0 && (
        <div role="list" aria-label="Fleet vehicles" className="grid grid-cols-1 gap-4 xl:grid-cols-2 xl:gap-5 items-start">
          {visibleTrucks.map(truck => {
        const insuranceStatus = expiryStatus(truck.insurance_expiry)
        const fitnessStatus = expiryStatus(truck.fitness_expiry)
        const hasAlert = insuranceStatus !== 'ok' || fitnessStatus !== 'ok' || expiryStatus(truck.permit_expiry) !== 'ok' || expiryStatus(truck.puc_expiry) !== 'ok'
        const due = serviceDue(truck, odometers.get(truck.id) ?? null, today)

        return (
          <div key={truck.id} role="listitem" className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm" data-testid="fleet-vehicle-card">
            <div className="flex items-start gap-3">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${truck.is_available && !truck.maintenance_blocked
                ? 'bg-green-100 dark:bg-green-900/30'
                : 'bg-amber-100 dark:bg-amber-900/30'
                }`}>
                <Truck size={20} aria-hidden="true" className={truck.is_available && !truck.maintenance_blocked ? 'text-green-600' : 'text-amber-600'} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-slate-800 dark:text-slate-100 text-sm truncate">
                    {vehicleTypeLabel(truck.vehicle_type)}
                  </p>
                  {(() => {
                    const chip = truck.maintenance_blocked ? STATUS_CHIPS.maintenance : truck.is_available ? STATUS_CHIPS.available : STATUS_CHIPS.onTrip
                    const ChipIcon = chip.icon
                    return (
                      <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full flex-shrink-0 ml-2 ${chip.classes}`}>
                        <ChipIcon size={11} aria-hidden="true" />
                        {truck.maintenance_blocked ? 'Maintenance' : truck.is_available ? 'Available' : 'On Trip'}
                      </span>
                    )
                  })()}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">RC: {truck.rc_number}</p>
                {(truck.payload_kg != null || truck.body_length_m != null) && (
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    {truck.payload_kg != null && `Payload: ${truck.payload_kg}kg`}
                    {truck.payload_kg != null && truck.body_length_m != null && ' · '}
                    {truck.body_length_m != null && `Body: ${truck.body_length_m}×${truck.body_width_m ?? '—'}×${truck.body_height_m ?? '—'}m`}
                  </p>
                )}
                {truck.payload_kg == null && (
                  <p data-testid="fleet-payload-missing" className="flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400 mt-0.5">
                    <AlertTriangle size={11} aria-hidden="true" />
                    Payload not set. Load planning leaves this truck out until you add it.
                  </p>
                )}
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  {truck.driver_id ? 'Driver: assigned' : 'Unassigned'}
                </p>
              </div>
            </div>

            {editingPayloadId === truck.id && (
              <div className="mt-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-700/40 space-y-2">
                <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400" htmlFor={`fleet-edit-payload-${truck.id}`}>
                  Payload (kg) of {truck.rc_number}
                </label>
                <input
                  id={`fleet-edit-payload-${truck.id}`}
                  type="text"
                  inputMode="decimal"
                  required
                  value={editPayloadValue}
                  aria-invalid={editPayloadError ? true : undefined}
                  aria-describedby={editPayloadError ? `fleet-edit-payload-${truck.id}-error` : undefined}
                  onChange={e => { setEditPayloadValue(e.target.value); setEditPayloadError(null) }}
                  className={`w-full min-h-[44px] border ${editPayloadError ? 'border-red-400 dark:border-red-500' : 'border-slate-200 dark:border-slate-600'} rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 ${FOCUS_RING}`}
                />
                {editPayloadError && (
                  <p id={`fleet-edit-payload-${truck.id}-error`} role="alert" className="text-xs text-red-600 dark:text-red-400">{editPayloadError}</p>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={closePayloadEditor}
                    className={`flex-1 min-h-[44px] py-2 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-semibold ${FOCUS_RING}`}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingPayloadId === truck.id}
                    onClick={() => handleSavePayload(truck)}
                    className={`flex-1 min-h-[44px] py-2 bg-indigo-600 text-white rounded-xl text-xs font-semibold disabled:opacity-60 ${FOCUS_RING}`}
                  >
                    {savingPayloadId === truck.id ? 'Saving...' : 'Save payload'}
                  </button>
                </div>
              </div>
            )}

            {/* Document Status */}
            <div className="flex gap-2 mt-3 flex-wrap">
              {[
                { label: 'Insurance', status: insuranceStatus, expiry: truck.insurance_expiry },
                { label: 'Fitness', status: fitnessStatus, expiry: truck.fitness_expiry },
                { label: 'Permit', status: expiryStatus(truck.permit_expiry), expiry: truck.permit_expiry },
                { label: 'PUC', status: expiryStatus(truck.puc_expiry), expiry: truck.puc_expiry },
              ].map(doc => (
                <div key={doc.label} className={`flex items-center gap-1 text-xs px-2 py-1 rounded-lg ${doc.status === 'expired'
                  ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                  : doc.status === 'soon'
                    ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
                    : 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-400'
                  }`}>
                  {doc.status === 'expired' ? <XCircle size={10} aria-hidden="true" /> :
                    doc.status === 'soon' ? <Clock size={10} aria-hidden="true" /> :
                      <FileCheck size={10} aria-hidden="true" />}
                  {doc.label}
                  {doc.expiry && ` · ${new Date(doc.expiry).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })}`}
                </div>
              ))}
            </div>

            {hasAlert && (
              <div className="mt-2 flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400">
                <AlertTriangle size={12} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
                <span>Document expiry alert — {firstDocAlert(truck)}. Renew before it expires to prevent dispatch blockage.</span>
              </div>
            )}

            {due && (
              <p
                data-testid={`fleet-service-due-${truck.id}`}
                className={`mt-2 flex items-start gap-1.5 text-xs ${due.level === 'overdue'
                  ? 'font-semibold text-red-600 dark:text-red-400'
                  : due.level === 'soon'
                    ? 'font-medium text-amber-700 dark:text-amber-400'
                    : 'text-slate-600 dark:text-slate-400'
                  }`}
              >
                <Wrench size={12} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
                <span>{describeServiceDue(due)}</span>
              </p>
            )}

            {editingServiceId === truck.id && (
              <fieldset className="mt-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-700/40 space-y-2" data-testid={`fleet-service-editor-${truck.id}`}>
                <legend className="text-xs font-semibold text-slate-500 dark:text-slate-400">Service schedule of {truck.rc_number}</legend>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    ['intervalKm', 'Every (km)', 'numeric', 'text'],
                    ['intervalMonths', 'Or every (months)', 'numeric', 'text'],
                    ['lastServiceOn', 'Last service date', undefined, 'date'],
                    ['lastServiceKm', 'Odometer at last service (km)', 'numeric', 'text'],
                  ] as const).map(([key, label, mode, type]) => (
                    <div key={key}>
                      <label className="block text-xs text-slate-600 dark:text-slate-300" htmlFor={`fleet-service-${truck.id}-${key}`}>{label}</label>
                      <input
                        id={`fleet-service-${truck.id}-${key}`}
                        type={type}
                        inputMode={mode}
                        max={type === 'date' ? today : undefined}
                        value={serviceForm[key]}
                        aria-describedby={serviceError ? `fleet-service-${truck.id}-error` : undefined}
                        onChange={e => { const v = e.target.value; setServiceForm(f => ({ ...f, [key]: v })); setServiceError(null) }}
                        className={`w-full min-h-[44px] border border-slate-200 dark:border-slate-600 rounded-xl px-3 py-2 text-sm bg-white dark:bg-slate-700 text-slate-800 dark:text-slate-100 ${FOCUS_RING}`}
                      />
                    </div>
                  ))}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Fill km, months or both. Km are counted from the odometer of your latest fuel fill. Leave all blank to remove the schedule.
                </p>
                {serviceError && (
                  <p id={`fleet-service-${truck.id}-error`} role="alert" className="text-xs text-red-600 dark:text-red-400">{serviceError}</p>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={closeServiceEditor}
                    className={`flex-1 min-h-[44px] py-2 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-semibold ${FOCUS_RING}`}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={savingServiceId === truck.id}
                    onClick={() => handleSaveService(truck)}
                    className={`flex-1 min-h-[44px] py-2 bg-indigo-600 text-white rounded-xl text-xs font-semibold disabled:opacity-60 ${FOCUS_RING}`}
                  >
                    {savingServiceId === truck.id ? 'Saving...' : 'Save schedule'}
                  </button>
                </div>
              </fieldset>
            )}

            <div className="flex flex-wrap gap-2 mt-3">
              {canEditPayload && editingServiceId !== truck.id && (
                <button
                  type="button"
                  onClick={() => openServiceEditor(truck)}
                  aria-label={`Service schedule of ${truck.rc_number}`}
                  className={`flex-1 flex items-center justify-center gap-1.5 min-h-[44px] py-2 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-medium ${FOCUS_RING}`}
                >
                  <Wrench size={12} aria-hidden="true" />
                  Service schedule
                </button>
              )}
              {canEditPayload && editingPayloadId !== truck.id && (
                <button
                  type="button"
                  onClick={() => openPayloadEditor(truck)}
                  aria-label={`Edit payload of ${truck.rc_number}`}
                  className={`flex-1 flex items-center justify-center gap-1.5 min-h-[44px] py-2 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-medium ${FOCUS_RING}`}
                >
                  <Pencil size={12} aria-hidden="true" />
                  Edit payload
                </button>
              )}
              <button
                onClick={() => handleToggleAvailability(truck)}
                disabled={togglingId === truck.id}
                aria-label={`${truck.is_available ? 'Mark' : 'Mark'} ${vehicleTypeLabel(truck.vehicle_type)} (${truck.rc_number}) ${truck.is_available ? 'unavailable' : 'available'}`}
                className={`flex-1 flex items-center justify-center gap-1.5 min-h-[44px] py-2 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-medium disabled:opacity-60 ${FOCUS_RING}`}
              >
                <RefreshCw size={12} aria-hidden="true" className={togglingId === truck.id ? 'animate-spin' : ''} />
                {togglingId === truck.id ? 'Saving...' : truck.is_available ? 'Mark Unavailable' : 'Mark Available'}
              </button>
              <button
                onClick={() => navigate('/agency/drivers')}
                className={`flex-1 flex items-center justify-center gap-1.5 min-h-[44px] py-2 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-400 rounded-xl text-xs font-medium ${FOCUS_RING}`}
              >
                <ChevronRight size={14} aria-hidden="true" />
                {truck.driver_id ? 'Manage Driver Assignment' : 'Assign Driver'}
              </button>
            </div>
          </div>
        )
          })}
        </div>
      )}
    </div>
  )
}
