// Issue #134: tyre positions as fixed codes on a truck diagram, so staff stop typing them in
// different ways. First drafted in Lovable, then adapted here. Pure functions, no React.
// Codes stay within the 20 characters that the tyre_events position column allows. Older free-text
// positions (for example "RR2") are not codes here; they still display and save as typed.

export type AxleLayoutId = '6W' | '10W' | '12W' | '14W' | '16W'

export interface TyrePosition {
  code: string
  label: string
  axle: string
  side: 'L' | 'R' | 'C'
}

/**
 * Single-tyre front axles and dual-tyre rear axles for each wheel count (front axles x 2 + rear axles x 4
 * road wheels). Every layout also has one spare, which is not counted in the wheel number.
 */
const AXLES: Record<AxleLayoutId, { front: number; rear: number }> = {
  '6W': { front: 1, rear: 1 },
  '10W': { front: 1, rear: 2 },
  '12W': { front: 2, rear: 2 },
  '14W': { front: 1, rear: 3 },
  '16W': { front: 2, rear: 3 },
}

export const AXLE_LAYOUTS: readonly AxleLayoutId[] = ['6W', '10W', '12W', '14W', '16W']

export const AXLE_LAYOUT_LABEL: Record<AxleLayoutId, string> = {
  '6W': '6 wheels',
  '10W': '10 wheels',
  '12W': '12 wheels',
  '14W': '14 wheels',
  '16W': '16 wheels',
}

const REAR_TYRES = [
  ['LO', 'L', 'left outer'],
  ['LI', 'L', 'left inner'],
  ['RI', 'R', 'right inner'],
  ['RO', 'R', 'right outer'],
] as const

export function positionsFor(layout: AxleLayoutId): TyrePosition[] {
  const { front, rear } = AXLES[layout]
  const result: TyrePosition[] = []
  for (let n = 1; n <= front; n++) {
    for (const side of ['L', 'R'] as const) {
      const sideWord = side === 'L' ? 'left' : 'right'
      result.push({
        code: `F${n === 1 ? '' : n}${side}`,
        label: n === 1 ? `Front ${sideWord}` : `Front axle ${n}, ${sideWord}`,
        axle: `Front axle ${n}`,
        side,
      })
    }
  }
  for (let n = 1; n <= rear; n++) {
    for (const [suffix, side, words] of REAR_TYRES) {
      result.push({ code: `R${n}${suffix}`, label: `Rear axle ${n}, ${words}`, axle: `Rear axle ${n}`, side })
    }
  }
  result.push({ code: 'SP', label: 'Spare', axle: 'Spare', side: 'C' })
  return result
}

const ALL_POSITIONS = positionsFor('16W')
const BY_CODE = new Map(ALL_POSITIONS.map((p) => [p.code, p]))

export function isKnownPositionCode(code: string): boolean {
  return BY_CODE.has(code)
}

export function layoutHasCode(layout: AxleLayoutId, code: string): boolean {
  return positionsFor(layout).some((p) => p.code === code)
}

/** The plain label for a known code; any other value comes back unchanged so old entries still show. */
export function labelForCode(code: string): string {
  return BY_CODE.get(code)?.label ?? code
}

/** "Front left (FL)" for a known code, otherwise the value as typed. */
export function describePosition(code: string): string {
  const known = BY_CODE.get(code)
  return known ? `${known.label} (${known.code})` : code
}

/** The smallest layout that holds every known code already fitted on a truck, or null when none is known. */
export function guessLayout(codes: readonly string[]): AxleLayoutId | null {
  const known = codes.filter((code) => BY_CODE.has(code))
  if (known.length === 0) return null
  return AXLE_LAYOUTS.find((layout) => {
    const codesInLayout = new Set(positionsFor(layout).map((p) => p.code))
    return known.every((code) => codesInLayout.has(code))
  }) ?? null
}
