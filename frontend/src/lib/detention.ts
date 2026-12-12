import { rupeesToPaise } from './rupees'

/**
 * Detention (#136): the time a truck waits at a pickup or a drop beyond the client's free hours, charged per hour or
 * per day. The figures here are a record for the agency's own billing; the platform does not take or move money.
 */

export type DetentionUnit = 'hour' | 'day'
export type StopKind = 'pickup' | 'drop'

export interface DetentionTerms {
  freeHours: number
  ratePaise: number
  unit: DetentionUnit
}

export interface StopTimes {
  arrivedAt: string | null
  releasedAt: string | null
}

export interface StopCharge {
  /** Minutes between arrival and release; null until both are recorded. */
  waitedMinutes: number | null
  /** Minutes beyond the free time. */
  chargeableMinutes: number
  /** Whole hours or days charged (always rounded up). */
  units: number
  amountPaise: number
}

export const FREE_HOURS_MAX = 72
export const RATE_PAISE_MAX = 10_000_000

export function isDetentionUnit(value: unknown): value is DetentionUnit {
  return value === 'hour' || value === 'day'
}

/** Terms from the server's three columns; null unless all three are set and valid. */
export function termsFrom(freeHours: unknown, ratePaise: unknown, unit: unknown): DetentionTerms | null {
  const free = typeof freeHours === 'string' ? Number(freeHours) : freeHours
  const rate = typeof ratePaise === 'string' ? Number(ratePaise) : ratePaise
  if (typeof free !== 'number' || !Number.isFinite(free) || free < 0) return null
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 1) return null
  if (!isDetentionUnit(unit)) return null
  return { freeHours: free, ratePaise: rate, unit }
}

/** Minutes between two instants, or null when either is missing, unreadable or out of order. */
export function minutesBetween(fromIso: string | null, toIso: string | null): number | null {
  if (!fromIso || !toIso) return null
  const a = Date.parse(fromIso)
  const b = Date.parse(toIso)
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return null
  return Math.floor((b - a) / 60_000)
}

/** The detention charge of one stop. Nothing is charged until both times and the terms exist. */
export function stopCharge(times: StopTimes, terms: DetentionTerms | null): StopCharge {
  const waited = minutesBetween(times.arrivedAt, times.releasedAt)
  if (waited === null || !terms) return { waitedMinutes: waited, chargeableMinutes: 0, units: 0, amountPaise: 0 }
  const chargeable = Math.max(0, waited - Math.round(terms.freeHours * 60))
  const perUnit = terms.unit === 'hour' ? 60 : 1440
  const units = Math.ceil(chargeable / perUnit)
  return { waitedMinutes: waited, chargeableMinutes: chargeable, units, amountPaise: units * terms.ratePaise }
}

/** "3 h 20 min", "45 min", "1 day 2 h". */
export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes))
  const days = Math.floor(m / 1440)
  const hours = Math.floor((m % 1440) / 60)
  const mins = m % 60
  const parts: string[] = []
  if (days) parts.push(`${days} ${days === 1 ? 'day' : 'days'}`)
  if (hours) parts.push(`${hours} h`)
  if (mins || parts.length === 0) parts.push(`${mins} min`)
  return parts.join(' ')
}

function rupees(paise: number): string {
  const r = Math.floor(paise / 100)
  const p = paise % 100
  return `Rs ${r.toLocaleString('en-IN')}${p ? `.${String(p).padStart(2, '0')}` : ''}`
}

/** "4 free hours, then Rs 500 per hour". */
export function describeTerms(terms: DetentionTerms): string {
  const free = terms.freeHours === 1 ? '1 free hour' : `${terms.freeHours} free hours`
  return `${free}, then ${rupees(terms.ratePaise)} per ${terms.unit}`
}

export interface TermsDraft {
  freeHours: string
  rate: string
  unit: string
}

export type TermsCheck =
  | { ok: true; clear: true }
  | { ok: true; clear: false; terms: DetentionTerms }
  | { ok: false; field: 'freeHours' | 'rate' | 'unit'; message: string }

/** Checks the client's terms before saving. All three blank clears the terms. */
export function checkTermsDraft(draft: TermsDraft): TermsCheck {
  const free = draft.freeHours.trim()
  const rate = draft.rate.trim()
  if (free === '' && rate === '') return { ok: true, clear: true }
  if (!/^\d{1,2}(\.\d)?$/.test(free) || Number(free) > FREE_HOURS_MAX) {
    return { ok: false, field: 'freeHours', message: `Free hours must be between 0 and ${FREE_HOURS_MAX}, with at most one decimal.` }
  }
  const paise = rupeesToPaise(rate)
  if (paise === null || paise > RATE_PAISE_MAX) {
    return { ok: false, field: 'rate', message: 'Detention rate must be between Rs 0.01 and Rs 1,00,000.' }
  }
  if (!isDetentionUnit(draft.unit)) return { ok: false, field: 'unit', message: 'Choose per hour or per day.' }
  return { ok: true, clear: false, terms: { freeHours: Number(free), ratePaise: paise, unit: draft.unit } }
}

const MAX_FUTURE_MS = 10 * 60_000
const MAX_SPAN_MS = 30 * 24 * 3600_000

/** Mirrors the server's checks on one stop's times, so most mistakes are caught before saving. */
export function checkStopTimes(times: StopTimes, now: number = Date.now()): string | null {
  const a = times.arrivedAt ? Date.parse(times.arrivedAt) : null
  const r = times.releasedAt ? Date.parse(times.releasedAt) : null
  if (r !== null && a === null) return 'Enter the arrival time before the release time.'
  if (a !== null && a > now + MAX_FUTURE_MS) return 'The arrival time cannot be in the future.'
  if (r !== null && r > now + MAX_FUTURE_MS) return 'The release time cannot be in the future.'
  if (a !== null && r !== null && r < a) return 'The release time must be after the arrival time.'
  if (a !== null && r !== null && r - a > MAX_SPAN_MS) return 'Arrival and release cannot be more than 30 days apart.'
  return null
}
