import type { TruckCandidate, TruckOrder } from './scoreTrucks'

/**
 * Rated payload per catalog vehicle code, in kg, taken from the tonnage printed
 * in lib/vehicleLabels.ts (for example "Eicher 14ft (3T)"). A code with no printed
 * tonnage is absent, so its capacity is unknown and the scorer excludes it with a reason.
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

export interface AssignableTruckInput {
  readonly truckId: string
  readonly vehicleType: string
  readonly rcNumber: string
  readonly driverName: string
}

/**
 * Builds a scorer candidate from a row of the assignable-drivers list. That list
 * only carries the truck type, RC number and driver, so location, reservations,
 * maintenance and document expiry are not known here and the scorer treats them
 * as not recorded (neutral for distance, never blocking for documents).
 */
export function candidateFromAssignableTruck(input: AssignableTruckInput): TruckCandidate {
  const type = input.vehicleType.trim() || null
  return {
    id: input.truckId,
    label: `${input.driverName} • ${input.rcNumber}`,
    type,
    status: 'available',
    capacityKg: type ? (CATALOG_PAYLOAD_KG[type] ?? null) : null,
    volumeCbm: null,
    location: null,
    homeBase: null,
    reservedWindows: [],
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

/** Builds the scorer order for one agency job. Cities only: the job carries no coordinates. */
export function orderFromJob(job: JobForSuggestion): TruckOrder {
  return {
    weightKg: job.weightKg,
    volumeCbm: null,
    pickup: { city: job.origin },
    drop: { city: job.destination },
    requiredType: job.vehicleType.trim() || null,
    pickupAt: job.offeredAt,
    dropBy: null,
  }
}
