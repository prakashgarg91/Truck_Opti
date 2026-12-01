/**
 * Deterministic truck ranking for a job or dispatch. Pure library: no I/O, no
 * clock reads (the caller supplies every instant and place), no randomness.
 *
 * Hard filters (a failing truck is excluded and every reason is returned):
 * - vehicle type matches the order's required type (when one is set);
 * - status is not maintenance / inactive and the truck is not maintenance-blocked;
 * - no reserved window overlaps [pickupAt, dropBy);
 * - insurance, fitness, PUC and permit expiry (when recorded) fall on or after the drop day;
 * - rated capacity is recorded and >= the order weight;
 * - volume fits when both the order and the truck define a volume.
 *
 * Score (0-100) for trucks that pass every filter:
 * - 50% capacity utilisation of the binding constraint: 70-95% full scores 100,
 *   below 70% scales down (gross oversize is penalised), above 95% loses a little;
 * - 35% deadhead proximity (truck location to pickup, haversine; 0 km = 100,
 *   at or beyond maxRelevantKm = 0);
 * - 15% empty-return proximity (drop to the truck's home base).
 * A distance that cannot be computed (no coordinates, cities not comparable) scores
 * a neutral 50 and the reason says so; it never excludes the truck.
 *
 * Ties: higher score, then shorter known deadhead (unknown last), then smaller
 * rated capacity, then truck id ascending. The same input always gives the same output.
 *
 * When no single truck can carry the order by weight, a greedy split is proposed:
 * largest eligible truck first, each leg loads min(capacity, remaining).
 */

export interface GeoPoint {
  readonly lat: number
  readonly lng: number
}

export interface OrderPlace {
  readonly city?: string | null
  readonly point?: GeoPoint | null
}

export interface TruckOrder {
  readonly weightKg: number
  readonly volumeCbm?: number | null
  readonly pickup: OrderPlace
  readonly drop: OrderPlace
  /** Catalog vehicle type the job needs. Null or empty means any type. */
  readonly requiredType?: string | null
  /** Pickup instant (start of the trip window). */
  readonly pickupAt: Date | string
  /** End of the trip window. Defaults to pickupAt plus DEFAULT_TRIP_HOURS. */
  readonly dropBy?: Date | string | null
}

export interface TruckWindow {
  readonly start: Date | string
  readonly end: Date | string
}

export interface TruckCandidate {
  readonly id: string
  readonly label?: string
  readonly type: string | null
  readonly status: string
  readonly maintenanceBlocked?: boolean
  readonly capacityKg: number | null
  readonly volumeCbm?: number | null
  /** Current position, used for deadhead distance to pickup. */
  readonly location?: OrderPlace | null
  /** Where the truck returns to empty, used for the empty-return distance. */
  readonly homeBase?: GeoPoint | null
  readonly reservedWindows: readonly TruckWindow[]
  /** YYYY-MM-DD. Null or undefined means not recorded, which never blocks. */
  readonly insuranceExpiry?: string | null
  /** YYYY-MM-DD. Null or undefined means not recorded, which never blocks. */
  readonly fitnessExpiry?: string | null
  /** YYYY-MM-DD. Null or undefined means not recorded, which never blocks. */
  readonly pucExpiry?: string | null
  /** YYYY-MM-DD. Null or undefined means not recorded, which never blocks. */
  readonly permitExpiry?: string | null
}

export interface RankOptions {
  /** Distance at which a proximity score reaches zero. Default 500 km. */
  readonly maxRelevantKm?: number
  /** Human label for a vehicle type code, used in reasons. Default: the code itself. */
  readonly typeLabel?: (code: string) => string
}

export interface RankedTruck {
  readonly truckId: string
  readonly label: string
  readonly score: number
  readonly capacityKg: number
  /** Share of the binding constraint (weight or volume) that the load fills. */
  readonly utilisation: number
  readonly deadheadKm: number | null
  readonly emptyReturnKm: number | null
  readonly reasons: readonly string[]
}

export interface ExcludedTruck {
  readonly truckId: string
  readonly label: string
  readonly reasons: readonly string[]
}

export interface SplitLeg {
  readonly truckId: string
  readonly loadKg: number
  readonly capacityKg: number
}

export interface SplitSuggestion {
  readonly legs: readonly SplitLeg[]
  /** Kilograms that the eligible fleet cannot carry. Zero when the split covers the order. */
  readonly shortfallKg: number
  readonly explanation: string
}

export interface RankResult {
  readonly ranked: readonly RankedTruck[]
  readonly excluded: readonly ExcludedTruck[]
  readonly split: SplitSuggestion | null
  /** Human-readable reason when nothing can be suggested. Null when ranked is not empty. */
  readonly explanation: string | null
}

export const DEFAULT_TRIP_HOURS = 24
const DEFAULT_MAX_KM = 500
const EARTH_RADIUS_KM = 6371
const IDEAL_MIN = 0.7
const IDEAL_MAX = 0.95
const WEIGHT_UTILISATION = 0.5
const WEIGHT_DEADHEAD = 0.35
const WEIGHT_EMPTY_RETURN = 0.15
const NEUTRAL_SCORE = 50

/** Great-circle distance in kilometres. */
export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** 0-100. Ideal fill scores 100; under-filled trucks are penalised linearly; near-full loses a little. */
export function utilisationScore(utilisation: number): number {
  if (!Number.isFinite(utilisation) || utilisation <= 0) return 0
  if (utilisation < IDEAL_MIN) return 100 * (utilisation / IDEAL_MIN)
  if (utilisation <= IDEAL_MAX) return 100
  return Math.max(0, 100 - (utilisation - IDEAL_MAX) * 200)
}

function proximityScore(km: number, maxKm: number): number {
  return 100 * Math.max(0, 1 - km / maxKm)
}

function toMs(value: Date | string): number {
  return typeof value === 'string' ? Date.parse(value) : value.getTime()
}

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function normaliseCity(city: string | null | undefined): string | null {
  const trimmed = city?.trim().toLowerCase() ?? ''
  return trimmed.length > 0 && trimmed !== '-' ? trimmed : null
}

/**
 * Distance between two places. Coordinates win; otherwise two identical cities
 * count as zero distance; otherwise the distance is unknown (null).
 */
function placeDistance(
  a: OrderPlace | null | undefined,
  b: OrderPlace | null | undefined
): { km: number | null; sameCity: boolean } {
  if (a?.point && b?.point) return { km: haversineKm(a.point, b.point), sameCity: false }
  const cityA = normaliseCity(a?.city)
  const cityB = normaliseCity(b?.city)
  if (cityA && cityB && cityA === cityB) return { km: 0, sameCity: true }
  return { km: null, sameCity: false }
}

function kg(value: number): string {
  return `${Math.round(value).toLocaleString('en-IN')} kg`
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function compareIdAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function compareNullableAsc(a: number | null, b: number | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a - b
}

function validateOrder(order: TruckOrder): string | null {
  if (!Number.isFinite(order.weightKg) || order.weightKg <= 0) {
    return 'The order weight is not recorded, so trucks cannot be checked for capacity.'
  }
  const pickupMs = toMs(order.pickupAt)
  if (!Number.isFinite(pickupMs)) return 'The pickup time is not valid.'
  if (order.dropBy != null) {
    const dropMs = toMs(order.dropBy)
    if (!Number.isFinite(dropMs) || dropMs <= pickupMs) return 'The drop-by time must be after the pickup time.'
  }
  return null
}

interface Scored extends RankedTruck {
  readonly deadheadSortKm: number | null
}

interface Eligible {
  readonly truck: TruckCandidate
  readonly capacityKg: number
}

/**
 * Ranks trucks for one order. Never throws on bad fleet data: a reservation with
 * unreadable dates excludes its truck with a reason rather than being trusted.
 */
export function rankTrucks(
  order: TruckOrder,
  trucks: readonly TruckCandidate[],
  options: RankOptions = {}
): RankResult {
  const invalid = validateOrder(order)
  if (invalid) return { ranked: [], excluded: [], split: null, explanation: invalid }
  if (trucks.length === 0) {
    return {
      ranked: [],
      excluded: [],
      split: null,
      explanation: 'No trucks in the fleet yet. Add a vehicle before assigning a job.',
    }
  }

  const maxKm = options.maxRelevantKm ?? DEFAULT_MAX_KM
  const typeName = (code: string) => (options.typeLabel ? options.typeLabel(code) : code)
  const pickupMs = toMs(order.pickupAt)
  const dropMs = order.dropBy != null ? toMs(order.dropBy) : pickupMs + DEFAULT_TRIP_HOURS * 3_600_000
  const dropDay = dayOf(dropMs)
  const requiredType = order.requiredType?.trim() || null
  const orderVolume = order.volumeCbm ?? null

  const scored: Scored[] = []
  const excluded: ExcludedTruck[] = []
  // Trucks that pass every non-capacity filter. Used only for the split proposal.
  const eligibleNonCapacity: Eligible[] = []

  for (const truck of trucks) {
    const label = truck.label ?? truck.id
    const blockers: string[] = []

    if (requiredType && truck.type !== requiredType) {
      const have = truck.type ? typeName(truck.type) : 'not recorded'
      blockers.push(`Vehicle type is ${have}, the job needs ${typeName(requiredType)}`)
    }
    if (truck.status === 'maintenance' || truck.maintenanceBlocked === true) {
      blockers.push('In maintenance, not available for dispatch')
    } else if (truck.status === 'inactive') {
      blockers.push('Truck is inactive')
    }
    for (const window of truck.reservedWindows) {
      const startMs = toMs(window.start)
      const endMs = toMs(window.end)
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
        blockers.push('A reservation has unreadable dates, so availability cannot be confirmed')
      } else if (startMs < dropMs && endMs > pickupMs) {
        blockers.push(
          `Already reserved ${new Date(startMs).toISOString()} to ${new Date(endMs).toISOString()}`
        )
      }
    }
    if (truck.insuranceExpiry && truck.insuranceExpiry < dropDay) {
      blockers.push(`Insurance expires ${truck.insuranceExpiry}, before the ${dropDay} drop`)
    }
    if (truck.fitnessExpiry && truck.fitnessExpiry < dropDay) {
      blockers.push(`Fitness certificate expires ${truck.fitnessExpiry}, before the ${dropDay} drop`)
    }
    if (truck.pucExpiry && truck.pucExpiry < dropDay) {
      blockers.push(`PUC expired on ${truck.pucExpiry}`)
    }
    if (truck.permitExpiry && truck.permitExpiry < dropDay) {
      blockers.push(`Permit expired on ${truck.permitExpiry}`)
    }

    const capacityKg = truck.capacityKg
    const hasCapacity = capacityKg !== null && Number.isFinite(capacityKg) && capacityKg > 0
    const capacityProblems: string[] = []
    if (!hasCapacity) {
      capacityProblems.push('Capacity is not recorded, so the load cannot be confirmed to fit')
    } else if (capacityKg < order.weightKg) {
      capacityProblems.push(`Capacity ${kg(capacityKg)} is below the ${kg(order.weightKg)} load`)
    }
    if (orderVolume !== null && truck.volumeCbm != null && truck.volumeCbm > 0 && truck.volumeCbm < orderVolume) {
      capacityProblems.push(`Volume ${truck.volumeCbm} cbm is below the ${orderVolume} cbm load`)
    }

    const allProblems = [...blockers, ...capacityProblems]
    if (allProblems.length > 0) excluded.push({ truckId: truck.id, label, reasons: allProblems })
    if (blockers.length === 0 && hasCapacity) eligibleNonCapacity.push({ truck, capacityKg })
    if (allProblems.length > 0 || !hasCapacity) continue

    // Passing trucks: score and explain.
    const weightUtil = order.weightKg / capacityKg
    const volumeUtil =
      orderVolume !== null && truck.volumeCbm != null && truck.volumeCbm > 0 ? orderVolume / truck.volumeCbm : 0
    const binding = Math.max(weightUtil, volumeUtil)

    const deadhead = placeDistance(truck.location ?? null, order.pickup)
    const emptyReturn = placeDistance(order.drop, truck.homeBase ? { point: truck.homeBase } : null)

    const deadheadPart = deadhead.km === null ? NEUTRAL_SCORE : proximityScore(deadhead.km, maxKm)
    const returnPart = emptyReturn.km === null ? NEUTRAL_SCORE : proximityScore(emptyReturn.km, maxKm)
    const score = round1(
      utilisationScore(binding) * WEIGHT_UTILISATION +
        deadheadPart * WEIGHT_DEADHEAD +
        returnPart * WEIGHT_EMPTY_RETURN
    )

    const pct = Math.round(binding * 100)
    const reasons: string[] = [
      `Carries ${pct}% of rated capacity (${kg(order.weightKg)} of ${kg(capacityKg)})`,
    ]
    if (binding < IDEAL_MIN) reasons.push(`Only ${pct}% loaded, so this truck is oversized for the load`)
    if (deadhead.km === null) {
      reasons.push('Truck location not recorded, so deadhead distance to pickup is unknown')
    } else if (deadhead.sameCity) {
      reasons.push('Already in the pickup city, no deadhead')
    } else {
      reasons.push(`${Math.round(deadhead.km)} km deadhead to pickup`)
    }
    if (emptyReturn.km === null) {
      reasons.push('Return distance from drop to home base is unknown')
    } else {
      reasons.push(`${Math.round(emptyReturn.km)} km empty return from drop`)
    }

    scored.push({
      truckId: truck.id,
      label,
      score,
      capacityKg,
      utilisation: round2(binding),
      deadheadKm: deadhead.km === null ? null : round1(deadhead.km),
      deadheadSortKm: deadhead.km,
      emptyReturnKm: emptyReturn.km === null ? null : round1(emptyReturn.km),
      reasons,
    })
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      compareNullableAsc(a.deadheadSortKm, b.deadheadSortKm) ||
      a.capacityKg - b.capacityKg ||
      compareIdAsc(a.truckId, b.truckId)
  )
  const ranked: RankedTruck[] = scored.map(({ deadheadSortKm: _sortKm, ...rest }) => rest)

  if (ranked.length > 0) {
    return { ranked, excluded, split: null, explanation: null }
  }

  const maxEligibleCapacity = eligibleNonCapacity.reduce((max, e) => Math.max(max, e.capacityKg), 0)
  if (eligibleNonCapacity.length > 0 && maxEligibleCapacity < order.weightKg) {
    const split = greedySplit(order.weightKg, eligibleNonCapacity)
    return { ranked, excluded, split, explanation: split.explanation }
  }

  return {
    ranked,
    excluded,
    split: null,
    explanation:
      excluded.length > 0
        ? `No truck passes every check. ${excluded.length} ${excluded.length === 1 ? 'truck was' : 'trucks were'} excluded, see the reasons.`
        : 'No truck is available for this order.',
  }
}

/** Largest eligible truck first; each leg loads min(capacity, remaining weight). Weight only. */
function greedySplit(weightKg: number, eligible: readonly Eligible[]): SplitSuggestion {
  const sorted = [...eligible].sort(
    (a, b) => b.capacityKg - a.capacityKg || compareIdAsc(a.truck.id, b.truck.id)
  )
  const legs: SplitLeg[] = []
  let remaining = weightKg
  for (const { truck, capacityKg } of sorted) {
    if (remaining <= 0) break
    const load = Math.min(capacityKg, remaining)
    legs.push({ truckId: truck.id, loadKg: round2(load), capacityKg })
    remaining = round2(remaining - load)
  }
  const shortfallKg = Math.max(0, remaining)
  const explanation =
    shortfallKg > 0
      ? `No single truck can carry ${kg(weightKg)}. The eligible fleet covers ${kg(weightKg - shortfallKg)}, short by ${kg(shortfallKg)}.`
      : `No single truck can carry ${kg(weightKg)}. Split across ${legs.length} trucks: ${legs
          .map((leg) => `${kg(leg.loadKg)} on ${leg.truckId}`)
          .join(', ')}.`
  return { legs, shortfallKg, explanation }
}
