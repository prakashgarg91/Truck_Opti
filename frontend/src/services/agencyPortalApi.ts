import { supabase } from '../lib/supabase'
import { UserFacingError, portalDenialFromStatus, portalDenialMessage, reportFunctionFailure, resolveFunctionUserMessage } from '../utils/userFacingError'
import { ProfileAlreadyExistsError, isDuplicateProfileDbError } from '../utils/profileAlreadyExists'
import { throwIfSubscriptionError } from '../lib/subscriptionGuard'
import { JOB_ALREADY_ASSIGNED_MESSAGE } from './agencyJobAssignCopy'
import { agencyTrackingApi } from './agencyTrackingApi'

// ============= TYPES =============
export interface AgencyJob {
    id: string
    shipment_id: string
    status: string
    fare: number
    driver_id?: string
    created_at: string
    updated_at: string
    shipments?: {
        shipment_id: string
        origin: string
        destination: string
        total_weight: number
        estimated_cost: number
    }[]
}

export interface FleetTruck {
    id: string
    vehicle_type: string
    rc_number: string
    insurance_expiry: string | null
    fitness_expiry: string | null
    permit_expiry: string | null
    is_available: boolean
    driver_id: string | null
    agency_id: string
}

export interface BillingSummary {
    thisMonth: number
    pending: number
    /** Delivered fare total (old key, kept for compatibility); same value as deliveredValue. */
    totalPaid: number
    deliveredValue?: number
    /** Cash recorded against freight invoices, in paise. */
    receivedPaise?: number
    gstDue: number
}

export interface DeliveredJob {
    id: string
    fare: number
    origin: string
    destination: string
    updated_at: string
    shipment_id: string
}

export interface RateCard {
    id: string
    agency_id: string
    vehicle_type: string
    origin_city: string
    dest_city: string
    rate_per_km: number | null
    flat_rate: number | null
    min_weight_kg: number | null
    max_weight_kg: number | null
    is_active: boolean
    valid_from: string | null
    valid_until: string | null
    notes: string | null
}

/** One truck in the Assign modal, with the inputs the suggested-trucks scorer needs. */
export interface AgencyDriverAssignmentRow {
    id: string
    vehicle_type: string
    rc_number: string
    driver_id: string | null
    drivers?: {
        id?: string
        full_name?: string
        phone?: string
        rating?: number
    } | null
    /** Rated payload in kg. Null when the truck has no recorded payload. */
    payload_kg?: number | null
    /** False when the truck is switched off (agency_trucks.is_available). */
    is_available?: boolean | null
    /** Effective maintenance block at read time (flag set and not yet until its end). */
    maintenance_blocked?: boolean | null
    maintenance_blocked_until?: string | null
    /** YYYY-MM-DD document expiry dates. Null means not recorded. */
    insurance_expiry?: string | null
    fitness_expiry?: string | null
    permit_expiry?: string | null
    puc_expiry?: string | null
    /** Active fleet reservations that have not ended yet. */
    reserved_windows?: Array<{ start: string; end: string }>
}

/** One row of public.agency_assignable_trucks() (20261130020000). */
export interface AssignableTruckRpcRow {
    truck_id: string
    vehicle_type: string
    rc_number: string
    payload_kg: number | string | null
    is_available: boolean | null
    maintenance_blocked: boolean | null
    maintenance_blocked_until: string | null
    insurance_expiry: string | null
    fitness_expiry: string | null
    permit_expiry: string | null
    puc_expiry: string | null
    driver_id: string | null
    driver_full_name: string | null
    driver_phone: string | null
    driver_rating: number | null
    reserved_windows: unknown
}

function numberOrNull(value: unknown): number | null {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
    return Number.isFinite(n) ? n : null
}

function dateOrNull(value: unknown): string | null {
    return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** Keeps only well-formed reservation windows; anything else is dropped, never guessed. */
function windowsFrom(value: unknown): Array<{ start: string; end: string }> {
    if (!Array.isArray(value)) return []
    return value.flatMap((w) => {
        const start = (w as { start?: unknown })?.start
        const end = (w as { end?: unknown })?.end
        return typeof start === 'string' && typeof end === 'string' ? [{ start, end }] : []
    })
}

/** Maps one agency_assignable_trucks() row to the modal row shape (driver nested as before). */
export function mapAssignableTruckRow(row: AssignableTruckRpcRow): AgencyDriverAssignmentRow {
    return {
        id: row.truck_id,
        vehicle_type: row.vehicle_type,
        rc_number: row.rc_number,
        driver_id: row.driver_id ?? null,
        drivers: {
            id: row.driver_id ?? undefined,
            full_name: row.driver_full_name ?? undefined,
            phone: row.driver_phone ?? undefined,
            rating: numberOrNull(row.driver_rating) ?? undefined,
        },
        payload_kg: numberOrNull(row.payload_kg),
        is_available: row.is_available ?? null,
        maintenance_blocked: row.maintenance_blocked ?? null,
        maintenance_blocked_until: dateOrNull(row.maintenance_blocked_until),
        insurance_expiry: dateOrNull(row.insurance_expiry),
        fitness_expiry: dateOrNull(row.fitness_expiry),
        permit_expiry: dateOrNull(row.permit_expiry),
        puc_expiry: dateOrNull(row.puc_expiry),
        reserved_windows: windowsFrom(row.reserved_windows),
    }
}

export interface AgencyPortalProfile {
    id: string
    company_name: string
    status: 'pending' | 'approved' | 'rejected' | 'suspended'
    rating: number | null
    total_jobs: number | null
    fleet_size: number | null
    city: string | null
    gstin: string | null
}

export interface AgencyPortalSummary {
    active: number
    today: number
    pending: number
    /** OPS-17: null for staff who may not see money figures (only the owner and finance staff see it). */
    thirtyDayRevenue: number | null
    thirtyDayJobs: number
}

export interface AgencyAssignedDriver {
    id: string
    full_name: string
    phone: string
    vehicle_type: string
    home_city: string | null
    rating: number | null
    total_trips: number | null
    status: string
    is_online: boolean
    active_job_id: string | null
    truck_id: string | null
}

/** One active employed driver of the caller's agency (agency_employed_drivers RPC). truck_* is null when the driver has no truck. */
export interface EmployedDriver {
    driver_id: string
    full_name: string
    phone: string
    home_city: string | null
    vehicle_type: string
    rating: number | null
    total_trips: number | null
    truck_id: string | null
    truck_rc_number: string | null
    employed_since: string
}

export interface AgencyFleetTruckSummary {
    id: string
    vehicle_type: string
    rc_number: string
}

// ============= TO-144-D1 FLEET FOUNDATION TYPES =============
/**
 * Owned fleet vehicle as exposed to the agency portal over RLS (migration
 * 20261008000000_agency_fleet_foundation.sql). Extends the legacy FleetTruck
 * shape with payload/body dimensions, PUC, maintenance-block fields and the
 * optimistic-concurrency `version`.
 */
export interface FleetVehicle {
    id: string
    agency_id: string
    vehicle_type: string
    rc_number: string
    insurance_expiry: string | null
    fitness_expiry: string | null
    permit_expiry: string | null
    puc_expiry: string | null
    payload_kg: number | null
    body_length_m: number | null
    body_width_m: number | null
    body_height_m: number | null
    is_available: boolean | null
    maintenance_blocked: boolean
    maintenance_block_reason: string | null
    maintenance_blocked_until: string | null
    driver_id: string | null
    notes: string | null
    version: number
    created_at: string | null
    updated_at: string | null
    /** #137 service schedule (20261212120000); absent on databases without that migration. */
    service_interval_km?: number | null
    service_interval_months?: number | null
    last_service_on?: string | null
    last_service_km?: number | null
}

/**
 * Driver employment record (scoped to the caller's agency). The licence number is never sent to agency
 * staff: licence_masked carries the last 4 characters only. The full value comes from revealEmploymentLicence.
 */
export interface DriverEmployment {
    id: string
    agency_id: string
    driver_id: string
    licence_masked: string | null
    licence_class: string | null
    licence_expiry: string | null
    contact_phone: string | null
    status: 'active' | 'ended'
    version: number
    created_at: string | null
    updated_at: string | null
}

export interface VehicleCreateInput {
    rc_number: string
    vehicle_type: string
    insurance_expiry?: string
    fitness_expiry?: string
    permit_expiry?: string
    puc_expiry?: string
    payload_kg?: number
    notes?: string
}

export interface VehiclePatch {
    is_available?: boolean
    notes?: string | null
    insurance_expiry?: string | null
    fitness_expiry?: string | null
    permit_expiry?: string | null
    puc_expiry?: string | null
    payload_kg?: number | null
    body_length_m?: number | null
    body_width_m?: number | null
    body_height_m?: number | null
    maintenance_blocked?: boolean
    maintenance_block_reason?: string | null
    maintenance_blocked_until?: string | null
}

export type VehicleCommandState = 'created' | 'idempotent_replay' | 'updated'

/**
 * Typed result of the fleet command RPCs (agency_vehicle_create /
 * agency_vehicle_update). A version_conflict is a RESULT, never an
 * exception: the page refetches once and shows a single conflict message.
 */
export type VehicleCommandResult =
    | { ok: true; state: VehicleCommandState; vehicle: FleetVehicle; version: number }
    | { ok: false; error: 'version_conflict'; currentVersion: number }
    | { ok: false; error: 'truck_in_approved_plan'; message: string }

export type EmploymentCommandState = 'created' | 'idempotent_replay' | 'ended' | 'already_ended' | 'updated'

export type EmploymentCommandResult =
    | { ok: true; state: EmploymentCommandState; employment?: DriverEmployment; version: number }
    | { ok: false; error: 'version_conflict'; currentVersion: number }
    | { ok: false; error: 'driver_has_active_assignment' }

/**
 * Bounded mapping from the controlled fleet command exceptions
 * (supabase/migrations/20261008000000) to user-facing messages. Unmapped
 * provider internals never reach the UI — they collapse to the caller's
 * redacted fallback.
 */
const FLEET_COMMAND_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
    'Agency approval is required.': 'Agency approval is required.',
    'Your access scope does not allow this action.': 'Your access scope does not allow this action.',
    'No agency profile found for this account.': 'No agency profile found for this account.',
    'Multiple agency profiles found for this account.': 'Multiple agency profiles found for this account.',
    'Vehicle not found or access denied.': 'Vehicle not found or access denied.',
    'Employment record not found or access denied.': 'Employment record not found or access denied.',
    'Unknown vehicle type.': 'Unknown vehicle type.',
    'Driver is not approved for assignment.': 'Driver is not approved for assignment.',
    'Driver already has an active employment record.': 'Driver already has an active employment record.',
    'RC number is required.': 'RC number is required.',
})

/** The server's payload bound refusal (20261210050000). Kept out of FLEET_COMMAND_ERROR_MESSAGES: it is not a denial. */
const PAYLOAD_RANGE_SERVER_MESSAGE = 'Payload must be more than 0 kg and at most 60000 kg.'
const PAYLOAD_RANGE_USER_MESSAGE = 'Payload must be more than 0 kg and at most 60,000 kg.'

/** #137: the service-schedule RPC's own refusals are already plain words, so they are shown as they are. */
const SERVICE_SCHEDULE_SERVER_MESSAGES = new Set([
    'Service interval must be between 500 and 200000 km.',
    'Service interval must be between 1 and 36 months.',
    'Last service date cannot be in the future.',
    'Last service odometer must be between 0 and 5000000 km.',
    'Enter the odometer at the last service to use a km interval.',
    'Enter the last service date to use a months interval.',
])

function resolveCommandUserMessage(error: unknown, fallback: string): string {
    const message = (error as { message?: unknown } | null)?.message
    if (message === PAYLOAD_RANGE_SERVER_MESSAGE) return PAYLOAD_RANGE_USER_MESSAGE
    if (typeof message === 'string' && Object.prototype.hasOwnProperty.call(FLEET_COMMAND_ERROR_MESSAGES, message)) {
        return FLEET_COMMAND_ERROR_MESSAGES[message]
    }
    return fallback
}

/**
 * True when a thrown UserFacingError is one of the controlled agency
 * denials (approval required / no or multiple agency profiles). Pages use
 * this to render a distinct denied state instead of the generic error state.
 */
export function isAgencyDenial(error: unknown): boolean {
    return (
        error instanceof UserFacingError &&
        Object.prototype.hasOwnProperty.call(FLEET_COMMAND_ERROR_MESSAGES, error.message)
    )
}

// ============= JOB/TRUCK COMMAND RPCS (Edge write actions retired) =============
/**
 * Approved refusal messages for the job/truck command RPCs that replace the
 * retired agency-portal-jobs / agency-portal-drivers Edge write actions. A
 * business refusal ({ok:false,error:'<code>'}) maps to exactly one approved
 * user-facing message — never a provider string.
 */
const JOB_SET_STATUS_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
    invalid_transition: 'This job cannot move to that status from its current one.',
    trip_started: 'The driver has already reached pickup or is on the road, so this job cannot be cancelled here.',
})

const JOB_ASSIGN_DRIVER_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
    job_not_assignable: 'Only pending or accepted jobs can be given a driver.',
    driver_not_approved: 'This driver is not approved yet.',
    driver_not_employed: 'This driver is not employed by your agency. Add the driver in Drivers first.',
    job_has_reservation: 'This job already has a vehicle and driver reserved. Release the reservation first.',
    job_already_assigned: JOB_ALREADY_ASSIGNED_MESSAGE,
    trip_started: 'The current driver has already accepted this trip, so it cannot be given to someone else.',
})

const NO_LIVE_OFFER_MESSAGE = "The driver's trip offer has ended. Assign the driver again to hold the truck."

const JOB_HOLD_TRUCK_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
    no_driver: 'Assign a driver first, then the truck can be held.',
    no_truck: 'This job has no truck to hold.',
    no_live_offer: NO_LIVE_OFFER_MESSAGE,
    offer_not_active: NO_LIVE_OFFER_MESSAGE,
    no_employment: 'This driver is not employed by your agency. Add the driver in Drivers first.',
    agency_job_not_open: 'Only pending or accepted jobs can hold a truck.',
    agency_job_already_assigned: 'This job already holds another truck or driver.',
    vehicle_reserved: 'That truck is already held for another trip in the next 24 hours.',
    driver_reserved: 'This driver is already held for another trip in the next 24 hours.',
    vehicle_not_eligible: 'That truck cannot be held now: it is unavailable, in maintenance, or a document has expired.',
    driver_not_eligible: 'This driver cannot be held now: check their licence and employment.',
    version_conflict: 'This vehicle was updated elsewhere. Reload and try again.',
})

const TRUCK_ASSIGN_DRIVER_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
    version_conflict: 'This vehicle was updated elsewhere. Reload and try again.',
    driver_not_employed: 'This driver is not employed by your agency. Add the driver in Drivers first.',
    driver_already_assigned: 'This driver is already assigned to another truck.',
})

const TRUCK_UNASSIGN_DRIVER_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
    version_conflict: 'This vehicle was updated elsewhere. Reload and try again.',
})

/** Controlled command-RPC exception texts; anything else is redacted. */
const PORTAL_COMMAND_EXCEPTION_MESSAGES: ReadonlySet<string> = new Set([
    'Job not found or access denied.',
    'Unknown job status.',
    'Your access scope does not allow this action.',
    'Agency approval is required.',
    'No agency profile found for this account.',
    'Vehicle not found or access denied.',
    'Agency job not found or access denied.',
])

/**
 * Runs one job/truck command RPC and resolves only on an {ok:true,...}
 * envelope ('updated' | 'unchanged' | 'assigned' | 'unassigned' all settle
 * the same for the pages). The generated rpc() overloads do not know these
 * functions yet, hence the local cast; rpc is called as a client method
 * because the real rpc() relies on `this`.
 */
async function runPortalCommand(
    rpcName: string,
    args: Record<string, unknown>,
    fallback: string,
    refusals: Readonly<Record<string, string>>
): Promise<void> {
    try {
        const client = supabase as unknown as {
            rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: unknown } | null }>
        }
        const { data, error } = await client.rpc(rpcName, args)

        if (error) {
            throwIfSubscriptionError(error)
            const message = error.message
            if (typeof message === 'string' && PORTAL_COMMAND_EXCEPTION_MESSAGES.has(message)) {
                throw new UserFacingError(message)
            }

            reportFunctionFailure(rpcName, error)
            throw new UserFacingError(fallback)
        }

        const envelope = (Array.isArray(data) ? data[0] : data) as
            | { ok?: unknown; state?: unknown; error?: unknown }
            | null
            | undefined

        if (envelope && envelope.ok === true && typeof envelope.state === 'string') {
            return
        }

        if (envelope && envelope.ok === false && typeof envelope.error === 'string') {
            const refusal = refusals[envelope.error]
            if (refusal !== undefined) {
                throw new UserFacingError(refusal)
            }
        }

        reportFunctionFailure(rpcName, new Error('unexpected command envelope'))
        throw new UserFacingError(fallback)
    } catch (e) {
        if (e instanceof UserFacingError) {
            throw e
        }

        reportFunctionFailure(rpcName, e)
        throw new UserFacingError(fallback)
    }
}

/**
 * Reads the truck's current version right before an expected-version truck
 * command (the page methods do not carry one). RLS hides other agencies'
 * trucks, so a missing row is the approved not-found denial; a failed read
 * collapses to the command's own fallback.
 */
async function readTruckVersion(truckId: string, fallback: string): Promise<number> {
    try {
        const { data, error } = await supabase
            .from('agency_trucks')
            .select('version')
            .eq('id', truckId)
            .maybeSingle()

        if (error) {
            reportFunctionFailure('agency_trucks', error)
            throw new UserFacingError(fallback)
        }

        if (!data || typeof data.version !== 'number') {
            throw new UserFacingError('Vehicle not found or access denied.')
        }

        return data.version
    } catch (e) {
        if (e instanceof UserFacingError) {
            throw e
        }

        reportFunctionFailure('agency_trucks', e)
        throw new UserFacingError(fallback)
    }
}

// ============= DASHBOARD API =============
export const agencyDashboardApi = {
    async getSnapshot(): Promise<{ agency: AgencyPortalProfile | null; summary: AgencyPortalSummary }> {
        try {
            const { data, error } = await supabase.functions.invoke<{
                agency: AgencyPortalProfile | null
                summary: AgencyPortalSummary
            }>('agency-portal-dashboard', {
                body: { action: 'snapshot' },
            })

            if (error) {
                reportFunctionFailure('agency-portal-dashboard', error)
                throw new UserFacingError(resolveFunctionUserMessage(error, 'Failed to load dashboard summary'))
            }

            return {
                agency: data?.agency ?? null,
                summary: data?.summary ?? {
                    active: 0,
                    today: 0,
                    pending: 0,
                    thirtyDayRevenue: 0,
                    thirtyDayJobs: 0,
                },
            }
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency-portal-dashboard', e)
            throw new UserFacingError('Failed to load dashboard summary')
        }
    },
}

/** OPS-8: the latest driver offer of one agency job. */
export interface JobOfferState {
    driverId: string | null
    /** pending, accepted, declined, expired, cancelled, pickup_arrived, in_transit, delivery_arrived, delivered */
    status: string
    expiresAt: string | null
}

// ============= JOBS API =============
export const agencyJobsApi = {
    async list(): Promise<AgencyJob[]> {
        try {
            const { data, error } = await supabase.functions.invoke('agency-portal-jobs', {
                method: 'GET',
            })

            if (error) {
                reportFunctionFailure('agency-portal-jobs', error)
                throw new UserFacingError(portalDenialFromStatus(error) ?? 'Failed to load jobs')
            }

            return data?.jobs || []
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency-portal-jobs', e)
            throw new UserFacingError('Failed to load jobs')
        }
    },

    async updateStatus(jobId: string, status: string): Promise<void> {
        await runPortalCommand(
            'agency_job_set_status',
            { p_job_id: jobId, p_status: status },
            'Failed to update job status',
            JOB_SET_STATUS_REFUSALS
        )
    },

    /**
     * `expectUnassigned: true` asks the database to refuse (job_already_assigned, job unchanged) when the
     * job already has a driver. The flag is only sent when true, so the normal Assign modal's RPC call
     * stays byte-identical and keeps re-assigning.
     */
    async assignDriver(jobId: string, driverId: string, options: { expectUnassigned?: boolean } = {}): Promise<void> {
        const args: Record<string, unknown> = { p_job_id: jobId, p_driver_id: driverId }
        if (options.expectUnassigned === true) args.p_expect_unassigned = true
        await runPortalCommand(
            'agency_job_assign_driver',
            args,
            'Failed to assign driver',
            JOB_ASSIGN_DRIVER_REFUSALS
        )
    },

    /**
     * Holds the job's truck for its assigned driver for the next 24 hours (#66), so no other trip
     * takes it. A job made from a load plan holds its planned truck; otherwise vehicleId is used.
     * Resolves on 'created' or 'unchanged'; a refusal throws its plain message.
     */
    async holdTruck(jobId: string, vehicleId: string | null): Promise<void> {
        await runPortalCommand(
            'agency_job_hold_truck',
            { p_job_id: jobId, p_vehicle_id: vehicleId },
            'The truck could not be held',
            JOB_HOLD_TRUCK_REFUSALS
        )
    },

    /**
     * OPS-8: the latest driver offer of each job (waiting, accepted, declined, expired, cancelled, on the road),
     * read through agency_job_offer_states. Keyed by job id. No trip code is returned. A refusal keeps its
     * controlled text; anything else reads 'Failed to load driver offers'.
     */
    async getOfferStates(): Promise<Record<string, JobOfferState>> {
        try {
            const client = supabase as unknown as {
                rpc: (name: string) => Promise<{ data: unknown; error: { message?: unknown } | null }>
            }
            const { data, error } = await client.rpc('agency_job_offer_states')
            if (error) {
                const message = error.message
                if (typeof message === 'string' && PORTAL_COMMAND_EXCEPTION_MESSAGES.has(message)) {
                    throw new UserFacingError(message)
                }
                reportFunctionFailure('agency_job_offer_states', error)
                throw new UserFacingError('Failed to load driver offers')
            }
            const envelope = (Array.isArray(data) ? data[0] : data) as { ok?: unknown; offers?: unknown } | null
            if (!envelope || envelope.ok !== true || !Array.isArray(envelope.offers)) {
                reportFunctionFailure('agency_job_offer_states', new Error('unexpected offer states envelope'))
                throw new UserFacingError('Failed to load driver offers')
            }
            const states: Record<string, JobOfferState> = {}
            for (const raw of envelope.offers as Array<Record<string, unknown>>) {
                if (!raw || typeof raw.job_id !== 'string' || typeof raw.status !== 'string') continue
                states[raw.job_id] = {
                    driverId: typeof raw.driver_id === 'string' ? raw.driver_id : null,
                    status: raw.status,
                    expiresAt: typeof raw.expires_at === 'string' ? raw.expires_at : null,
                }
            }
            return states
        } catch (e) {
            if (e instanceof UserFacingError) throw e
            reportFunctionFailure('agency_job_offer_states', e)
            throw new UserFacingError('Failed to load driver offers')
        }
    },

    async getAssignableDrivers(): Promise<AgencyDriverAssignmentRow[]> {
        try {
            // Read through the database (agency scoped, SECURITY DEFINER). The former
            // agency-portal-jobs 'assignable-drivers' action no longer exists (410).
            const { data, error } = await supabase.rpc('agency_assignable_trucks')

            if (error) {
                // A refusal (no agency approval, no scope, signed out) keeps its text so the page
                // shows the denied panel; anything else is a real failure and stays redacted.
                const denial = portalDenialMessage(error)
                if (denial !== null) throw new UserFacingError(denial)
                reportFunctionFailure('agency_assignable_trucks', error)
                throw new UserFacingError('Failed to load drivers')
            }

            const rows = Array.isArray(data) ? (data as AssignableTruckRpcRow[]) : []
            return rows.map(mapAssignableTruckRow)
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency_assignable_trucks', e)
            throw new UserFacingError('Failed to load drivers')
        }
    },

    /**
     * OPS-4: the latest position the driver shared for this job, read from the tracking pings through
     * agency_trip_live (the edge function's old 'latest-driver-location' action answers 410). Null while
     * the driver has not shared a location yet; a refusal or failure throws a plain message.
     */
    async getDriverLatestLocation(jobId: string): Promise<{ lat: number | null; lng: number | null; updated_at: string; speed_kmh: number | null } | null> {
        let live: Awaited<ReturnType<typeof agencyTrackingApi.getTripLive>>
        try {
            live = await agencyTrackingApi.getTripLive(jobId)
        } catch (e) {
            reportFunctionFailure('agency_trip_live', e)
            throw new UserFacingError('Failed to load driver location')
        }
        if (!live.ok) throw new UserFacingError(live.message)
        if (!live.lastPing) return null
        return {
            lat: live.lastPing.lat,
            lng: live.lastPing.lng,
            updated_at: live.lastPing.recordedAt,
            speed_kmh: live.lastPing.speedKmph,
        }
    },
}

// ============= FLEET API =============
export const agencyFleetApi = {
    async list(): Promise<FleetTruck[]> {
        try {
            const { data, error } = await supabase.functions.invoke('agency-portal-fleet', {
                method: 'GET',
            })

            if (error) {
                reportFunctionFailure('agency-portal-fleet', error)
                throw new UserFacingError('Failed to load trucks')
            }

            return data?.trucks || []
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency-portal-fleet', e)
            throw new UserFacingError('Failed to load trucks')
        }
    },

    // ===== TO-144-D1 fleet foundation: RLS reads + typed command RPCs =====

    /**
     * RLS-scoped list of the caller agency's owned vehicles (the suspended
     * portal keeps rendering — reads are ownership-only, never gated on
     * operational status).
     */
    async listVehicles(): Promise<FleetVehicle[]> {
        const { data, error } = await supabase
            .from('agency_trucks')
            .select('*')

        if (error) {
            throw new UserFacingError('Failed to load fleet')
        }

        return (data ?? []) as FleetVehicle[]
    },

    /**
     * Typed idempotent create through the SECURITY DEFINER command RPC. The
     * agency is resolved from auth.uid() server-side — no browser-supplied
     * org id is ever sent. A replayed (agency, rc_number) returns the
     * existing row as 'idempotent_replay'.
     */
    async createVehicle(input: VehicleCreateInput): Promise<VehicleCommandResult> {
        const { data, error } = await supabase.rpc('agency_vehicle_create', {
            p_rc_number: input.rc_number,
            p_vehicle_type: input.vehicle_type,
            p_insurance_expiry: input.insurance_expiry,
            p_fitness_expiry: input.fitness_expiry,
            p_permit_expiry: input.permit_expiry,
            p_puc_expiry: input.puc_expiry,
            p_payload_kg: input.payload_kg,
            p_notes: input.notes,
        })

        if (error) {
            throwIfSubscriptionError(error)
            throw new UserFacingError(resolveCommandUserMessage(error, 'Failed to add vehicle to fleet'))
        }

        return mapVehicleCommandEnvelope(data)
    },

    /**
     * Expected-version update. The {ok:false,error:'version_conflict'}
     * envelope maps to the typed conflict branch (never an exception, never
     * an auto-retry): callers refetch once and show one conflict message.
     */
    async updateVehicle(vehicleId: string, expectedVersion: number, patch: VehiclePatch): Promise<VehicleCommandResult> {
        const { data, error } = await supabase.rpc('agency_vehicle_update', {
            p_vehicle_id: vehicleId,
            p_expected_version: expectedVersion,
            p_patch: patch,
        })

        if (error) {
            throw new UserFacingError(resolveCommandUserMessage(error, 'Failed to update vehicle'))
        }

        return mapVehicleCommandEnvelope(data)
    },

    /**
     * OPS-1: correct one truck's payload (kg) with an expected version (20261210050000). The server allows
     * the owner, a dispatcher or a fleet manager of the truck's own agency, and only 0 < payload <= 60,000 kg.
     * A version_conflict is a typed result, never an exception.
     */
    async setPayload(vehicleId: string, expectedVersion: number, payloadKg: number): Promise<VehicleCommandResult> {
        const { data, error } = await supabase.rpc('agency_vehicle_set_payload', {
            p_vehicle_id: vehicleId,
            p_expected_version: expectedVersion,
            p_payload_kg: payloadKg,
        })

        if (error) {
            throw new UserFacingError(resolveCommandUserMessage(error, 'Failed to update payload'))
        }

        return mapVehicleCommandEnvelope(data)
    },

    /**
     * #137: set one truck's service schedule with an expected version (20261212120000). Same roles as
     * setPayload. All four values null clears the schedule. A version_conflict is a typed result.
     */
    async setService(
        vehicleId: string,
        expectedVersion: number,
        values: { intervalKm: number | null; intervalMonths: number | null; lastServiceOn: string | null; lastServiceKm: number | null }
    ): Promise<VehicleCommandResult> {
        const { data, error } = await supabase.rpc('agency_vehicle_set_service', {
            p_vehicle_id: vehicleId,
            p_expected_version: expectedVersion,
            p_interval_km: values.intervalKm,
            p_interval_months: values.intervalMonths,
            p_last_service_on: values.lastServiceOn,
            p_last_service_km: values.lastServiceKm,
        })

        if (error) {
            const message = (error as { message?: unknown }).message
            if (typeof message === 'string' && SERVICE_SCHEDULE_SERVER_MESSAGES.has(message)) throw new UserFacingError(message)
            throw new UserFacingError(resolveCommandUserMessage(error, 'Failed to save the service schedule'))
        }

        return mapVehicleCommandEnvelope(data)
    },
}

/** Bounded envelope -> VehicleCommandResult mapping (never throws on shape). */
function mapVehicleCommandEnvelope(data: unknown): VehicleCommandResult {
    const envelope = (Array.isArray(data) ? data[0] : data) as
        | { ok?: unknown; state?: unknown; vehicle?: unknown; version?: unknown; error?: unknown; current_version?: unknown }
        | undefined

    if (envelope && envelope.ok === false && envelope.error === 'version_conflict') {
        return {
            ok: false,
            error: 'version_conflict',
            currentVersion: typeof envelope.current_version === 'number' ? envelope.current_version : 0,
        }
    }

    if (envelope && envelope.ok === false && envelope.error === 'truck_in_approved_plan') {
        return {
            ok: false,
            error: 'truck_in_approved_plan',
            message: 'This truck is in an approved load plan. Cancel the plan first.',
        }
    }

    if (
        envelope &&
        envelope.ok === true &&
        typeof envelope.state === 'string' &&
        envelope.vehicle &&
        typeof envelope.vehicle === 'object' &&
        typeof envelope.version === 'number'
    ) {
        return {
            ok: true,
            state: envelope.state as VehicleCommandState,
            vehicle: envelope.vehicle as FleetVehicle,
            version: envelope.version,
        }
    }

    // A zero-row or malformed response is a failed command, not a success.
    throw new UserFacingError('Fleet command failed')
}

// ============= BILLING API =============
export const agencyBillingApi = {
    async list(): Promise<{ summary: BillingSummary; jobs: DeliveredJob[] }> {
        try {
            const { data, error } = await supabase.functions.invoke('agency-portal-billing', {
                method: 'GET',
            })

            if (error) {
                reportFunctionFailure('agency-portal-billing', error)
                throw new UserFacingError('Failed to load billing data')
            }

            return {
                summary: data?.summary || { thisMonth: 0, pending: 0, totalPaid: 0, gstDue: 0 },
                jobs: data?.jobs || [],
            }
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency-portal-billing', e)
            throw new UserFacingError('Failed to load billing data')
        }
    },
}

// ============= RATES API =============
export const agencyRatesApi = {
    async list(): Promise<RateCard[]> {
        try {
            const { data, error } = await supabase.functions.invoke('agency-portal-rates', {
                method: 'GET',
            })

            if (error) {
                reportFunctionFailure('agency-portal-rates', error)
                throw new UserFacingError('Failed to load rate cards')
            }

            return data?.rates || []
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency-portal-rates', e)
            throw new UserFacingError('Failed to load rate cards')
        }
    },

    async addRate(rateData: {
        vehicle_type: string
        origin_city: string
        dest_city: string
        rate_per_km?: number
        flat_rate?: number
        min_weight_kg?: number
        max_weight_kg?: number
        valid_until?: string
        notes?: string
    }): Promise<RateCard> {
        try {
            const { data, error } = await supabase.functions.invoke('agency-portal-rates', {
                method: 'POST',
                body: { action: 'add-rate', ...rateData },
            })

            if (error) {
                reportFunctionFailure('agency-portal-rates', error)
                throw new UserFacingError('Failed to add rate card')
            }

            return data?.rate
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency-portal-rates', e)
            throw new UserFacingError('Failed to add rate card')
        }
    },

    async updateRate(rateId: string, updateData: Record<string, unknown>): Promise<void> {
        try {
            const { error } = await supabase.functions.invoke('agency-portal-rates', {
                method: 'POST',
                body: { action: 'update-rate', rateId, data: updateData },
            })

            if (error) {
                reportFunctionFailure('agency-portal-rates', error)
                throw new UserFacingError('Failed to update rate card')
            }
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency-portal-rates', e)
            throw new UserFacingError('Failed to update rate card')
        }
    },

    async deleteRate(rateId: string): Promise<void> {
        try {
            const { error } = await supabase.functions.invoke('agency-portal-rates', {
                method: 'POST',
                body: { action: 'delete-rate', rateId },
            })

            if (error) {
                reportFunctionFailure('agency-portal-rates', error)
                throw new UserFacingError('Failed to delete rate card')
            }
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency-portal-rates', e)
            throw new UserFacingError('Failed to delete rate card')
        }
    },
}

/**
 * Approved refusal messages for the payout command RPC
 * (agency_driver_payout_request). A business refusal maps to exactly one
 * approved user-facing message — never a provider string.
 */
const PAYOUT_REQUEST_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
    driver_not_approved: 'This driver is not approved yet.',
    driver_not_employed: 'This driver is not employed by your agency. Add the driver in Drivers first.',
    idempotency_key_reused: 'This payment request was already used for different details. Start again.',
})

/** Controlled payout command exception texts; anything else is redacted. */
const PAYOUT_COMMAND_EXCEPTION_MESSAGES: ReadonlySet<string> = new Set([
    'Idempotency key is required.',
    'Payout amount must be greater than zero.',
    'Payout amount must have at most two decimal places.',
    'Payout amount exceeds the per-request limit.',
    'Payout note is too long.',
    'Daily payout limit for this agency reached.',
    'Idempotency key is too long.',
    'Your access scope does not allow this action.',
    'Agency approval is required.',
    'No agency profile found for this account.',
])

export const agencyDriversApi = {
    async getSnapshot(): Promise<{ trucks: AgencyFleetTruckSummary[]; drivers: AgencyAssignedDriver[] }> {
        try {
            const { data, error } = await supabase.functions.invoke<{
                trucks: AgencyFleetTruckSummary[]
                drivers: AgencyAssignedDriver[]
            }>('agency-portal-drivers', {
                body: { action: 'snapshot' },
            })

            if (error) {
                reportFunctionFailure('agency-portal-drivers', error)
                throw new UserFacingError(resolveFunctionUserMessage(error, 'Failed to load drivers'))
            }

            return {
                trucks: data?.trucks ?? [],
                drivers: data?.drivers ?? [],
            }
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency-portal-drivers', e)
            throw new UserFacingError('Failed to load drivers')
        }
    },

    /**
     * Every ACTIVE employed driver of the caller's agency, with or without a truck
     * (agency_employed_drivers RPC). Scope and agency are resolved server-side; a
     * refusal (viewer, suspended agency, no agency) arrives as a typed denial message.
     */
    async listEmployedDrivers(): Promise<EmployedDriver[]> {
        const { data, error } = await supabase.rpc('agency_employed_drivers')

        if (error) {
            reportFunctionFailure('agency_employed_drivers', error)
            throw new UserFacingError(resolveCommandUserMessage(error, 'Failed to load drivers'))
        }

        return (data ?? []) as EmployedDriver[]
    },

    async assignTruckToDriver(truckId: string, driverId: string): Promise<void> {
        const expectedVersion = await readTruckVersion(truckId, 'Failed to assign truck')

        await runPortalCommand(
            'agency_truck_assign_driver',
            { p_truck_id: truckId, p_driver_id: driverId, p_expected_version: expectedVersion },
            'Failed to assign truck',
            TRUCK_ASSIGN_DRIVER_REFUSALS
        )
    },

    async unassignTruck(truckId: string): Promise<void> {
        const expectedVersion = await readTruckVersion(truckId, 'Failed to unassign truck')

        await runPortalCommand(
            'agency_truck_unassign_driver',
            { p_truck_id: truckId, p_expected_version: expectedVersion },
            'Failed to unassign truck',
            TRUCK_UNASSIGN_DRIVER_REFUSALS
        )
    },

    /**
     * Idempotent payout request through the agency_driver_payout_request
     * command RPC (the create-payout Edge action is retired). 'created' and
     * 'idempotent_replay' both settle as success; the idempotency key belongs
     * to the page's pay dialog (one key per open dialog, reused on retry).
     */
    async createPayout(driverId: string, amount: number, note: string | undefined, idempotencyKey: string): Promise<void> {
        try {
            const client = supabase as unknown as {
                rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: unknown } | null }>
            }
            const { data, error } = await client.rpc('agency_driver_payout_request', {
                p_driver_id: driverId,
                p_amount: amount,
                p_note: note ?? null,
                p_idempotency_key: idempotencyKey,
            })

            if (error) {
                const message = error.message
                if (typeof message === 'string' && PAYOUT_COMMAND_EXCEPTION_MESSAGES.has(message)) {
                    throw new UserFacingError(message)
                }

                reportFunctionFailure('agency_driver_payout_request', error)
                throw new UserFacingError('Failed to submit payment request')
            }

            const envelope = (Array.isArray(data) ? data[0] : data) as
                | { ok?: unknown; state?: unknown; error?: unknown }
                | null
                | undefined

            if (envelope && envelope.ok === true && typeof envelope.state === 'string') {
                return
            }

            if (envelope && envelope.ok === false && typeof envelope.error === 'string') {
                const refusal = PAYOUT_REQUEST_REFUSALS[envelope.error]
                if (refusal !== undefined) {
                    throw new UserFacingError(refusal)
                }
            }

            reportFunctionFailure('agency_driver_payout_request', new Error('unexpected command envelope'))
            throw new UserFacingError('Failed to submit payment request')
        } catch (e) {
            if (e instanceof UserFacingError) {
                throw e
            }

            reportFunctionFailure('agency_driver_payout_request', e)
            throw new UserFacingError('Failed to submit payment request')
        }
    },

    // ===== TO-144-D1 driver employment records (scoped masked read + command RPC) =====

    /**
     * Scope-aware list of the caller agency's driver employment records. The licence number is
     * masked by the database (licence_masked, last 4 characters); the column itself is not readable.
     */
    async listEmployments(): Promise<DriverEmployment[]> {
        const { data, error } = await supabase.rpc('agency_driver_employment_list')

        if (error) {
            throw new UserFacingError('Failed to load driver employments')
        }

        return (data ?? []) as DriverEmployment[]
    },

    /**
     * Full licence number of one employment. Owner and finance scope only; the server writes an audit row
     * before it returns the value. The caller must show it only for REVEAL_VISIBLE_SECONDS and never log it.
     */
    async revealEmploymentLicence(employmentId: string, reason: string): Promise<string> {
        const { data, error } = await supabase.rpc('agency_employment_licence_reveal', {
            p_employment_id: employmentId,
            p_reason: reason,
        })

        if (error || typeof data !== 'string') {
            throw new UserFacingError(
                error ? resolveCommandUserMessage(error, 'The licence number could not be revealed. Please try again.')
                    : 'The licence number could not be revealed. Please try again.',
            )
        }

        return data
    },

    /**
     * Expected-version end. {ok:false,error:'version_conflict'} maps to the
     * typed conflict branch (refetch once, one message, never an auto-retry);
     * a replayed end on the matching version returns 'already_ended'.
     */
    async endEmployment(employmentId: string, expectedVersion: number): Promise<EmploymentCommandResult> {
        const { data, error } = await supabase.rpc('agency_driver_employment_end', {
            p_employment_id: employmentId,
            p_expected_version: expectedVersion,
        })

        if (error) {
            throw new UserFacingError(resolveCommandUserMessage(error, 'Failed to end employment'))
        }

        const envelope = (Array.isArray(data) ? data[0] : data) as
            | { ok?: unknown; state?: unknown; employment?: unknown; version?: unknown; error?: unknown; current_version?: unknown }
            | undefined

        if (envelope && envelope.ok === false && envelope.error === 'driver_has_active_assignment') {
            return { ok: false, error: 'driver_has_active_assignment' }
        }

        if (envelope && envelope.ok === false && envelope.error === 'version_conflict') {
            return {
                ok: false,
                error: 'version_conflict',
                currentVersion: typeof envelope.current_version === 'number' ? envelope.current_version : 0,
            }
        }

        if (
            envelope &&
            envelope.ok === true &&
            typeof envelope.state === 'string' &&
            typeof envelope.version === 'number'
        ) {
            return {
                ok: true,
                state: envelope.state as EmploymentCommandState,
                employment: (envelope.employment && typeof envelope.employment === 'object'
                    ? envelope.employment
                    : undefined) as DriverEmployment | undefined,
                version: envelope.version,
            }
        }

        throw new UserFacingError('Failed to end employment')
    },
}

export const agencyRegistrationApi = {
    async register(payload: Record<string, unknown>): Promise<void> {
        const { error } = await supabase
            .from('transport_agencies')
            .insert(payload)

        if (error) {
            if (isDuplicateProfileDbError(error)) {
                throw new ProfileAlreadyExistsError('Your agency is already registered.')
            }
            throw new UserFacingError('Unable to submit agency registration right now. Please try again.')
        }
    },
}
