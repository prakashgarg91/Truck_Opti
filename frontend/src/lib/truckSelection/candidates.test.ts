import { describe, expect, it } from 'vitest'
import { CATALOG_PAYLOAD_KG, candidateFromAssignableTruck, orderFromJob } from './candidates'
import { rankTrucks } from './scoreTrucks'
import { VEHICLE_TYPES } from '../vehicleLabels'

describe('candidateFromAssignableTruck', () => {
  it('maps a catalog truck with no recorded payload to the printed tonnage (fallback)', () => {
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
      maintenanceBlocked: false,
      capacityKg: 3000,
      volumeCbm: null,
      location: null,
      homeBase: null,
      reservedWindows: [],
      insuranceExpiry: null,
      fitnessExpiry: null,
      pucExpiry: null,
      permitExpiry: null,
    })
  })

  it('uses the recorded payload_kg as capacity and ignores the printed tonnage when it is present', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 'truck-5',
      vehicleType: 'eicher_14ft',
      rcNumber: 'RC-555',
      driverName: 'Vikram',
      payloadKg: 2750,
    })
    expect(candidate.capacityKg).toBe(2750)
  })

  it('treats a zero or non-finite recorded payload as not recorded and falls back to the tonnage', () => {
    for (const payloadKg of [0, -5, Number.NaN, null]) {
      const candidate = candidateFromAssignableTruck({
        truckId: 'truck-6',
        vehicleType: 'eicher_14ft',
        rcNumber: 'RC-666',
        driverName: 'Meera',
        payloadKg,
      })
      expect(candidate.capacityKg, String(payloadKg)).toBe(3000)
    }
  })

  it('a recorded payload rescues a truck whose type has no printed tonnage', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 'truck-7',
      vehicleType: 'tata_ace',
      rcNumber: 'RC-777',
      driverName: 'Asha',
      payloadKg: 750,
    })
    expect(candidate.capacityKg).toBe(750)
  })

  it('leaves capacity unknown for a catalog code with no printed tonnage and no recorded payload', () => {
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

  it('maps an explicitly unavailable truck to inactive and a maintenance-blocked truck to maintenance', () => {
    const base = { truckId: 't', vehicleType: 'eicher_14ft', rcNumber: 'RC', driverName: 'D' }
    expect(candidateFromAssignableTruck({ ...base, isAvailable: false }).status).toBe('inactive')
    const blocked = candidateFromAssignableTruck({ ...base, isAvailable: true, maintenanceBlocked: true })
    expect(blocked.status).toBe('maintenance')
    expect(blocked.maintenanceBlocked).toBe(true)
  })

  it('an unknown availability (null) keeps the truck available rather than inventing an inactive state', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 't',
      vehicleType: 'eicher_14ft',
      rcNumber: 'RC',
      driverName: 'D',
      isAvailable: null,
    })
    expect(candidate.status).toBe('available')
  })

  it('passes insurance and fitness expiry through, and blank dates as not recorded', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 't',
      vehicleType: 'eicher_14ft',
      rcNumber: 'RC',
      driverName: 'D',
      insuranceExpiry: '2027-03-31',
      fitnessExpiry: ' ',
    })
    expect(candidate.insuranceExpiry).toBe('2027-03-31')
    expect(candidate.fitnessExpiry).toBeNull()
  })

  it('passes PUC and permit expiry through, and blank dates as not recorded', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 't',
      vehicleType: 'eicher_14ft',
      rcNumber: 'RC',
      driverName: 'D',
      pucExpiry: '2027-06-30',
      permitExpiry: ' ',
    })
    expect(candidate.pucExpiry).toBe('2027-06-30')
    expect(candidate.permitExpiry).toBeNull()
  })

  it('copies reservation windows so the scorer can exclude a reserved truck', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 't',
      vehicleType: 'eicher_14ft',
      rcNumber: 'RC',
      driverName: 'D',
      reservedWindows: [{ start: '2026-11-05T11:00:00Z', end: '2026-11-05T15:00:00Z' }],
    })
    expect(candidate.reservedWindows).toEqual([{ start: '2026-11-05T11:00:00Z', end: '2026-11-05T15:00:00Z' }])
    const result = rankTrucks(
      orderFromJob({
        weightKg: 1000,
        origin: 'Mumbai',
        destination: 'Pune',
        vehicleType: 'eicher_14ft',
        offeredAt: '2026-11-05T12:00:00Z',
      }),
      [candidate]
    )
    expect(result.ranked).toEqual([])
    expect(result.excluded[0].reasons.join(' ')).toContain('Already reserved')
  })

  it('an expired insurance date from the table excludes the truck through the scorer', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 't',
      vehicleType: 'eicher_14ft',
      rcNumber: 'RC',
      driverName: 'D',
      insuranceExpiry: '2026-11-01',
    })
    const result = rankTrucks(
      orderFromJob({
        weightKg: 1000,
        origin: 'Mumbai',
        destination: 'Pune',
        vehicleType: 'eicher_14ft',
        offeredAt: '2026-11-05T12:00:00Z',
      }),
      [candidate]
    )
    expect(result.excluded[0].reasons.join(' ')).toContain('Insurance expires 2026-11-01')
  })

  it('an expired PUC date from the table excludes the truck through the scorer', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 't',
      vehicleType: 'eicher_14ft',
      rcNumber: 'RC',
      driverName: 'D',
      pucExpiry: '2026-11-01',
    })
    const result = rankTrucks(
      orderFromJob({
        weightKg: 1000,
        origin: 'Mumbai',
        destination: 'Pune',
        vehicleType: 'eicher_14ft',
        offeredAt: '2026-11-05T12:00:00Z',
      }),
      [candidate]
    )
    expect(result.excluded[0].reasons.join(' ')).toContain('PUC expired on 2026-11-01')
  })

  it('an expired permit date from the table excludes the truck through the scorer', () => {
    const candidate = candidateFromAssignableTruck({
      truckId: 't',
      vehicleType: 'eicher_14ft',
      rcNumber: 'RC',
      driverName: 'D',
      permitExpiry: '2026-11-01',
    })
    const result = rankTrucks(
      orderFromJob({
        weightKg: 1000,
        origin: 'Mumbai',
        destination: 'Pune',
        vehicleType: 'eicher_14ft',
        offeredAt: '2026-11-05T12:00:00Z',
      }),
      [candidate]
    )
    expect(result.excluded[0].reasons.join(' ')).toContain('Permit expired on 2026-11-01')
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

  // Finding 2: a job with no schedule also has to clear the plan instant.
  it('with a plan instant, the drop-by is the later of the offer and the plan time plus the trip window', () => {
    const order = orderFromJob(
      { weightKg: 1200, origin: 'Mumbai', destination: 'Pune', vehicleType: '', offeredAt: '2026-11-25T12:00:00Z' },
      '2026-12-01T08:00:00Z'
    )
    expect(order.pickupAt).toBe('2026-11-25T12:00:00Z')
    expect(order.dropBy).toBe('2026-12-02T08:00:00.000Z')
  })

  it('treats a job with no vehicle type as any type', () => {
    expect(
      orderFromJob({ weightKg: 1, origin: 'A', destination: 'B', vehicleType: '', offeredAt: '2026-11-05T12:00:00Z' })
        .requiredType
    ).toBeNull()
  })
})
