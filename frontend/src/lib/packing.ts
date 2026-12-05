export interface SaleOrderItem {
  id: string
  name: string
  length: number
  width: number
  height: number
  weight: number
  quantity: number
  fragile: boolean
  stackable: boolean
}

export interface TruckType {
  id: string
  name: string
  dimensions: { length: number; width: number; height: number }
  capacity: number
  costPerKm: number
  available?: number
}

export interface PackedBox {
  id: string
  x: number
  y: number
  z: number
  width: number
  height: number
  depth: number
  color: string
  label: string
  itemId: string
}

export interface TruckRecommendation {
  truck: TruckType
  itemsFit: number
  totalItems: number
  volumeUtilization: number
  weightUtilization: number
  estimatedCost: number
  packedBoxes: PackedBox[]
  unfitItems: string[]
}

export interface PackingResult {
  packed: PackedBox[]
  unpacked: string[]
}

const POSITION_EPSILON = 1e-9

/**
 * Share of a box's base that must rest on the tops of boxes right under it. A box stands either on the
 * floor or on supports covering at least this share of its base; anything less would tip or crush an edge.
 */
export const MIN_SUPPORT_FRACTION = 0.7

/** Tolerance when matching a box's bottom to the tops under it; coordinates are kept to the centimetre. */
const SUPPORT_EPSILON = 1e-6

interface Rotation {
  l: number
  w: number
  h: number
}

interface ItemDimensions {
  length: number
  width: number
  height: number
}

interface ExpandedItem {
  item: SaleOrderItem
  index: number
}

interface SkylinePlacementCandidate {
  x: number
  y: number
  z: number
  rotation: Rotation
}

interface Point3D {
  x: number
  y: number
  z: number
}

interface ExtremePointPlacement {
  point: Point3D
  rotation: Rotation
}

interface ScoredExtremePointPlacement {
  placement: ExtremePointPlacement
  waste: number
  /** Space above the unit that no other unit can use, in cubic metres: set for units that take nothing on top. */
  deadSpace?: number
}

interface ExtremePointPackingAttempt {
  packedBox: PackedBox | null
  nextExtremePoints: Point3D[]
  unpackedLabel?: string
}

interface PackerOptions {
  geneticIterations?: number
  /**
   * Extreme points only: when no extreme point fits a unit, scan the whole body on a 5 cm grid before giving up
   * (default true). The scan can take about a second per unit that does not fit, so callers that place hundreds
   * of units on the main thread turn it off and accept a few more unplaced units.
   */
  gridFallback?: boolean
  onProgress?: (progress: number) => void
  random?: () => number
}

/** Boxes placed so far, and which of them take nothing on top (their unit is fragile or not stackable). */
interface Layout {
  packed: PackedBox[]
  closedTops: Set<PackedBox>
}

interface PackingRuntime {
  truck: TruckType
  items: SaleOrderItem[]
  itemColorIndex: Map<SaleOrderItem, number>
  options: PackerOptions
}

const itemRotationCache = new WeakMap<SaleOrderItem, Rotation[]>()

export const PACKING_COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#14b8a6']

function cmToM(cm: number): number {
  return cm / 100
}

function getVolume(length: number, width: number, height: number): number {
  return length * width * height
}

/**
 * Clears floating-point noise (0.30000000000000004 becomes 0.3) without moving anything: rounds to the
 * micrometre. Rounding to the centimetre moved units with sides like 33.3 cm into the unit below them.
 */
function snapCoordinate(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

function createAxisPositions(limit: number, step: number): number[] {
  if (limit < 0) return []

  const positions: number[] = []
  const stepCount = Math.floor(limit / step)

  for (let index = 0; index <= stepCount; index += 1) {
    positions.push(snapCoordinate(index * step))
  }

  const boundary = snapCoordinate(limit)
  if (positions.length === 0 || Math.abs(positions[positions.length - 1] - boundary) > POSITION_EPSILON) {
    positions.push(boundary)
  }

  return positions
}

function fitsAt(truck: TruckType, packed: PackedBox[], x: number, y: number, z: number, length: number, width: number, height: number): boolean {
  const dimensions = truck.dimensions
  const epsilon = POSITION_EPSILON
  const maxX = x + length
  const maxY = y + height
  const maxZ = z + width

  if (
    maxX > dimensions.length + epsilon ||
    maxY > dimensions.height + epsilon ||
    maxZ > dimensions.width + epsilon
  ) {
    return false
  }

  if (x < 0 || y < 0 || z < 0) return false

  for (const box of packed) {
    const boxX = box.x
    const boxY = box.y
    const boxZ = box.z
    const boxMaxX = boxX + box.width
    const boxMaxY = boxY + box.height
    const boxMaxZ = boxZ + box.depth

    const overlapX = x < boxMaxX - epsilon && maxX > boxX + epsilon
    const overlapY = y < boxMaxY - epsilon && maxY > boxY + epsilon
    const overlapZ = z < boxMaxZ - epsilon && maxZ > boxZ + epsilon

    if (overlapX && overlapY && overlapZ) return false
  }

  return true
}

function takesNothingOnTop(item: SaleOrderItem): boolean {
  return item.fragile || !item.stackable
}

function createLayout(): Layout {
  return { packed: [], closedTops: new Set() }
}

function addToLayout(layout: Layout, box: PackedBox, item: SaleOrderItem): void {
  layout.packed.push(box)
  if (takesNothingOnTop(item)) layout.closedTops.add(box)
}

/**
 * True when a base of length x width at (x, y, z) stands on the floor, or on the tops of boxes right under
 * it that cover at least MIN_SUPPORT_FRACTION of it and none of which takes nothing on top.
 */
function isSupportedAt(layout: Layout, x: number, y: number, z: number, length: number, width: number): boolean {
  if (y <= SUPPORT_EPSILON) return true

  const maxX = x + length
  const maxZ = z + width
  let supportedArea = 0

  for (const box of layout.packed) {
    if (Math.abs(box.y + box.height - y) > SUPPORT_EPSILON) continue
    const overlapX = Math.min(maxX, box.x + box.width) - Math.max(x, box.x)
    const overlapZ = Math.min(maxZ, box.z + box.depth) - Math.max(z, box.z)
    if (overlapX <= SUPPORT_EPSILON || overlapZ <= SUPPORT_EPSILON) continue
    if (layout.closedTops.has(box)) return false
    supportedArea += overlapX * overlapZ
  }

  return supportedArea >= MIN_SUPPORT_FRACTION * length * width - SUPPORT_EPSILON
}

/** True when no placed box rests on a top of length x width at height top (x, z its corner). */
function isTopClearAt(layout: Layout, x: number, top: number, z: number, length: number, width: number): boolean {
  const maxX = x + length
  const maxZ = z + width

  for (const box of layout.packed) {
    if (Math.abs(box.y - top) > SUPPORT_EPSILON) continue
    const overlapX = Math.min(maxX, box.x + box.width) - Math.max(x, box.x)
    const overlapZ = Math.min(maxZ, box.z + box.depth) - Math.max(z, box.z)
    if (overlapX > SUPPORT_EPSILON && overlapZ > SUPPORT_EPSILON) return false
  }

  return true
}

/**
 * A place the box fits (inside the body, clear of other boxes) and stands on firm support. A unit that
 * takes nothing on top also may not slide in under a box already placed, since that box would rest on it.
 */
function canPlaceAt(
  truck: TruckType,
  layout: Layout,
  x: number,
  y: number,
  z: number,
  rotation: Rotation,
  closedTop: boolean,
): boolean {
  return (
    fitsAt(truck, layout.packed, x, y, z, rotation.l, rotation.w, rotation.h) &&
    isSupportedAt(layout, x, y, z, rotation.l, rotation.w) &&
    (!closedTop || isTopClearAt(layout, x, y + rotation.h, z, rotation.l, rotation.w))
  )
}

/**
 * Heights a box can stand at: the floor and every distinct top of a placed box, lowest first, up to limit.
 * A box at any other height would rest on nothing, so grid searches only try these.
 */
function supportLevels(layout: Layout, limit: number): number[] {
  const levels = [0]
  const tops = layout.packed.map(box => box.y + box.height).sort((a, b) => a - b)
  for (const top of tops) {
    if (top > limit + POSITION_EPSILON) break
    if (top - levels[levels.length - 1] > SUPPORT_EPSILON) levels.push(top)
  }
  return limit < -POSITION_EPSILON ? [] : levels
}

function getRotations(length: number, width: number, height: number): Rotation[] {
  return [
    { l: length, w: width, h: height },
    { l: width, w: length, h: height },
    { l: length, w: height, h: width },
    { l: height, w: length, h: width },
    { l: width, w: height, h: length },
    { l: height, w: width, h: length },
  ]
}

function getItemDimensionsInMeters(item: SaleOrderItem): ItemDimensions {
  return {
    length: cmToM(item.length),
    width: cmToM(item.width),
    height: cmToM(item.height),
  }
}

function getRotationsForItemDimensions(dimensions: ItemDimensions): Rotation[] {
  return getRotations(dimensions.length, dimensions.width, dimensions.height)
}

function expandItems(items: SaleOrderItem[]): ExpandedItem[] {
  const expandedItems: ExpandedItem[] = []

  items.forEach(item => {
    for (let index = 0; index < item.quantity; index += 1) {
      expandedItems.push({ item, index })
    }
  })

  return expandedItems
}

function shuffleItems(items: SaleOrderItem[], random: () => number): SaleOrderItem[] {
  const shuffledItems = [...items]

  for (let index = shuffledItems.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1))
      ;[shuffledItems[index], shuffledItems[swapIndex]] = [shuffledItems[swapIndex], shuffledItems[index]]
  }

  return shuffledItems
}

function createItemColorIndex(items: SaleOrderItem[]): Map<SaleOrderItem, number> {
  return new Map(items.map((item, index) => [item, index]))
}

function createPackedBox(itemColorIndex: Map<SaleOrderItem, number>, item: SaleOrderItem, index: number, x: number, y: number, z: number, rotation: Rotation): PackedBox {
  const colorIndex = itemColorIndex.get(item) ?? 0

  return {
    id: `${item.id}-${index}`,
    x: snapCoordinate(x),
    y: snapCoordinate(y),
    z: snapCoordinate(z),
    width: rotation.l,
    height: rotation.h,
    depth: rotation.w,
    color: PACKING_COLORS[colorIndex % PACKING_COLORS.length],
    label: `${item.name.substring(0, 3)}${index + 1}`,
    itemId: item.id,
  }
}

function isBetterSkylineCandidate(candidate: SkylinePlacementCandidate, best: SkylinePlacementCandidate | null): boolean {
  if (!best) return true

  if (candidate.y < best.y - POSITION_EPSILON) return true
  if (candidate.y > best.y + POSITION_EPSILON) return false

  if (candidate.z < best.z - POSITION_EPSILON) return true
  if (candidate.z > best.z + POSITION_EPSILON) return false

  if (candidate.x < best.x - POSITION_EPSILON) return true
  if (candidate.x > best.x + POSITION_EPSILON) return false

  if (candidate.rotation.w > best.rotation.w + POSITION_EPSILON) return true
  if (candidate.rotation.w < best.rotation.w - POSITION_EPSILON) return false

  return candidate.rotation.l < best.rotation.l - POSITION_EPSILON
}

function getItemRotations(item: SaleOrderItem): Rotation[] {
  const cachedRotations = itemRotationCache.get(item)
  if (cachedRotations) {
    return cachedRotations
  }

  // A unit with equal sides has repeated turns (a cube has one); trying a turn twice changes nothing.
  const rotations = getRotationsForItemDimensions(getItemDimensionsInMeters(item)).filter((rotation, index, all) =>
    all.findIndex(other => other.l === rotation.l && other.w === rotation.w && other.h === rotation.h) === index,
  )
  itemRotationCache.set(item, rotations)
  return rotations
}

/**
 * Units that take nothing on top (fragile or not stackable) go after the others, so they cap the stacks
 * instead of taking floor space that other units could have been stacked on.
 */
function compareClosedTopLast(a: SaleOrderItem, b: SaleOrderItem): number {
  return Number(takesNothingOnTop(a)) - Number(takesNothingOnTop(b))
}

function sortSkylineItems(items: SaleOrderItem[]): ExpandedItem[] {
  const expandedItems = expandItems(items)

  expandedItems.sort((a, b) => {
    const volumeA = getVolume(a.item.length, a.item.width, a.item.height)
    const volumeB = getVolume(b.item.length, b.item.width, b.item.height)
    return compareClosedTopLast(a.item, b.item) || volumeB - volumeA
  })

  return expandedItems
}

function sortExtremePointItems(items: SaleOrderItem[]): ExpandedItem[] {
  const expandedItems = expandItems(items)

  expandedItems.sort((a, b) => {
    const volumeA = getVolume(a.item.length, a.item.width, a.item.height)
    const volumeB = getVolume(b.item.length, b.item.width, b.item.height)
    const footprintA = a.item.length * a.item.width
    const footprintB = b.item.length * b.item.width
    const heightA = a.item.height
    const heightB = b.item.height

    const byTop = compareClosedTopLast(a.item, b.item)
    if (byTop !== 0) return byTop
    if (Math.abs(volumeA - volumeB) > 1000) return volumeB - volumeA
    if (heightA !== heightB) return heightA - heightB
    return footprintB - footprintA
  })

  return expandedItems
}

function findBestSkylinePlacementForRotation(
  truck: TruckType,
  layout: Layout,
  rotation: Rotation,
  step: number,
  closedTop: boolean,
): SkylinePlacementCandidate | null {
  const { length, width, height } = truck.dimensions
  const yPositions = supportLevels(layout, height - rotation.h)
  const zPositions = createAxisPositions(width - rotation.w, step)
  const xPositions = createAxisPositions(length - rotation.l, step)
  let bestPlacement: SkylinePlacementCandidate | null = null

  for (const y of yPositions) {
    for (const z of zPositions) {
      for (const x of xPositions) {
        if (canPlaceAt(truck, layout, x, y, z, rotation, closedTop)) {
          const candidate = { x, y, z, rotation }
          if (isBetterSkylineCandidate(candidate, bestPlacement)) {
            bestPlacement = candidate
          }
        }
      }
    }
  }

  return bestPlacement
}

function findBestSkylinePlacement(truck: TruckType, layout: Layout, item: SaleOrderItem): SkylinePlacementCandidate | null {
  const rotations = getItemRotations(item)
  const step = 0.1
  let bestPlacement: SkylinePlacementCandidate | null = null

  for (const rotation of rotations) {
    const candidate = findBestSkylinePlacementForRotation(truck, layout, rotation, step, takesNothingOnTop(item))
    if (candidate && isBetterSkylineCandidate(candidate, bestPlacement)) {
      bestPlacement = candidate
    }
  }

  return bestPlacement
}

function calculatePointWaste(point: Point3D, rotation: Rotation): number {
  const heightWaste = point.y * 5
  const footprintWaste = point.x * 1 + point.z * 1.2
  const rotationEfficiency = (rotation.l * rotation.w) / (Math.max(rotation.l, rotation.w) ** 2)
  return heightWaste + footprintWaste - (rotationEfficiency * 0.5)
}

function selectBetterExtremePointPlacement(
  bestPlacement: ScoredExtremePointPlacement | null,
  candidate: ScoredExtremePointPlacement,
): ScoredExtremePointPlacement {
  if (!bestPlacement) return candidate

  if (candidate.waste < bestPlacement.waste - 0.1) return candidate
  if (bestPlacement.waste < candidate.waste - 0.1) return bestPlacement

  if (candidate.placement.point.y < bestPlacement.placement.point.y - POSITION_EPSILON) return candidate
  if (bestPlacement.placement.point.y < candidate.placement.point.y - POSITION_EPSILON) return bestPlacement

  const candidateFootprint = candidate.placement.rotation.l * candidate.placement.rotation.w
  const bestFootprint = bestPlacement.placement.rotation.l * bestPlacement.placement.rotation.w
  if (candidateFootprint > bestFootprint + POSITION_EPSILON) return candidate
  if (bestFootprint > candidateFootprint + POSITION_EPSILON) return bestPlacement

  return candidate
}

/**
 * For a unit that takes nothing on top, the column above it is lost. Prefer the place and turn that loses
 * the least (high up on a stack, or standing on its smallest face), then the usual waste score.
 */
function selectBetterClosedTopPlacement(
  bestPlacement: ScoredExtremePointPlacement | null,
  candidate: ScoredExtremePointPlacement,
): ScoredExtremePointPlacement {
  if (!bestPlacement) return candidate
  const candidateDead = candidate.deadSpace ?? 0
  const bestDead = bestPlacement.deadSpace ?? 0
  if (candidateDead < bestDead - SUPPORT_EPSILON) return candidate
  if (bestDead < candidateDead - SUPPORT_EPSILON) return bestPlacement
  return selectBetterExtremePointPlacement(bestPlacement, candidate)
}

function findBestExtremePointPlacementForRotation(
  truck: TruckType,
  layout: Layout,
  extremePoints: Point3D[],
  rotation: Rotation,
  closedTop: boolean,
): ScoredExtremePointPlacement | null {
  let bestPlacement: ScoredExtremePointPlacement | null = null
  const select = closedTop ? selectBetterClosedTopPlacement : selectBetterExtremePointPlacement

  for (const point of extremePoints) {
    if (canPlaceAt(truck, layout, point.x, point.y, point.z, rotation, closedTop)) {
      bestPlacement = select(bestPlacement, {
        placement: {
          point: { ...point },
          rotation: { ...rotation },
        },
        waste: calculatePointWaste(point, rotation),
        deadSpace: closedTop ? rotation.l * rotation.w * (truck.dimensions.height - point.y - rotation.h) : undefined,
      })
    }
  }

  return bestPlacement
}

function sortRotationsByHeight(rotations: Rotation[]): Rotation[] {
  return [...rotations].sort((a, b) => {
    if (a.h !== b.h) return a.h - b.h
    const footprintA = a.l * a.w
    const footprintB = b.l * b.w
    return footprintB - footprintA
  })
}

function findBestExtremePointPlacement(
  truck: TruckType,
  layout: Layout,
  extremePoints: Point3D[],
  item: SaleOrderItem,
  gridFallback = true,
): ExtremePointPlacement | null {
  const rotations = getItemRotations(item)
  const sortedRotations = sortRotationsByHeight(rotations)
  const closedTop = takesNothingOnTop(item)
  const select = closedTop ? selectBetterClosedTopPlacement : selectBetterExtremePointPlacement
  let bestPlacement: ScoredExtremePointPlacement | null = null

  for (const rotation of sortedRotations) {
    const candidate = findBestExtremePointPlacementForRotation(truck, layout, extremePoints, rotation, closedTop)
    if (candidate) {
      bestPlacement = select(bestPlacement, candidate)
    }
  }

  if (bestPlacement) return bestPlacement.placement
  if (!gridFallback) return null

  const fallbackStep = 0.05
  const { length, width, height } = truck.dimensions
  // Only the floor and box tops: at any other height a unit would rest on nothing.
  const yPositions = supportLevels(layout, height - 0.01)
  const zPositions = createAxisPositions(width - 0.01, fallbackStep)
  const xPositions = createAxisPositions(length - 0.01, fallbackStep)

  for (const rotation of sortedRotations) {
    for (const y of yPositions) {
      for (const z of zPositions) {
        for (const x of xPositions) {
          if (canPlaceAt(truck, layout, x, y, z, rotation, closedTop)) {
            return { point: { x, y, z }, rotation }
          }
        }
      }
    }
  }

  return null
}

function pointExists(points: Point3D[], target: Point3D): boolean {
  return points.some(point =>
    Math.abs(point.x - target.x) < 0.01 &&
    Math.abs(point.y - target.y) < 0.01 &&
    Math.abs(point.z - target.z) < 0.01,
  )
}

function formatUnpackedItemLabel(item: SaleOrderItem, index: number): string {
  return `${item.name} #${index + 1}`
}

function createExtremePointPackingAttempt(
  itemColorIndex: Map<SaleOrderItem, number>,
  truck: TruckType,
  layout: Layout,
  extremePoints: Point3D[],
  expandedItem: ExpandedItem,
  gridFallback = true,
): ExtremePointPackingAttempt {
  const bestPlacement = findBestExtremePointPlacement(truck, layout, extremePoints, expandedItem.item, gridFallback)

  if (!bestPlacement) {
    return {
      packedBox: null,
      nextExtremePoints: extremePoints,
      unpackedLabel: formatUnpackedItemLabel(expandedItem.item, expandedItem.index),
    }
  }

  return {
    packedBox: createPackedBox(
      itemColorIndex,
      expandedItem.item,
      expandedItem.index,
      bestPlacement.point.x,
      bestPlacement.point.y,
      bestPlacement.point.z,
      bestPlacement.rotation,
    ),
    nextExtremePoints: updateExtremePoints(
      truck,
      layout,
      extremePoints,
      bestPlacement.point,
      bestPlacement.rotation,
      takesNothingOnTop(expandedItem.item),
    ),
  }
}

/**
 * The point dropped straight down onto the highest top under it (or the floor). A unit cannot stand at a
 * point in mid-air, but often can where the point lands.
 */
function dropToSupport(layout: Layout, point: Point3D): Point3D {
  let level = 0
  for (const box of layout.packed) {
    const top = box.y + box.height
    if (
      top > level &&
      top <= point.y + SUPPORT_EPSILON &&
      point.x >= box.x - POSITION_EPSILON && point.x < box.x + box.width - POSITION_EPSILON &&
      point.z >= box.z - POSITION_EPSILON && point.z < box.z + box.depth - POSITION_EPSILON
    ) {
      level = top
    }
  }
  return { x: point.x, y: level, z: point.z }
}

function updateExtremePoints(
  truck: TruckType,
  layout: Layout,
  extremePoints: Point3D[],
  bestPoint: Point3D,
  bestRotation: Rotation,
  closedTop: boolean,
): Point3D[] {
  const { length, width, height } = truck.dimensions
  // A point inside the new box can never take a unit any more (the unit would overlap the box).
  const remainingPoints = extremePoints.filter(point =>
    !(point.x === bestPoint.x && point.y === bestPoint.y && point.z === bestPoint.z) &&
    !(
      point.x >= bestPoint.x - POSITION_EPSILON && point.x < bestPoint.x + bestRotation.l - POSITION_EPSILON &&
      point.y >= bestPoint.y - POSITION_EPSILON && point.y < bestPoint.y + bestRotation.h - POSITION_EPSILON &&
      point.z >= bestPoint.z - POSITION_EPSILON && point.z < bestPoint.z + bestRotation.w - POSITION_EPSILON
    ),
  )

  const besideX = { x: bestPoint.x + bestRotation.l, y: bestPoint.y, z: bestPoint.z }
  const besideZ = { x: bestPoint.x, y: bestPoint.y, z: bestPoint.z + bestRotation.w }
  const newPoints = [
    besideX,
    // Nothing goes on top of a fragile or non-stackable unit, so its top is no place to try.
    ...(closedTop ? [] : [{ x: bestPoint.x, y: bestPoint.y + bestRotation.h, z: bestPoint.z }]),
    besideZ,
  ]
  if (bestPoint.y > SUPPORT_EPSILON) {
    // Beside a box up on a stack there may be nothing to stand on; also try where those points land.
    for (const point of [besideX, besideZ]) {
      const dropped = dropToSupport(layout, point)
      if (dropped.y < point.y - SUPPORT_EPSILON) newPoints.push(dropped)
    }
  }

  for (const point of newPoints) {
    if (point.x < length && point.y < height && point.z < width && !pointExists(remainingPoints, point)) {
      remainingPoints.push(point)
    }
  }

  remainingPoints.sort((a, b) => {
    const wasteA = a.y * 3 + a.x * 1 + a.z * 1.2
    const wasteB = b.y * 3 + b.x * 1 + b.z * 1.2
    return wasteA - wasteB
  })
  return remainingPoints
}

function createPackingRuntime(truck: TruckType, items: SaleOrderItem[], options: PackerOptions = {}): PackingRuntime {
  return { truck, items, itemColorIndex: createItemColorIndex(items), options }
}

function packExpandedItemsWithExtremePoints(runtime: PackingRuntime, expandedItems: ExpandedItem[]): PackingResult {
  const layout = createLayout()
  const unpacked: string[] = []
  let extremePoints: Point3D[] = [{ x: 0, y: 0, z: 0 }]
  // A unit just like one that found no place, tried while nothing has changed, finds none either.
  let failedItem: SaleOrderItem | null = null

  for (const expandedItem of expandedItems) {
    if (expandedItem.item === failedItem) {
      unpacked.push(formatUnpackedItemLabel(expandedItem.item, expandedItem.index))
      continue
    }

    const attempt = createExtremePointPackingAttempt(
      runtime.itemColorIndex,
      runtime.truck,
      layout,
      extremePoints,
      expandedItem,
      runtime.options.gridFallback ?? true,
    )

    if (!attempt.packedBox) {
      unpacked.push(attempt.unpackedLabel ?? formatUnpackedItemLabel(expandedItem.item, expandedItem.index))
      failedItem = expandedItem.item
      continue
    }

    failedItem = null
    addToLayout(layout, attempt.packedBox, expandedItem.item)
    extremePoints = attempt.nextExtremePoints
  }

  return { packed: layout.packed, unpacked }
}

function executePackingStrategy(runtime: PackingRuntime, algorithm: string): PackingResult {
  switch (algorithm) {
    case 'genetic':
      return packGenetic(runtime)
    case 'extreme_points':
      return packExtremePoints(runtime)
    default:
      return packSkylineBL(runtime)
  }
}

function packSkylineBL(runtime: PackingRuntime): PackingResult {
  const layout = createLayout()
  const unpacked: string[] = []
  const expandedItems = sortSkylineItems(runtime.items)
  let failedItem: SaleOrderItem | null = null

  for (const { item, index } of expandedItems) {
    const bestPlacement: SkylinePlacementCandidate | null = item === failedItem ? null : findBestSkylinePlacement(runtime.truck, layout, item)
    failedItem = bestPlacement ? null : item

    if (bestPlacement) {
      addToLayout(layout, createPackedBox(runtime.itemColorIndex, item, index, bestPlacement.x, bestPlacement.y, bestPlacement.z, bestPlacement.rotation), item)
    } else {
      unpacked.push(formatUnpackedItemLabel(item, index))
    }
  }

  return { packed: layout.packed, unpacked }
}

function packExtremePoints(runtime: PackingRuntime): PackingResult {
  return packExpandedItemsWithExtremePoints(runtime, sortExtremePointItems(runtime.items))
}

function packGenetic(runtime: PackingRuntime): PackingResult {
  const iterations = runtime.options.geneticIterations ?? 16
  const random = runtime.options.random ?? Math.random
  let bestResult: PackingResult = { packed: [], unpacked: [] }
  let bestCount = 0

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const shuffledItems = shuffleItems(runtime.items, random)
    const sortedByHeight = [...shuffledItems].sort((a, b) => a.height - b.height)
    const sortedByVolume = [...shuffledItems].sort((a, b) => {
      const volA = getVolume(a.length, a.width, a.height)
      const volB = getVolume(b.length, b.width, b.height)
      return volB - volA
    })

    const variants = [
      { items: shuffledItems, weight: 0.4 },
      { items: sortedByHeight, weight: 0.3 },
      { items: sortedByVolume, weight: 0.3 },
    ].map(variant => ({ ...variant, items: [...variant.items].sort(compareClosedTopLast) }))

    for (const variant of variants) {
      const shuffledExpandedItems = expandItems(variant.items)
      const result = packExpandedItemsWithExtremePoints({ ...runtime, items: variant.items }, shuffledExpandedItems)

      if (result.packed.length > bestCount) {
        bestCount = result.packed.length
        bestResult = result
      }
    }

    runtime.options.onProgress?.(Math.round(((iteration + 1) / iterations) * 100))
  }

  return bestResult
}

function packItemsForTruck(truck: TruckType, items: SaleOrderItem[], algorithm: string, options: PackerOptions = {}): PackingResult {
  return executePackingStrategy(createPackingRuntime(truck, items, options), algorithm)
}

function countTotalItems(items: SaleOrderItem[]): number {
  return items.reduce((sum, item) => sum + item.quantity, 0)
}

function calculatePackedVolume(packedBoxes: PackedBox[]): number {
  return packedBoxes.reduce((sum, box) => sum + box.width * box.height * box.depth, 0)
}

function calculatePackedWeight(items: SaleOrderItem[], packedBoxes: PackedBox[]): number {
  return packedBoxes.reduce((sum, box) => {
    const item = items.find(candidate => candidate.id === box.itemId)
    return sum + (item?.weight ?? 0)
  }, 0)
}

export function createTruckRecommendation(truck: TruckType, items: SaleOrderItem[], result: PackingResult): TruckRecommendation {
  const truckVolume = truck.dimensions.length * truck.dimensions.width * truck.dimensions.height
  const packedVolume = calculatePackedVolume(result.packed)
  const packedWeight = calculatePackedWeight(items, result.packed)

  return {
    truck,
    itemsFit: result.packed.length,
    totalItems: countTotalItems(items),
    volumeUtilization: truckVolume > 0 ? Math.round((packedVolume / truckVolume) * 100) : 0,
    weightUtilization: truck.capacity > 0 ? Math.round((packedWeight / truck.capacity) * 100) : 0,
    estimatedCost: truck.costPerKm * 100,
    packedBoxes: result.packed,
    unfitItems: result.unpacked,
  }
}

function calculateLoadTotals(items: SaleOrderItem[]): { totalVolume: number; totalWeight: number; totalItems: number } {
  return items.reduce(
    (totals, item) => ({
      totalVolume: totals.totalVolume + (item.length * item.width * item.height * item.quantity) / 1000000,
      totalWeight: totals.totalWeight + item.weight * item.quantity,
      totalItems: totals.totalItems + item.quantity,
    }),
    { totalVolume: 0, totalWeight: 0, totalItems: 0 },
  )
}

function shouldEvaluateTruck(truck: TruckType, totals: { totalVolume: number; totalWeight: number }): boolean {
  const truckVolume = truck.dimensions.length * truck.dimensions.width * truck.dimensions.height
  return !(truckVolume < totals.totalVolume * 0.2 || truck.capacity < totals.totalWeight * 0.3)
}

function buildTruckRecommendation(truck: TruckType, items: SaleOrderItem[], algorithm: string, totalItems: number): TruckRecommendation | null {
  const recommendation = createTruckRecommendation(truck, items, packItemsForTruck(truck, items, algorithm))
  if (recommendation.itemsFit === 0) return null
  return {
    ...recommendation,
    totalItems,
  }
}

function sortTruckRecommendations(a: TruckRecommendation, b: TruckRecommendation): number {
  if (a.itemsFit === a.totalItems && b.itemsFit !== b.totalItems) return -1
  if (b.itemsFit === b.totalItems && a.itemsFit !== a.totalItems) return 1
  if (a.itemsFit !== b.itemsFit) return b.itemsFit - a.itemsFit

  if (Math.abs(a.volumeUtilization - b.volumeUtilization) > 10) {
    return b.volumeUtilization - a.volumeUtilization
  }

  return a.estimatedCost - b.estimatedCost
}

export class AdvancedBinPacker {
  constructor(
    private truck: TruckType,
    private items: SaleOrderItem[],
    private algorithm: string,
    private options: PackerOptions = {},
  ) { }

  pack(): PackingResult {
    return packItemsForTruck(this.truck, this.items, this.algorithm, this.options)
  }
}

export function recommendTrucks(items: SaleOrderItem[], algorithm: string, trucks: TruckType[]): TruckRecommendation[] {
  const recommendations: TruckRecommendation[] = []
  const totals = calculateLoadTotals(items)

  for (const truck of trucks) {
    if (!shouldEvaluateTruck(truck, totals)) continue

    const recommendation = buildTruckRecommendation(truck, items, algorithm, totals.totalItems)
    if (recommendation) recommendations.push(recommendation)
  }

  recommendations.sort(sortTruckRecommendations)

  return recommendations.slice(0, 3)
}
