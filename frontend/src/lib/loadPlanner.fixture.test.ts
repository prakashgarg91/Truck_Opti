import { describe, expect, it } from 'vitest'
import { planLoads, type OrderLine, type Truck } from './loadPlanner'
import { loadFreight, type FreightSite, type FreightTariff } from './loadFreight'
import { buildLoadView, type LoadViewBox, type LoadViewLine } from './loadPlan3d'
import { MIN_SUPPORT_FRACTION } from './packing'

// Roadmap #67 "Done when": a 50-line day plans well under 10 s and every load that has a truck gets a
// cost from the client's rate card. The fixture is generated here from a fixed seed, so it is the same
// on every run.

/** Small linear congruential generator: deterministic, no Math.random. */
function seeded(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

type Route = { agreementId: string; pickup: string; drop: string; pickupCity: string; dropCity: string }

const ROUTES: Route[] = [
  { agreementId: 'ag-alpha', pickup: 'site-narela', drop: 'site-jaipur', pickupCity: 'Delhi', dropCity: 'Jaipur' },
  { agreementId: 'ag-alpha', pickup: 'site-narela', drop: 'site-lucknow', pickupCity: 'Delhi', dropCity: 'Lucknow' },
  { agreementId: 'ag-beta', pickup: 'site-chakan', drop: 'site-nashik', pickupCity: 'Pune', dropCity: 'Nashik' },
  { agreementId: 'ag-beta', pickup: 'site-chakan', drop: 'site-surat', pickupCity: 'Pune', dropCity: 'Surat' },
  { agreementId: 'ag-gamma', pickup: 'site-hosur', drop: 'site-chennai', pickupCity: 'Hosur', dropCity: 'Chennai' },
]

const SITES = new Map<string, FreightSite>()
for (const r of ROUTES) {
  SITES.set(r.pickup, { label: r.pickup, city: r.pickupCity })
  SITES.set(r.drop, { label: r.drop, city: r.dropCity })
}

// Catalog bodies and payloads (truckCatalog BUILTIN_TRUCK_CATALOG).
const TRUCK_TYPES = [
  { type: 'tata_407', kg: 2500, body: [4.0, 1.8, 1.8] as const },
  { type: 'eicher_17ft', kg: 6000, body: [5.18, 2.1, 2.1] as const },
  { type: 'bharatbenz_24ft', kg: 9000, body: [7.3, 2.3, 2.1] as const },
]

function buildFixture() {
  const rand = seeded(67)
  const lines: OrderLine[] = []
  const agreementByOrder = new Map<string, string>()
  const unitsByLine = new Map<string, number>()
  for (let i = 0; i < 50; i += 1) {
    const route = ROUTES[i % ROUTES.length]
    const orderId = `SO-${String(Math.floor(i / 2) + 1).padStart(3, '0')}-${i % ROUTES.length}`
    agreementByOrder.set(orderId, route.agreementId)
    const units = 5 + Math.floor(rand() * 60)
    const dims = [0.3 + Math.round(rand() * 5) / 10, 0.3 + Math.round(rand() * 3) / 10, 0.2 + Math.round(rand() * 3) / 10] as const
    const unitKg = 5 + Math.round(rand() * 25)
    unitsByLine.set(`${orderId}#${(i % 2) + 1}`, units)
    lines.push({
      orderId,
      lineNo: (i % 2) + 1,
      weightKg: units * unitKg,
      volumeM3: units * dims[0] * dims[1] * dims[2],
      unitDimsM: dims,
      pickupSite: route.pickup,
      dropSite: route.drop,
      pickupTo: `2026-12-0${1 + (i % 5)}T10:00:00.000Z`,
      stackable: rand() > 0.15,
      fragile: rand() > 0.85,
    })
  }

  const trucks: Truck[] = []
  const typeByTruck = new Map<string, string>()
  for (let i = 0; i < 30; i += 1) {
    const t = TRUCK_TYPES[i % TRUCK_TYPES.length]
    const truckId = `T-${String(i + 1).padStart(2, '0')}`
    typeByTruck.set(truckId, t.type)
    trucks.push({
      truckId,
      label: `${t.type} ${truckId}`,
      capacityKg: t.kg,
      capacityM3: t.body[0] * t.body[1] * t.body[2] * 0.85,
      bodyDimsM: t.body,
      available: true,
    })
  }

  // Each client has a per-tonne rate for its 24 ft trucks on every route and a per-trip rate for any vehicle.
  const tariffs: FreightTariff[] = ROUTES.flatMap((r, i) => [
    {
      agreementId: r.agreementId, originLabel: r.pickupCity, destinationLabel: r.dropCity, vehicleType: 'bharatbenz_24ft',
      rateBasis: 'per_tonne' as const, rateAmount: 1800 + i * 100, effectiveFrom: '2026-01-01', effectiveTo: null,
    },
    {
      agreementId: r.agreementId, originLabel: r.pickupCity, destinationLabel: r.dropCity, vehicleType: null,
      rateBasis: 'per_trip' as const, rateAmount: 9000 + i * 1000, effectiveFrom: '2026-01-01', effectiveTo: null,
    },
  ])

  return { lines, trucks, typeByTruck, agreementByOrder, tariffs, unitsByLine }
}

describe('daily dispatch plan fixture (50 lines)', () => {
  it('plans 50 lines well under 10 s and prices every load that has a truck', () => {
    const fixture = buildFixture()
    expect(fixture.lines).toHaveLength(50)

    const started = performance.now()
    const plan = planLoads(fixture.lines, fixture.trucks)
    const costs = plan.loads.map((load) =>
      loadFreight({
        tariffs: fixture.tariffs,
        agreementIds: load.lines.map((l) => fixture.agreementByOrder.get(l.orderId) as string),
        pickup: SITES.get(load.pickupSite),
        drop: SITES.get(load.dropSite),
        vehicleType: fixture.typeByTruck.get(load.truckId) ?? null,
        totalKg: load.totalKg,
        asOf: '2026-12-04',
      }),
    )
    const elapsedMs = performance.now() - started

    // "Well under 10 s": the plan and its costs take a small share of it.
    expect(elapsedMs).toBeLessThan(2_000)

    // Every line is accounted for once, and with 30 trucks free every line finds one.
    expect(plan.unmet).toEqual([])
    const placed = plan.loads.flatMap((load) => load.lines.map((l) => `${l.orderId}#${l.lineNo}`))
    expect(new Set(placed).size).toBe(50)

    expect(plan.loads.length).toBeGreaterThan(0)
    for (const [i, load] of plan.loads.entries()) {
      const truck = fixture.trucks.find((t) => t.truckId === load.truckId)!
      expect(load.totalKg).toBeLessThanOrEqual(truck.capacityKg)
      if (load.totalM3 !== undefined) expect(load.totalM3).toBeLessThanOrEqual((truck.capacityM3 ?? Infinity) + 1e-9)
      const cost = costs[i]
      expect(cost.kind, `load on ${load.truckId} has no cost`).toBe('priced')
      if (cost.kind === 'priced') expect(cost.amount).toBeGreaterThan(0)
    }

    // Deterministic: the same fixture gives the same plan.
    expect(planLoads(buildFixture().lines, buildFixture().trucks)).toEqual(plan)
  })
})

type Problems = { floating: string[]; underSupported: string[]; onClosedTop: string[] }

const GAP = 1e-6

/** Area two boxes share seen from above (x along the body, z across it). */
function footprintOverlap(a: LoadViewBox, b: LoadViewBox): number {
  const dx = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const dz = Math.min(a.z + a.depth, b.z + b.depth) - Math.max(a.z, b.z)
  return dx > GAP && dz > GAP ? dx * dz : 0
}

/**
 * Checks a stacking on its own, from the boxes alone: every box stands on the floor or on the tops of
 * boxes right under it covering at least MIN_SUPPORT_FRACTION of its base, and no box rests on a unit
 * whose line is fragile or non-stackable.
 */
function stackingProblems(boxes: readonly LoadViewBox[], closedTop: (box: LoadViewBox) => boolean): Problems {
  const problems: Problems = { floating: [], underSupported: [], onClosedTop: [] }
  for (const box of boxes) {
    if (box.y <= GAP) continue
    let supported = 0
    let onClosed = false
    for (const under of boxes) {
      if (under === box || Math.abs(under.y + under.height - box.y) > GAP) continue
      const area = footprintOverlap(box, under)
      if (area === 0) continue
      supported += area
      if (closedTop(under)) onClosed = true
    }
    const share = supported / (box.width * box.depth)
    if (supported === 0) problems.floating.push(box.id)
    else if (share < MIN_SUPPORT_FRACTION - GAP) problems.underSupported.push(box.id)
    if (onClosed) problems.onClosedTop.push(box.id)
  }
  return problems
}

describe('3D stacking of every fixture load', () => {
  it('stands every unit on the floor or on enough support, and nothing on fragile or non-stackable units', () => {
    const fixture = buildFixture()
    const plan = planLoads(fixture.lines, fixture.trucks)
    let units = 0
    let placed = 0
    let unplaced = 0
    const totals = { floating: 0, underSupported: 0, onClosedTop: 0 }
    const where: string[] = []

    for (const load of plan.loads) {
      const truck = fixture.trucks.find((t) => t.truckId === load.truckId)!
      const lines: LoadViewLine[] = load.lines.map((l) => ({
        orderId: l.orderId,
        lineNo: l.lineNo,
        label: `${l.orderId} line ${l.lineNo}`,
        units: fixture.unitsByLine.get(`${l.orderId}#${l.lineNo}`)!,
        unitDimsM: l.unitDimsM,
        weightKg: l.weightKg,
        stackable: l.stackable,
        fragile: l.fragile,
      }))
      const view = buildLoadView(truck.bodyDimsM, lines)!
      expect(view.capped).toBe(false)
      units += view.totalUnits
      placed += view.boxes.length
      const left = view.unplaced.reduce((sum, u) => sum + u.units, 0)
      unplaced += left
      // Nothing is dropped silently: every unit tried is either shown or listed as not placed.
      expect(view.boxes.length + left).toBe(view.triedUnits)

      // Box item ids are the index of the line in the order given to buildLoadView.
      const closedTop = (box: LoadViewBox) => {
        const line = lines[Number(box.itemId)]
        return line.fragile || !line.stackable
      }
      const problems = stackingProblems(view.boxes, closedTop)
      totals.floating += problems.floating.length
      totals.underSupported += problems.underSupported.length
      totals.onClosedTop += problems.onClosedTop.length
      if (problems.floating.length + problems.underSupported.length + problems.onClosedTop.length > 0) {
        where.push(`${load.truckId}: floating ${problems.floating.join(',')}; low ${problems.underSupported.join(',')}; on closed ${problems.onClosedTop.length}`)
      }
    }

    // 16 loads, 1,777 units in all; none of them is over the view cap.
    expect(plan.loads).toHaveLength(16)
    expect(units).toBe(1777)
    expect(placed + unplaced).toBe(units)
    expect(totals, where.join('\n')).toEqual({ floating: 0, underSupported: 0, onClosedTop: 0 })
  })
})
