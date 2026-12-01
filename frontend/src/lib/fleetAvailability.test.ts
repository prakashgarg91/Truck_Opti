import { describe, expect, it } from 'vitest'
import type { AssignableTruckRpcRow } from '../services/agencyPortalApi'
import type { TruckCandidate } from './truckSelection/scoreTrucks'
import {
  classifyTrucks,
  type FleetAvailabilitySummary,
  type FleetTruckInput,
  summarise,
} from './fleetAvailability'

/** 2026-12-01T10:00Z: today is 2026-12-01, so today+30 days is 2026-12-31. */
const NOW = '2026-12-01T10:00:00.000Z'

function truck(over: Partial<FleetTruckInput> = {}): FleetTruckInput {
  return { id: 'truck-1', ...over }
}

describe('classifyTrucks', () => {
  it('returns one row per truck in input order, and nothing for empty or missing input', () => {
    expect(classifyTrucks([], NOW, [])).toEqual([])
    expect(classifyTrucks(null, NOW, null)).toEqual([])
    expect(classifyTrucks(undefined, NOW, undefined)).toEqual([])
    expect(classifyTrucks([truck({ id: 'a' }), truck({ id: 'b' })], NOW, []).map((r) => r.truckId)).toEqual(['a', 'b'])
  })

  it('classifies a ready truck as available with its capacity', () => {
    expect(classifyTrucks([truck({ capacityKg: 3000 })], NOW, [])).toEqual([
      {
        truckId: 'truck-1',
        state: 'available',
        reason: 'Ready for dispatch',
        capacityKg: 3000,
        nextFreeAt: null,
        docsExpiringSoon: [],
      },
    ])
  })

  it('accepts TruckCandidate rows (camelCase) and marks a covering reservation reserved', () => {
    const candidate: TruckCandidate = {
      id: 'truck-candidate',
      type: 'tata_407',
      status: 'available',
      capacityKg: 1000,
      reservedWindows: [{ start: '2026-12-01T08:00:00.000Z', end: '2026-12-01T12:00:00.000Z' }],
    }
    const rows = classifyTrucks([candidate], NOW, [])
    expect(rows[0]).toMatchObject({ state: 'reserved', nextFreeAt: '2026-12-01T12:00:00.000Z' })
    expect(rows[0].reason).toBe('Reserved until 2026-12-01T12:00:00.000Z')
    // A Date instance means the same instant as the ISO string.
    expect(classifyTrucks([candidate], new Date(NOW), [])[0].state).toBe('reserved')
  })

  it('accepts AssignableTruckRpcRow rows (snake_case) with the payload as a string', () => {
    const rpc: AssignableTruckRpcRow = {
      truck_id: 'truck-rpc',
      vehicle_type: 'eicher_14ft',
      rc_number: 'MH01AB1234',
      payload_kg: '5000',
      is_available: false,
      maintenance_blocked: false,
      maintenance_blocked_until: null,
      insurance_expiry: '2026-12-15',
      fitness_expiry: null,
      permit_expiry: null,
      puc_expiry: null,
      driver_id: null,
      driver_full_name: null,
      driver_phone: null,
      driver_rating: null,
      reserved_windows: [{ start: '2026-12-05T09:00:00.000Z', end: '2026-12-06T09:00:00.000Z' }],
    }
    // The 12-05 reservation does not cover now, so is_available false decides.
    expect(classifyTrucks([rpc], NOW, [])).toEqual([
      {
        truckId: 'truck-rpc',
        state: 'unavailable',
        reason: 'Truck is inactive',
        capacityKg: 5000,
        nextFreeAt: null,
        docsExpiringSoon: [{ kind: 'insurance', expiry: '2026-12-15' }],
      },
    ])
  })

  it('marks maintenance from the candidate flag, the effective RPC flag or the candidate status', () => {
    expect(classifyTrucks([truck({ maintenanceBlocked: true })], NOW, [])[0].state).toBe('maintenance')
    expect(classifyTrucks([truck({ maintenance_blocked: true })], NOW, [])[0].state).toBe('maintenance')
    expect(classifyTrucks([truck({ status: 'maintenance' })], NOW, [])[0].state).toBe('maintenance')
    const until = classifyTrucks(
      [truck({ maintenance_blocked: true, maintenance_blocked_until: '2026-12-03T18:00:00.000Z' })],
      NOW,
      []
    )[0]
    expect(until.reason).toBe('In maintenance until 2026-12-03T18:00:00.000Z')
  })

  it('blocks on any expired document and lists every expired one in the reason', () => {
    const rows = classifyTrucks(
      [
        truck({ id: 't-ins', insurance_expiry: '2026-11-30' }),
        truck({ id: 't-fit', fitnessExpiry: '2026-10-31' }),
        truck({ id: 't-puc', pucExpiry: '2026-11-01' }),
        truck({ id: 't-permit', permitExpiry: '2025-12-31' }),
        truck({ id: 't-many', pucExpiry: '2026-11-20', permitExpiry: '2026-11-25' }),
      ],
      NOW,
      []
    )
    expect(rows.map((r) => r.state)).toEqual([
      'blocked_documents',
      'blocked_documents',
      'blocked_documents',
      'blocked_documents',
      'blocked_documents',
    ])
    expect(rows[4].reason).toBe('PUC expired 2026-11-20, Permit expired 2026-11-25')
  })

  it('marks a truck on a job when its id is in the busy set, given as a Set or an array', () => {
    expect(classifyTrucks([truck()], NOW, new Set(['truck-1']))[0]).toMatchObject({
      state: 'on_job',
      reason: 'Already on a job',
    })
    expect(classifyTrucks([truck()], NOW, ['truck-1'])[0].state).toBe('on_job')
    expect(classifyTrucks([truck()], NOW, new Set(['other']))[0].state).toBe('available')
  })

  it('treats a reservation as covering now half-open: starting now counts, ending now does not', () => {
    const ended = truck({ reservedWindows: [{ start: '2026-12-01T06:00:00.000Z', end: '2026-12-01T10:00:00.000Z' }] })
    const started = truck({ reservedWindows: [{ start: '2026-12-01T10:00:00.000Z', end: '2026-12-01T15:00:00.000Z' }] })
    expect(classifyTrucks([ended], NOW, [])[0].state).toBe('available')
    expect(classifyTrucks([started], NOW, [])[0]).toMatchObject({
      state: 'reserved',
      nextFreeAt: '2026-12-01T15:00:00.000Z',
    })
  })

  it('reports the latest end when several reservations cover now', () => {
    const two = truck({
      reservedWindows: [
        { start: '2026-12-01T08:00:00.000Z', end: '2026-12-01T12:00:00.000Z' },
        { start: '2026-12-01T09:00:00.000Z', end: '2026-12-02T06:00:00.000Z' },
      ],
    })
    expect(classifyTrucks([two], NOW, [])[0].nextFreeAt).toBe('2026-12-02T06:00:00.000Z')
  })

  it('marks a switched-off truck unavailable from is_available false or candidate status inactive', () => {
    expect(classifyTrucks([truck({ is_available: false })], NOW, [])[0]).toMatchObject({
      state: 'unavailable',
      reason: 'Truck is inactive',
    })
    expect(classifyTrucks([truck({ status: 'inactive' })], NOW, [])[0].state).toBe('unavailable')
  })

  it('applies the priority order maintenance, blocked_documents, on_job, reserved, unavailable, available', () => {
    const base: FleetTruckInput = {
      id: 'truck-all',
      is_available: false,
      maintenance_blocked: true,
      insurance_expiry: '2026-11-01',
      reserved_windows: [{ start: '2026-11-30T00:00:00.000Z', end: '2026-12-02T00:00:00.000Z' }],
    }
    const busy = new Set(['truck-all'])
    const stateOf = (over: Partial<FleetTruckInput>, busyIds: ReadonlySet<string> = busy) =>
      classifyTrucks([{ ...base, ...over }], NOW, busyIds)[0].state
    expect(stateOf({})).toBe('maintenance')
    expect(stateOf({ maintenance_blocked: false })).toBe('blocked_documents')
    expect(stateOf({ maintenance_blocked: false, insurance_expiry: '2027-06-01' })).toBe('on_job')
    const docOk: Partial<FleetTruckInput> = { maintenance_blocked: false, insurance_expiry: '2027-06-01' }
    expect(stateOf(docOk, new Set())).toBe('reserved')
    expect(stateOf({ ...docOk, reserved_windows: [] }, new Set())).toBe('unavailable')
    expect(stateOf({ ...docOk, reserved_windows: [], is_available: true }, new Set())).toBe('available')
  })

  it('keeps a document dated today valid and counts it as expiring soon', () => {
    const rows = classifyTrucks([truck({ insurance_expiry: '2026-12-01', puc_expiry: '2026-12-01' })], NOW, [])
    expect(rows[0].state).toBe('available')
    expect(rows[0].docsExpiringSoon).toEqual([
      { kind: 'insurance', expiry: '2026-12-01' },
      { kind: 'puc', expiry: '2026-12-01' },
    ])
  })

  it('ends the expiring-soon window at 30 days inclusive', () => {
    const rows = classifyTrucks(
      [truck({ id: 'edge-in', insurance_expiry: '2026-12-31' }), truck({ id: 'edge-out', insurance_expiry: '2027-01-01' })],
      NOW,
      []
    )
    expect(rows.map((r) => r.state)).toEqual(['available', 'available'])
    expect(rows[0].docsExpiringSoon).toEqual([{ kind: 'insurance', expiry: '2026-12-31' }])
    expect(rows[1].docsExpiringSoon).toEqual([])
  })

  it('treats null and missing expiries as not recorded: nothing blocks, nothing warns', () => {
    const rows = classifyTrucks(
      [truck({ insuranceExpiry: null, fitnessExpiry: null, pucExpiry: null, permitExpiry: null })],
      NOW,
      []
    )
    expect(rows[0].state).toBe('available')
    expect(rows[0].docsExpiringSoon).toEqual([])
  })

  it('never throws on malformed rows and drops the ones without a usable id', () => {
    const malformed = [null, { id: '   ' }, { truck_id: '' }, 42] as unknown as readonly FleetTruckInput[]
    expect(() => classifyTrucks(malformed, NOW, ['truck-1'])).not.toThrow()
    expect(classifyTrucks(malformed, NOW, ['truck-1'])).toEqual([])
  })

  it('ignores unreadable document dates, payloads and reservation windows instead of guessing', () => {
    const weird = truck({
      insurance_expiry: 'not-a-date',
      reserved_windows: [{ start: 'garbage', end: '2026-12-02T00:00:00.000Z' }, { start: 5, end: 7 }],
      payload_kg: 'nonsense',
    })
    expect(classifyTrucks([weird], NOW, [])[0]).toMatchObject({
      state: 'available',
      capacityKg: null,
      nextFreeAt: null,
      docsExpiringSoon: [],
    })
  })

  it('leaves the reservation and document checks unevaluated when now cannot be parsed', () => {
    const rows = classifyTrucks(
      [
        truck({
          insurance_expiry: '2026-11-01',
          reserved_windows: [{ start: '2026-11-30T00:00:00.000Z', end: '2026-12-02T00:00:00.000Z' }],
        }),
      ],
      'not-a-date',
      []
    )
    expect(rows[0]).toMatchObject({ state: 'available', nextFreeAt: null, docsExpiringSoon: [] })
  })
})

describe('summarise', () => {
  it('returns all-zero counts and zero capacity for no rows', () => {
    const empty: FleetAvailabilitySummary = summarise([])
    expect(empty.counts).toEqual({
      available: 0,
      reserved: 0,
      on_job: 0,
      maintenance: 0,
      blocked_documents: 0,
      unavailable: 0,
    })
    expect(empty.availableCapacityKg).toBe(0)
    expect(summarise(null).availableCapacityKg).toBe(0)
    expect(summarise(undefined).counts.available).toBe(0)
  })

  it('counts each state and sums only the capacity that is available now', () => {
    const rows = classifyTrucks(
      [
        truck({ id: 'a1', capacityKg: 3000 }),
        truck({ id: 'a2', payload_kg: '5000' }),
        truck({ id: 'a3' }), // available, but capacity not recorded adds nothing
        truck({ id: 'r1', reserved_windows: [{ start: '2026-12-01T09:00:00.000Z', end: '2026-12-01T18:00:00.000Z' }] }),
        truck({ id: 'j1' }),
        truck({ id: 'm1', maintenanceBlocked: true }),
        truck({ id: 'd1', insurance_expiry: '2026-11-30' }),
        truck({ id: 'u1', is_available: false }),
      ],
      NOW,
      ['j1']
    )
    expect(summarise(rows).counts).toEqual({
      available: 3,
      reserved: 1,
      on_job: 1,
      maintenance: 1,
      blocked_documents: 1,
      unavailable: 1,
    })
    expect(summarise(rows).availableCapacityKg).toBe(8000)
  })
})
