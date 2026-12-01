import { DEFAULT_TRIP_HOURS, type TruckCandidate, type TruckOrder } from './scoreTrucks'

/**
 * Rated payload per catalog vehicle code, in kg, taken from the tonnage printed
 * in lib/vehicleLabels.ts (for example "Eicher 14ft (3T)"). Used ONLY when the truck
 * has no recorded payload_kg. A code with no printed tonnage is absent, so its
 * capacity is unknown and the scorer excludes it with a reason.
 */
export const CATALOG_PAYLOAD_KG: Readonly<Record<string, number>> = {
  tata_407: 1000,
  eicher_14ft: 3000,
  eicher_17ft: 5000,
  ashok_19ft: 7000,
  bharatbenz_24ft: 10000,
  bharatbenz_32ft: 15000,
  volvo_40ft: 25000,
}

export interface AssignableTruckWindow {
  readonly start: string
  readonly end: string
}

export interface AssignableTruckInput {
  readonly truckId: string
  readonly vehicleType: string
  readonly rcNumber: string
  readonly driverName: string
  /** agency_trucks.payload_kg. Null or absent means not recorded: the printed tonnage is the fallback. */
  readonly payloadKg?: number | null
  /** agency_trucks.is_available. Only an explicit false marks the truck inactive. */
  readonly isAvailable?: boolean | null
  /** Effective maintenance block (flag set and its until time not passed). */
  readonly maintenanceBlocked?: boolean | null
  /** YYYY-MM-DD. Null or absent means not recorded, which never blocks the scorer. */
  readonly insuranceExpiry?: string | null
  /** YYYY-MM-DD. Null or absent means not recorded, which never blocks the scorer. */
  readonly fitnessExpiry?: string | null
  /** YYYY-MM-DD. Null or absent means not recorded, which never blocks the scorer. */
  readonly pucExpiry?: string | null
  /** YYYY-MM-DD. Null or absent means not recorded, which never blocks the scorer. */
  readonly permitExpiry?: string | null
  /** Active fleet reservations for this truck. Absent means none are known. */
  readonly reservedWindows?: readonly AssignableTruckWindow[] | null
}

function payloadOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function dateOrNull(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/**
 * Builds a scorer candidate from a row of the assignable-trucks list. Capacity comes from the
 * recorded payload_kg; only when that is missing does it fall back to the printed tonnage of the
 * catalog type. Status, maintenance, document expiry and reservation windows are passed through
 * as recorded. Location and home base are not stored on the truck, so they stay unknown.
 */
export function candidateFromAssignableTruck(input: AssignableTruckInput): TruckCandidate {
  const type = input.vehicleType.trim() || null
  const recordedPayload = payloadOrNull(input.payloadKg)
  const maintenanceBlocked = input.maintenanceBlocked === true
  const status = input.isAvailable === false ? 'inactive' : maintenanceBlocked ? 'maintenance' : 'available'
  return {
    id: input.truckId,
    label: `${input.driverName} • ${input.rcNumber}`,
    type,
    status,
    maintenanceBlocked,
    capacityKg: recordedPayload ?? (type ? (CATALOG_PAYLOAD_KG[type] ?? null) : null),
    volumeCbm: null,
    location: null,
    homeBase: null,
    reservedWindows: (input.reservedWindows ?? []).map((w) => ({ start: w.start, end: w.end })),
    insuranceExpiry: dateOrNull(input.insuranceExpiry),
    fitnessExpiry: dateOrNull(input.fitnessExpiry),
    pucExpiry: dateOrNull(input.pucExpiry),
    permitExpiry: dateOrNull(input.permitExpiry),
  }
}

export interface JobForSuggestion {
  readonly weightKg: number
  readonly origin: string
  readonly destination: string
  readonly vehicleType: string
  /** Offer creation time. The job has no pickup date field, so this is the window start. */
  readonly offeredAt: string
}

/**
 * Builds the scorer order for one agency job. Cities only: the job carries no coordinates.
 *
 * The job has no schedule, so its window starts at the offer. When the caller passes
 * planAt (the instant the plan is made), the window also has to reach that instant: the
 * drop-by becomes the later of offer and planAt, plus the default trip window. Reservations
 * and document expiry are then checked against both the job window and the plan time.
 */
export function orderFromJob(job: JobForSuggestion, planAt?: string): TruckOrder {
  const offeredMs = Date.parse(job.offeredAt)
  const planMs = planAt === undefined ? Number.NaN : Date.parse(planAt)
  const dropBy =
    Number.isFinite(offeredMs) && Number.isFinite(planMs)
      ? new Date(Math.max(offeredMs, planMs) + DEFAULT_TRIP_HOURS * 3_600_000).toISOString()
      : null
  return {
    weightKg: job.weightKg,
    volumeCbm: null,
    pickup: { city: job.origin },
    drop: { city: job.destination },
    requiredType: job.vehicleType.trim() || null,
    pickupAt: job.offeredAt,
    dropBy,
  }
}
