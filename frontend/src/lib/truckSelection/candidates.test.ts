import { describe, expect, it } from 'vitest'
import { CATALOG_PAYLOAD_KG, candidateFromAssignableTruck, orderFromJob } from './candidates'
import { rankTrucks } from './scoreTrucks'
import { VEHICLE_TYPES } from '../vehicleLabels'

describe('candidateFromAssignableTruck', () => {
  it('maps a catalog truck to a candidate with the printed tonnage as capacity', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 'truck-1',
      vehicleType: 'eicher_14ft',
      rcNumber: 'RC-123',
      driverName: 'Ravi Kumar',
    })
    expect(candidate).toEqual({
      id: 'truck-1',
      label: 'Ravi Kumar • RC-123',
      type: 'eicher_14ft',
      status: 'available',
      capacityKg: 3000,
      volumeCbm: null,
      location: null,
      homeBase: null,
      reservedWindows: [],
    })
  })

  it('leaves capacity unknown for a catalog code with no printed tonnage', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 'truck-3',
      vehicleType: 'tata_ace',
      rcNumber: 'RC-789',
      driverName: 'Asha',
    })
    expect(candidate.capacityKg).toBeNull()
  })

  it('treats a blank vehicle type as not recorded', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 'truck-4',
      vehicleType: '   ',
      rcNumber: 'RC-000',
      driverName: 'Bala',
    })
    expect(candidate.type).toBeNull()
    expect(candidate.capacityKg).toBeNull()
  })

  it('has a payload entry for every catalog code that prints a tonnage in its label', () => {
    for (const option of VEHICLE_TYPES) {
      const tonnage = /\((\d+)T\)/.exec(option.label)
      if (tonnage) {
        expect(CATALOG_PAYLOAD_KG[option.code], option.code).toBe(Number(tonnage[1]) * 1000)
      }
    }
  })

  it('an unknown-capacity truck is excluded by the scorer with an explicit reason', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 'truck-3',
      vehicleType: 'tata_ace',
      rcNumber: 'RC-789',
      driverName: 'Asha',
    })
    const result = rankTrucks(
      orderFromJob({
        weightKg: 500,
        origin: 'Mumbai',
        destination: 'Pune',
        vehicleType: 'tata_ace',
        offeredAt: '2026-11-05T12:00:00Z',
      }),
      [candidate]
    )
    expect(result.ranked).toEqual([])
    expect(result.excluded[0].reasons).toEqual([
      'Capacity is not recorded, so the load cannot be confirmed to fit',
    ])
  })
})

describe('orderFromJob', () => {
  it('maps a job to a scorer order using cities, the job type and the offer time', () => {
    expect(
      orderFromJob({
        weightKg: 1200,
        origin: 'Mumbai',
        destination: 'Pune',
        vehicleType: 'eicher_14ft',
        offeredAt: '2026-11-05T12:00:00Z',
      })
    ).toEqual({
      weightKg: 1200,
      volumeCbm: null,
      pickup: { city: 'Mumbai' },
      drop: { city: 'Pune' },
      requiredType: 'eicher_14ft',
      pickupAt: '2026-11-05T12:00:00Z',
      dropBy: null,
    })
  })

  it('treats a job with no vehicle type as any type', () => {
    expect(
      orderFromJob({ weightKg: 1, origin: 'A', destination: 'B', vehicleType: '', offeredAt: '2026-11-05T12:00:00Z' })
        .requiredType
    ).toBeNull()
  })
})
