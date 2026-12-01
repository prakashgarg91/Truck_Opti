/**
 * Trucks that are unavailable because their assigned driver is already running
 * an active job. Pure library: no I/O, no clock reads, deterministic, and it
 * never throws on empty or malformed input (the jobs board loads its rows
 * through unchecked casts, so the fields are read defensively).
 *
 * A job occupies its driver only while it is active. The status vocabulary is
 * fixed by agency_jobs_status_check (supabase/migrations/20260305011000_
 * create_agency_jobs.sql) and the AgencyJobsPage filters: pending, accepted,
 * in_transit, delivered, cancelled. Active means accepted or in_transit — the
 * schema has no separate 'assigned' or 'completed' status (a driver is attached
 * to an accepted job, and completing one is the delivered status). Pending jobs
 * carry no driver, and delivered or cancelled jobs free the driver's truck.
 */

/** Job statuses that keep the assigned driver's truck occupied. */
export const ACTIVE_JOB_STATUSES: ReadonlySet<string> = new Set(['accepted', 'in_transit'])

/**
 * Minimal job shape busyTruckIds reads. The service AgencyJob and the jobs
 * board's mapped AgencyJob both satisfy it structurally, so rows can be passed
 * without an adapter.
 */
export interface BusyJobInput {
  readonly id: string
  readonly status: string
  /** Driver running the job. Null, blank or missing occupies no truck. */
  readonly driver_id?: string | null
  /**
   * Human shipment reference (shipments.shipment_id, for example 'SHP-1024')
   * used in the busy reason. Falls back to the job id when absent.
   */
  readonly shipment_ref?: string | null
}

/** Minimal truck shape busyTruckIds reads. FleetTruck satisfies it. */
export interface BusyTruckInput {
  readonly id: string
  /** Driver the truck is assigned to. Null, blank or missing means no driver. */
  readonly driver_id?: string | null
}

function idOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed !== '' ? trimmed : null
}

/** True while the job still occupies its assigned driver (accepted or in transit). */
export function isActiveJob(job: BusyJobInput | null | undefined): boolean {
  return typeof job?.status === 'string' && ACTIVE_JOB_STATUSES.has(job.status)
}

/**
 * Ids of the trucks whose assigned driver already has an active job. Empty or
 * malformed input yields an empty set; the same input always gives the same set.
 */
export function busyTruckIds(
  jobs: readonly BusyJobInput[] | null | undefined,
  trucks: readonly BusyTruckInput[] | null | undefined
): ReadonlySet<string> {
  const busyDrivers = new Set<string>()
  if (Array.isArray(jobs)) {
    for (const job of jobs) {
      const driverId = idOrNull(job?.driver_id)
      if (driverId !== null && isActiveJob(job)) busyDrivers.add(driverId)
    }
  }
  const busy = new Set<string>()
  if (Array.isArray(trucks)) {
    for (const truck of trucks) {
      const truckId = idOrNull(truck?.id)
      const driverId = idOrNull(truck?.driver_id)
      if (truckId !== null && driverId !== null && busyDrivers.has(driverId)) busy.add(truckId)
    }
  }
  return busy
}

/** Human text for a truck the agency cannot pick because its driver is on another job. */
export function busyReason(job: BusyJobInput | null | undefined): string {
  const reference = idOrNull(job?.shipment_ref)
  return `Already on job ${reference ?? idOrNull(job?.id) ?? 'unknown'}`
}
