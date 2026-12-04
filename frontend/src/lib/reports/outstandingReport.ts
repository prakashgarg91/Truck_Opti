// Pure outstanding and ageing report for agency invoices: no React, no network, no clock reads.
// `asOf` is passed in (an ISO calendar day, India). Money is integer paise throughout.
//
// Which invoices count: only status 'issued' or 'partly_paid' with a positive balance. 'paid' and
// 'cancelled' are excluded, and a balance is always total_paise - paid_paise (never negative).
// paid_paise is the settled amount: cash received PLUS the TDS the client deducted. TDS is therefore
// counted as settled here without a separate term; tds_paise is not subtracted a second time.
//
// Due date: the invoices table has no due-date column. The invoice date is the IST calendar day of
// created_at, and the due date is that day plus the client's payment_terms_days. A client with no
// terms recorded is aged from the invoice date (0 days) and flagged in the report, not hidden.
//
// Ageing: days past due = asOf - due date (whole days). Negative means not yet due. Buckets are
// inclusive: 0-30, 31-60, 61-90, and 90+ means 91 days or more.

import type { InvoiceClient, InvoiceRow } from '../../services/agencyInvoicesApi'
import { csvDocument, paiseToPlain } from '../accounting/csvSafe'

export type AgeBucket = 'notDue' | 'days0to30' | 'days31to60' | 'days61to90' | 'days90plus'

/** Bucket order for every table and CSV column. */
export const AGE_BUCKETS: readonly AgeBucket[] = ['notDue', 'days0to30', 'days31to60', 'days61to90', 'days90plus']

/** Header row shared by the on-screen table and the CSV, so the two always match. */
export const OUTSTANDING_HEADERS: readonly string[] = [
  'Client',
  'Open invoices',
  'Outstanding (INR)',
  'Not yet due (INR)',
  '0-30 days (INR)',
  '31-60 days (INR)',
  '61-90 days (INR)',
  '90+ days (INR)',
]

const OPEN_STATUSES: ReadonlySet<string> = new Set(['issued', 'partly_paid'])
const DAY_MS = 86_400_000

export interface OutstandingRow {
  clientId: string
  clientName: string
  openInvoices: number
  outstandingPaise: number
  /** Integer paise per bucket. */
  buckets: Record<AgeBucket, number>
  /** True when the client has no payment terms recorded (aged from the invoice date). */
  termsMissing: boolean
}

export interface OutstandingReport {
  asOf: string
  /** Clients with outstanding money, largest balance first. */
  rows: OutstandingRow[]
  totals: { openInvoices: number; outstandingPaise: number; buckets: Record<AgeBucket, number> }
  /** Open invoices that could not be dated (unreadable created_at); excluded from every total. */
  skippedInvoices: number
  /** Number of clients aged without payment terms. */
  clientsWithoutTerms: number
}

export interface OutstandingReportInput {
  asOf: string
  invoices?: readonly InvoiceRow[] | null
  clients?: readonly InvoiceClient[] | null
}

const emptyBuckets = (): Record<AgeBucket, number> => ({ notDue: 0, days0to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 })

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** Whole-day arithmetic on ISO days (UTC clock, no DST in this math). Null when malformed. */
function isoToUtcDays(iso: string): number | null {
  const m = ISO_DAY.exec(iso)
  if (m === null) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  // Date.UTC rolls 2026-13-01 or 2026-02-30 over silently, so require an exact round trip.
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== iso) return null
  return Math.round(ms / DAY_MS)
}

/** An ISO day moved by a whole number of days. Null when the input day is malformed. */
export function addDays(iso: string, days: number): string | null {
  const base = isoToUtcDays(iso)
  if (base === null) return null
  return new Date((base + days) * DAY_MS).toISOString().slice(0, 10)
}

/** Whole days from `fromIso` to `toIso` (positive when `toIso` is later). Null when malformed. */
export function daysBetween(fromIso: string, toIso: string): number | null {
  const a = isoToUtcDays(fromIso)
  const b = isoToUtcDays(toIso)
  return a === null || b === null ? null : b - a
}

/** The bucket for a days-past-due value. Negative is not yet due; 30/31, 60/61, 90/91 are the edges. */
export function ageBucket(daysPastDue: number): AgeBucket {
  if (daysPastDue < 0) return 'notDue'
  if (daysPastDue <= 30) return 'days0to30'
  if (daysPastDue <= 60) return 'days31to60'
  if (daysPastDue <= 90) return 'days61to90'
  return 'days90plus'
}

/** The IST calendar day (YYYY-MM-DD) of a timestamp, or null when it cannot be read. */
export function invoiceDateIst(createdAt: unknown): string | null {
  if (typeof createdAt !== 'string') return null
  const t = Date.parse(createdAt)
  if (!Number.isFinite(t)) return null
  // IST is UTC+05:30 with no DST, so a fixed offset gives the same day as Intl would.
  return new Date(t + 330 * 60_000).toISOString().slice(0, 10)
}

/** Due day = invoice day + terms (0 when terms are missing). Null when the invoice day is malformed. */
export function dueDateFor(invoiceDay: string, termsDays: number | null | undefined): string | null {
  const terms = typeof termsDays === 'number' && Number.isFinite(termsDays) ? Math.max(0, Math.trunc(termsDays)) : 0
  return addDays(invoiceDay, terms)
}

const toPaise = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0)

/**
 * Outstanding money and ageing by client as of `asOf`. Never throws: null or malformed input
 * yields an empty report. Each open invoice contributes its whole balance to exactly one bucket,
 * so a client's buckets always add up to its outstanding total.
 */
export function outstandingReport(input: OutstandingReportInput | null | undefined): OutstandingReport {
  const asOf = typeof input?.asOf === 'string' ? input.asOf : ''
  const clientById = new Map<string, InvoiceClient>()
  for (const c of input?.clients ?? []) {
    if (c && typeof c.id === 'string' && !clientById.has(c.id)) clientById.set(c.id, c)
  }

  const byClient = new Map<string, OutstandingRow>()
  const totals = { openInvoices: 0, outstandingPaise: 0, buckets: emptyBuckets() }
  let skippedInvoices = 0

  for (const inv of input?.invoices ?? []) {
    if (!inv || typeof inv.id !== 'string' || !OPEN_STATUSES.has(inv.status)) continue
    const balance = Math.max(0, toPaise(inv.total_paise) - toPaise(inv.paid_paise))
    if (balance === 0) continue

    const client = typeof inv.client_id === 'string' ? clientById.get(inv.client_id) : undefined
    const invoiceDay = invoiceDateIst(inv.created_at)
    const due = invoiceDay === null ? null : dueDateFor(invoiceDay, client?.payment_terms_days ?? null)
    const daysPastDue = due === null || asOf === '' ? null : daysBetween(due, asOf)
    if (daysPastDue === null) {
      skippedInvoices += 1
      continue
    }

    const clientId = typeof inv.client_id === 'string' ? inv.client_id : ''
    let row = byClient.get(clientId)
    if (!row) {
      row = {
        clientId,
        clientName: client && typeof client.client_name === 'string' && client.client_name.trim() !== '' ? client.client_name : 'Unknown client',
        openInvoices: 0,
        outstandingPaise: 0,
        buckets: emptyBuckets(),
        termsMissing: !client || typeof client.payment_terms_days !== 'number',
      }
      byClient.set(clientId, row)
    }

    const bucket = ageBucket(daysPastDue)
    row.openInvoices += 1
    row.outstandingPaise += balance
    row.buckets[bucket] += balance
    totals.openInvoices += 1
    totals.outstandingPaise += balance
    totals.buckets[bucket] += balance
  }

  const rows = [...byClient.values()].sort(
    (a, b) => b.outstandingPaise - a.outstandingPaise || a.clientName.localeCompare(b.clientName) || a.clientId.localeCompare(b.clientId)
  )
  return {
    asOf,
    rows,
    totals,
    skippedInvoices,
    clientsWithoutTerms: rows.filter((r) => r.termsMissing).length,
  }
}

/** CSV with the same headers as the on-screen table, one row per client, then a TOTAL row. */
export function outstandingReportCsv(report: OutstandingReport): string {
  const cells = (name: string, count: number, outstanding: number, buckets: Record<AgeBucket, number>) => [
    name,
    count,
    paiseToPlain(outstanding),
    ...AGE_BUCKETS.map((b) => paiseToPlain(buckets[b])),
  ]
  const rows = report.rows.map((r) => cells(r.clientName, r.openInvoices, r.outstandingPaise, r.buckets))
  rows.push(cells('TOTAL', report.totals.openInvoices, report.totals.outstandingPaise, report.totals.buckets))
  return csvDocument([...OUTSTANDING_HEADERS], rows)
}
