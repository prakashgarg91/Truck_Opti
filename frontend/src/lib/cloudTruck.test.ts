import { describe, expect, it } from 'vitest'
import { isUsableTruck, mapCloudTruck } from './cloudTruck'
import { AdvancedBinPacker, type SaleOrderItem } from './packing'

// Row exactly as the pilot catalog returns it (metres; NUMERIC as strings).
const TATA_ACE = {
  id: 't1', name: 'Tata Ace',
  length: '2.20', width: '1.50', height: '1.20',
  capacity: '750.00', cost_per_km: '12.00', available: 5,
}

const box = (quantity: number): SaleOrderItem => ({
  id: 'b', name: 'Carton 60x40x40', length: 60, width: 40, height: 40,
  weight: 10, quantity, fragile: false, stackable: true,
})

describe('mapCloudTruck', () => {
  it('keeps catalog metres as metres and coerces string numerics', () => {
    const truck = mapCloudTruck(TATA_ACE)
    expect(truck.dimensions).toEqual({ length: 2.2, width: 1.5, height: 1.2 })
    expect(truck.capacity).toBe(750)
    expect(truck.costPerKm).toBe(12)
    expect(isUsableTruck(truck)).toBe(true)
  })

  it('lets a real carton load fit in a Tata Ace (regression: catalog was divided by 100)', () => {
    const result = new AdvancedBinPacker(mapCloudTruck(TATA_ACE), [box(10)], 'skyline').pack()
    expect(result.packed.length).toBe(10)
    expect(result.unpacked.length).toBe(0)
  })

  it('treats junk values as unusable instead of throwing', () => {
    expect(isUsableTruck(mapCloudTruck({ ...TATA_ACE, length: 'x' }))).toBe(false)
  })
})
