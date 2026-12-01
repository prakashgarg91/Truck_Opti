/**
 * Point-in-time availability classification of the assignable fleet. Pure
 * library: no I/O, no clock reads (the caller supplies `now`), deterministic,
 * and it never throws on empty or malformed input (rows reach the portal
 * through unchecked casts, so every field is read defensively).
 *
 * Every truck gets exactly one state, decided by this priority:
 * 1. maintenance (flagged, or candidate status 'maintenance');
 * 2. blocked_documents (insurance, fitness, PUC or permit expired before today);
 * 3. on_job (the truck id is in the caller's busy-id set);
 * 4. reserved (a reservation window covers `now`, half-open [start, end));
 * 5. unavailable (is_available false, or candidate status 'inactive');
 * 6. available.
 *
 * A document dated today is still valid: it blocks only before today, and it
 * counts as expiring soon while it falls within 30 days of today. Document
 * dates and `now` are compared as UTC calendar days, matching scoreTrucks.
 * An unparseable `now` leaves the reservation and document checks unevaluated
 * rather than guessing; rows without a usable id and unreadable reservation
 * windows are dropped, never guessed.
 */

/** One assignable truck state. The classifier applies them in the order above. */
export type FleetAvailabilityState =
  | 'maintenance'
  | 'blocked_documents'
  | 'on_job'
  | 'reserved'
  | 'unavailable'
  | 'available'

/** The four documents whose expiry can block a truck from dispatch. */
export type FleetDocKind = 'insurance' | 'fitness' | 'puc' | 'permit'

/** A recorded document expiry that has not lapsed yet but falls inside the warning window. */
export interface FleetDocExpiry {
  readonly kind: FleetDocKind
  /** YYYY-MM-DD. */
  readonly expiry: string
}

/** Classification of one truck at a fixed instant. */
export interface FleetAvailabilityRow {
  readonly truckId: string
  readonly state: FleetAvailabilityState
  readonly reason: string
  readonly capacityKg: number | null
  /** End of the reservation covering `now` (the latest end when several cover it), else null. ISO instant. */
  readonly nextFreeAt: string | null
  /** Documents expiring within 30 days that have not lapsed, in insurance/fitness/PUC/permit order. */
  readonly docsExpiringSoon: readonly FleetDocExpiry[]
}

/** Counts per state plus the total capacity of the trucks that are available right now. */
export interface FleetAvailabilitySummary {
  readonly counts: Readonly<Record<FleetAvailabilityState, number>>
  readonly availableCapacityKg: number
}

/** Reservation window as both the truckSelection candidates and the RPC rows record it. */
export interface FleetTruckWindowInput {
  readonly start: Date | string
  readonly end: Date | string
}

/**
 * Minimal truck shape classifyTrucks reads. TruckCandidate (camelCase, from
 * truckSelection) and AssignableTruckRpcRow / the mapped modal row (snake_case,
 * from agencyPortalApi) both satisfy it structurally, so either can be passed
 * without an adapter.
 */
export interface FleetTruckInput {
  readonly id?: string | null
  readonly truck_id?: string | null
  readonly status?: string | null
  readonly is_available?: boolean | null
  readonly maintenanceBlocked?: boolean | null
  readonly maintenance_blocked?: boolean | null
  readonly maintenance_blocked_until?: string | null
  readonly capacityKg?: number | null
  readonly payload_kg?: number | string | null
  readonly insuranceExpiry?: string | null
  readonly insurance_expiry?: string | null
  readonly fitnessExpiry?: string | null
  readonly fitness_expiry?: string | null
  readonly pucExpiry?: string | null
  readonly puc_expiry?: string | null
  readonly permitExpiry?: string | null
  readonly permit_expiry?: string | null
  readonly reservedWindows?: readonly FleetTruckWindowInput[] | null
  readonly reserved_windows?: unknown
}

const EXPIRING_SOON_DAYS = 30
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/

const DOC_LABELS: Readonly<Record<FleetDocKind, string>> = {
  insurance: 'Insurance',
  fitness: 'Fitness certificate',
  puc: 'PUC',
  permit: 'Permit',
}

/** Reads each document from its camelCase and snake_case spellings. */
const DOC_READERS: ReadonlyArray<{ kind: FleetDocKind; read: (truck: FleetTruckInput) => string | null }> = [
  { kind: 'insurance', read: (t) => docDate(t.insuranceExpiry) ?? docDate(t.insurance_expiry) },
  { kind: 'fitness', read: (t) => docDate(t.fitnessExpiry) ?? docDate(t.fitness_expiry) },
  { kind: 'puc', read: (t) => docDate(t.pucExpiry) ?? docDate(t.puc_expiry) },
  { kind: 'permit', read: (t) => docDate(t.permitExpiry) ?? docDate(t.permit_expiry) },
]

function toMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isFinite(ms) ? ms : null
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const ms = Date.parse(value)
    return Number.isFinite(ms) ? ms : null
  }
  return null
}

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function addDays(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number)
  return dayOf(Date.UTC(year, month - 1, date + days))
}

function idOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed !== '' ? trimmed : null
}

/** YYYY-MM-DD only; anything else is treated as not recorded. */
function docDate(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return DATE_SHAPE.test(trimmed) ? trimmed : null
}

function isKnownState(value: unknown): value is FleetAvailabilityState {
  return (
    value === 'available' ||
    value === 'reserved' ||
    value === 'on_job' ||
    value === 'maintenance' ||
    value === 'blocked_documents' ||
    value === 'unavailable'
  )
}

/** Recorded capacity in kg. Non-positive, non-finite or unparsable values mean not recorded. */
function capacityOf(truck: FleetTruckInput): number | null {
  if (typeof truck.capacityKg === 'number' && Number.isFinite(truck.capacityKg) && truck.capacityKg > 0) {
    return truck.capacityKg
  }
  const raw = truck.payload_kg
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

/** Parseable reservation windows in recorded order; unreadable or inverted ones are dropped. */
function windowsOf(truck: FleetTruckInput): Array<{ startMs: number; endMs: number }> {
  const source: readonly unknown[] = Array.isArray(truck.reservedWindows)
    ? (truck.reservedWindows as readonly unknown[])
    : Array.isArray(truck.reserved_windows)
      ? truck.reserved_windows
      : []
  const windows: Array<{ startMs: number; endMs: number }> = []
  for (const window of source) {
    const startMs = toMs((window as { start?: unknown } | null)?.start)
    const endMs = toMs((window as { end?: unknown } | null)?.end)
    if (startMs !== null && endMs !== null && endMs > startMs) windows.push({ startMs, endMs })
  }
  return windows
}

/** End of the reservation covering `now`; when several do, the latest end. Null when none covers it. */
function coveringEnd(windows: ReadonlyArray<{ startMs: number; endMs: number }>, nowMs: number): string | null {
  let end: number | null = null
  for (const window of windows) {
    if (window.startMs <= nowMs && nowMs < window.endMs && (end === null || window.endMs > end)) {
      end = window.endMs
    }
  }
  return end === null ? null : new Date(end).toISOString()
}

/**
 * Classifies every truck into exactly one availability state at the instant
 * `now` (Date or ISO string). `busyIds` is the set of truck ids whose driver
 * already has an active job (busyTruckIds output or a plain array). The same
 * input always gives the same rows, in input order; rows without a usable id
 * are dropped.
 */
export function classifyTrucks(
  trucks: readonly FleetTruckInput[] | null | undefined,
  now: Date | string,
  busyIds: ReadonlySet<string> | readonly string[] | null | undefined
): FleetAvailabilityRow[] {
  const rows: FleetAvailabilityRow[] = []
  if (!Array.isArray(trucks)) return rows
  const nowMs = toMs(now)
  const today = nowMs !== null ? dayOf(nowMs) : null
  const soonLimit = today !== null ? addDays(today, EXPIRING_SOON_DAYS) : null
  const busy = new Set<string>()
  if (busyIds != null) {
    for (const id of busyIds) {
      const trimmed = idOrNull(id)
      if (trimmed !== null) busy.add(trimmed)
    }
  }
  for (const truck of trucks) {
    const truckId = idOrNull(truck?.id) ?? idOrNull(truck?.truck_id)
    if (truckId === null) continue

    const capacityKg = capacityOf(truck)
    const nextFreeAt = nowMs !== null ? coveringEnd(windowsOf(truck), nowMs) : null

    const expired: FleetDocExpiry[] = []
    const docsExpiringSoon: FleetDocExpiry[] = []
    for (const reader of DOC_READERS) {
      const expiry = reader.read(truck)
      if (expiry === null || today === null) continue
      if (expiry < today) expired.push({ kind: reader.kind, expiry })
      else if (soonLimit !== null && expiry <= soonLimit) docsExpiringSoon.push({ kind: reader.kind, expiry })
    }

    const maintenance =
      truck.status === 'maintenance' || truck.maintenanceBlocked === true || truck.maintenance_blocked === true
    const inactive = truck.is_available === false || truck.status === 'inactive'

    let state: FleetAvailabilityState
    let reason: string
    if (maintenance) {
      state = 'maintenance'
      const untilMs = toMs(truck.maintenance_blocked_until)
      reason = untilMs !== null ? `In maintenance until ${new Date(untilMs).toISOString()}` : 'In maintenance'
    } else if (expired.length > 0) {
      state = 'blocked_documents'
      reason = expired.map((doc) => `${DOC_LABELS[doc.kind]} expired ${doc.expiry}`).join(', ')
    } else if (busy.has(truckId)) {
      state = 'on_job'
      reason = 'Already on a job'
    } else if (nextFreeAt !== null) {
      state = 'reserved'
      reason = `Reserved until ${nextFreeAt}`
    } else if (inactive) {
      state = 'unavailable'
      reason = 'Truck is inactive'
    } else {
      state = 'available'
      reason = 'Ready for dispatch'
    }

    rows.push({ truckId, state, reason, capacityKg, nextFreeAt, docsExpiringSoon })
  }
  return rows
}

/**
 * Counts the rows per state and sums the capacity of the trucks that are
 * available right now. Unrecorded capacity adds nothing; rows in a state
 * classifyTrucks cannot produce (and null rows) are ignored.
 */
export function summarise(rows: readonly FleetAvailabilityRow[] | null | undefined): FleetAvailabilitySummary {
  const counts: Record<FleetAvailabilityState, number> = {
    available: 0,
    reserved: 0,
    on_job: 0,
    maintenance: 0,
    blocked_documents: 0,
    unavailable: 0,
  }
  let availableCapacityKg = 0
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (row == null) continue
      const state = row.state
      if (!isKnownState(state)) continue
      counts[state] += 1
      if (state === 'available' && typeof row.capacityKg === 'number' && Number.isFinite(row.capacityKg) && row.capacityKg > 0) {
        availableCapacityKg += row.capacityKg
      }
    }
  }
  return { counts, availableCapacityKg }
}
