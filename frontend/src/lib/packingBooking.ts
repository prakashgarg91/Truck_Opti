import type { SaleOrderItem, TruckRecommendation, TruckType } from './packing'
import type { TruckCatalogEntry } from './truckCatalog'
import { estimatedRoadKm, locateCity } from './routeOptimizer/distance'

/**
 * BOOK-9, BOOK-24: what the Packing page hands to /booking/new, so there is one booking path and the user does
 * not retype the load. Only the boxes that were packed count: items that did not fit need another truck.
 * BOOK-14: the packing cost estimate uses the road distance once both ends are known cities; without them it is
 * a clearly labelled "per 100 km" figure. It is never saved as the shipment fare.
 */

export interface PackingBookingDraft {
  /** Catalog vehicle code for dispatch, or null when no catalog truck matches (the user picks one). */
  vehicleType: string | null
  truckName: string
  weightKg: number
  volumeM3: number
  packedCount: number
  unfitCount: number
  origin: string
  destination: string
  goodsDescription: string
  /** The sale order the packing plan was loaded from, if any. */
  saleOrderId?: string | null
}

export interface PackingCostEstimate {
  amount: number
  basis: 'route' | 'per_100_km'
  km: number | null
  label: string
}

const normalise = (name: string) => name.toLowerCase().replace(/\s+/g, '')

/** The catalog code for a packing truck: same name, else the smallest catalog truck that carries its payload. */
export function catalogCodeForTruck(truck: TruckType, catalog: readonly TruckCatalogEntry[]): string | null {
  const byName = catalog.find((entry) => normalise(entry.name) === normalise(truck.name))
  if (byName) return byName.code
  const carriers = catalog
    .filter((entry) => entry.payloadKg >= truck.capacity)
    .sort((a, b) => a.payloadKg - b.payloadKg)
  return carriers[0]?.code ?? null
}

export function packingBookingDraft(
  rec: TruckRecommendation,
  items: readonly SaleOrderItem[],
  catalog: readonly TruckCatalogEntry[],
  route: { origin: string; destination: string } = { origin: '', destination: '' },
): PackingBookingDraft {
  const weightOf = new Map(items.map((item) => [item.id, item.weight]))
  let weightKg = 0
  let volumeM3 = 0
  for (const box of rec.packedBoxes) {
    weightKg += weightOf.get(box.itemId) ?? 0
    volumeM3 += box.width * box.height * box.depth
  }
  const packedCount = rec.packedBoxes.length
  return {
    vehicleType: catalogCodeForTruck(rec.truck, catalog),
    truckName: rec.truck.name,
    weightKg: Math.round(weightKg * 100) / 100,
    volumeM3: Math.round(volumeM3 * 1000) / 1000,
    packedCount,
    unfitCount: rec.unfitItems.length,
    origin: route.origin.trim(),
    destination: route.destination.trim(),
    goodsDescription: `${packedCount} ${packedCount === 1 ? 'package' : 'packages'} from packing plan`,
  }
}

export function packingCostEstimate(costPerKm: number, origin: string, destination: string): PackingCostEstimate {
  const from = locateCity(origin)
  const to = locateCity(destination)
  if (from && to) {
    const km = Math.round(estimatedRoadKm(from, to))
    if (km > 0) {
      return { amount: Math.round(costPerKm * km), basis: 'route', km, label: `Est. cost (${km} km)` }
    }
  }
  return { amount: Math.round(costPerKm * 100), basis: 'per_100_km', km: null, label: 'Est. cost per 100 km' }
}

/** Reads a draft passed in router state ({ fromPacking }); null when absent or malformed. */
export function readPackingDraft(state: unknown): PackingBookingDraft | null {
  const raw = (state as { fromPacking?: unknown } | null | undefined)?.fromPacking as Record<string, unknown> | undefined
  if (!raw || typeof raw !== 'object') return null
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const weightKg = num(raw.weightKg)
  if (weightKg === null || weightKg <= 0) return null
  return {
    vehicleType: typeof raw.vehicleType === 'string' && raw.vehicleType ? raw.vehicleType : null,
    truckName: str(raw.truckName),
    weightKg,
    volumeM3: num(raw.volumeM3) ?? 0,
    packedCount: num(raw.packedCount) ?? 0,
    unfitCount: num(raw.unfitCount) ?? 0,
    origin: str(raw.origin),
    destination: str(raw.destination),
    goodsDescription: str(raw.goodsDescription),
    saleOrderId: typeof raw.saleOrderId === 'string' && raw.saleOrderId ? raw.saleOrderId : null,
  }
}
