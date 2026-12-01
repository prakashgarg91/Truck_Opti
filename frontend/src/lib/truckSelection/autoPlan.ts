import {
  rankTrucks,
  type RankOptions,
  type RankResult,
  type RankedTruck,
  type TruckCandidate,
  type TruckOrder,
} from './scoreTrucks'

/**
 * One-shot dispatch proposal: a truck for every order that can get one, without
 * double-booking. Pure library: no I/O, no clock reads, no randomness, and it
 * never throws on empty or malformed input (rows without a usable id are
 * skipped, the way busyTrucks skips them).
 *
 * Orders are planned heaviest first so the biggest loads claim the fleet before
 * the small ones. Each order is ranked with rankTrucks against the trucks still
 * free in this plan, takes the top-ranked truck, and that truck then leaves the
 * pool (one order per truck per plan). Truck ties break inside rankTrucks by
 * truck id; equal-weight orders plan in orderId order, so the same input always
 * gives the same plan and both output lists follow that heaviest-first order.
 *
 * Trucks whose ids are in options.busyTruckIds (the set busyTruckIds from
 * busyTrucks.ts returns) never enter the pool. When an order misses only
 * because such a truck is busy, its unassigned reason names the truck with
 * 'Already on a job'.
 */

export interface PlannableOrder extends TruckOrder {
  readonly orderId: string
}

export interface AutoPlanOptions extends RankOptions {
  /** Trucks already committed to an active job (busyTruckIds from busyTrucks.ts). */
  readonly busyTruckIds?: ReadonlySet<string> | readonly string[] | null
}

export interface AutoPlanAssignment {
  readonly orderId: string
  readonly truckId: string
  /** rankTrucks' reasons for the truck that was taken. */
  readonly reasons: readonly string[]
}

export interface AutoPlanUnassigned {
  readonly orderId: string
  readonly reason: string
}

export interface AutoPlanResult {
  readonly assignments: readonly AutoPlanAssignment[]
  readonly unassigned: readonly AutoPlanUnassigned[]
}

function compareTextAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Sort weight that treats a missing or unreadable weight as zero. */
function weightOf(order: PlannableOrder): number {
  return Number.isFinite(order.weightKg) ? order.weightKg : 0
}

function usableId(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function toBusySet(value: AutoPlanOptions['busyTruckIds']): ReadonlySet<string> {
  if (value instanceof Set) return value
  if (Array.isArray(value)) return new Set(value.filter((id): id is string => usableId(id)))
  return new Set<string>()
}

/**
 * Why one order could not be placed: the split proposal or the per-truck
 * exclusion reasons from ranking the free pool, then the pool state (trucks
 * taken by heavier orders), then every busy truck that would have been
 * suggested had its driver been free.
 */
function unassignedReason(
  rank: RankResult,
  freeCount: number,
  truckCount: number,
  takenCount: number,
  busyQualified: readonly RankedTruck[]
): string {
  const parts: string[] = []
  if (rank.split !== null) {
    parts.push(rank.split.explanation)
  } else if (rank.excluded.length > 0) {
    parts.push(rank.excluded.map((e) => `${e.label}: ${e.reasons.join('; ')}`).join(' | '))
  } else if (freeCount > 0 || truckCount === 0) {
    // Free trucks existed yet not one was excluded (so the order itself is
    // unusable), or there is no fleet at all: rankTrucks' explanation covers both.
    if (rank.explanation !== null) parts.push(rank.explanation)
  } else if (takenCount > 0) {
    parts.push(
      `No free truck left: ${takenCount} ${takenCount === 1 ? 'truck was' : 'trucks were'} taken by heavier orders in this plan`
    )
  } else if (busyQualified.length === 0) {
    parts.push('Every truck in the fleet is already on a job')
  }
  for (const truck of busyQualified) parts.push(`${truck.label}: Already on a job`)
  return parts.length > 0 ? parts.join('. ') : 'No truck is available for this order.'
}

/**
 * Proposes a truck for many orders at once. Heaviest order first, each against
 * the trucks still free in this plan; the top-ranked truck is assigned and
 * removed from the pool. Deterministic, and malformed rows never throw.
 */
export function autoPlan(
  orders: readonly PlannableOrder[] | null | undefined,
  trucks: readonly TruckCandidate[] | null | undefined,
  options: AutoPlanOptions = {}
): AutoPlanResult {
  const orderList = (Array.isArray(orders) ? orders : []).filter((o) => usableId(o?.orderId))
  const truckList = (Array.isArray(trucks) ? trucks : []).filter((t) => usableId(t?.id))
  const busy = toBusySet(options.busyTruckIds)

  // A truck id listed twice is one truck: keep the first row so it is planned once.
  const seenTruckIds = new Set<string>()
  const freePool: TruckCandidate[] = []
  const busyTrucks: TruckCandidate[] = []
  for (const truck of truckList) {
    if (seenTruckIds.has(truck.id)) continue
    seenTruckIds.add(truck.id)
    if (busy.has(truck.id)) busyTrucks.push(truck)
    else freePool.push(truck)
  }

  const queue = [...orderList].sort(
    (a, b) => weightOf(b) - weightOf(a) || compareTextAsc(a.orderId, b.orderId)
  )

  const assignments: AutoPlanAssignment[] = []
  const unassigned: AutoPlanUnassigned[] = []

  for (const order of queue) {
    const rank = rankTrucks(order, freePool, options)
    if (rank.ranked.length > 0) {
      const top = rank.ranked[0]
      assignments.push({ orderId: order.orderId, truckId: top.truckId, reasons: top.reasons })
      const takenIndex = freePool.findIndex((t) => t.id === top.truckId)
      if (takenIndex >= 0) freePool.splice(takenIndex, 1)
      continue
    }
    const busyQualified = busyTrucks.length > 0 ? rankTrucks(order, busyTrucks, options).ranked : []
    unassigned.push({
      orderId: order.orderId,
      reason: unassignedReason(rank, freePool.length, truckList.length, assignments.length, busyQualified),
    })
  }

  return { assignments, unassigned }
}
