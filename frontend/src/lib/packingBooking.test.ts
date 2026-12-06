import { describe, expect, it } from 'vitest'
import { BUILTIN_TRUCK_CATALOG } from './truckCatalog'
import type { SaleOrderItem, TruckRecommendation, TruckType } from './packing'
import { catalogCodeForTruck, packingBookingDraft, packingCostEstimate } from './packingBooking'

// BOOK-9, BOOK-24: the packing result is carried into /booking/new (truck type, packed weight and volume).
// BOOK-14: the packing cost uses the route distance when both ends are known; 100 km only as a labelled fallback.

const tata407: TruckType = { id: 'uuid-407', name: 'Tata 407', dimensions: { length: 4, width: 1.8, height: 1.8 }, capacity: 2500, costPerKm: 18 }

const items: SaleOrderItem[] = [
    { id: 'a', name: 'Carton A', length: 50, width: 40, height: 30, weight: 20, quantity: 3, fragile: false, stackable: true } as SaleOrderItem,
    { id: 'b', name: 'Crate B', length: 100, width: 100, height: 100, weight: 400, quantity: 2, fragile: false, stackable: true } as SaleOrderItem,
]

const box = (itemId: string, w: number, h: number, d: number) => ({ id: `${itemId}-${w}`, x: 0, y: 0, z: 0, width: w, height: h, depth: d, color: '#000', label: itemId, itemId })

const rec = (overrides: Partial<TruckRecommendation> = {}): TruckRecommendation => ({
    truck: tata407,
    itemsFit: 4,
    totalItems: 5,
    volumeUtilization: 10,
    weightUtilization: 20,
    estimatedCost: 1800,
    // three cartons and one crate packed; the second crate did not fit
    packedBoxes: [box('a', 0.5, 0.3, 0.4), box('a', 0.5, 0.3, 0.4), box('a', 0.5, 0.3, 0.4), box('b', 1, 1, 1)],
    unfitItems: ['Crate B #2'],
    ...overrides,
})

describe('catalogCodeForTruck', () => {
    it('matches the catalog by name, ignoring case and spaces', () => {
        expect(catalogCodeForTruck(tata407, BUILTIN_TRUCK_CATALOG)).toBe('tata_407')
        expect(catalogCodeForTruck({ ...tata407, name: ' eicher 14FT ' }, BUILTIN_TRUCK_CATALOG)).toBe('eicher_14ft')
    })

    it('otherwise picks the smallest catalog truck that carries the payload, or null', () => {
        expect(catalogCodeForTruck({ ...tata407, name: 'My custom truck', capacity: 5000 }, BUILTIN_TRUCK_CATALOG)).toBe('eicher_17ft')
        expect(catalogCodeForTruck({ ...tata407, name: 'Giant', capacity: 90000 }, BUILTIN_TRUCK_CATALOG)).toBeNull()
    })
})

describe('packingBookingDraft', () => {
    it('counts only the packed boxes and keeps the truck type and route', () => {
        const draft = packingBookingDraft(rec(), items, BUILTIN_TRUCK_CATALOG, { origin: 'Delhi', destination: 'Jaipur' })
        expect(draft.vehicleType).toBe('tata_407')
        expect(draft.weightKg).toBe(460) // 3 x 20 + 1 x 400, not the unpacked crate
        expect(draft.volumeM3).toBeCloseTo(1.18, 2) // 3 x 0.06 + 1
        expect(draft.packedCount).toBe(4)
        expect(draft.unfitCount).toBe(1)
        expect(draft.truckName).toBe('Tata 407')
        expect(draft.origin).toBe('Delhi')
        expect(draft.destination).toBe('Jaipur')
        expect(draft.goodsDescription).toBe('4 packages from packing plan')
    })
})

describe('packingCostEstimate', () => {
    it('uses the estimated road distance when both cities are known', () => {
        const est = packingCostEstimate(18, 'Delhi', 'Jaipur')
        expect(est.basis).toBe('route')
        expect(est.km).toBeGreaterThan(250)
        expect(est.km).toBeLessThan(450)
        expect(est.amount).toBe(Math.round(18 * est.km!))
        expect(est.label).toBe(`Est. cost (${est.km} km)`)
    })

    it('falls back to a labelled per 100 km figure', () => {
        for (const [o, d] of [['', 'Jaipur'], ['Delhi', 'Atlantis'], ['Delhi', 'Delhi']]) {
            const est = packingCostEstimate(18, o, d)
            expect(est).toEqual({ amount: 1800, basis: 'per_100_km', km: null, label: 'Est. cost per 100 km' })
        }
    })
})
