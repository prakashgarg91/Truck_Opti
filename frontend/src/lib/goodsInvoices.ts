// Goods invoices and e-way bill numbers on a consignment note (GR/LR), #70.
// Pure helpers: no React, no network. The database checks the same rules again
// (agency_consignment_set_goods_invoices); these give the user the reason
// before a round trip and say which invoice and which box is wrong.

/** At most this many invoices on one LR (same limit as the database). */
export const MAX_GOODS_INVOICES = 50

/**
 * Goods worth more than this usually need an e-way bill (CGST rule 138). Some
 * states use a different limit for trips inside the state, so this is a hint,
 * never a block.
 */
export const EWAY_BILL_VALUE_LIMIT_PAISE = 5_000_000

const MAX_VALUE_PAISE = 99_999_999_999_999 // 99,99,99,99,999.99 rupees, NUMERIC(14,2)

export interface GoodsInvoice {
    invoiceNumber: string
    /** YYYY-MM-DD or null. */
    invoiceDate: string | null
    /** Rupees, at most 2 decimals. */
    invoiceValue: number
    /** 12 digits or null. */
    ewayBillNumber: string | null
    packages: number | null
    /**
     * #138: when the e-way bill stops being valid, as an ISO date-time with offset, or null when
     * not recorded. Optional so older callers and reads without the column still type-check.
     */
    ewayValidUntil?: string | null
}

/** One editable row, exactly as typed. */
export interface GoodsInvoiceDraft {
    invoiceNumber: string
    invoiceDate: string
    invoiceValue: string
    ewayBillNumber: string
    packages: string
    /** #138: "YYYY-MM-DDTHH:mm" in India time (a datetime-local value), or ''. */
    ewayValidUntil: string
}

export type GoodsInvoiceField = 'invoice_number' | 'invoice_date' | 'invoice_value' | 'eway_bill_number' | 'packages' | 'eway_valid_until'

export type DraftCheck =
    | { ok: true; invoices: GoodsInvoice[] }
    | { ok: false; index: number; field: GoodsInvoiceField | null; message: string }

export const FIELD_PROBLEMS: Readonly<Record<GoodsInvoiceField, string>> = Object.freeze({
    invoice_number: 'enter the invoice number (up to 40 characters).',
    invoice_date: 'enter a real date that is not in the future.',
    invoice_value: 'enter the goods value in rupees, for example 62500 or 62500.50.',
    eway_bill_number: 'an e-way bill number has 12 digits.',
    packages: 'packages must be a whole number from 1 to 99,999.',
    eway_valid_until: 'enter the e-way bill valid-until date and time, with its e-way bill number.',
})

export function emptyDraft(): GoodsInvoiceDraft {
    return { invoiceNumber: '', invoiceDate: '', invoiceValue: '', ewayBillNumber: '', packages: '', ewayValidUntil: '' }
}

export function draftFromInvoice(invoice: GoodsInvoice): GoodsInvoiceDraft {
    return {
        invoiceNumber: invoice.invoiceNumber,
        invoiceDate: invoice.invoiceDate ?? '',
        invoiceValue: formatRupeesPlain(invoice.invoiceValue),
        ewayBillNumber: invoice.ewayBillNumber ? formatEwayBill(invoice.ewayBillNumber) : '',
        packages: invoice.packages === null ? '' : String(invoice.packages),
        ewayValidUntil: invoice.ewayValidUntil ? isoToIndiaLocal(invoice.ewayValidUntil) ?? '' : '',
    }
}

const INDIA_PARTS = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
})

/** "2026-12-13T23:59" typed in India time -> "2026-12-13T23:59:00+05:30". Null when it is not a real date-time. */
export function indiaLocalToIso(local: string): string | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local.trim())
    if (!m) return null
    const [, y, mo, d, h, mi] = m
    if (!isRealDate(`${y}-${mo}-${d}`) || Number(h) > 23 || Number(mi) > 59) return null
    return `${y}-${mo}-${d}T${h}:${mi}:00+05:30`
}

/** An ISO instant -> "YYYY-MM-DDTHH:mm" in India time, for a datetime-local box. Null when unreadable. */
export function isoToIndiaLocal(iso: string): string | null {
    const t = Date.parse(iso)
    if (Number.isNaN(t)) return null
    const parts = Object.fromEntries(INDIA_PARTS.formatToParts(new Date(t)).map((p) => [p.type, p.value]))
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

/** "13 Dec 2026, 11:59 PM" in India time; the input unchanged when unreadable. */
export function formatValidUntil(iso: string): string {
    const local = isoToIndiaLocal(iso)
    if (!local) return iso
    const [date, time] = local.split('T')
    const [h, mi] = time.split(':').map(Number)
    const hour12 = h % 12 === 0 ? 12 : h % 12
    return `${formatInvoiceDate(date)}, ${hour12}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** Warn this many hours before an e-way bill on the road stops being valid (#138). */
export const EWAY_EXPIRY_WARNING_HOURS = 12

export type EwayExpiry = 'expired' | 'soon' | 'ok'

/** Whether an e-way bill valid until `iso` has expired at `now`, expires within 12 hours, or is fine. */
export function ewayExpiry(iso: string, now: Date | number = Date.now()): EwayExpiry | null {
    const until = Date.parse(iso)
    if (Number.isNaN(until)) return null
    const nowMs = typeof now === 'number' ? now : now.getTime()
    if (until <= nowMs) return 'expired'
    return until - nowMs <= EWAY_EXPIRY_WARNING_HOURS * 3_600_000 ? 'soon' : 'ok'
}

/** Consignment states in which the goods are on the road and an e-way bill must be valid. */
export const EWAY_ON_ROAD_STATES: ReadonlySet<string> = new Set(['picked_up', 'in_transit'])

/** The most urgent e-way bill problem on one LR's invoices, or null when none expires soon. */
export function worstEwayExpiry(invoices: GoodsInvoice[], now: Date | number = Date.now()): { level: 'expired' | 'soon'; invoice: GoodsInvoice } | null {
    let soon: GoodsInvoice | null = null
    for (const inv of invoices) {
        if (!inv.ewayBillNumber || !inv.ewayValidUntil) continue
        const level = ewayExpiry(inv.ewayValidUntil, now)
        if (level === 'expired') return { level, invoice: inv }
        if (level === 'soon' && (!soon || Date.parse(inv.ewayValidUntil) < Date.parse(soon.ewayValidUntil ?? ''))) soon = inv
    }
    return soon ? { level: 'soon', invoice: soon } : null
}

/** "1234 5678-9012" -> "123456789012". Spaces and hyphens are dropped; anything else is kept for the check. */
export function normaliseEwayBill(raw: string): string {
    return raw.replace(/[\s-]/g, '')
}

export function isEwayBillNumber(value: string): boolean {
    return /^[0-9]{12}$/.test(value)
}

/** "123456789012" -> "1234 5678 9012". Other text is returned as is. */
export function formatEwayBill(value: string): string {
    return isEwayBillNumber(value) ? `${value.slice(0, 4)} ${value.slice(4, 8)} ${value.slice(8)}` : value
}

/** "62,500.5" -> 6250050 paise. Null for blank, negative, >2 decimals or too large. Zero is allowed. */
export function goodsValueToPaise(input: string): number | null {
    const cleaned = input.trim().replace(/,/g, '')
    const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(cleaned)
    if (!match) return null
    const paise = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
    return paise <= MAX_VALUE_PAISE ? paise : null
}

/** Rupees as a number to plain text without grouping: 62500.5 -> "62500.50", 18000 -> "18000". */
export function formatRupeesPlain(rupees: number): string {
    const paise = Math.round(rupees * 100)
    const whole = Math.floor(paise / 100)
    const rest = paise % 100
    return rest === 0 ? String(whole) : `${whole}.${String(rest).padStart(2, '0')}`
}

/** Rupees in Indian grouping: 6250050 paise -> "₹62,500.50", 1800000 -> "₹18,000". */
export function formatRupeesFromPaise(paise: number): string {
    const whole = Math.floor(paise / 100)
    const rest = paise % 100
    const grouped = whole.toLocaleString('en-IN')
    return rest === 0 ? `₹${grouped}` : `₹${grouped}.${String(rest).padStart(2, '0')}`
}

export function rupeesToPaiseExact(rupees: number): number {
    return Math.round(rupees * 100)
}

function isRealDate(value: string): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
    if (!m) return false
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
}

/**
 * Checks every row and turns it into what the database takes. `todayIndia` is the
 * calendar date in India (YYYY-MM-DD): an invoice cannot be dated after it.
 * Rows left completely blank are dropped.
 */
export function checkDrafts(drafts: GoodsInvoiceDraft[], todayIndia: string): DraftCheck {
    const filled = drafts.filter(
        (d) =>
            d.invoiceNumber.trim() || d.invoiceDate.trim() || d.invoiceValue.trim() || d.ewayBillNumber.trim() || d.packages.trim() || d.ewayValidUntil.trim()
    )
    if (filled.length > MAX_GOODS_INVOICES) {
        return { ok: false, index: MAX_GOODS_INVOICES + 1, field: null, message: `An LR can carry up to ${MAX_GOODS_INVOICES} invoices.` }
    }
    const numbers = new Set<string>()
    const ewbs = new Set<string>()
    const invoices: GoodsInvoice[] = []
    for (let i = 0; i < filled.length; i++) {
        const d = filled[i]
        const index = drafts.indexOf(d) + 1
        const bad = (field: GoodsInvoiceField, message = FIELD_PROBLEMS[field]) =>
            ({ ok: false, index, field, message: `Invoice ${index}: ${message}` }) as const

        const invoiceNumber = d.invoiceNumber.trim()
        if (!invoiceNumber || invoiceNumber.length > 40) return bad('invoice_number')
        if (numbers.has(invoiceNumber.toLowerCase())) return bad('invoice_number', 'this invoice number is already on this LR.')
        numbers.add(invoiceNumber.toLowerCase())

        const date = d.invoiceDate.trim()
        if (date && (!isRealDate(date) || date > todayIndia || date < '2000-01-01')) return bad('invoice_date')

        const paise = goodsValueToPaise(d.invoiceValue)
        if (paise === null) return bad('invoice_value')

        const ewb = normaliseEwayBill(d.ewayBillNumber)
        if (ewb && !isEwayBillNumber(ewb)) return bad('eway_bill_number')
        if (ewb && ewbs.has(ewb)) return bad('eway_bill_number', 'this e-way bill number is already on this LR.')
        if (ewb) ewbs.add(ewb)

        const pk = d.packages.trim()
        let packages: number | null = null
        if (pk) {
            if (!/^\d{1,5}$/.test(pk) || Number(pk) < 1) return bad('packages')
            packages = Number(pk)
        }

        const untilRaw = d.ewayValidUntil.trim()
        let ewayValidUntil: string | null = null
        if (untilRaw) {
            ewayValidUntil = indiaLocalToIso(untilRaw)
            if (!ewb || !ewayValidUntil || untilRaw.slice(0, 10) < '2000-01-01') return bad('eway_valid_until')
        }

        invoices.push({
            invoiceNumber,
            invoiceDate: date || null,
            invoiceValue: paise / 100,
            ewayBillNumber: ewb || null,
            packages,
            // Only present when recorded, so invoices without it keep their old shape.
            ...(ewayValidUntil ? { ewayValidUntil } : {}),
        })
    }
    return { ok: true, invoices }
}

/** True when the invoice is above the e-way bill value and has no e-way bill number. */
export function missingEwayBill(invoice: GoodsInvoice): boolean {
    return !invoice.ewayBillNumber && rupeesToPaiseExact(invoice.invoiceValue) > EWAY_BILL_VALUE_LIMIT_PAISE
}

export interface GoodsSummary {
    count: number
    totalPaise: number
    /** Null when no invoice has a package count. */
    packages: number | null
}

export function summariseInvoices(invoices: GoodsInvoice[]): GoodsSummary {
    let totalPaise = 0
    let packages: number | null = null
    for (const inv of invoices) {
        totalPaise += rupeesToPaiseExact(inv.invoiceValue)
        if (inv.packages !== null) packages = (packages ?? 0) + inv.packages
    }
    return { count: invoices.length, totalPaise, packages }
}

/** "30 Nov 2026" for "2026-11-30"; other text unchanged. */
export function formatInvoiceDate(value: string): string {
    if (!isRealDate(value)) return value
    const [y, m, d] = value.split('-').map(Number)
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    return `${d} ${months[m - 1]} ${y}`
}

// #138: the list behind the e-way bill warnings on Tracking and Consignments.
export interface EwayExpiryAlert {
  consignmentId: string
  grNumber: string
  level: 'expired' | 'soon'
  invoice: GoodsInvoice
}

/** Most urgent first: expired before expiring soon, then the earliest valid-until. */
export function ewayExpiryAlerts(
  consignments: { id: string; gr_number: string; status: string }[],
  invoices: Map<string, GoodsInvoice[]>,
  now: number = Date.now()
): EwayExpiryAlert[] {
  const alerts: EwayExpiryAlert[] = []
  for (const c of consignments) {
    if (!EWAY_ON_ROAD_STATES.has(c.status)) continue
    const worst = worstEwayExpiry(invoices.get(c.id) ?? [], now)
    if (worst) alerts.push({ consignmentId: c.id, grNumber: c.gr_number, level: worst.level, invoice: worst.invoice })
  }
  return alerts.sort(
    (a, b) =>
      (a.level === b.level ? 0 : a.level === 'expired' ? -1 : 1) ||
      Date.parse(a.invoice.ewayValidUntil ?? '') - Date.parse(b.invoice.ewayValidUntil ?? '')
  )
}
