import { describe, expect, it } from 'vitest'
import { AdvancedBinPacker, MIN_SUPPORT_FRACTION, type PackedBox, type PackingResult, type SaleOrderItem, type TruckType } from './packing'

// Stacking rules of the positional packer: a box stands on the floor or on the tops of boxes right
// under it covering at least MIN_SUPPORT_FRACTION of its base, and nothing rests on a fragile or
// non-stackable unit. Units that cannot be placed that way are listed as unpacked, not dropped.

const GAP = 1e-6

const truck = (length: number, width: number, height: number): TruckType => ({
  id: 'test',
  name: 'Test body',
  dimensions: { length, width, height },
  capacity: 0,
  costPerKm: 0,
})

const item = (overrides: Partial<SaleOrderItem> & Pick<SaleOrderItem, 'id'>): SaleOrderItem => ({
  name: overrides.id,
  length: 100,
  width: 100,
  height: 50,
  weight: 10,
  quantity: 1,
  fragile: false,
  stackable: true,
  ...overrides,
})

function seeded(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function footprintOverlap(a: PackedBox, b: PackedBox): number {
  const dx = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const dz = Math.min(a.z + a.depth, b.z + b.depth) - Math.max(a.z, b.z)
  return dx > GAP && dz > GAP ? dx * dz : 0
}

function overlaps(a: PackedBox, b: PackedBox): boolean {
  return footprintOverlap(a, b) > 0 && a.y < b.y + b.height - GAP && b.y < a.y + a.height - GAP
}

/** Every way the result breaks the stacking rules or the body, worked out from the boxes alone. */
function problems(body: TruckType, items: readonly SaleOrderItem[], result: PackingResult): string[] {
  const found: string[] = []
  const closedTop = new Set(items.filter((i) => i.fragile || !i.stackable).map((i) => i.id))
  const total = items.reduce((sum, i) => sum + i.quantity, 0)
  if (result.packed.length + result.unpacked.length !== total) {
    found.push(`${result.packed.length} packed + ${result.unpacked.length} unpacked != ${total}`)
  }
  const { length, width, height } = body.dimensions
  result.packed.forEach((box, i) => {
    if (box.x < -GAP || box.y < -GAP || box.z < -GAP || box.x + box.width > length + GAP || box.y + box.height > height + GAP || box.z + box.depth > width + GAP) {
      found.push(`${box.id} outside the body`)
    }
    for (const other of result.packed.slice(i + 1)) {
      if (overlaps(box, other)) found.push(`${box.id} overlaps ${other.id}`)
    }
    if (box.y <= GAP) return
    let supported = 0
    for (const under of result.packed) {
      if (under === box || Math.abs(under.y + under.height - box.y) > GAP) continue
      const area = footprintOverlap(box, under)
      if (area === 0) continue
      supported += area
      if (closedTop.has(under.itemId)) found.push(`${box.id} rests on ${under.id}, which takes nothing on top`)
    }
    if (supported === 0) found.push(`${box.id} floats at ${box.y} m`)
    else if (supported / (box.width * box.depth) < MIN_SUPPORT_FRACTION - GAP) {
      found.push(`${box.id} rests on ${Math.round((supported / (box.width * box.depth)) * 100)}% of its base`)
    }
  })
  return found
}

const ALGORITHMS = ['extreme_points', 'skyline', 'genetic'] as const

function pack(body: TruckType, items: SaleOrderItem[], algorithm: string, gridFallback?: boolean): PackingResult {
  return new AdvancedBinPacker(body, items, algorithm, { gridFallback, geneticIterations: 3, random: seeded(7) }).pack()
}

describe('packer stacking rules', () => {
  it('needs 70% of a base supported', () => {
    expect(MIN_SUPPORT_FRACTION).toBe(0.7)
  })

  describe.each([
    ['fragile', { fragile: true }],
    ['non-stackable', { stackable: false }],
  ] as const)('a %s unit that fills the floor', (_kind, flags) => {
    // 1 x 1 m floor, 0.9 m high: the base unit (100 x 100 x 50 cm) can only lie flat and covers the whole
    // floor, and the second unit (100 x 100 x 40 cm) would fit on top of it by size alone.
    const body = truck(1, 1, 0.9)

    it.each(ALGORITHMS)('leaves a unit offered on top of it unplaced (%s)', (algorithm) => {
      // The second unit is fragile too, so it is packed after the base and has nowhere to go.
      const items = [item({ id: 'base', height: 50, ...flags }), item({ id: 'top', height: 40, fragile: true })]
      for (const gridFallback of [true, false]) {
        const result = pack(body, items, algorithm, gridFallback)
        expect(problems(body, items, result)).toEqual([])
        expect(result.packed).toHaveLength(1)
        expect(result.unpacked).toHaveLength(1)
        // The genetic search tries several orders, so either unit may be the one that gets the floor.
        if (algorithm !== 'genetic') {
          expect(result.packed.map((b) => b.id)).toEqual(['base-0'])
          expect(result.unpacked).toEqual(['top #1'])
        }
      }
    })

    it.each(ALGORITHMS)('packs an ordinary unit first and puts the %s unit on top of it (%s)', (algorithm) => {
      const items = [item({ id: 'base', height: 50, ...flags }), item({ id: 'top', height: 40 })]
      for (const gridFallback of [true, false]) {
        const result = pack(body, items, algorithm, gridFallback)
        expect(problems(body, items, result)).toEqual([])
        expect(result.unpacked).toEqual([])
        expect(result.packed.find((b) => b.id === 'top-0')!.y).toBe(0)
        expect(result.packed.find((b) => b.id === 'base-0')!.y).toBe(0.4)
      }
    })
  })

  it.each(ALGORITHMS)('puts the second unit beside a fragile unit when the floor has room (%s)', (algorithm) => {
    const body = truck(2, 1, 1)
    const items = [item({ id: 'base', height: 50, fragile: true }), item({ id: 'top', height: 40, stackable: false })]
    const result = pack(body, items, algorithm)
    expect(problems(body, items, result)).toEqual([])
    expect(result.unpacked).toEqual([])
    expect(result.packed.find((b) => b.id === 'top-0')!.y).toBe(0)
    expect(result.packed.find((b) => b.id === 'base-0')!.y).toBe(0)
  })

  it.each(ALGORITHMS)('still stacks ordinary units on each other (%s)', (algorithm) => {
    // Eight 50 cm cubes fill a 1 m cube body only in two layers.
    const body = truck(1, 1, 1)
    const items = [item({ id: 'cube', length: 50, width: 50, height: 50, quantity: 8 })]
    const result = pack(body, items, algorithm)
    expect(problems(body, items, result)).toEqual([])
    expect(result.unpacked).toEqual([])
    expect(result.packed.filter((b) => b.y === 0.5)).toHaveLength(4)
  })

  it('does not hang a box off a smaller one below', () => {
    // A 50 x 100 x 50 cm unit leaves a half-floor shelf. A 100 x 100 x 20 cm unit on it would rest on
    // only half its base, so it goes on the floor next to it instead.
    const body = truck(1.5, 1, 1)
    const items = [item({ id: 'small', length: 50, height: 50 }), item({ id: 'flat', height: 20 })]
    for (const algorithm of ALGORITHMS) {
      for (const gridFallback of [true, false]) {
        const result = pack(body, items, algorithm, gridFallback)
        expect(problems(body, items, result), `${algorithm} ${gridFallback}`).toEqual([])
        expect(result.unpacked, `${algorithm} ${gridFallback}`).toEqual([])
      }
    }
  })

  it.each(ALGORITHMS)('keeps units of sizes off the centimetre grid resting on each other (%s)', (algorithm) => {
    // 33.3 cm cubes: placing them to the centimetre would leave each one sunk 3 mm into the one below.
    const body = truck(1, 1, 1)
    const items = [item({ id: 'cube', length: 33.3, width: 33.3, height: 33.3, quantity: 27 })]
    const result = pack(body, items, algorithm)
    expect(problems(body, items, result)).toEqual([])
    // Skyline tries a 10 cm grid across the floor, so it cannot fit all 27; the others place every one.
    if (algorithm !== 'skyline') expect(result.unpacked).toEqual([])
  })

  it('keeps the rules on mixed random loads, with and without the grid fallback', () => {
    const rand = seeded(2026)
    for (let load = 0; load < 12; load += 1) {
      const body = truck(2 + Math.round(rand() * 20) / 10, 1.2 + Math.round(rand() * 8) / 10, 1 + Math.round(rand() * 10) / 10)
      const items: SaleOrderItem[] = []
      const lines = 2 + Math.floor(rand() * 4)
      for (let l = 0; l < lines; l += 1) {
        items.push(item({
          id: `L${l}`,
          length: 20 + Math.round(rand() * 6) * 10,
          width: 20 + Math.round(rand() * 5) * 10,
          height: 15 + Math.round(rand() * 5) * 10,
          quantity: 3 + Math.floor(rand() * 25),
          fragile: rand() > 0.75,
          stackable: rand() > 0.25,
        }))
      }
      for (const algorithm of ALGORITHMS) {
        for (const gridFallback of [true, false]) {
          const result = pack(body, items, algorithm, gridFallback)
          expect(problems(body, items, result), `load ${load} ${algorithm} grid ${gridFallback}`).toEqual([])
        }
      }
    }
  })

  it.each(ALGORITHMS)('is deterministic (%s)', (algorithm) => {
    const body = truck(2.4, 1.6, 1.4)
    const items = [
      item({ id: 'a', length: 60, width: 40, height: 40, quantity: 20 }),
      item({ id: 'b', length: 50, width: 50, height: 30, quantity: 12, fragile: true }),
      item({ id: 'c', length: 40, width: 30, height: 30, quantity: 18, stackable: false }),
    ]
    expect(pack(body, items, algorithm)).toEqual(pack(body, items, algorithm))
  })
})
