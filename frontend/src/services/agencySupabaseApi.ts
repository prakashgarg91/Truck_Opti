import { supabase } from '../lib/supabase'
import { UserFacingError } from '../utils/userFacingError'
import { logger } from '../utils/logger'

// ============= TYPES =============
export interface AgencyRecord {
    id: string
    company_name: string
    status: 'pending' | 'approved' | 'rejected' | 'suspended'
    rating: number
    total_jobs: number
    fleet_size: number | null
    city: string | null
    gstin: string | null
    user_id: string | null
}

export interface JobSummary {
    active: number
    today: number
    pending: number
    thirtyDayRevenue: number
    thirtyDayJobs: number
}

export interface AgencyJob {
    id: string
    agency_id: string | null
    shipment_id: string | null
    fare: number | null
    status: string
    created_at: string
    updated_at: string | null
    shipments?: {
        origin?: string
        destination?: string
        shipment_id?: string
    }
}

export interface AgencyFleet {
    id: string
    agency_id: string
    truck_id: string | null
    truck_type: string
    status: string
    current_assignment?: string
    rating: number | null
    created_at: string
}

export interface AgencyRate {
    id: string
    agency_id: string
    route_name: string
    per_km_rate: number
    base_rate: number
    vehicle_type: string
    status: 'active' | 'inactive'
    created_at: string
    updated_at: string
}

export interface AgencyBillingData {
    pendingAmount: number
    paidAmount: number
    totalEarnings: number
    thirtyDayEarnings: number
    invoiceCount: number
}

export interface AgencyDriver {
    id: string
    full_name: string
    phone: string
    status: string
    total_trips: number
    rating: number | null
    vehicle_type: string
}

// ============= AGENCY DASHBOARD API =============
export const agencyDashboardApi = {
    async getAgencyProfile(userId: string): Promise<AgencyRecord | null> {
        const { data, error } = await supabase
            .from('transport_agencies')
            .select('id, company_name, status, rating, total_jobs, fleet_size, city, gstin, user_id')
            .eq('user_id', userId)
            .maybeSingle()

        if (error) {
            throw new UserFacingError('Failed to load agency profile')
        }

        return data as AgencyRecord | null
    },

    async getJobSummary(agencyId: string): Promise<JobSummary> {
        try {
            const today = new Date().toISOString().split('T')[0]
            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

            const [activeRes, todayRes, pendingRes, revenueRes] = await Promise.all([
                supabase.from('agency_jobs').select('id', { count: 'exact', head: true })
                    .eq('agency_id', agencyId).in('status', ['accepted', 'in_transit']),
                supabase.from('agency_jobs').select('id', { count: 'exact', head: true })
                    .eq('agency_id', agencyId).gte('created_at', today),
                supabase.from('agency_jobs').select('id', { count: 'exact', head: true })
                    .eq('agency_id', agencyId).eq('status', 'pending'),
                supabase.from('agency_jobs').select('fare')
                    .eq('agency_id', agencyId).eq('status', 'delivered').gte('updated_at', thirtyDaysAgo),
            ])

            const queryError = activeRes.error || todayRes.error || pendingRes.error || revenueRes.error
            if (queryError) {
                throw queryError
            }

            const thirtyDayJobs = revenueRes.data?.length ?? 0
            const thirtyDayRevenue = (revenueRes.data ?? []).reduce(
                (acc: number, j: { fare: number | null }) => acc + (j.fare ?? 0), 0
            )

            return {
                active: activeRes.count ?? 0,
                today: todayRes.count ?? 0,
                pending: pendingRes.count ?? 0,
                thirtyDayRevenue,
                thirtyDayJobs,
            }
        } catch (error) {
            logger.error('[agencyDashboardApi.getJobSummary]', error)
            throw new UserFacingError('Failed to load job summary')
        }
    }
}

// ============= AGENCY SHARE CODE (BOOK-11) =============

/** The short code an agency gives customers so they can authorize it for a booking. */
export const agencyShareCodeApi = {
    async get(): Promise<string> {
        const { data, error } = await supabase.rpc('agency_share_code')
        const row = (Array.isArray(data) ? data[0] : data) as { ok?: unknown; code?: unknown } | null | undefined
        if (error || !row || row.ok !== true || typeof row.code !== 'string') {
            throw new UserFacingError('Could not load your agency code')
        }
        return row.code
    },
}

// ============= AGENCY JOBS API =============

/** One customer authorization visible to the agency party (TO-143-D1).
 * Shipments RLS stays owner-only; BOOK-11: agency_consented_shipments gives the
 * consented agency what it needs to price the job (route, weight, date, truck type)
 * and nothing else. */
export interface AgencyShipmentAuthorization {
    shipment_id: string
    /** When the customer authorized the agency. */
    created_at: string
    reference: string | null
    origin: string | null
    destination: string | null
    total_weight: number | null
    vehicle_type: string | null
    pickup_date: string | null
    status: string | null
}

/** Result of the consent-gated agency_jobs creation command (TO-143-D1).
 * Duplicate submissions are idempotent: the (agency_id, shipment_id)
 * settlement key maps SQLSTATE 23505 to the typed already-exists result. */
export interface AgencyJobCreateResult {
    job: AgencyJob | null
    alreadyExists: boolean
}

function isUniqueViolationError(error: unknown): boolean {
    const code = (error as { code?: unknown } | null)?.code
    if (code === '23505') return true
    const message = (error as { message?: unknown } | null)?.message
    return typeof message === 'string' && message.includes('duplicate key value violates unique constraint')
}

export const agencyJobsApi = {
    /**
     * Lists the active customer authorizations for the caller's agency with the
     * shipment's route, weight, pickup date and truck type (BOOK-11,
     * agency_consented_shipments). Revoked consents are never listed.
     */
    async listAuthorizations(): Promise<AgencyShipmentAuthorization[]> {
        const { data, error } = await supabase.rpc('agency_consented_shipments')

        if (error) {
            throw new UserFacingError('Failed to load authorizations')
        }

        const text = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null)
        const rows = (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>
        return rows
            .filter((r) => typeof r.shipment_id === 'string')
            .map((r) => ({
                shipment_id: r.shipment_id as string,
                created_at: typeof r.granted_at === 'string' ? r.granted_at : '',
                reference: text(r.reference),
                origin: text(r.origin),
                destination: text(r.destination),
                total_weight: r.total_weight === null || r.total_weight === undefined || Number.isNaN(Number(r.total_weight)) ? null : Number(r.total_weight),
                vehicle_type: text(r.vehicle_type),
                pickup_date: text(r.pickup_date),
                status: text(r.status),
            }))
    },

    /**
     * Catalog vehicle code (agency_trucks.vehicle_type) for every job that already
     * has a truck, keyed by agency_jobs.id. Direct RLS read; the agency-portal-jobs
     * list payload does not carry the truck, so the Jobs page joins it here.
     */
    async listJobTruckTypes(): Promise<Record<string, string>> {
        const { data, error } = await supabase
            .from('agency_jobs')
            .select('id, agency_trucks(vehicle_type)')
            .not('truck_id', 'is', null)

        if (error) {
            throw new UserFacingError('Failed to load truck types')
        }

        type Row = { id: string; agency_trucks: { vehicle_type?: string | null } | Array<{ vehicle_type?: string | null }> | null }
        const types: Record<string, string> = {}
        for (const row of (data ?? []) as unknown as Row[]) {
            const truck = Array.isArray(row.agency_trucks) ? row.agency_trucks[0] : row.agency_trucks
            if (truck?.vehicle_type) types[row.id] = truck.vehicle_type
        }
        return types
    },

    /**
     * Creates the agency's dispatch job for ONE authorized shipment through
     * the direct RLS INSERT (TO-143-D1) — NOT the agency-portal-jobs Edge
     * function. The caller's own agency id is resolved here (permitted by
     * the 'Agencies: own record' policy); the agency_jobs INSERT policy
     * independently re-validates ownership + active consent + operational
     * status on the write. Re-submission is idempotent: the
     * (agency_id, shipment_id) unique key maps to { alreadyExists: true }.
     */
    async createJob(shipmentId: string, fare: number): Promise<AgencyJobCreateResult> {
        const { data: authData, error: authError } = await supabase.auth.getUser()
        const userId = authData?.user?.id
        if (authError || !userId) {
            throw new UserFacingError('Please sign in to create jobs')
        }

        const { data: agency, error: agencyError } = await supabase
            .from('transport_agencies')
            .select('id')
            .eq('user_id', userId)
            .maybeSingle()

        if (agencyError) {
            throw new UserFacingError('Failed to resolve agency')
        }
        if (!agency?.id) {
            throw new UserFacingError('Agency profile not found')
        }

        const { data, error } = await supabase
            .from('agency_jobs')
            .insert({
                agency_id: agency.id,
                shipment_id: shipmentId,
                fare,
                status: 'pending',
            })
            .select('id, agency_id, shipment_id, fare, status')
            .single()

        if (error) {
            if (isUniqueViolationError(error)) {
                return { job: null, alreadyExists: true }
            }
            throw new UserFacingError('Failed to create job')
        }

        return { job: data as AgencyJob, alreadyExists: false }
    },

    async getAll(agencyId: string, filters?: { status?: string }): Promise<AgencyJob[]> {
        let query = supabase
            .from('agency_jobs')
            .select('id, agency_id, shipment_id, fare, status, created_at, updated_at, shipments(origin, destination, shipment_id)')
            .eq('agency_id', agencyId)
            .order('created_at', { ascending: false })

        if (filters?.status) {
            query = query.eq('status', filters.status)
        }

        const { data, error } = await query

        if (error) {
            throw new UserFacingError('Failed to load jobs')
        }

        return (data as AgencyJob[]) || []
    },

    async getById(jobId: string): Promise<AgencyJob | null> {
        const { data, error } = await supabase
            .from('agency_jobs')
            .select('id, agency_id, shipment_id, fare, status, created_at, updated_at, shipments(origin, destination, shipment_id)')
            .eq('id', jobId)
            .single()

        if (error) {
            throw new UserFacingError('Failed to load job details')
        }

        return data as AgencyJob | null
    },

    async updateStatus(jobId: string, status: string): Promise<AgencyJob> {
        const { data, error } = await supabase
            .from('agency_jobs')
            .update({ status })
            .eq('id', jobId)
            .select('id, agency_id, shipment_id, fare, status, created_at, updated_at, shipments(origin, destination, shipment_id)')
            .single()

        if (error) {
            throw new UserFacingError('Failed to update job status')
        }

        return data as AgencyJob
    }
}

// ============= AGENCY FLEET API =============
// ============= AGENCY FLEET API =============
export const agencyFleetApi = {
    async getFleet(_agencyId: string): Promise<AgencyFleet[]> {
        // TODO: Implement when agency_fleet table exists
        return []
    },

    async updateAssignment(_fleetId: string, _truckId: string | null): Promise<AgencyFleet> {
        // TODO: Implement when agency_fleet table exists
        throw new UserFacingError('Fleet assignment update not implemented')
    }
}

// ============= AGENCY RATES API =============
export const agencyRatesApi = {
    async getAll(_agencyId: string): Promise<AgencyRate[]> {
        // TODO: Implement when agency_rates table exists
        return []
    },

    async create(_rate: Omit<AgencyRate, 'id' | 'created_at' | 'updated_at'>): Promise<AgencyRate> {
        // TODO: Implement when agency_rates table exists
        throw new UserFacingError('Rate creation not implemented')
    },

    async update(_rateId: string, _rate: Partial<AgencyRate>): Promise<AgencyRate> {
        // TODO: Implement when agency_rates table exists
        throw new UserFacingError('Rate update not implemented')
    },

    async delete(_rateId: string): Promise<void> {
        // TODO: Implement when agency_rates table exists
        throw new UserFacingError('Rate deletion not implemented')
    }
}

// ============= AGENCY BILLING API =============
export const agencyBillingApi = {
    async getBillingData(_agencyId: string): Promise<AgencyBillingData> {
        // TODO: Implement when agency_invoices table exists
        return {
            pendingAmount: 0,
            paidAmount: 0,
            totalEarnings: 0,
            thirtyDayEarnings: 0,
            invoiceCount: 0,
        }
    }
}

// ============= AGENCY DRIVERS API =============
export const agencyDriversApi = {
    async getAll(_agencyId: string): Promise<AgencyDriver[]> {
        // TODO: Implement when agency_drivers table exists
        return []
    },

    async add(_agencyId: string, _driverId: string): Promise<AgencyDriver> {
        // TODO: Implement when agency_drivers table exists
        throw new UserFacingError('Driver assignment not implemented')
    },

    async remove(_driverId: string): Promise<void> {
        // TODO: Implement when agency_drivers table exists
        throw new UserFacingError('Driver removal not implemented')
    }
}
