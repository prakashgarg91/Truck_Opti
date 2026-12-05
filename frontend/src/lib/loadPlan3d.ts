/**
 * 3D view of one proposed load (roadmap #67). Pure: no I/O, no clock, no randomness.
 *
 * The load planner only checks weight, volume and that one unit fits the body. This adapter expands
 * each line of one load into its units and places them with the existing positional packer
 * (AdvancedBinPacker, extreme points, which is deterministic) inside the truck body, so the page can
 * show a suggested stacking. The packer puts nothing on top of a fragile or non-stackable unit and stands
 * every unit on the floor or on boxes under at least MIN_SUPPORT_FRACTION of its base; units it cannot
 * place that way are listed in unplaced. It is not a loading instruction: the packer turns units any way,
 * and checks neither axle load nor how much weight a unit can carry.
 *
 * Units: the packer takes unit sides in centimetres and the body in metres; this file takes metres
 * for both and converts. Boxes come back in metres, ready for TruckViewer.
 */
import { AdvancedBinPacker, type PackedBox, type SaleOrderItem, type TruckType } from './packing'

/** Most units placed in one view; more would make the view slow to work out and to draw. */
export const MAX_VIEW_UNITS = 500

type Dims = readonly [number, number, number]

export type LoadViewLine = {
  orderId: string
  lineNo: number
  /** What the page calls the line, for example "Order SO-1 line 2". */
  label: string
  /** Units on the line (cartons, pieces); null when the line is counted by weight. */
  units: number | null
  /** Size of one unit in metres (length, width, height), when known. */
  unitDimsM?: Dims
  /** Weight of the whole line in kg. */
  weightKg: number
  stackable: boolean
  fragile: boolean
}

export type LoadViewBlocker = 'no_body_size' | 'weight_counted' | 'no_unit_size'

export type LoadViewBox = PackedBox

export type UnplacedUnits = {
  orderId: string
  lineNo: number
  label: string
  units: number
}

export type LoadViewLegendEntry = {
  orderId: string
  lineNo: number
  label: string
  color: string
  units: number
}

export type LoadView = {
  truckDimensions: { length: number; width: number; height: number }
  boxes: LoadViewBox[]
  /** Units that were tried but did not fit in the body. */
  unplaced: UnplacedUnits[]
  legend: LoadViewLegendEntry[]
  /** Units on all lines of the load. */
  totalUnits: number
  /** Units handed to the packer (at most MAX_VIEW_UNITS). */
  triedUnits: number
  capped: boolean
}

const positive = (n: number | undefined | null): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
const fullDims = (dims: Dims | undefined): dims is Dims => !!dims && dims.length === 3 && dims.every(positive)

/** Whole units on a line; a part unit still takes a place in the truck. */
function unitCount(units: number): number {
  return Math.max(0, Math.ceil(units - 1e-9))
}

/** Why the 3D view cannot be shown for this load, or null when it can. The body size is checked first. */
export function loadViewBlocker(bodyDimsM: Dims | undefined, lines: readonly LoadViewLine[]): LoadViewBlocker | null {
  if (!fullDims(bodyDimsM)) return 'no_body_size'
  if (lines.some((l) => l.units === null)) return 'weight_counted'
  if (lines.some((l) => !fullDims(l.unitDimsM))) return 'no_unit_size'
  return null
}

const M_TO_CM = 100

/**
 * Places the load's units in the body. Lines are taken in the order given; when the load has more than
 * maxUnits units, the units after the first maxUnits are not tried (capped is true).
 * Returns null when loadViewBlocker gives a reason.
 */
export function buildLoadView(
  bodyDimsM: Dims | undefined,
  lines: readonly LoadViewLine[],
  maxUnits: number = MAX_VIEW_UNITS,
): LoadView | null {
  if (loadViewBlocker(bodyDimsM, lines) !== null || !fullDims(bodyDimsM)) return null

  const [length, width, height] = bodyDimsM
  const truck: TruckType = { id: 'load-view', name: 'Truck body', dimensions: { length, width, height }, capacity: 0, costPerKm: 0 }

  const items: SaleOrderItem[] = []
  const tried: { line: LoadViewLine; units: number }[] = []
  let totalUnits = 0
  let room = Math.max(0, Math.floor(maxUnits))
  lines.forEach((line, index) => {
    const count = unitCount(line.units ?? 0)
    totalUnits += count
    const take = Math.min(count, room)
    room -= take
    if (take === 0) return
    const dims = line.unitDimsM as Dims
    tried.push({ line, units: take })
    items.push({
      id: String(index),
      name: line.label,
      length: dims[0] * M_TO_CM,
      width: dims[1] * M_TO_CM,
      height: dims[2] * M_TO_CM,
      weight: count > 0 ? line.weightKg / count : 0,
      quantity: take,
      fragile: line.fragile,
      stackable: line.stackable,
    })
  })
  const triedUnits = tried.reduce((sum, t) => sum + t.units, 0)

  const result = items.length > 0 ? new AdvancedBinPacker(truck, items, 'extreme_points', { gridFallback: false }).pack() : { packed: [], unpacked: [] }

  const placedByItem = new Map<string, number>()
  const colorByItem = new Map<string, string>()
  const boxes: LoadViewBox[] = result.packed.map((box) => {
    placedByItem.set(box.itemId, (placedByItem.get(box.itemId) ?? 0) + 1)
    colorByItem.set(box.itemId, box.color)
    const item = items.find((candidate) => candidate.id === box.itemId)
    return { ...box, label: item ? item.name : box.label }
  })

  const unplaced: UnplacedUnits[] = []
  const legend: LoadViewLegendEntry[] = []
  items.forEach((item, i) => {
    const { line, units } = tried[i]
    const placed = placedByItem.get(item.id) ?? 0
    const color = colorByItem.get(item.id)
    if (color) legend.push({ orderId: line.orderId, lineNo: line.lineNo, label: line.label, color, units: placed })
    if (placed < units) unplaced.push({ orderId: line.orderId, lineNo: line.lineNo, label: line.label, units: units - placed })
  })

  return {
    truckDimensions: { length, width, height },
    boxes,
    unplaced,
    legend,
    totalUnits,
    triedUnits,
    capped: triedUnits < totalUnits,
  }
}
