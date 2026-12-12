// Pure fleet care maths and form parsing (TO-150): no React, no network, no clock reads.
// Money is INR rupees (numeric(12,2) in the database). Dates are ISO calendar days (YYYY-MM-DD);
// "today" is always passed in by the caller.

export const PAYMENT_MODES = ['cash', 'card', 'upi', 'fleet_card', 'bank_transfer', 'credit', 'other'] as const
export type PaymentMode = (typeof PAYMENT_MODES)[number]

export const TYRE_EVENTS = ['fit', 'rotate', 'remove', 'puncture', 'retread'] as const
export type TyreEventKind = (typeof TYRE_EVENTS)[number]

export const TYRE_EVENT_LABEL: Record<TyreEventKind, string> = {
  fit: 'Fit to truck',
  rotate: 'Rotate position',
  remove: 'Remove from truck',
  puncture: 'Puncture',
  retread: 'Send for retread',
}

export interface FuelLogLike {
  truckId: string
  filledOn: string
  odometerKm: number
  litres: number
  totalAmount: number
}

export interface TruckFuelStats {
  truckId: string
  fills: number
  /** Plausible segments used for the averages. */
  segments: number
  /** Segments dropped: non-increasing odometer or mileage outside 1 to 15 km per litre. */
  excludedSegments: number
  /** Null when no plausible segment exists yet. */
  kmPerLitre: number | null
  /** Rupees per km over the same segments. Null when no plausible segment exists yet. */
  costPerKm: number | null
}

export const MIN_KM_PER_LITRE = 1
export const MAX_KM_PER_LITRE = 15

const round2 = (n: number): number => Math.round(n * 100) / 100

/**
 * Mileage and fuel cost per km for each truck.
 *
 * Every fill is treated as a full tank. A segment is the distance from the previous fill's
 * odometer to this fill's odometer, and this fill's litres are the litres burnt over it. The
 * first fill of a truck only sets the baseline. Segments outside the plausible mileage band, or
 * with a falling odometer, are excluded and counted, never silently averaged in.
 */
export function truckFuelStats(logs: readonly FuelLogLike[]): TruckFuelStats[] {
  const byTruck = new Map<string, FuelLogLike[]>()
  for (const log of logs) {
    const list = byTruck.get(log.truckId) ?? []
    list.push(log)
    byTruck.set(log.truckId, list)
  }

  const stats: TruckFuelStats[] = []
  for (const [truckId, fills] of byTruck) {
    const ordered = [...fills].sort((a, b) => a.odometerKm - b.odometerKm || a.filledOn.localeCompare(b.filledOn))
    let segments = 0
    let excluded = 0
    let totalKm = 0
    let totalLitres = 0
    let totalCost = 0
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1]
      const cur = ordered[i]
      const km = cur.odometerKm - prev.odometerKm
      const kmPerLitre = cur.litres > 0 ? km / cur.litres : NaN
      if (!(km > 0) || !(kmPerLitre >= MIN_KM_PER_LITRE && kmPerLitre <= MAX_KM_PER_LITRE)) {
        excluded += 1
        continue
      }
      segments += 1
      totalKm += km
      totalLitres += cur.litres
      totalCost += cur.totalAmount
    }
    stats.push({
      truckId,
      fills: ordered.length,
      segments,
      excludedSegments: excluded,
      kmPerLitre: segments > 0 ? round2(totalKm / totalLitres) : null,
      costPerKm: segments > 0 ? round2(totalCost / totalKm) : null,
    })
  }
  return stats.sort((a, b) => a.truckId.localeCompare(b.truckId))
}

export interface TyreEventLike {
  tyreId: string
  event: TyreEventKind
  truckId: string | null
  odometerKm: number | null
  eventOn: string
}

export interface TyreLife {
  tyreId: string
  /** Km run across every completed fit and the current fit so far. */
  lifeKm: number
  /** True while the tyre is fitted on a truck. */
  fitted: boolean
  truckId: string | null
  retreads: number
}

/**
 * Tyre life in km. A fit starts a run at its odometer; a remove ends it at the removal odometer.
 * Rotations keep the same run (the tyre stays on the same truck). A puncture changes nothing.
 * While fitted, life counts up to the last odometer recorded for the tyre. Events must be given in
 * event order (event_on, then the order they were recorded).
 */
export function tyreLifeKm(events: readonly TyreEventLike[]): TyreLife[] {
  const byTyre = new Map<string, TyreEventLike[]>()
  for (const e of events) {
    const list = byTyre.get(e.tyreId) ?? []
    list.push(e)
    byTyre.set(e.tyreId, list)
  }

  const out: TyreLife[] = []
  for (const [tyreId, list] of byTyre) {
    let lifeKm = 0
    let runStart: number | null = null
    let lastOdo: number | null = null
    let truckId: string | null = null
    let fitted = false
    let retreads = 0
    for (const e of list) {
      if (e.odometerKm !== null) lastOdo = e.odometerKm
      if (e.event === 'fit') {
        fitted = true
        truckId = e.truckId
        runStart = e.odometerKm
      } else if (e.event === 'remove') {
        if (runStart !== null && e.odometerKm !== null && e.odometerKm >= runStart) lifeKm += e.odometerKm - runStart
        runStart = null
        fitted = false
        truckId = null
      } else if (e.event === 'retread') {
        retreads += 1
      }
    }
    if (fitted && runStart !== null && lastOdo !== null && lastOdo >= runStart) lifeKm += lastOdo - runStart
    out.push({ tyreId, lifeKm, fitted, truckId, retreads })
  }
  return out.sort((a, b) => a.tyreId.localeCompare(b.tyreId))
}

// ---------------------------------------------------------------------------
// Form parsing. Each parser returns either the typed value or a field-keyed message map.
// ---------------------------------------------------------------------------

export type FieldErrors<K extends string> = Partial<Record<K, string>>
export type ParseResult<V, K extends string> = { ok: true; value: V } | { ok: false; errors: FieldErrors<K> }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function shiftIso(today: string, years: number): string {
  const [y, m, d] = today.split('-').map(Number)
  return `${y - years}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** Checks a date is a real ISO day, not after today, and not more than five years back. */
export function dateError(value: string, today: string): string | null {
  if (!DATE_RE.test(value) || Number.isNaN(Date.parse(value))) return 'Enter a valid date.'
  if (value > today) return 'The date cannot be in the future.'
  if (value < shiftIso(today, 5)) return 'The date cannot be more than 5 years ago.'
  return null
}

/** Up to two decimal places, no sign, no exponent. */
const TWO_DP = /^\d+(\.\d{1,2})?$/

function parseMoney(input: string, max: number): number | null {
  const t = input.trim().replace(/,/g, '')
  if (!TWO_DP.test(t)) return null
  const n = Number(t)
  return n <= max ? n : null
}

export interface FuelFormInput {
  truckId: string
  filledOn: string
  litres: string
  pricePerLitre: string
  totalAmount: string
  odometerKm: string
  station: string
  paymentMode: string
  receiptRef: string
}

export interface FuelLogValue {
  truckId: string
  filledOn: string
  litres: number
  pricePerLitre: number
  totalAmount: number
  odometerKm: number
  station: string | null
  paymentMode: PaymentMode | null
  receiptRef: string | null
}

export function parseFuelForm(input: FuelFormInput, today: string): ParseResult<FuelLogValue, keyof FuelFormInput> {
  const errors: FieldErrors<keyof FuelFormInput> = {}
  if (!input.truckId) errors.truckId = 'Choose a truck.'

  const dateProblem = dateError(input.filledOn, today)
  if (dateProblem) errors.filledOn = dateProblem

  const litres = parseMoney(input.litres, 1000)
  if (litres === null || litres < 1) errors.litres = 'Enter litres between 1 and 1,000.'

  const price = parseMoney(input.pricePerLitre, 10000)
  if (price === null) errors.pricePerLitre = 'Enter a price per litre between 0 and 10,000.'

  const total = parseMoney(input.totalAmount, 10_000_000)
  if (total === null) errors.totalAmount = 'Enter a total between 0 and 1,00,00,000 rupees.'

  const odoText = input.odometerKm.trim().replace(/,/g, '')
  const odometer = /^\d{1,7}$/.test(odoText) ? Number(odoText) : null
  if (odometer === null || odometer >= 10_000_000) errors.odometerKm = 'Enter the odometer reading in whole km.'

  const station = input.station.trim()
  if (station.length > 120) errors.station = 'Keep the station within 120 characters.'
  const receipt = input.receiptRef.trim()
  if (receipt.length > 60) errors.receiptRef = 'Keep the receipt reference within 60 characters.'
  const mode = input.paymentMode.trim()
  if (mode !== '' && !(PAYMENT_MODES as readonly string[]).includes(mode)) errors.paymentMode = 'Choose a valid payment mode.'

  if (Object.keys(errors).length > 0 || litres === null || price === null || total === null || odometer === null) {
    return { ok: false, errors }
  }
  return {
    ok: true,
    value: {
      truckId: input.truckId,
      filledOn: input.filledOn,
      litres,
      pricePerLitre: price,
      totalAmount: total,
      odometerKm: odometer,
      station: station === '' ? null : station,
      paymentMode: mode === '' ? null : (mode as PaymentMode),
      receiptRef: receipt === '' ? null : receipt,
    },
  }
}

export interface TyreAddInput {
  serialNo: string
  brand: string
  size: string
  purchaseDate: string
  cost: string
}

export interface TyreAddValue {
  serialNo: string
  brand: string
  size: string
  purchaseDate: string
  cost: number
}

export function parseTyreAddForm(input: TyreAddInput, today: string): ParseResult<TyreAddValue, keyof TyreAddInput> {
  const errors: FieldErrors<keyof TyreAddInput> = {}
  const serial = input.serialNo.trim()
  if (serial === '') errors.serialNo = 'Enter the tyre serial number.'
  else if (serial.length > 50) errors.serialNo = 'Keep the serial within 50 characters.'
  const brand = input.brand.trim()
  if (brand === '' || brand.length > 60) errors.brand = 'Enter a brand (up to 60 characters).'
  const size = input.size.trim()
  if (size === '' || size.length > 30) errors.size = 'Enter a size (up to 30 characters).'
  const dateProblem = dateError(input.purchaseDate, today)
  if (dateProblem) errors.purchaseDate = dateProblem
  const cost = parseMoney(input.cost, 10_000_000)
  if (cost === null) errors.cost = 'Enter a cost between 0 and 1,00,00,000 rupees.'

  if (Object.keys(errors).length > 0 || cost === null) return { ok: false, errors }
  return { ok: true, value: { serialNo: serial, brand, size, purchaseDate: input.purchaseDate, cost } }
}

export interface TyreEventInput {
  event: string
  truckId: string
  position: string
  odometerKm: string
  eventOn: string
  notes: string
}

export interface TyreEventValue {
  event: TyreEventKind
  truckId: string | null
  position: string | null
  odometerKm: number | null
  eventOn: string
  notes: string | null
}

/** Retread is the only event that needs no truck and no odometer reading. */
export function parseTyreEventForm(input: TyreEventInput, today: string): ParseResult<TyreEventValue, keyof TyreEventInput> {
  const errors: FieldErrors<keyof TyreEventInput> = {}
  if (!(TYRE_EVENTS as readonly string[]).includes(input.event)) errors.event = 'Choose what happened to the tyre.'
  const event = input.event as TyreEventKind
  const retread = event === 'retread'
  if (!retread && !input.truckId) errors.truckId = 'Choose a truck.'
  const position = input.position.trim()
  if ((event === 'fit' || event === 'rotate') && position === '') errors.position = 'Choose the tyre position.'
  else if (position.length > 20) errors.position = 'Keep the position within 20 characters.'
  const odoText = input.odometerKm.trim().replace(/,/g, '')
  let odometer: number | null = null
  if (odoText !== '') {
    odometer = /^\d{1,7}$/.test(odoText) ? Number(odoText) : null
    if (odometer === null || odometer >= 10_000_000) errors.odometerKm = 'Enter the odometer reading in whole km.'
  } else if (!retread) {
    errors.odometerKm = 'Enter the odometer reading in km.'
  }
  const dateProblem = dateError(input.eventOn, today)
  if (dateProblem) errors.eventOn = dateProblem
  const notes = input.notes.trim()
  if (notes.length > 300) errors.notes = 'Keep the notes within 300 characters.'

  if (Object.keys(errors).length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      event,
      truckId: retread ? null : input.truckId,
      position: event === 'fit' || event === 'rotate' ? position : null,
      odometerKm: odometer,
      eventOn: input.eventOn,
      notes: notes === '' ? null : notes,
    },
  }
}

/** Rupees with Indian digit grouping and two decimals, for example 1,23,456.50. */
export function formatRupees(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * #132: litres x price per litre, rounded to paise, as the text the Total box
 * shows. Empty when either value is missing or not a positive number.
 */
export function autoFuelTotal(litres: string, pricePerLitre: string): string {
  const l = Number(litres.trim().replace(/,/g, ''))
  const p = Number(pricePerLitre.trim().replace(/,/g, ''))
  if (!litres.trim() || !pricePerLitre.trim() || !Number.isFinite(l) || !Number.isFinite(p) || l <= 0 || p <= 0) return ''
  // toPrecision trims float noise (33.5 x 94.27 = 3158.0449999...) before rounding half up.
  return (Math.round(Number((l * p).toPrecision(12)) * 100) / 100).toFixed(2)
}
