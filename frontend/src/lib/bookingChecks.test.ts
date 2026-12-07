import { describe, expect, it } from 'vitest'
import { BUILTIN_TRUCK_CATALOG } from './truckCatalog'
import { checkWeightForVehicle, localDateInputMin, weightProblem } from './bookingChecks'

// BOOK-15: a booking's weight must fit the chosen truck's payload; the next type up is suggested.
describe('checkWeightForVehicle', () => {
  it('accepts a weight up to the payload', () => {
    expect(checkWeightForVehicle(4000, 'eicher_14ft', BUILTIN_TRUCK_CATALOG)).toEqual({ ok: true })
    expect(checkWeightForVehicle(1, 'tata_ace', BUILTIN_TRUCK_CATALOG)).toEqual({ ok: true })
  })

  it('refuses a weight above the payload and suggests the smallest truck that carries it', () => {
    const r = checkWeightForVehicle(5000, 'eicher_14ft', BUILTIN_TRUCK_CATALOG)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.payloadKg).toBe(4000)
    expect(r.suggestion?.code).toBe('eicher_17ft')
  })

  it('has no suggestion when no truck in the catalog carries the weight', () => {
    const r = checkWeightForVehicle(30000, 'tata_407', BUILTIN_TRUCK_CATALOG)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.suggestion).toBeNull()
  })

  it('does not block an unknown vehicle code (no payload to check against)', () => {
    expect(checkWeightForVehicle(99999, 'custom_trailer', BUILTIN_TRUCK_CATALOG)).toEqual({ ok: true })
  })

  it('weightProblem words the refusal plainly with both labels', () => {
    expect(weightProblem(5000, 'eicher_14ft', BUILTIN_TRUCK_CATALOG)).toBe(
      'Eicher 14ft (4T) carries up to 4T. Choose Eicher 17ft (6T) or a bigger truck.'
    )
    expect(weightProblem(30000, 'tata_407', BUILTIN_TRUCK_CATALOG)).toBe(
      'Tata 407 (2.5T) carries up to 2.5T. No truck type here carries 30T: split the load into more than one booking.'
    )
    expect(weightProblem(100, 'tata_407', BUILTIN_TRUCK_CATALOG)).toBeNull()
  })
})

// BOOK-22: the pickup date minimum is today's LOCAL date, not the UTC date.
describe('localDateInputMin', () => {
  it('uses the local calendar date', () => {
    const d = new Date(2026, 11, 7, 1, 30) // 7 Dec 2026, 01:30 local
    expect(localDateInputMin(d)).toBe('2026-12-07')
  })

  it('pads month and day', () => {
    expect(localDateInputMin(new Date(2027, 0, 5, 23, 59))).toBe('2027-01-05')
  })
})
