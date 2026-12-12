import { useState, useEffect, useCallback, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  Briefcase, CheckCircle2, XCircle, AlertTriangle,
  RefreshCw, MapPin, Truck, UserPlus, X, UserCheck
} from 'lucide-react'
import { useAuthStore } from '../stores/authStore'
import toast from 'react-hot-toast'
import MapViewWrapper, { MapMarker, MapRoute } from '../components/MapViewWrapper'
import { logger } from '../utils/logger'
import { formatFreight, freightAmount, shipmentFreight } from '../lib/freight'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { subscriptionInfoFromError } from '../lib/subscriptionGuard'
import type { SubscriptionErrorInfo } from '../lib/billingState'
import { SubscriptionLimitPrompt, useBillingGate } from '../components/billing/BillingGate'
import { agencyJobsApi } from '../services/agencyPortalApi'
import type { JobOfferState } from '../services/agencyPortalApi'
import { JOB_ALREADY_ASSIGNED_MESSAGE } from '../services/agencyJobAssignCopy'
// TO-143-D1 alias trap: agencyJobsApi is exported by BOTH agencyPortalApi.ts
// (Edge function client, above) and agencySupabaseApi.ts (direct RLS client).
// Consent-gated job creation MUST go through the DIRECT client or the call
// silently reaches the Edge function and never performs the direct-RLS insert.
import { agencyJobsApi as agencyJobsDirectApi } from '../services/agencySupabaseApi'
import type { AgencyShipmentAuthorization } from '../services/agencySupabaseApi'
import { agencyPayrollApi, type DriverDirectoryEntry } from '../services/agencyPayrollApi'
import { vehicleTypeLabel } from '../lib/vehicleLabels'
import { useTruckCatalog } from '../lib/truckCatalog'
import { rankTrucks } from '../lib/truckSelection/scoreTrucks'
import { candidateFromAssignableTruck, orderFromJob } from '../lib/truckSelection/candidates'
import { autoPlan } from '../lib/truckSelection/autoPlan'
import { busyReason, busyTruckIds } from '../lib/truckSelection/busyTrucks'
import TripCodesPanel from '../components/agencyJobs/TripCodesPanel'
import { useAgencyAccess } from '../hooks/useAgencyAccess'
import { agencyLoadPlansApi } from '../services/agencyLoadPlansApi'

type JobFilter = 'all' | 'in_transit' | 'pending' | 'accepted' | 'delivered' | 'cancelled'

interface AgencyJob {
  id: string
  shipment_id: string
  status: string
  origin: string
  destination: string
  vehicle_type: string
  offered_at: string
  completed_at: string | null
  weight_kg: number
  estimated_fare: number
  shipment_ref?: string
  driver_id?: string
  driver_name?: string
  driver_phone?: string
  /** The agency's own load from an approved load plan, not an incoming booking. */
  from_plan?: boolean
}

interface AvailableDriver {
  id: string
  truck_id: string
  vehicle_type: string
  rc_number: string
  driver_name: string
  driver_phone: string
  rating: number
  payload_kg: number | null
  is_available: boolean | null
  maintenance_blocked: boolean | null
  insurance_expiry: string | null
  fitness_expiry: string | null
  puc_expiry: string | null
  permit_expiry: string | null
  reserved_windows: Array<{ start: string; end: string }>
}

interface DriverLocation {
  lat: number | null
  lng: number | null
  updated_at: string
  speed_kmh: number | null
}

// Raw row returned by the agency-portal-jobs edge function (GET list action).
// agencyJobsApi.list() currently declares AgencyJob[], but the payload it
// forwards is this un-mapped job_offers join — hence the cast below.
interface AgencyPortalJobRow {
  id: string
  shipment_id: string | null
  status: string
  fare: number | string | null
  driver_id: string | null
  created_at: string
  updated_at: string
  shipments: {
    shipment_id: string | null
    origin: string | null
    destination: string | null
    total_weight: number | string | null
    estimated_cost: number | string | null
    estimated_value?: number | string | null
    truck_id?: string | null
  } | null
}

const STATUS_CONFIG: Record<string, { label: string; color: string }> = {
  pending: { label: 'Pending', color: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400' },
  accepted: { label: 'Accepted', color: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400' },
  in_transit: { label: 'In Transit', color: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' },
  delivered: { label: 'Delivered', color: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
  cancelled: { label: 'Cancelled', color: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
}

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'

// Shared adapters: the Assign Driver modal scores one job, the suggest-all
// dialog plans every unassigned accepted job. See lib/truckSelection.
// planAt is passed only by the bulk plan: the job has no schedule, so its window
// must also reach the instant the plan is made.
const orderOfJob = (job: AgencyJob, planAt?: string) =>
  orderFromJob({
    weightKg: job.weight_kg,
    origin: job.origin,
    destination: job.destination,
    vehicleType: job.vehicle_type,
    offeredAt: job.offered_at,
  }, planAt)

const candidateOfDriver = (d: AvailableDriver) =>
  candidateFromAssignableTruck({
    truckId: d.truck_id,
    vehicleType: d.vehicle_type,
    rcNumber: d.rc_number,
    driverName: d.driver_name,
    payloadKg: d.payload_kg,
    isAvailable: d.is_available,
    maintenanceBlocked: d.maintenance_blocked,
    insuranceExpiry: d.insurance_expiry,
    fitnessExpiry: d.fitness_expiry,
    pucExpiry: d.puc_expiry,
    permitExpiry: d.permit_expiry,
    reservedWindows: d.reserved_windows,
  })

// Accepted jobs still waiting for a driver: what the suggest-all dialog plans.
const unassignedAcceptedOf = (list: readonly AgencyJob[]) =>
  list.filter((j) => j.status === 'accepted' && !j.driver_id)

// Snapshot of one autoPlan run shown in the suggest-all dialog: rows keep the
// job they were planned from, so assigning a row never reshuffles the table.
interface SuggestedTruckRow {
  readonly job: AgencyJob
  readonly truckId: string
  readonly reasons: readonly string[]
}

interface UnassignedJobRow {
  readonly job: AgencyJob
  readonly reason: string
}

interface SuggestAllData {
  readonly suggestions: readonly SuggestedTruckRow[]
  readonly unassigned: readonly UnassignedJobRow[]
}

/** OPS-8: one plain line about the assigned driver's offer, or null when there is nothing to say. */
function offerStatusLine(offer: JobOfferState | undefined, now: number): { text: string; tone: 'wait' | 'ok' | 'warn' } | null {
  if (!offer) return null
  if (offer.status === 'pending') {
    const expires = offer.expiresAt ? Date.parse(offer.expiresAt) : Number.NaN
    if (!Number.isNaN(expires) && expires <= now) return { text: 'The driver did not answer in time', tone: 'warn' }
    return { text: 'Waiting for the driver to accept', tone: 'wait' }
  }
  if (offer.status === 'expired') return { text: 'The driver did not answer in time', tone: 'warn' }
  if (offer.status === 'accepted') return { text: 'Driver accepted', tone: 'ok' }
  return null
}

// Largest fare an agency can enter, in rupees.
const MAX_FARE_RUPEES = 1000000

// Inline reason a typed fare cannot be sent, or null. Empty and non-numeric input is left to the toast in handleCreateJob.
function fareInputError(input: string): string | null {
  const trimmed = input.trim()
  const fare = Number(trimmed)
  if (!trimmed || Number.isNaN(fare)) return null
  if (fare < 0) return 'Fare cannot be negative.'
  const [, decimals = ''] = trimmed.split('.')
  if (decimals.length > 2) return 'Fare can have at most 2 decimal places.'
  if (fare > MAX_FARE_RUPEES) return 'Fare cannot be more than ₹10,00,000.'
  return null
}

export default function AgencyJobsPage() {
  // Loads the cloud truck catalog once and re-renders when it arrives, so labels and payloads use it.
  useTruckCatalog()
  useEffect(() => {
    document.title = 'Agency Jobs - TruckOpti'
  }, [])

  const { user } = useAuthStore()
  // OPS-2: only the owner or a dispatcher may read the driver's trip OTPs (the server checks the same).
  const canSeeTripCodes = useAgencyAccess().hasScope(['dispatcher'])
  const [jobs, setJobs] = useState<AgencyJob[]>([])
  const [filter, setFilter] = useState<JobFilter>('all')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [processingJobId, setProcessingJobId] = useState<string | null>(null)
  // OPS-8: the latest driver offer of each job, and the job whose Cancel is waiting for a confirm.
  const [offerStates, setOfferStates] = useState<Record<string, JobOfferState>>({})
  const [cancelConfirmJobId, setCancelConfirmJobId] = useState<string | null>(null)

  // Assign Driver Modal State
  const [showAssignModal, setShowAssignModal] = useState(false)
  const [selectedJob, setSelectedJob] = useState<AgencyJob | null>(null)
  const [availableDrivers, setAvailableDrivers] = useState<AvailableDriver[]>([])
  const [assigning, setAssigning] = useState(false)
  const [holdRetry, setHoldRetry] = useState<{ jobId: string; truckId: string; driverName: string } | null>(null)
  const [driversLoading, setDriversLoading] = useState(false)
  const [driversError, setDriversError] = useState(false)
  const gate = useBillingGate()
  const [limitInfo, setLimitInfo] = useState<SubscriptionErrorInfo | null>(null)
  const [createLimitInfo, setCreateLimitInfo] = useState<SubscriptionErrorInfo | null>(null)
  // OPS-12: a plan refusal on Accept or Confirm Delivery shows the plan prompt above the board.
  const [actionLimitInfo, setActionLimitInfo] = useState<SubscriptionErrorInfo | null>(null)

  // Suggest trucks for all — one-shot dispatch proposal (autoPlan) for every
  // accepted job that still has no driver. A suggestion is only ever applied
  // through its own Assign click; nothing is auto-assigned.
  const [showSuggestAll, setShowSuggestAll] = useState(false)
  const [suggestData, setSuggestData] = useState<SuggestAllData | null>(null)
  const [suggestRowStatus, setSuggestRowStatus] = useState<Record<string, 'assigned' | 'failed' | 'stale' | 'already_assigned'>>({})
  const [suggestAssigningJobId, setSuggestAssigningJobId] = useState<string | null>(null)
  const suggestDialogRef = useRef<HTMLDivElement | null>(null)
  const suggestTriggerRef = useRef<HTMLElement | null>(null)
  // Latest driver-list request. A response only updates state while its id is still
  // the latest, so a response from a closed or superseded dialog cannot replace the plan.
  const driversRequest = useRef(0)

  // Track Live Modal State
  const [showTrackModal, setShowTrackModal] = useState(false)
  const [trackingJob, setTrackingJob] = useState<AgencyJob | null>(null)
  const [driverLocation, setDriverLocation] = useState<DriverLocation | null>(null)
  const [locationError, setLocationError] = useState<string | null>(null)
  // Dialogs return focus to the control that opened them.
  const lastOutsideFocus = useRef<HTMLElement | null>(null)
  const assignDialogRef = useRef<HTMLDivElement | null>(null)
  const assignTriggerRef = useRef<HTMLElement | null>(null)
  const dialogOpen = showAssignModal || showTrackModal
  // Suggested trucks for the job being assigned. Pure scoring; see lib/truckSelection.
  // OPS-13: as in suggest-all, a truck whose driver already runs another active job is
  // never suggested; it is listed under "not suggested" with the job it is on.
  const suggestion = showAssignModal && selectedJob
    ? (() => {
        const otherJobs = jobs.filter((j) => j.id !== selectedJob.id)
        const busy = busyTruckIds(otherJobs, availableDrivers.map((d) => ({ id: d.truck_id, driver_id: d.id })))
        const candidates = availableDrivers.map(candidateOfDriver)
        const free = candidates.filter((c) => !busy.has(c.id))
        const rank = rankTrucks(orderOfJob(selectedJob), free, { typeLabel: vehicleTypeLabel })
        const busyExcluded = availableDrivers.flatMap((d) => {
          if (!busy.has(d.truck_id)) return []
          const onJob = otherJobs.find((j) => j.driver_id === d.id && (j.status === 'accepted' || j.status === 'in_transit'))
          const label = candidates.find((c) => c.id === d.truck_id)?.label ?? d.truck_id
          return [{ truckId: d.truck_id, label, reasons: [busyReason(onJob ?? null)] }]
        })
        if (busyExcluded.length === 0) return rank
        return {
          ...rank,
          excluded: [...rank.excluded, ...busyExcluded],
          explanation: free.length === 0 ? 'Every truck is already on another job.' : rank.explanation,
        }
      })()
    : null
  const wasDialogOpen = useRef(false)
  useEffect(() => {
    const remember = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && !e.target.closest('[role="dialog"]')) lastOutsideFocus.current = e.target
    }
    document.addEventListener('focusin', remember)
    return () => document.removeEventListener('focusin', remember)
  }, [])
  useEffect(() => {
    if (wasDialogOpen.current && !dialogOpen) lastOutsideFocus.current?.focus()
    wasDialogOpen.current = dialogOpen
  }, [dialogOpen])

  // Customer authorizations (TO-143-D1): the consent-gated job-creation
  // command source. Rendered as shipment uuid + grant date only — the agency
  // cannot read shipment details (shipments RLS is owner-only).
  const [authorizations, setAuthorizations] = useState<AgencyShipmentAuthorization[]>([])
  const [authorizationsFailed, setAuthorizationsFailed] = useState(false)
  const [creatingJobFor, setCreatingJobFor] = useState<string | null>(null)
  const [jobFares, setJobFares] = useState<Record<string, string>>({})

  const fetchAuthorizations = useCallback(async () => {
    try {
      const rows = await agencyJobsDirectApi.listAuthorizations()
      setAuthorizations(rows)
      setAuthorizationsFailed(false)
    } catch (e) {
      logger.error('[AgencyJobsPage] fetchAuthorizations failed:', e)
      setAuthorizationsFailed(true)
    }
  }, [])

  useEffect(() => { fetchAuthorizations() }, [fetchAuthorizations])

  const handleCreateJob = async (authorization: AgencyShipmentAuthorization) => {
    const fareInput = jobFares[authorization.shipment_id] ?? ''
    const fare = Number(fareInput)
    if (fareInputError(fareInput)) return
    if (!fareInput.trim() || Number.isNaN(fare) || fare <= 0) {
      toast.error('Enter a valid fare')
      return
    }

    setCreatingJobFor(authorization.shipment_id)
    setCreateLimitInfo(null)
    try {
      const result = await agencyJobsDirectApi.createJob(authorization.shipment_id, fare)
      if (result.alreadyExists) {
        toast('A job already exists for this shipment.', { icon: 'ℹ️' })
      } else {
        toast.success('Dispatch job created!')
        fetchAgency()
      }
      setJobFares(prev => ({ ...prev, [authorization.shipment_id]: '' }))
      // OPS-6: a shipment that has a job leaves the Authorized Shipments list.
      void fetchAuthorizations()
    } catch (e) {
      logger.error('[AgencyJobsPage] createJob failed:', e)
      const limit = subscriptionInfoFromError(e)
      if (limit) {
        setCreateLimitInfo(limit)
      } else {
        const message = e instanceof Error && e.message ? e.message : 'Failed to create job'
        toast.error(message)
      }
    } finally {
      setCreatingJobFor(null)
    }
  }

  // OPS-8: the offer status is extra detail; a failed read leaves the cards as they were.
  const loadOfferStates = useCallback(async () => {
    try {
      setOfferStates(await agencyJobsApi.getOfferStates())
    } catch (e) {
      logger.error('[AgencyJobsPage] loadOfferStates failed:', e)
      setOfferStates({})
    }
  }, [])

  // Resolves with the mapped job board, or null when it could not be loaded.
  const fetchAgency = useCallback(async (): Promise<AgencyJob[] | null> => {
    if (!user?.id) return null
    setLoadError(false)
    try {
      const jobs = await agencyJobsApi.list()

      const rows = (jobs ?? []) as unknown as AgencyPortalJobRow[]

      // Names and truck types are joined here. Both lookups are non-fatal: if
      // either fails the board still loads and the card omits that detail.
      // Pending jobs from an approved load plan are the agency's own loads, so their
      // actions read as a dispatch step, not as accepting a booking. Non-fatal too.
      const pendingIds = rows.filter((j) => j.status === 'pending').map((j) => j.id)
      const [directoryResult, truckTypesResult, planJobsResult] = await Promise.allSettled([
        agencyPayrollApi.listDriverDirectory(),
        agencyJobsDirectApi.listJobTruckTypes(),
        agencyLoadPlansApi.listPlanJobIds(pendingIds),
      ])
      const planJobIds: ReadonlySet<string> = planJobsResult.status === 'fulfilled' ? planJobsResult.value : new Set()
      const directory = new Map<string, DriverDirectoryEntry>(
        directoryResult.status === 'fulfilled' ? directoryResult.value.map((d) => [d.driver_id, d]) : []
      )
      const truckTypes: Record<string, string> = truckTypesResult.status === 'fulfilled' ? truckTypesResult.value : {}

      const mapped: AgencyJob[] = rows.map((j) => {
        const s = (Array.isArray(j.shipments) ? j.shipments[0] : j.shipments) as AgencyPortalJobRow['shipments']
        const driver = j.driver_id ? directory.get(j.driver_id) : undefined
        return {
          id: j.id,
          shipment_id: j.shipment_id ?? '',
          shipment_ref: s?.shipment_id ?? '',
          status: j.status,
          origin: s?.origin ?? '—',
          destination: s?.destination ?? '—',
          vehicle_type: truckTypes[j.id] ?? '',
          offered_at: j.created_at,
          completed_at: j.status === 'delivered' ? j.updated_at : null,
          weight_kg: Number(s?.total_weight ?? 0),
          // An agency fare wins; else the shipment freight, never a pre-#104 goods value (shipmentFreight).
          estimated_fare: Number(j.fare ?? shipmentFreight(s) ?? 0),
          driver_id: j.driver_id ?? undefined,
          driver_name: driver?.name,
          driver_phone: driver?.phone_last4 ? `Phone ending ${driver.phone_last4}` : undefined,
          from_plan: planJobIds.has(j.id),
        }
      })
      setJobs(mapped)
      void loadOfferStates()
      return mapped
    } catch (e) {
      logger.error('[AgencyJobsPage] fetchAgency failed:', e)
      // #131: the inline error panel with Retry is the one message; a toast here stacked on every retry.
      setLoadError(true)
      return null
    } finally {
      setLoading(false)
    }
  }, [user?.id, loadOfferStates])

  useEffect(() => { fetchAgency() }, [fetchAgency])

  // Fetch available drivers when modal opens. Resolves with the loaded list, or
  // null when the load failed or the request was superseded — the suggest-all
  // dialog plans from that value. Only the latest request may set state.
  const fetchAvailableDrivers = async (
    requestId: number = ++driversRequest.current,
  ): Promise<AvailableDriver[] | null> => {
    const isLatest = () => requestId === driversRequest.current
    setDriversLoading(true)
    setDriversError(false)
    try {
      const trucksData = await agencyJobsApi.getAssignableDrivers()

      const drivers: AvailableDriver[] = (trucksData ?? []).map(t => {
        const driver = Array.isArray(t.drivers) ? t.drivers[0] : t.drivers as { id?: string; full_name?: string; phone?: string; rating?: number } | null
        return {
          id: driver?.id ?? '',
          truck_id: t.id,
          vehicle_type: t.vehicle_type ?? '',
          rc_number: t.rc_number ?? '',
          driver_name: driver?.full_name ?? 'Unknown',
          driver_phone: driver?.phone ?? '',
          rating: driver?.rating ?? 0,
          payload_kg: t.payload_kg ?? null,
          is_available: t.is_available ?? null,
          maintenance_blocked: t.maintenance_blocked ?? null,
          insurance_expiry: t.insurance_expiry ?? null,
          fitness_expiry: t.fitness_expiry ?? null,
          puc_expiry: t.puc_expiry ?? null,
          permit_expiry: t.permit_expiry ?? null,
          reserved_windows: t.reserved_windows ?? [],
        }
      }).filter(d => d.id)

      if (!isLatest()) return null
      setAvailableDrivers(drivers)
      return drivers
    } catch (_error) {
      if (!isLatest()) return null
      setAvailableDrivers([])
      setDriversError(true)
      toast.error('Failed to load drivers')
      return null
    } finally {
      if (isLatest()) setDriversLoading(false)
    }
  }

  const openAssignModal = async (job: AgencyJob) => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body) assignTriggerRef.current = active
    setSelectedJob(job)
    setLimitInfo(null)
    setShowAssignModal(true)
    await fetchAvailableDrivers()
  }

  const closeAssignModal = () => {
    driversRequest.current += 1
    setDriversLoading(false)
    setShowAssignModal(false)
    setSelectedJob(null)
    setHoldRetry(null)
  }

  // Move focus into the Assign Driver dialog on open and back to its trigger on close.
  const wasAssignOpen = useRef(false)
  useEffect(() => {
    if (showAssignModal && !wasAssignOpen.current) assignDialogRef.current?.focus()
    if (!showAssignModal && wasAssignOpen.current) {
      const trigger = assignTriggerRef.current
      if (trigger?.isConnected) trigger.focus()
    }
    wasAssignOpen.current = showAssignModal
  }, [showAssignModal])

  // Escape closes; Tab cycles inside the dialog so focus cannot leak to the page behind it.
  const dialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, onClose: () => void) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    )
    if (focusable.length === 0) {
      event.preventDefault()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (event.shiftKey && (active === first || active === event.currentTarget)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const onAssignDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => dialogKeyDown(event, closeAssignModal)
  const onSuggestDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => dialogKeyDown(event, closeSuggestAll)

  // After an assignment, hold the truck for 24 hours (#66). The assignment stands even when the
  // hold is refused; the dispatcher is told why the truck is not held.
  const holdTruckAfterAssign = async (jobId: string, truckId: string): Promise<boolean> => {
    try {
      await agencyJobsApi.holdTruck(jobId, truckId || null)
      return true
    } catch (err) {
      logger.error('Hold truck error:', err)
      toast.error(`Driver assigned, but the truck is not held: ${toUserFacingErrorMessage(err, 'The truck could not be held')}`)
      return false
    }
  }

  // Refuses a repeat click for a job whose assign request is still running (disabled buttons only update after a render).
  const assignInFlight = useRef(new Set<string>())
  const handleAssignDriver = async (driver: AvailableDriver) => {
    if (!selectedJob) return
    if (assignInFlight.current.has(selectedJob.id)) return
    assignInFlight.current.add(selectedJob.id)
    setAssigning(true)

    try {
      await agencyJobsApi.assignDriver(selectedJob.id, driver.id)
      const held = await holdTruckAfterAssign(selectedJob.id, driver.truck_id)

      toast.success(
        held
          ? `${driver.driver_name} is assigned and the truck is held for 24 hours. The trip is in their driver app to accept.`
          : `${driver.driver_name} is assigned. The trip is in their driver app to accept.`
      )
      if (!held) {
        // Keep the dialog open: the driver is assigned, only the hold is outstanding.
        setHoldRetry({ jobId: selectedJob.id, truckId: driver.truck_id, driverName: driver.driver_name })
        fetchAgency()
        return
      }
      setShowAssignModal(false)
      setSelectedJob(null)
      fetchAgency()
    } catch (err) {
      logger.error('Assign error:', err)
      const limit = subscriptionInfoFromError(err)
      if (limit) setLimitInfo(limit)
      else toast.error(toUserFacingErrorMessage(err, 'Failed to assign driver'))
    } finally {
      assignInFlight.current.delete(selectedJob.id)
      setAssigning(false)
    }
  }

  // Retries only the truck hold for a driver already assigned. Never calls assignDriver.
  const retryHold = async () => {
    if (!holdRetry) return
    setAssigning(true)
    const held = await holdTruckAfterAssign(holdRetry.jobId, holdRetry.truckId)
    setAssigning(false)
    if (!held) return
    toast.success(`${holdRetry.driverName} is assigned and the truck is held for 24 hours.`)
    setHoldRetry(null)
    setShowAssignModal(false)
    setSelectedJob(null)
    fetchAgency()
  }

  // Accepted jobs still waiting for a driver: what the suggest-all dialog plans.
  const unassignedAcceptedJobs = unassignedAcceptedOf(jobs)

  // Plans every unassigned accepted job against the loaded trucks. Trucks whose
  // driver already runs an active job never enter the pool (busyTruckIds). The
  // plan instant is read here, so reservations and document expiry are checked
  // against now as well as the job's offer window.
  const buildSuggestAllData = (drivers: AvailableDriver[], jobList: readonly AgencyJob[]): SuggestAllData => {
    const planAt = new Date().toISOString()
    const plan = autoPlan(
      unassignedAcceptedOf(jobList).map((job) => ({ ...orderOfJob(job, planAt), orderId: job.id })),
      drivers.map(candidateOfDriver),
      {
        busyTruckIds: busyTruckIds(
          jobList,
          drivers.map((d) => ({ id: d.truck_id, driver_id: d.id })),
        ),
        typeLabel: vehicleTypeLabel,
      },
    )
    const jobById = new Map(jobList.map((j) => [j.id, j]))
    return {
      suggestions: plan.assignments.flatMap((a) => {
        const job = jobById.get(a.orderId)
        return job ? [{ job, truckId: a.truckId, reasons: a.reasons }] : []
      }),
      unassigned: plan.unassigned.flatMap((u) => {
        const job = jobById.get(u.orderId)
        return job ? [{ job, reason: u.reason }] : []
      }),
    }
  }

  // refreshJobs re-reads the job board first (used by Refresh plan after a stale
  // row). Otherwise the plan uses the board already on screen.
  const runSuggestAll = async (refreshJobs: boolean) => {
    const requestId = ++driversRequest.current
    const isLatest = () => requestId === driversRequest.current
    setSuggestData(null)
    setSuggestRowStatus({})
    let planJobs: AgencyJob[] | null = jobs
    if (refreshJobs) {
      setDriversLoading(true)
      planJobs = await fetchAgency()
      if (!isLatest()) return
      if (planJobs === null) {
        setDriversLoading(false)
        setDriversError(true)
        return
      }
    }
    const drivers = await fetchAvailableDrivers(requestId)
    if (drivers !== null && isLatest() && planJobs !== null) {
      setSuggestData(buildSuggestAllData(drivers, planJobs))
    }
  }

  const openSuggestAll = async () => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body) suggestTriggerRef.current = active
    setShowSuggestAll(true)
    await runSuggestAll(false)
  }

  const closeSuggestAll = () => {
    driversRequest.current += 1
    setDriversLoading(false)
    setShowSuggestAll(false)
    setSuggestData(null)
    setSuggestRowStatus({})
  }

  // Move focus into the suggest-all dialog on open and back to its trigger on close.
  const wasSuggestOpen = useRef(false)
  useEffect(() => {
    if (showSuggestAll && !wasSuggestOpen.current) suggestDialogRef.current?.focus()
    if (!showSuggestAll && wasSuggestOpen.current) {
      const trigger = suggestTriggerRef.current
      if (trigger?.isConnected) trigger.focus()
    }
    wasSuggestOpen.current = showSuggestAll
  }, [showSuggestAll])

  // One suggestion at a time; a row is only ever assigned by its own click. The
  // job is re-read first: if another dispatcher gave it a driver or it is no
  // longer an unassigned accepted job, the plan is stale and nothing is written.
  const handleSuggestAssign = async (jobId: string, driver: AvailableDriver) => {
    setSuggestAssigningJobId(jobId)
    try {
      const fresh = (await agencyJobsApi.list()) as unknown as AgencyPortalJobRow[] | null
      const current = (fresh ?? []).find((r) => r.id === jobId)
      if (!current || current.status !== 'accepted' || current.driver_id) {
        setSuggestRowStatus((prev) => ({ ...prev, [jobId]: 'stale' }))
        return
      }
      // expectUnassigned: the database refuses (job unchanged) if another dispatcher assigned it in the meantime.
      await agencyJobsApi.assignDriver(jobId, driver.id, { expectUnassigned: true })
      await holdTruckAfterAssign(jobId, driver.truck_id)
      setSuggestRowStatus((prev) => ({ ...prev, [jobId]: 'assigned' }))
      fetchAgency()
    } catch (err) {
      if (err instanceof Error && err.message === JOB_ALREADY_ASSIGNED_MESSAGE) {
        setSuggestRowStatus((prev) => ({ ...prev, [jobId]: 'already_assigned' }))
        return
      }
      logger.error('Assign error:', err)
      setSuggestRowStatus((prev) => ({ ...prev, [jobId]: 'failed' }))
    } finally {
      setSuggestAssigningJobId(null)
    }
  }

  const handleAccept = async (job: AgencyJob) => {
    setProcessingJobId(job.id)
    try {
      await agencyJobsApi.updateStatus(job.id, 'accepted')
      setJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: 'accepted' } : j))
      toast.success(job.from_plan ? 'Load ready to dispatch' : 'Job accepted!')
    } catch (e) {
      logger.error('Accept error:', e)
      const limit = subscriptionInfoFromError(e)
      if (limit) setActionLimitInfo(limit)
      else toast.error(toUserFacingErrorMessage(e, 'Failed to accept job'))
    } finally {
      setProcessingJobId(null)
    }
  }

  const handleDecline = async (job: AgencyJob) => {
    setProcessingJobId(job.id)
    try {
      await agencyJobsApi.updateStatus(job.id, 'cancelled')
      setJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: 'cancelled' } : j))
      toast.success(job.from_plan ? 'Load cancelled' : 'Job declined')
    } catch (e) {
      logger.error('Decline error:', e)
      toast.error(toUserFacingErrorMessage(e, 'Failed to decline job'))
    } finally {
      setProcessingJobId(null)
    }
  }

  // OPS-8: cancel an accepted job after the dispatcher confirms; the server withdraws the driver's offer.
  const handleCancelJob = async (job: AgencyJob) => {
    setProcessingJobId(job.id)
    try {
      await agencyJobsApi.updateStatus(job.id, 'cancelled')
      setCancelConfirmJobId(null)
      toast.success('Job cancelled')
      fetchAgency()
    } catch (e) {
      logger.error('Cancel job error:', e)
      toast.error(toUserFacingErrorMessage(e, 'Failed to cancel job'))
    } finally {
      setProcessingJobId(null)
    }
  }

  const confirmDelivery = async (job: AgencyJob) => {
    setProcessingJobId(job.id)
    try {
      await agencyJobsApi.updateStatus(job.id, 'delivered')
      setJobs(prev => prev.map(j => j.id === job.id ? { ...j, status: 'delivered' } : j))
      toast.success('Job marked as delivered')
    } catch (e) {
      logger.error('Delivery error:', e)
      const limit = subscriptionInfoFromError(e)
      if (limit) setActionLimitInfo(limit)
      else toast.error(toUserFacingErrorMessage(e, 'Failed to confirm delivery'))
    } finally {
      setProcessingJobId(null)
    }
  }

  // Track Live functions. OPS-4: the polling effect below makes the first read, so opening the dialog does not
  // fetch a second time; a failed read shows its reason in the dialog instead of an endless wait.
  const openTrackModal = (job: AgencyJob) => {
    setDriverLocation(null)
    setLocationError(null)
    setTrackingJob(job)
    setShowTrackModal(true)
  }

  // Poll the latest tracking ping (agency_trip_live) while the modal is open.
  useEffect(() => {
    if (!showTrackModal || !trackingJob?.id) return

    let isActive = true

    const loadLatestLocation = async () => {
      try {
        const nextLocation = await agencyJobsApi.getDriverLatestLocation(trackingJob.id)

        if (isActive) {
          setDriverLocation(nextLocation as DriverLocation | null)
          setLocationError(null)
        }
      } catch (error) {
        logger.error('[AgencyJobsPage] loadLatestLocation', error)
        if (isActive) setLocationError(toUserFacingErrorMessage(error, 'Failed to load driver location'))
      }
    }

    void loadLatestLocation()
    const intervalId = window.setInterval(() => {
      void loadLatestLocation()
    }, 15000)

    return () => {
      isActive = false
      window.clearInterval(intervalId)
    }
  }, [showTrackModal, trackingJob?.id])

  const filteredJobs = filter === 'all'
    ? jobs
    : jobs.filter(j => j.status === filter)

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
      </div>
    )
  }

  // Build markers and routes for tracking map
  const hasValidDriverCoordinates = Boolean(driverLocation && driverLocation.lat != null && driverLocation.lng != null)

  const trackingMarkers: MapMarker[] = hasValidDriverCoordinates ? [
    {
      id: 'driver',
      position: [driverLocation!.lat as number, driverLocation!.lng as number],
      label: '🚚',
      type: 'truck'
    }
  ] : []

  const trackingRoutes: MapRoute[] = []

  return (
    <div className="p-4 md:p-8 space-y-4 max-w-2xl md:max-w-5xl mx-auto">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Jobs</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400" data-testid="jobs-count">
            {loadError ? 'Jobs could not be loaded' : `${filteredJobs.length} ${filteredJobs.length === 1 ? 'job' : 'jobs'} shown`}
          </p>
        </div>
        {unassignedAcceptedJobs.length > 0 && (
          <button
            type="button"
            onClick={() => openSuggestAll()}
            disabled={!gate.canDispatch}
            title={gate.dispatchTitle}
            className={`flex items-center gap-1.5 min-h-[44px] px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap ${FOCUS_RING}`}
          >
            <Truck size={14} aria-hidden="true" />
            Suggest trucks for all
          </button>
        )}
      </div>

      {/* Filter Tabs */}
      <div role="group" aria-label="Filter jobs by status" className="flex gap-2 overflow-x-auto pb-1">
        {(['all', 'pending', 'accepted', 'in_transit', 'delivered', 'cancelled'] as JobFilter[]).map(f => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            aria-pressed={filter === f}
            className={`flex-shrink-0 min-h-[44px] px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${FOCUS_RING} ${filter === f
              ? 'bg-indigo-600 text-white'
              : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
              }`}
          >
            {f === 'in_transit' ? 'In Transit' : f.charAt(0).toUpperCase() + f.slice(1)}
            {f !== 'all' && !loadError && (
              <span className="ml-1">
                ({jobs.filter(j => j.status === f).length})
              </span>
            )}
          </button>
        ))}
      </div>

      {actionLimitInfo && (
        <SubscriptionLimitPrompt info={actionLimitInfo} onDismiss={() => setActionLimitInfo(null)} />
      )}

      {/* Customer Authorizations — consent-gated job creation (TO-143-D1) */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Authorized Shipments</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          Shipments the customer authorized you to dispatch. Set your fare and create the job.
        </p>
        {createLimitInfo && (
          <div className="mt-3">
            <SubscriptionLimitPrompt info={createLimitInfo} onDismiss={() => setCreateLimitInfo(null)} />
          </div>
        )}
        {authorizationsFailed ? (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400 mt-3">
            Failed to load authorizations. Refresh the page to retry.
          </p>
        ) : authorizations.length === 0 ? (
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-3">
            No customer authorizations yet. They appear here once a customer enters your agency code (shown on your Profile page) on a booking.
          </p>
        ) : (
          <div className="mt-3 space-y-2">
            {authorizations.map(auth => (
              <div key={auth.shipment_id} className="flex flex-col sm:flex-row sm:items-center gap-2 p-2.5 bg-slate-50 dark:bg-slate-700/50 rounded-xl">
                <div className="flex-1 min-w-0" data-testid="authorization-details">
                  <p className="text-xs font-mono font-medium text-slate-700 dark:text-slate-200 truncate" title={auth.shipment_id}>
                    {auth.reference ?? `Shipment ···${auth.shipment_id.slice(-8)}`}
                  </p>
                  {/* BOOK-11: what the agency needs to price the job */}
                  {(auth.origin || auth.destination) && (
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-100">
                      {`${auth.origin ?? '—'} to ${auth.destination ?? '—'}`}
                    </p>
                  )}
                  {(auth.total_weight != null || auth.vehicle_type || auth.pickup_date) && (
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {[
                        auth.total_weight != null ? `${auth.total_weight.toLocaleString('en-IN')} kg` : null,
                        auth.vehicle_type ? vehicleTypeLabel(auth.vehicle_type) : null,
                        auth.pickup_date
                          ? `Pickup ${new Date(`${auth.pickup_date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                          : null,
                      ].filter(Boolean).join(' · ')}
                    </p>
                  )}
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Authorized {new Date(auth.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    inputMode="numeric"
                    aria-label={`Fare for shipment ${auth.shipment_id}`}
                    placeholder="Fare ₹"
                    value={jobFares[auth.shipment_id] ?? ''}
                    onChange={(e) => setJobFares(prev => ({ ...prev, [auth.shipment_id]: e.target.value }))}
                    className={`w-24 px-2.5 py-1.5 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-600 rounded-lg ${FOCUS_RING}`}
                    disabled={creatingJobFor === auth.shipment_id}
                  />
                  <button
                    onClick={() => handleCreateJob(auth)}
                    disabled={creatingJobFor === auth.shipment_id}
                    className={`min-h-[44px] px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-semibold disabled:opacity-50 whitespace-nowrap ${FOCUS_RING}`}
                  >
                    {creatingJobFor === auth.shipment_id ? 'Creating...' : 'Create Job'}
                  </button>
                </div>
                {fareInputError(jobFares[auth.shipment_id] ?? '') && (
                  <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                    {fareInputError(jobFares[auth.shipment_id] ?? '')}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Jobs List */}
      {loadError && (
        <div role="alert" data-testid="jobs-error" className="text-center py-10 bg-white dark:bg-slate-800 rounded-2xl border border-red-200 dark:border-red-800/40">
          <AlertTriangle size={36} className="text-red-400 mx-auto mb-3" aria-hidden="true" />
          <p className="text-sm text-slate-600 dark:text-slate-300 font-medium">We couldn't load your jobs.</p>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">Check your connection and try again.</p>
          <button
            onClick={fetchAgency}
            className={`mt-4 inline-flex items-center gap-2 min-h-[44px] px-4 py-2 bg-indigo-600 text-white rounded-xl text-sm font-semibold ${FOCUS_RING}`}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {filteredJobs.length === 0 && !loadError && (
        <div className="text-center py-16">
          <Briefcase size={48} className="text-slate-300 mx-auto mb-4" aria-hidden="true" />
          <p className="text-slate-500 dark:text-slate-400 text-sm font-medium">No jobs found</p>
          <p className="text-slate-600 dark:text-slate-400 text-xs mt-1">
            Jobs will appear here once you start receiving bookings.
          </p>
        </div>
      )}

      {filteredJobs.map(job => {
        const statusConf = STATUS_CONFIG[job.status] || STATUS_CONFIG.pending

        return (
          <div key={job.id} className="bg-white dark:bg-slate-800 rounded-2xl p-4 shadow-sm">
            <div className="flex items-start justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center">
                  <Truck size={16} className="text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    {job.shipment_ref || 'Shipment'}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {new Date(job.offered_at).toLocaleDateString('en-IN', {
                      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
                    })}
                  </p>
                </div>
              </div>
              <span className={`text-xs px-2.5 py-1 rounded-full font-medium ${statusConf.color}`}>
                {statusConf.label}
              </span>
            </div>

            <div className="space-y-1.5 mb-3">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-green-500 flex-shrink-0" />
                <p className="text-sm text-slate-700 dark:text-slate-300 truncate">{job.origin}</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0" />
                <p className="text-sm text-slate-700 dark:text-slate-300 truncate">{job.destination}</p>
              </div>
            </div>

            <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
              {job.vehicle_type && (
                <>
                  <span className="flex items-center gap-1">
                    <Truck size={10} aria-hidden="true" />
                    {vehicleTypeLabel(job.vehicle_type)}
                  </span>
                  <span>•</span>
                </>
              )}
              <span>{job.weight_kg} kg</span>
              <span>•</span>
              <span className={freightAmount(job.estimated_fare) === null ? 'italic' : 'text-green-600 font-semibold'}>
                {formatFreight(job.estimated_fare)}
              </span>
            </div>

            {/* Pending Actions */}
            {job.status === 'pending' && job.from_plan && (
              <p className="mt-3 text-xs text-slate-600 dark:text-slate-400">Your own load from an approved load plan.</p>
            )}
            {job.status === 'pending' && (
              <div className="flex gap-2 mt-3">
                <button
                  onClick={() => handleAccept(job)}
                  disabled={processingJobId === job.id}
                  className={`flex-1 flex items-center justify-center gap-1.5 min-h-[44px] py-2.5 bg-green-600 text-white rounded-xl text-xs font-semibold disabled:opacity-50 ${FOCUS_RING}`}
                >
                  <CheckCircle2 size={14} aria-hidden="true" />
                  {job.from_plan ? 'Ready to dispatch' : 'Accept'}
                </button>
                <button
                  onClick={() => handleDecline(job)}
                  disabled={processingJobId === job.id}
                  className={`flex-1 flex items-center justify-center gap-1.5 min-h-[44px] py-2.5 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-semibold disabled:opacity-50 ${FOCUS_RING}`}
                >
                  <XCircle size={14} aria-hidden="true" />
                  {job.from_plan ? 'Cancel load' : 'Decline'}
                </button>
              </div>
            )}

            {/* Accepted Actions - Assign Driver */}
            {job.status === 'accepted' && !job.driver_id && offerStates[job.id]?.status === 'declined' && (
              <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">The last driver declined. Assign another driver.</p>
            )}
            {job.status === 'accepted' && !job.driver_id && (
              <button
                onClick={() => openAssignModal(job)}
                disabled={!gate.canDispatch}
                title={gate.dispatchTitle}
                className={`w-full mt-3 flex items-center justify-center gap-1.5 py-2.5 min-h-[44px] bg-indigo-600 text-white rounded-xl text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
              >
                <UserPlus size={14} aria-hidden="true" />
                Assign Driver
              </button>
            )}

            {/* Accepted with driver assigned - show driver name */}
            {job.status === 'accepted' && job.driver_id && (
              <div className="mt-3 p-2 bg-indigo-50 dark:bg-indigo-900/20 rounded-lg text-xs flex items-center gap-2">
                <UserCheck size={14} className="text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
                <span className="text-indigo-600 dark:text-indigo-400">
                  Assigned: {job.driver_name || 'Driver assigned'}
                </span>
              </div>
            )}

            {/* OPS-8: whether the driver accepted, and Change driver / Cancel job */}
            {job.status === 'accepted' && job.driver_id && (() => {
              const offer = offerStates[job.id]
              const own = offer && offer.driverId === job.driver_id ? offer : undefined
              const line = offerStatusLine(own, Date.now())
              const canChange = !own || own.status === 'pending' || own.status === 'expired'
              return (
                <>
                  {line && (
                    <p className={`mt-2 text-xs ${line.tone === 'ok' ? 'text-green-700 dark:text-green-400' : line.tone === 'warn' ? 'text-amber-700 dark:text-amber-400' : 'text-slate-600 dark:text-slate-400'}`}>
                      {line.text}
                    </p>
                  )}
                  {cancelConfirmJobId === job.id ? (
                    <div className="mt-2 p-2 rounded-lg border border-red-200 dark:border-red-800 text-xs">
                      <p className="text-slate-700 dark:text-slate-300">Cancel this job? The driver's trip offer is withdrawn.</p>
                      <div className="flex gap-2 mt-2">
                        <button
                          onClick={() => handleCancelJob(job)}
                          disabled={processingJobId === job.id || !gate.canDispatch}
                          className={`flex-1 min-h-[44px] py-2 bg-red-600 text-white rounded-xl font-semibold disabled:opacity-50 ${FOCUS_RING}`}
                        >
                          Yes, cancel job
                        </button>
                        <button
                          onClick={() => setCancelConfirmJobId(null)}
                          disabled={processingJobId === job.id}
                          className={`flex-1 min-h-[44px] py-2 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl font-semibold disabled:opacity-50 ${FOCUS_RING}`}
                        >
                          Keep job
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex gap-2 mt-2">
                      {canChange && (
                        <button
                          onClick={() => openAssignModal(job)}
                          disabled={!gate.canDispatch}
                          title={gate.dispatchTitle}
                          className={`flex-1 min-h-[44px] py-2 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 rounded-xl text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
                        >
                          Change driver
                        </button>
                      )}
                      <button
                        onClick={() => setCancelConfirmJobId(job.id)}
                        disabled={!gate.canDispatch || processingJobId === job.id}
                        title={gate.dispatchTitle}
                        className={`flex-1 min-h-[44px] py-2 border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
                      >
                        Cancel job
                      </button>
                    </div>
                  )}
                </>
              )
            })()}

            {/* In Transit Actions - Track Live + Confirm Delivery */}
            {job.status === 'in_transit' && (
              <div className="flex gap-2 mt-3">
                <button
                  onClick={() => openTrackModal(job)}
                  className={`flex-1 flex items-center justify-center gap-1.5 min-h-[44px] py-2.5 bg-blue-600 text-white rounded-xl text-xs font-semibold ${FOCUS_RING}`}
                >
                  <MapPin size={14} aria-hidden="true" />
                  Track Live
                </button>
                <button
                  onClick={() => confirmDelivery(job)}
                  disabled={processingJobId === job.id}
                  className={`flex-1 flex items-center justify-center gap-1.5 min-h-[44px] py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-semibold disabled:opacity-50 ${FOCUS_RING}`}
                >
                  <CheckCircle2 size={14} aria-hidden="true" />
                  Confirm Delivery
                </button>
              </div>
            )}

            {/* OPS-2: the driver's pickup / delivery OTPs, for the owner or a dispatcher, once a driver has the job */}
            {canSeeTripCodes && job.driver_id && (job.status === 'accepted' || job.status === 'in_transit') && (
              <TripCodesPanel jobId={job.id} />
            )}
          </div>
        )
      })}

      {/* Assign Driver Modal */}
      {showAssignModal && (
        <div className="fixed inset-0 bg-black/50 flex items-end z-50">
          <div
            ref={assignDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="assign-driver-title"
            onKeyDown={onAssignDialogKeyDown}
            className="bg-white dark:bg-slate-800 rounded-t-3xl w-full max-h-[80vh] overflow-hidden focus:outline-none"
          >
            <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <h2 id="assign-driver-title" className="text-lg font-bold text-slate-800 dark:text-slate-100">Assign Driver</h2>
              <button aria-label="Close assign driver dialog"
                onClick={closeAssignModal}
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl ${FOCUS_RING}`}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto max-h-[60vh]">
              {holdRetry && (
                <div role="alert" className="mb-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 text-sm text-amber-800 dark:text-amber-300 flex items-center justify-between gap-3">
                  <span>{holdRetry.driverName} is assigned, but the truck is not held.</span>
                  <button
                    type="button"
                    onClick={retryHold}
                    disabled={assigning}
                    className="min-h-[44px] px-3 rounded-xl bg-indigo-600 text-white text-sm font-semibold disabled:opacity-50"
                  >
                    Retry hold
                  </button>
                </div>
              )}
              {limitInfo && (
                <div className="mb-3">
                  <SubscriptionLimitPrompt info={limitInfo} onDismiss={() => setLimitInfo(null)} />
                </div>
              )}
              {(availableDrivers.length > 0 || driversLoading || driversError) && (
                <section aria-labelledby="suggested-trucks-title" className="mb-5">
                  <h3 id="suggested-trucks-title" className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">
                    Suggested trucks
                  </h3>
                  <p className="text-xs text-slate-500 mb-2">
                    Not checked here: the truck's live location (distance to pickup is unknown), and jobs assigned directly without a reservation. Confirm these before assigning.
                  </p>
                  {driversLoading ? (
                    <p role="status" className="text-sm text-slate-500">Finding the best trucks...</p>
                  ) : driversError ? (
                    <div role="alert" className="flex items-center justify-between gap-3 text-sm text-red-600 dark:text-red-400">
                      <span>Could not load suggestions.</span>
                      <button
                        type="button"
                        onClick={() => fetchAvailableDrivers()}
                        className={`min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 ${FOCUS_RING}`}
                      >
                        Try again
                      </button>
                    </div>
                  ) : suggestion && suggestion.ranked.length > 0 ? (
                    <ol className="space-y-3">
                      {suggestion.ranked.slice(0, 3).map((s) => {
                        const driver = availableDrivers.find((d) => d.truck_id === s.truckId)
                        return (
                          <li key={s.truckId} className="p-4 rounded-xl bg-indigo-50 dark:bg-indigo-900/20">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="font-semibold text-slate-800 dark:text-slate-100">{driver?.driver_name ?? 'Unknown driver'}</p>
                                <p className="text-xs text-slate-500">{vehicleTypeLabel(driver?.vehicle_type)} • {driver?.rc_number}</p>
                                <ul className="mt-2 list-disc pl-5 text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
                                  {s.reasons.map((reason) => (
                                    <li key={reason}>{reason}</li>
                                  ))}
                                </ul>
                              </div>
                              <div className="flex flex-col items-end gap-1 shrink-0">
                                <span className="text-xs text-slate-500">Score {Math.round(s.score)}/100</span>
                                <button
                                  type="button"
                                  aria-label={`Assign ${driver?.driver_name ?? 'this truck'} to this job`}
                                  onClick={() => { if (driver) handleAssignDriver(driver) }}
                                  disabled={!driver || assigning || holdRetry !== null || !gate.canDispatch}
                                  title={gate.dispatchTitle}
                                  className={`min-h-[44px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
                                >
                                  Assign
                                </button>
                              </div>
                            </div>
                          </li>
                        )
                      })}
                    </ol>
                  ) : (
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                      {suggestion?.explanation ?? 'No truck can be suggested for this job.'}
                    </p>
                  )}
                  {suggestion && suggestion.excluded.length > 0 && !driversLoading && !driversError && (
                    <details className="mt-3 text-xs text-slate-600 dark:text-slate-300">
                      <summary className="cursor-pointer min-h-[44px] flex items-center">
                        {suggestion.excluded.length} not suggested
                      </summary>
                      <ul className="space-y-1 pl-5 list-disc">
                        {suggestion.excluded.map((e) => (
                          <li key={e.truckId}>{e.label}: {e.reasons.join('; ')}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </section>
              )}
              <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-2">All trucks</h3>
              {driversLoading ? null : availableDrivers.length === 0 ? (
                <p className="text-center text-slate-500 py-8">
                  No available drivers. Add drivers to your trucks first.
                </p>
              ) : (
                <div className="space-y-3">
                  {availableDrivers.map(driver => (
                    <button
                      key={driver.id}
                      onClick={() => handleAssignDriver(driver)}
                      disabled={assigning || holdRetry !== null || !gate.canDispatch}
                      title={gate.dispatchTitle}
                      className={`w-full min-h-[44px] p-4 text-left bg-slate-50 dark:bg-slate-700/50 rounded-xl hover:bg-indigo-50 dark:hover:bg-indigo-900/20 transition-colors ${FOCUS_RING}`}
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-semibold text-slate-800 dark:text-slate-100">{driver.driver_name}</p>
                          <p className="text-xs text-slate-500">{vehicleTypeLabel(driver.vehicle_type)} • {driver.rc_number}</p>
                        </div>
                        {driver.rating > 0 && (
                          <span className="text-xs bg-yellow-100 dark:bg-yellow-900/30 text-yellow-700 dark:text-yellow-400 px-2 py-1 rounded-full">
                            ⭐ {driver.rating.toFixed(1)}
                          </span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Suggest trucks for all — one-shot dispatch proposal dialog */}
      {showSuggestAll && (
        <div className="fixed inset-0 bg-black/50 flex items-end z-50">
          <div
            ref={suggestDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="suggest-trucks-title"
            onKeyDown={onSuggestDialogKeyDown}
            className="bg-white dark:bg-slate-800 rounded-t-3xl w-full max-h-[80vh] overflow-hidden focus:outline-none"
          >
            <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <h2 id="suggest-trucks-title" className="text-lg font-bold text-slate-800 dark:text-slate-100">Suggested trucks for all jobs</h2>
              <button aria-label="Close suggested trucks dialog"
                onClick={closeSuggestAll}
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl ${FOCUS_RING}`}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto max-h-[60vh]">
              <p className="text-xs text-slate-500 mb-3">
                Based on type, capacity, documents, reservations and current jobs. Distance is not considered.
              </p>
              {driversLoading ? (
                <p role="status" className="text-sm text-slate-500">Finding the best trucks...</p>
              ) : driversError ? (
                <div role="alert" className="flex items-center justify-between gap-3 text-sm text-red-600 dark:text-red-400">
                  <span>Could not load suggestions.</span>
                  <button
                    type="button"
                    onClick={() => runSuggestAll(false)}
                    className={`min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 ${FOCUS_RING}`}
                  >
                    Try again
                  </button>
                </div>
              ) : suggestData && (
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="text-slate-500 dark:text-slate-400">
                      <th scope="col" className="py-2 pr-3 font-semibold">Job</th>
                      <th scope="col" className="py-2 pr-3 font-semibold">Suggested truck and driver</th>
                      <th scope="col" className="py-2 pr-3 font-semibold">Reasons</th>
                      <th scope="col" className="py-2 font-semibold"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {suggestData.suggestions.map((row) => {
                      const driver = availableDrivers.find((d) => d.truck_id === row.truckId)
                      const status = suggestRowStatus[row.job.id]
                      const jobRef = row.job.shipment_ref || row.job.id
                      return (
                        <tr key={row.job.id} className="border-t border-slate-100 dark:border-slate-700 align-top">
                          <td className="py-3 pr-3">
                            <p className="font-mono font-medium text-slate-700 dark:text-slate-200">{jobRef}</p>
                            <p className="mt-0.5 text-slate-500 dark:text-slate-400">{row.job.origin} → {row.job.destination}</p>
                            <p className="text-slate-600 dark:text-slate-400">{row.job.weight_kg} kg</p>
                          </td>
                          <td className="py-3 pr-3">
                            <p className="font-semibold text-slate-800 dark:text-slate-100">{driver?.driver_name ?? 'Unknown driver'}</p>
                            <p className="mt-0.5 text-slate-500 dark:text-slate-400">{vehicleTypeLabel(driver?.vehicle_type)} • {driver?.rc_number}</p>
                          </td>
                          <td className="py-3 pr-3">
                            <ul className="list-disc pl-4 text-slate-600 dark:text-slate-300 space-y-0.5">
                              {row.reasons.map((reason) => (
                                <li key={reason}>{reason}</li>
                              ))}
                            </ul>
                          </td>
                          <td className="py-3">
                            {status === 'assigned' ? (
                              <span className="inline-flex items-center gap-1 min-h-[44px] text-green-600 dark:text-green-400 font-semibold">
                                <UserCheck size={14} aria-hidden="true" />
                                Assigned
                              </span>
                            ) : (
                              <div className="flex flex-col items-start gap-1">
                                {status === 'failed' && (
                                  <p role="alert" className="text-red-600 dark:text-red-400">Failed to assign driver</p>
                                )}
                                {status === 'already_assigned' && (
                                  <p role="alert" className="text-amber-700 dark:text-amber-400">{JOB_ALREADY_ASSIGNED_MESSAGE}</p>
                                )}
                                {status === 'stale' || status === 'already_assigned' ? (
                                  <>
                                    {status === 'stale' && (
                                      <p role="alert" className="text-amber-700 dark:text-amber-400">Already assigned, plan is out of date</p>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => runSuggestAll(true)}
                                      disabled={driversLoading}
                                      className={`min-h-[44px] px-4 rounded-xl border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 text-sm font-semibold hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 ${FOCUS_RING}`}
                                    >
                                      Refresh plan
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    aria-label={`Assign ${driver?.driver_name ?? 'this truck'} to ${jobRef}`}
                                    onClick={() => { if (driver) handleSuggestAssign(row.job.id, driver) }}
                                    disabled={!driver || suggestAssigningJobId !== null || !gate.canDispatch}
                                    title={gate.dispatchTitle}
                                    className={`min-h-[44px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed ${FOCUS_RING}`}
                                  >
                                    Assign
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                    {suggestData.unassigned.map((row) => (
                      <tr key={row.job.id} className="border-t border-slate-100 dark:border-slate-700 align-top">
                        <td className="py-3 pr-3">
                          <p className="font-mono font-medium text-slate-700 dark:text-slate-200">{row.job.shipment_ref || row.job.id}</p>
                          <p className="mt-0.5 text-slate-500 dark:text-slate-400">{row.job.origin} → {row.job.destination}</p>
                        </td>
                        <td className="py-3 pr-3 text-slate-500 dark:text-slate-400">No truck suggested</td>
                        <td className="py-3 pr-3 text-slate-600 dark:text-slate-300">{row.reason}</td>
                        <td className="py-3" />
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Track Live Modal */}
      {showTrackModal && trackingJob && (
        <div className="fixed inset-0 bg-black/50 flex items-end z-50">
          <div role="dialog" aria-modal="true" aria-labelledby="track-live-title" className="bg-white dark:bg-slate-800 rounded-t-3xl w-full max-h-[85vh] overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <div>
                <h2 id="track-live-title" className="text-lg font-bold text-slate-800 dark:text-slate-100">Live Tracking</h2>
                <p className="text-xs text-slate-500">
                  {trackingJob.origin} → {trackingJob.destination}
                </p>
              </div>
              <button aria-label="Close tracking dialog"
                onClick={() => { setShowTrackModal(false); setTrackingJob(null) }}
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center hover:bg-slate-100 dark:hover:bg-slate-700 rounded-xl ${FOCUS_RING}`}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            {/* Driver Info */}
            <div className="px-4 py-2 bg-slate-50 dark:bg-slate-700/50 border-b border-slate-200 dark:border-slate-700">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {trackingJob.driver_name || 'Driver'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {trackingJob.driver_phone || 'Phone not available'}
                  </p>
                </div>
                {driverLocation && (
                  <div className="text-right">
                    <p className="text-xs text-green-600 font-medium">● Live</p>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      Updated: {new Date(driverLocation.updated_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Map */}
            <div className="h-[50vh] bg-slate-100 dark:bg-slate-900">
              {hasValidDriverCoordinates ? (
                <MapViewWrapper
                  markers={trackingMarkers}
                  routes={trackingRoutes}
                  center={[driverLocation!.lat as number, driverLocation!.lng as number]}
                  zoom={14}
                  height="100%"
                />
              ) : locationError ? (
                <div className="h-full flex items-center justify-center">
                  <div role="alert" className="text-center px-4">
                    <AlertTriangle className="w-8 h-8 text-red-400 mx-auto mb-2" aria-hidden="true" />
                    <p className="text-sm text-slate-600 dark:text-slate-300">{locationError}</p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">We will try again in a few seconds.</p>
                  </div>
                </div>
              ) : (
                <div className="h-full flex items-center justify-center">
                  <div className="text-center">
                    <RefreshCw className="w-8 h-8 text-slate-400 animate-spin mx-auto mb-2" aria-hidden="true" />
                    <p className="text-sm text-slate-500">
                      Waiting for driver location...
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                      Driver hasn't started sharing location yet
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
