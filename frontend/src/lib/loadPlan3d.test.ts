import { describe, expect, it } from 'vitest'
import { MAX_VIEW_UNITS, buildLoadView, loadViewBlocker, type LoadViewLine } from './loadPlan3d'

const BODY = [4.0, 1.8, 1.8] as const // Tata 407 body, metres

const line = (overrides: Partial<LoadViewLine> = {}): LoadViewLine => ({
  orderId: 'O1',
  lineNo: 1,
  label: 'Order SO-1 line 1',
  units: 10,
  unitDimsM: [0.5, 0.4, 0.4],
  weightKg: 100,
  stackable: true,
  fragile: false,
  ...overrides,
})

const overlaps = (a: { x: number; y: number; z: number; width: number; height: number; depth: number }, b: typeof a) =>
  a.x < b.x + b.width - 1e-9 && b.x < a.x + a.width - 1e-9 &&
  a.y < b.y + b.height - 1e-9 && b.y < a.y + a.height - 1e-9 &&
  a.z < b.z + b.depth - 1e-9 && b.z < a.z + a.depth - 1e-9

describe('loadViewBlocker', () => {
  it('needs the body size first', () => {
    expect(loadViewBlocker(undefined, [line({ unitDimsM: undefined })])).toBe('no_body_size')
    expect(loadViewBlocker([4, 0, 1.8], [line()])).toBe('no_body_size')
  })

  it('needs a unit count and a unit size on every line', () => {
    expect(loadViewBlocker(BODY, [line(), line({ lineNo: 2, units: null })])).toBe('weight_counted')
    expect(loadViewBlocker(BODY, [line(), line({ lineNo: 2, unitDimsM: undefined })])).toBe('no_unit_size')
    expect(loadViewBlocker(BODY, [line({ unitDimsM: [0.5, 0, 0.4] })])).toBe('no_unit_size')
  })

  it('is null when everything is known', () => {
    expect(loadViewBlocker(BODY, [line(), line({ lineNo: 2 })])).toBeNull()
  })
})

describe('buildLoadView', () => {
  it('returns null when blocked', () => {
    expect(buildLoadView(undefined, [line()])).toBeNull()
    expect(buildLoadView(BODY, [line({ units: null })])).toBeNull()
  })

  it('places every unit of every line inside the body without overlap', () => {
    const view = buildLoadView(BODY, [line({ units: 12 }), line({ lineNo: 2, label: 'Order SO-1 line 2', units: 8, unitDimsM: [0.3, 0.3, 0.3] })])!
    expect(view.truckDimensions).toEqual({ length: 4, width: 1.8, height: 1.8 })
    expect(view.totalUnits).toBe(20)
    expect(view.triedUnits).toBe(20)
    expect(view.capped).toBe(false)
    expect(view.unplaced).toEqual([])
    expect(view.boxes).toHaveLength(20)
    for (const box of view.boxes) {
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.z).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(4 + 1e-9)
      expect(box.y + box.height).toBeLessThanOrEqual(1.8 + 1e-9)
      expect(box.z + box.depth).toBeLessThanOrEqual(1.8 + 1e-9)
      // Unit sides come back in metres, in some turn of the unit.
      expect([box.width, box.height, box.depth].sort()).toEqual(
        box.label === 'Order SO-1 line 1' ? [0.4, 0.4, 0.5] : [0.3, 0.3, 0.3],
      )
    }
    for (let i = 0; i < view.boxes.length; i += 1) {
      for (let j = i + 1; j < view.boxes.length; j += 1) {
        expect(overlaps(view.boxes[i], view.boxes[j])).toBe(false)
      }
    }
    expect(view.legend.map((l) => [l.label, l.units])).toEqual([
      ['Order SO-1 line 1', 12],
      ['Order SO-1 line 2', 8],
    ])
    expect(view.legend[0].color).not.toBe(view.legend[1].color)
  })

  it('lists units that do not fit the body', () => {
    // 1 m cubes: a 4 x 1.8 x 1.8 body holds 4 of them.
    const view = buildLoadView(BODY, [line({ units: 6, unitDimsM: [1, 1, 1] })])!
    expect(view.boxes).toHaveLength(4)
    expect(view.unplaced).toEqual([{ orderId: 'O1', lineNo: 1, label: 'Order SO-1 line 1', units: 2 }])
  })

  it('counts a part unit as a whole unit', () => {
    const view = buildLoadView(BODY, [line({ units: 2.5 })])!
    expect(view.totalUnits).toBe(3)
    expect(view.boxes).toHaveLength(3)
  })

  it('caps the units it tries, in line order, and says so', () => {
    const view = buildLoadView(BODY, [line({ units: 4, unitDimsM: [0.1, 0.1, 0.1] }), line({ lineNo: 2, label: 'L2', units: 10, unitDimsM: [0.1, 0.1, 0.1] })], 6)!
    expect(view.totalUnits).toBe(14)
    expect(view.triedUnits).toBe(6)
    expect(view.capped).toBe(true)
    expect(view.boxes).toHaveLength(6)
    expect(view.legend.map((l) => [l.lineNo, l.units])).toEqual([
      [1, 4],
      [2, 2],
    ])
    // Units over the cap are not reported as unplaced; they were not tried.
    expect(view.unplaced).toEqual([])
  })

  it('caps at MAX_VIEW_UNITS by default and stays quick', () => {
    const started = performance.now()
    const view = buildLoadView([7.3, 2.3, 2.1], [line({ units: 800, unitDimsM: [0.3, 0.3, 0.3] })])!
    expect(view.triedUnits).toBe(MAX_VIEW_UNITS)
    expect(view.capped).toBe(true)
    expect(view.boxes.length + view.unplaced.reduce((s, u) => s + u.units, 0)).toBe(MAX_VIEW_UNITS)
    expect(performance.now() - started).toBeLessThan(10_000)
  })

  it('gives up quickly on units that do not fit instead of scanning the whole body', () => {
    const started = performance.now()
    // About 95% of a 24 ft body by volume: the extreme-points packer leaves some units out.
    const view = buildLoadView([7.3, 2.3, 2.1], [
      line({ units: 150, unitDimsM: [0.6, 0.4, 0.4] }),
      line({ lineNo: 2, label: 'L2', units: 100, unitDimsM: [0.5, 0.5, 0.5] }),
      line({ lineNo: 3, label: 'L3', units: 250, unitDimsM: [0.3, 0.3, 0.3] }),
    ])!
    expect(view.unplaced.length).toBeGreaterThan(0)
    expect(view.boxes.length + view.unplaced.reduce((s, u) => s + u.units, 0)).toBe(500)
    expect(performance.now() - started).toBeLessThan(10_000)
  })

  it('is deterministic', () => {
    const lines = [line({ units: 30 }), line({ lineNo: 2, label: 'L2', units: 20, unitDimsM: [0.6, 0.3, 0.2] })]
    expect(buildLoadView(BODY, lines)).toEqual(buildLoadView(BODY, lines))
  })
})
