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
}

/** One editable row, exactly as typed. */
export interface GoodsInvoiceDraft {
    invoiceNumber: string
    invoiceDate: string
    invoiceValue: string
    ewayBillNumber: string
    packages: string
}

export type GoodsInvoiceField = 'invoice_number' | 'invoice_date' | 'invoice_value' | 'eway_bill_number' | 'packages'

export type DraftCheck =
    | { ok: true; invoices: GoodsInvoice[] }
    | { ok: false; index: number; field: GoodsInvoiceField | null; message: string }

export const FIELD_PROBLEMS: Readonly<Record<GoodsInvoiceField, string>> = Object.freeze({
    invoice_number: 'enter the invoice number (up to 40 characters).',
    invoice_date: 'enter a real date that is not in the future.',
    invoice_value: 'enter the goods value in rupees, for example 62500 or 62500.50.',
    eway_bill_number: 'an e-way bill number has 12 digits.',
    packages: 'packages must be a whole number from 1 to 99,999.',
})

export function emptyDraft(): GoodsInvoiceDraft {
    return { invoiceNumber: '', invoiceDate: '', invoiceValue: '', ewayBillNumber: '', packages: '' }
}

export function draftFromInvoice(invoice: GoodsInvoice): GoodsInvoiceDraft {
    return {
        invoiceNumber: invoice.invoiceNumber,
        invoiceDate: invoice.invoiceDate ?? '',
        invoiceValue: formatRupeesPlain(invoice.invoiceValue),
        ewayBillNumber: invoice.ewayBillNumber ? formatEwayBill(invoice.ewayBillNumber) : '',
        packages: invoice.packages === null ? '' : String(invoice.packages),
    }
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
        (d) => d.invoiceNumber.trim() || d.invoiceDate.trim() || d.invoiceValue.trim() || d.ewayBillNumber.trim() || d.packages.trim()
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

        invoices.push({
            invoiceNumber,
            invoiceDate: date || null,
            invoiceValue: paise / 100,
            ewayBillNumber: ewb || null,
            packages,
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
