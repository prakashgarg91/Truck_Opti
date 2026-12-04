// Pure outstanding and ageing report for agency vendor bills and driver advances: no React, no network, no clock reads.
// `asOf` is passed in (an ISO calendar day, India). Money is integer paise throughout.
//
// Which bills count: only status 'open' or 'part_paid' with a positive balance. 'paid' and 'cancelled' are excluded,
// and a balance is always amount_paise - paid_paise (never negative).
//
// Ageing: the bill date is the age origin (there is no vendor credit-terms column). Days old = asOf - bill date.
// A bill dated after asOf (clock skew) counts as 0 days old, never as negative. Buckets are inclusive:
// 0-30, 31-60, 61-90, and 90+ means 91 days or more.
//
// Driver advances: an advance is outstanding while its status is 'open' and amount_paise - recovered_paise > 0.
// Advances are not aged here: the brief asks for a total, and recovery timing is the owner's decision.

export type PayableAgeBucket = 'days0to30' | 'days31to60' | 'days61to90' | 'days90plus'

/** Bucket order for every table and summary card. */
export const PAYABLE_AGE_BUCKETS: readonly PayableAgeBucket[] = ['days0to30', 'days31to60', 'days61to90', 'days90plus']

export interface PayableBillInput {
  id: string
  vendor_id: string
  bill_date: string
  amount_paise: number
  paid_paise: number
  status: string
}

export interface PayableVendorInput {
  id: string
  name: string
}

export interface PayableAdvanceInput {
  id: string
  driver_id: string
  amount_paise: number
  recovered_paise: number
  status: string
}

export interface PayablesVendorRow {
  vendorId: string
  vendorName: string
  openBills: number
  outstandingPaise: number
  buckets: Record<PayableAgeBucket, number>
}

export interface PayablesReport {
  asOf: string
  /** Vendors with money owed, largest balance first. */
  rows: PayablesVendorRow[]
  totals: { openBills: number; outstandingPaise: number; buckets: Record<PayableAgeBucket, number> }
  /** Open bills whose bill date could not be read; excluded from every total. */
  skippedBills: number
}

export interface DriverAdvanceSummary {
  openAdvances: number
  outstandingPaise: number
  /** Outstanding per driver id, largest first. */
  byDriver: { driverId: string; outstandingPaise: number; openAdvances: number }[]
}

const OPEN_BILL_STATUSES: ReadonlySet<string> = new Set(['open', 'part_paid'])
const DAY_MS = 86_400_000
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/

const emptyBuckets = (): Record<PayableAgeBucket, number> => ({ days0to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 })

/** Whole days from `fromIso` to `toIso` (positive when `toIso` is later). Null when either day is malformed. */
export function payableDaysBetween(fromIso: string, toIso: string): number | null {
  const a = isoDay(fromIso)
  const b = isoDay(toIso)
  return a === null || b === null ? null : b - a
}

function isoDay(iso: string): number | null {
  const m = ISO_DAY.exec(iso)
  if (m === null) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  // Date.UTC rolls 2026-02-30 over silently, so require an exact round trip.
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== iso) return null
  return Math.round(ms / DAY_MS)
}

/** The bucket for a whole number of days old. Negative values are clamped to 0 (0-30). */
export function payableAgeBucket(daysOld: number): PayableAgeBucket {
  if (daysOld <= 30) return 'days0to30'
  if (daysOld <= 60) return 'days31to60'
  if (daysOld <= 90) return 'days61to90'
  return 'days90plus'
}

const toPaise = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0)

/**
 * Money owed to vendors and its ageing as of `asOf`. Never throws: null or malformed input yields an empty
 * report. Each open bill contributes its whole balance to exactly one bucket, so a vendor's buckets always
 * add up to its outstanding total.
 */
export function payablesReport(input: {
  asOf: string
  bills?: readonly PayableBillInput[] | null
  vendors?: readonly PayableVendorInput[] | null
}): PayablesReport {
  const asOf = typeof input?.asOf === 'string' ? input.asOf : ''
  const nameById = new Map<string, string>()
  for (const v of input?.vendors ?? []) {
    if (v && typeof v.id === 'string' && !nameById.has(v.id)) nameById.set(v.id, typeof v.name === 'string' ? v.name : '')
  }

  const byVendor = new Map<string, PayablesVendorRow>()
  const totals = { openBills: 0, outstandingPaise: 0, buckets: emptyBuckets() }
  let skippedBills = 0

  for (const bill of input?.bills ?? []) {
    if (!bill || typeof bill.id !== 'string' || !OPEN_BILL_STATUSES.has(bill.status)) continue
    const balance = Math.max(0, toPaise(bill.amount_paise) - toPaise(bill.paid_paise))
    if (balance === 0) continue

    const days = asOf === '' ? null : payableDaysBetween(bill.bill_date, asOf)
    if (days === null) {
      skippedBills += 1
      continue
    }
    const bucket = payableAgeBucket(Math.max(0, days))
    const vendorId = typeof bill.vendor_id === 'string' ? bill.vendor_id : ''

    let row = byVendor.get(vendorId)
    if (!row) {
      const name = nameById.get(vendorId)
      row = {
        vendorId,
        vendorName: name && name.trim() !== '' ? name : 'Unknown vendor',
        openBills: 0,
        outstandingPaise: 0,
        buckets: emptyBuckets(),
      }
      byVendor.set(vendorId, row)
    }

    row.openBills += 1
    row.outstandingPaise += balance
    row.buckets[bucket] += balance
    totals.openBills += 1
    totals.outstandingPaise += balance
    totals.buckets[bucket] += balance
  }

  const rows = [...byVendor.values()].sort(
    (a, b) => b.outstandingPaise - a.outstandingPaise || a.vendorName.localeCompare(b.vendorName) || a.vendorId.localeCompare(b.vendorId)
  )
  return { asOf, rows, totals, skippedBills }
}

/** Outstanding driver advances: open advances with money still to recover, in total and per driver. */
export function driverAdvanceSummary(advances: readonly PayableAdvanceInput[] | null | undefined): DriverAdvanceSummary {
  const perDriver = new Map<string, { driverId: string; outstandingPaise: number; openAdvances: number }>()
  let openAdvances = 0
  let outstandingPaise = 0
  for (const a of advances ?? []) {
    if (!a || typeof a.id !== 'string' || a.status !== 'open') continue
    const balance = Math.max(0, toPaise(a.amount_paise) - toPaise(a.recovered_paise))
    if (balance === 0) continue
    const driverId = typeof a.driver_id === 'string' ? a.driver_id : ''
    const row = perDriver.get(driverId) ?? { driverId, outstandingPaise: 0, openAdvances: 0 }
    row.outstandingPaise += balance
    row.openAdvances += 1
    perDriver.set(driverId, row)
    openAdvances += 1
    outstandingPaise += balance
  }
  const byDriver = [...perDriver.values()].sort((a, b) => b.outstandingPaise - a.outstandingPaise || a.driverId.localeCompare(b.driverId))
  return { openAdvances, outstandingPaise, byDriver }
}
