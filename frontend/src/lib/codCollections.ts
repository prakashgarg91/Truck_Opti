import { formatPaise, optionalRupeesToPaise, rupeesToPaise } from './rupees'

/**
 * Freight terms and cash-on-delivery (#70 to-pay / COD). A RECORD-ONLY ledger: the agency's staff note how the
 * freight is to be paid and what was collected from the consignee and handed over. The platform never holds
 * or moves money. Pure rules only; the database (20261208030000_cod_collections.sql) is the authority.
 */

export const FREIGHT_TERMS = ['paid', 'to_pay', 'tbb'] as const
export type FreightTerms = (typeof FREIGHT_TERMS)[number]

export const FREIGHT_TERMS_LABEL: Record<FreightTerms, string> = {
  paid: 'Paid',
  to_pay: 'To pay',
  tbb: 'To be billed (TBB)',
}

export function isFreightTerms(value: unknown): value is FreightTerms {
  return typeof value === 'string' && (FREIGHT_TERMS as readonly string[]).includes(value)
}

export function freightTermsLabel(value: string | null | undefined): string {
  return isFreightTerms(value) ? FREIGHT_TERMS_LABEL[value] : 'Not set'
}

/** Terms and COD may change only until the goods are picked up (the database refuses terms_locked after that). */
const TERMS_EDITABLE: ReadonlySet<string> = new Set(['created', 'picked_up'])

export function codTermsEditable(status: string | null | undefined): boolean {
  return typeof status === 'string' && TERMS_EDITABLE.has(status)
}

/** A collection counts only once the goods are delivered (or later, closed by the receiver). */
const COLLECTABLE: ReadonlySet<string> = new Set(['delivered', 'receipt_confirmed'])

export function collectionOpen(status: string | null | undefined): boolean {
  return typeof status === 'string' && COLLECTABLE.has(status)
}

export const COLLECTION_MODES = ['cash', 'upi'] as const
export type CollectionMode = (typeof COLLECTION_MODES)[number]

export const COLLECTION_MODE_LABEL: Record<CollectionMode, string> = {
  cash: 'Cash',
  upi: 'UPI',
}

export function isCollectionMode(value: unknown): value is CollectionMode {
  return typeof value === 'string' && (COLLECTION_MODES as readonly string[]).includes(value)
}

export const REFERENCE_MAX = 80
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Today's date in India as YYYY-MM-DD (the database uses the same clock for "future" checks). */
export function todayIst(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** The first day of the current India month, as YYYY-MM-DD. */
export function firstOfMonthIst(now: Date = new Date()): string {
  return `${todayIst(now).slice(0, 8)}01`
}

export interface TermsDraft {
  terms: string
  cod: string
}

export type TermsCheck =
  | { ok: true; terms: FreightTerms; codPaise: number }
  | { ok: false; field: 'terms' | 'cod'; message: string }

export const COD_MESSAGE = 'Enter the COD amount in rupees, up to 2 decimals. Leave it blank for none.'

/** Checks the freight terms and COD before they are sent. A blank COD is zero. */
export function checkTermsDraft(draft: TermsDraft): TermsCheck {
  if (!isFreightTerms(draft.terms)) return { ok: false, field: 'terms', message: 'Choose how the freight is paid.' }
  const codPaise = optionalRupeesToPaise(draft.cod)
  if (codPaise === null) return { ok: false, field: 'cod', message: COD_MESSAGE }
  return { ok: true, terms: draft.terms, codPaise }
}

export interface CollectionDraft {
  amount: string
  mode: string
  date: string
  reference: string
  /** COD still to collect on this LR (cod_amount_paise minus what is already recorded). */
  remainingPaise: number
  /** Today in India, YYYY-MM-DD. A collection cannot be dated later. */
  today: string
}

export type CollectionCheck =
  | { ok: true; amountPaise: number; mode: CollectionMode; date: string; reference: string | null }
  | { ok: false; field: 'amount' | 'mode' | 'date' | 'reference'; message: string }

/** Checks one collection before it is recorded. The amount may not exceed what is still due. */
export function checkCollectionDraft(draft: CollectionDraft): CollectionCheck {
  const amountPaise = rupeesToPaise(draft.amount)
  if (amountPaise === null) return { ok: false, field: 'amount', message: 'Enter the amount received in rupees, up to 2 decimals.' }
  if (amountPaise > draft.remainingPaise) {
    return {
      ok: false,
      field: 'amount',
      message:
        draft.remainingPaise > 0
          ? `Only ${formatPaise(draft.remainingPaise)} is still due on this LR.`
          : 'Nothing is due on this LR. The COD is already collected or there is no COD.',
    }
  }
  if (!isCollectionMode(draft.mode)) return { ok: false, field: 'mode', message: 'Choose cash or UPI.' }
  if (!ISO_DATE.test(draft.date) || draft.date > draft.today) {
    return { ok: false, field: 'date', message: 'Choose the date the money was received, not a later date.' }
  }
  const reference = draft.reference.trim()
  if (reference.length > REFERENCE_MAX) {
    return { ok: false, field: 'reference', message: `The reference can be up to ${REFERENCE_MAX} characters.` }
  }
  return { ok: true, amountPaise, mode: draft.mode, date: draft.date, reference: reference || null }
}

export interface DepositDraft {
  amount: string
  date: string
  reference: string
  /** Sum of the collections ticked for this deposit, in paise. */
  selectedPaise: number
  today: string
}

export type DepositCheck =
  | { ok: true; depositedPaise: number; date: string; reference: string | null }
  | { ok: false; field: 'selection' | 'amount' | 'date' | 'reference'; message: string }

/** A deposit must cover the ticked collections exactly: no partial deposits and no surplus. */
export function checkDepositDraft(draft: DepositDraft): DepositCheck {
  if (draft.selectedPaise <= 0) return { ok: false, field: 'selection', message: 'Tick at least one collection to deposit.' }
  const depositedPaise = rupeesToPaise(draft.amount)
  if (depositedPaise === null) return { ok: false, field: 'amount', message: 'Enter the amount handed over in rupees, up to 2 decimals.' }
  if (depositedPaise !== draft.selectedPaise) {
    return {
      ok: false,
      field: 'amount',
      message: `The ticked collections total ${formatPaise(draft.selectedPaise)}. The deposit must match that exactly.`,
    }
  }
  if (!ISO_DATE.test(draft.date) || draft.date > draft.today) {
    return { ok: false, field: 'date', message: 'Choose the date the cash was handed over, not a later date.' }
  }
  const reference = draft.reference.trim()
  if (reference.length > REFERENCE_MAX) {
    return { ok: false, field: 'reference', message: `The reference can be up to ${REFERENCE_MAX} characters.` }
  }
  return { ok: true, depositedPaise, date: draft.date, reference: reference || null }
}

/** Sum of paise values. Non-finite or negative entries are treated as zero. */
export function sumPaise(values: readonly number[]): number {
  return values.reduce((total, v) => total + (Number.isFinite(v) && v > 0 ? v : 0), 0)
}

/** Plain-language label for a reconciliation variance (expected minus collected minus deposited). */
export function varianceLabel(variancePaise: number): string {
  if (variancePaise > 0) return `${formatPaise(variancePaise)} still to collect`
  if (variancePaise < 0) return `${formatPaise(-variancePaise)} over-collected`
  return 'Settled'
}

export const COD_ERROR_MESSAGES: Record<string, string> = {
  forbidden_scope: 'Your staff role cannot do this. Ask the agency owner to change your access.',
  not_found: 'This LR was not found. Reload the page and try again.',
  version_conflict: 'This LR changed while you were editing. Reload it and try again.',
  terms_locked: 'The freight terms are fixed now that the goods are on the way.',
  invalid_terms: 'Choose how the freight is paid.',
  invalid_amount: 'Enter an amount greater than zero.',
  invalid_mode: 'Choose cash or UPI.',
  invalid_date: 'Enter a valid date.',
  future_date: 'The date cannot be later than today.',
  reference_too_long: `The reference can be up to ${REFERENCE_MAX} characters.`,
  not_delivered: 'A collection can be recorded once the goods are delivered.',
  over_collection: 'That is more than the COD still due on this LR.',
  idempotency_key_reused: 'This request was already used for something else. Reload and try again.',
  no_collections: 'Tick at least one collection to deposit.',
  too_many_collections: 'Deposit at most 500 collections at a time.',
  duplicate_collection: 'A collection was ticked twice. Reload and try again.',
  collection_not_found: 'One of the collections was not found. Reload and try again.',
  already_deposited: 'One of the collections was already deposited. Reload and try again.',
  amount_mismatch: 'The ticked collections do not total the amount handed over.',
  invalid_range: 'Choose a valid date range, from the earlier day to the later day.',
  range_too_long: 'Choose a range of one year or less.',
}

export function codErrorMessage(code: string | undefined | null, fallback: string): string {
  return code && Object.prototype.hasOwnProperty.call(COD_ERROR_MESSAGES, code) ? COD_ERROR_MESSAGES[code] : fallback
}
