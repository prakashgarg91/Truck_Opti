// GSTR-1 export of freight invoices (issue #72), in the layout of the GSTN offline tool's Excel template v2.1:
// one sheet per table, a title in row 1, summary labels in row 2, summary values in row 3, the column headers in
// row 4 and the data from row 5. The file is a working draft for the agency's accountant, who imports it into the
// offline tool or checks it against the GST portal. Nothing is filed from TruckOpti.
//
// Pure: no I/O. Money is integer paise in, rupees (two decimals) out.
//
// Placement rules for a freight agency (SAC 9965, no credit notes, cancellation only):
// - client with a GSTIN and a GST rate above 0: b2b, Reverse Charge Y when the client pays the tax.
// - no GST rate (a client without a GSTIN under the default treatment): the exempt table (8), split inter or intra state.
// - client without a GSTIN and a GST rate above 0: b2cl when inter-state and the invoice value is above Rs 1,00,000,
//   otherwise b2cs grouped by place of supply and rate.
// - cancelled invoices: left out of the tables, counted as cancelled in the documents table (13).

export class Gstr1ExportError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'Gstr1ExportError'
    }
}

export interface Gstr1Invoice {
    invoiceNumber: string
    /** The Indian calendar date of issue, YYYY-MM-DD. */
    issuedOn: string
    status: 'issued' | 'partly_paid' | 'paid' | 'cancelled'
    /** The client GSTIN stored on the invoice at issue; the client's current one only for an older invoice (issue #92). */
    recipientGstin: string | null
    recipientName: string
    supplierStateCode: string
    placeOfSupplyStateCode: string
    gstRatePct: number
    reverseCharge: boolean
    sacCode: string
    subtotalPaise: number
    cgstPaise: number
    sgstPaise: number
    igstPaise: number
    totalPaise: number
}

export interface Gstr1B2bRow {
    gstin: string
    receiverName: string
    invoiceNumber: string
    invoiceDate: string
    invoiceValue: number
    placeOfSupply: string
    reverseCharge: 'Y' | 'N'
    rate: number
    taxableValue: number
}

export interface Gstr1B2clRow {
    invoiceNumber: string
    invoiceDate: string
    invoiceValue: number
    placeOfSupply: string
    rate: number
    taxableValue: number
}

export interface Gstr1B2csRow {
    type: 'OE'
    placeOfSupply: string
    rate: number
    taxableValue: number
}

export interface Gstr1ExemptRow {
    description: (typeof EXEMPT_DESCRIPTIONS)[number]
    exempted: number
}

export interface Gstr1HsnRow {
    hsn: string
    rate: number
    totalValue: number
    taxableValue: number
    igst: number
    cgst: number
    sgst: number
}

export interface Gstr1DocRow {
    nature: 'Invoices for outward supply'
    from: string
    to: string
    total: number
    cancelled: number
}

export interface Gstr3bSummary {
    /** 3.1(a): outward taxable supplies the agency pays tax on. */
    taxable: { taxableValue: number; igst: number; cgst: number; sgst: number }
    /** 3.1(c): nil rated and exempted supplies. */
    nilExempt: number
    /** Supplies where the client pays the tax under reverse charge. Shown for the accountant; no tax by the agency. */
    reverseChargeOutwardTaxable: number
}

export interface Gstr1Plan {
    b2b: Gstr1B2bRow[]
    b2cl: Gstr1B2clRow[]
    b2cs: Gstr1B2csRow[]
    exempt: Gstr1ExemptRow[]
    hsnB2b: Gstr1HsnRow[]
    hsnB2c: Gstr1HsnRow[]
    docs: Gstr1DocRow[]
    gstr3b: Gstr3bSummary
}

/** B2CL applies to an inter-state invoice to an unregistered person above this value (from 1 Aug 2024). */
export const B2CL_THRESHOLD_PAISE = 100_000_00

const EXEMPT_DESCRIPTIONS = [
    'Inter-State supplies to registered persons',
    'Intra-State supplies to registered persons',
    'Inter-State supplies to unregistered persons',
    'Intra-State supplies to unregistered persons',
] as const

const HSN_DESCRIPTION = 'Goods transport agency services'
const SERVICE_UQC = 'OTH-OTHERS'

/** Place of supply names exactly as the template's master sheet lists them. */
const STATE_NAMES: Record<string, string> = {
    '01': 'Jammu & Kashmir',
    '02': 'Himachal Pradesh',
    '03': 'Punjab',
    '04': 'Chandigarh',
    '05': 'Uttarakhand',
    '06': 'Haryana',
    '07': 'Delhi',
    '08': 'Rajasthan',
    '09': 'Uttar Pradesh',
    '10': 'Bihar',
    '11': 'Sikkim',
    '12': 'Arunachal Pradesh',
    '13': 'Nagaland',
    '14': 'Manipur',
    '15': 'Mizoram',
    '16': 'Tripura',
    '17': 'Meghalaya',
    '18': 'Assam',
    '19': 'West Bengal',
    '20': 'Jharkhand',
    '21': 'Odisha',
    '22': 'Chhattisgarh',
    '23': 'Madhya Pradesh',
    '24': 'Gujarat',
    '25': 'Daman & Diu',
    '26': 'Dadra & Nagar Haveli & Daman & Diu',
    '27': 'Maharashtra',
    '29': 'Karnataka',
    '30': 'Goa',
    '31': 'Lakshdweep',
    '32': 'Kerala',
    '33': 'Tamil Nadu',
    '34': 'Puducherry',
    '35': 'Andaman & Nicobar Islands',
    '36': 'Telangana',
    '37': 'Andhra Pradesh',
    '38': 'Ladakh',
    '97': 'Other Territory',
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** YYYY-MM-DD to the offline tool's dd-Mon-yy. */
export function formatGstr1Date(isoDay: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay)
    if (!m) throw new Gstr1ExportError(`The date ${isoDay} is not a calendar date.`)
    const month = MONTHS[Number(m[2]) - 1]
    if (!month) throw new Gstr1ExportError(`The date ${isoDay} is not a calendar date.`)
    return `${m[3]}-${month}-${m[1].slice(2)}`
}

export function placeOfSupplyLabel(stateCode: string): string {
    const name = STATE_NAMES[stateCode]
    if (!name) throw new Gstr1ExportError(`State code ${stateCode} is not in the GSTR-1 place of supply list.`)
    return `${stateCode}-${name}`
}

function rupees(paise: number): number {
    return Math.round(paise) / 100
}

const naturalCompare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })

function hsnRows(invoices: Gstr1Invoice[]): Gstr1HsnRow[] {
    const groups = new Map<string, { hsn: string; rate: number; total: number; taxable: number; igst: number; cgst: number; sgst: number }>()
    for (const i of invoices) {
        const key = `${i.sacCode}|${i.gstRatePct}`
        const g = groups.get(key) ?? { hsn: i.sacCode, rate: i.gstRatePct, total: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0 }
        g.total += i.totalPaise
        g.taxable += i.subtotalPaise
        g.igst += i.igstPaise
        g.cgst += i.cgstPaise
        g.sgst += i.sgstPaise
        groups.set(key, g)
    }
    return [...groups.values()]
        .sort((a, b) => naturalCompare(a.hsn, b.hsn) || a.rate - b.rate)
        .map((g) => ({
            hsn: g.hsn,
            rate: g.rate,
            totalValue: rupees(g.total),
            taxableValue: rupees(g.taxable),
            igst: rupees(g.igst),
            cgst: rupees(g.cgst),
            sgst: rupees(g.sgst),
        }))
}

/** Splits an invoice number into its series (everything before the trailing digits) and its serial digits. */
function numberSeries(invoiceNumber: string): { series: string; serial: string } {
    const m = /^(.*?)(\d*)$/.exec(invoiceNumber)
    return { series: m ? m[1] : invoiceNumber, serial: m ? m[2] : '' }
}

/** Serial digits compared as whole numbers of any length (leading zeros ignored), then the full number as text. */
function compareSerial(a: Gstr1Invoice, b: Gstr1Invoice): number {
    const sa = numberSeries(a.invoiceNumber).serial.replace(/^0+(?=\d)/, '')
    const sb = numberSeries(b.invoiceNumber).serial.replace(/^0+(?=\d)/, '')
    if (sa.length !== sb.length) return sa.length - sb.length
    if (sa !== sb) return sa < sb ? -1 : 1
    return a.invoiceNumber < b.invoiceNumber ? -1 : a.invoiceNumber > b.invoiceNumber ? 1 : 0
}

/**
 * Table 13: one row per invoice number series (the number without its trailing digits), each with its own
 * from/to range, total and cancelled count. A period can hold two series, e.g. INV/2026-27/000003 and, after the
 * 16-character change (MONEY-1), INV/26-27/000004; one range across both would be meaningless or reversed.
 * Series are listed in the order their first invoice was issued.
 */
function documentRows(invoices: Gstr1Invoice[]): Gstr1DocRow[] {
    const bySeries = new Map<string, Gstr1Invoice[]>()
    for (const inv of invoices) {
        const { series } = numberSeries(inv.invoiceNumber)
        const list = bySeries.get(series)
        if (list) list.push(inv)
        else bySeries.set(series, [inv])
    }
    const groups = [...bySeries.entries()].map(([series, list]) => {
        const ordered = [...list].sort(compareSerial)
        const firstIssued = list.reduce((min, i) => (i.issuedOn < min ? i.issuedOn : min), list[0].issuedOn)
        return { series, ordered, firstIssued }
    })
    groups.sort((a, b) => (a.firstIssued < b.firstIssued ? -1 : a.firstIssued > b.firstIssued ? 1 : a.series < b.series ? -1 : a.series > b.series ? 1 : 0))
    return groups.map(({ ordered }) => ({
        nature: 'Invoices for outward supply' as const,
        from: ordered[0].invoiceNumber,
        to: ordered[ordered.length - 1].invoiceNumber,
        total: ordered.length,
        cancelled: ordered.filter((i) => i.status === 'cancelled').length,
    }))
}

export function planGstr1(invoices: Gstr1Invoice[]): Gstr1Plan {
    const sorted = [...invoices].sort((a, b) => naturalCompare(a.invoiceNumber, b.invoiceNumber))
    const live = sorted.filter((i) => i.status !== 'cancelled')

    for (const i of live) {
        const tax = i.cgstPaise + i.sgstPaise + i.igstPaise
        if (i.gstRatePct <= 0 && tax !== 0) {
            throw new Gstr1ExportError(`Invoice ${i.invoiceNumber} has GST but no GST rate. Check it before exporting.`)
        }
        // recipientGstin is the GSTIN stored on the invoice at issue (issue #92); only an invoice issued before
        // that column existed falls back to the client's current GSTIN. Reverse charge is only ever set for a
        // registered client, so a missing GSTIN here means such an old invoice's client record was cleared after
        // issue: stop rather than silently report the invoice as a B2C supply.
        if (i.reverseCharge && !i.recipientGstin?.trim()) {
            throw new Gstr1ExportError(
                `Invoice ${i.invoiceNumber} was issued under reverse charge, but the client has no GSTIN now. Add the client's GSTIN back before exporting.`
            )
        }
        if (i.reverseCharge && tax !== 0) {
            throw new Gstr1ExportError(`Invoice ${i.invoiceNumber} is under reverse charge but shows GST charged. Check it before exporting.`)
        }
    }

    const b2b: Gstr1B2bRow[] = []
    const b2cl: Gstr1B2clRow[] = []
    const b2csGroups = new Map<string, Gstr1B2csRow & { paise: number }>()
    const exemptPaise = [0, 0, 0, 0]
    const registered: Gstr1Invoice[] = []
    const unregistered: Gstr1Invoice[] = []
    const gstr3b: Gstr3bSummary = { taxable: { taxableValue: 0, igst: 0, cgst: 0, sgst: 0 }, nilExempt: 0, reverseChargeOutwardTaxable: 0 }
    const t3b = { taxable: 0, igst: 0, cgst: 0, sgst: 0, exempt: 0, rcm: 0 }

    for (const i of live) {
        const gstin = i.recipientGstin?.trim() || null
        const interState = i.supplierStateCode !== i.placeOfSupplyStateCode
        const pos = placeOfSupplyLabel(i.placeOfSupplyStateCode)
        ;(gstin ? registered : unregistered).push(i)

        if (i.gstRatePct <= 0) {
            exemptPaise[(gstin ? 0 : 2) + (interState ? 0 : 1)] += i.subtotalPaise
            t3b.exempt += i.subtotalPaise
            continue
        }
        if (i.reverseCharge) t3b.rcm += i.subtotalPaise
        else {
            t3b.taxable += i.subtotalPaise
            t3b.igst += i.igstPaise
            t3b.cgst += i.cgstPaise
            t3b.sgst += i.sgstPaise
        }

        if (gstin) {
            b2b.push({
                gstin,
                receiverName: i.recipientName,
                invoiceNumber: i.invoiceNumber,
                invoiceDate: formatGstr1Date(i.issuedOn),
                invoiceValue: rupees(i.totalPaise),
                placeOfSupply: pos,
                reverseCharge: i.reverseCharge ? 'Y' : 'N',
                rate: i.gstRatePct,
                taxableValue: rupees(i.subtotalPaise),
            })
        } else if (interState && i.totalPaise > B2CL_THRESHOLD_PAISE) {
            b2cl.push({
                invoiceNumber: i.invoiceNumber,
                invoiceDate: formatGstr1Date(i.issuedOn),
                invoiceValue: rupees(i.totalPaise),
                placeOfSupply: pos,
                rate: i.gstRatePct,
                taxableValue: rupees(i.subtotalPaise),
            })
        } else {
            const key = `${pos}|${i.gstRatePct}`
            const g = b2csGroups.get(key) ?? { type: 'OE' as const, placeOfSupply: pos, rate: i.gstRatePct, taxableValue: 0, paise: 0 }
            g.paise += i.subtotalPaise
            b2csGroups.set(key, g)
        }
    }

    const b2cs = [...b2csGroups.values()]
        .sort((a, b) => naturalCompare(a.placeOfSupply, b.placeOfSupply) || a.rate - b.rate)
        .map(({ paise, ...row }) => ({ ...row, taxableValue: rupees(paise) }))

    const exempt = exemptPaise.some((p) => p !== 0)
        ? EXEMPT_DESCRIPTIONS.map((description, idx) => ({ description, exempted: rupees(exemptPaise[idx]) }))
        : []

    const docs = documentRows(invoices)

    gstr3b.taxable = { taxableValue: rupees(t3b.taxable), igst: rupees(t3b.igst), cgst: rupees(t3b.cgst), sgst: rupees(t3b.sgst) }
    gstr3b.nilExempt = rupees(t3b.exempt)
    gstr3b.reverseChargeOutwardTaxable = rupees(t3b.rcm)

    return { b2b, b2cl, b2cs, exempt, hsnB2b: hsnRows(registered), hsnB2c: hsnRows(unregistered), docs, gstr3b }
}

// ---- Workbook layout --------------------------------------------------------

export type Gstr1Cell = string | number | null

export interface Gstr1Sheet {
    name: string
    rows: Gstr1Cell[][]
}

export const GSTR1_SHEET_NAMES = [
    'b2b,sez,de',
    'b2cl',
    'b2cs',
    'cdnr',
    'cdnur',
    'exp',
    'at',
    'atadj',
    'exemp',
    'hsn(b2b)',
    'hsn(b2c)',
    'docs',
    'eco',
] as const

type SheetName = (typeof GSTR1_SHEET_NAMES)[number]

interface SheetLayout {
    title: string
    headers: string[]
    /** Column index to summary label (row 2). */
    labels: Record<number, string>
}

const HSN_HEADERS = [
    'HSN', 'Description', 'UQC', 'Total Quantity', 'Total Value', 'Rate', 'Taxable Value',
    'Integrated Tax Amount', 'Central Tax Amount', 'State/UT Tax Amount', 'Cess Amount',
]
const HSN_LABELS = {
    0: 'No. of HSN', 4: 'Total Value', 6: 'Total Taxable Value', 7: 'Total Integrated Tax',
    8: 'Total Central Tax', 9: 'Total State/UT Tax', 10: 'Total Cess',
}

const LAYOUTS: Record<SheetName, SheetLayout> = {
    'b2b,sez,de': {
        title: 'Summary For B2B, SEZ, DE (4A, 4B, 6B, 6C)',
        headers: [
            'GSTIN/UIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply',
            'Reverse Charge', 'Applicable % of Tax Rate', 'Invoice Type', 'E-Commerce GSTIN', 'Rate', 'Taxable Value', 'Cess Amount',
        ],
        labels: { 0: 'No. of Recipients', 2: 'No. of Invoices', 4: 'Total Invoice Value', 11: 'Total Taxable Value', 12: 'Total Cess' },
    },
    b2cl: {
        title: 'Summary For B2CL(5)',
        headers: ['Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount', 'E-Commerce GSTIN'],
        labels: { 0: 'No. of Invoices' },
    },
    b2cs: {
        title: 'Summary For B2CS(7)',
        headers: ['Type', 'Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount', 'E-Commerce GSTIN'],
        labels: { 4: 'Total Taxable  Value', 5: 'Total Cess' },
    },
    cdnr: {
        title: 'Summary For CDNR(9B)',
        headers: [
            'GSTIN/UIN of Recipient', 'Receiver Name', 'Note Number', 'Note Date', 'Note Type', 'Place Of Supply', 'Reverse Charge',
            'Note Supply Type', 'Note Value', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount',
        ],
        labels: { 0: 'No. of Recipients', 2: 'No. of Notes', 8: 'Total Note Value', 11: 'Total Taxable Value', 12: 'Total Cess' },
    },
    cdnur: {
        title: 'Summary For CDNUR(9B)',
        headers: ['UR Type', 'Note Number', 'Note Date', 'Note Type', 'Place Of Supply', 'Note Value', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount'],
        labels: { 1: 'No. of Notes/Vouchers', 5: 'Total Note Value', 8: 'Total Taxable Value', 9: 'Total Cess' },
    },
    exp: {
        title: 'Summary For EXP(6)',
        headers: ['Export Type', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Port Code', 'Shipping Bill Number', 'Shipping Bill Date', 'Rate', 'Taxable Value', 'Cess Amount'],
        labels: { 1: 'No. of Invoices', 3: 'Total Invoice Value', 5: 'No. of Shipping Bill', 9: 'Total Taxable Value' },
    },
    at: {
        title: 'Summary For Advance Received (11B) ',
        headers: ['Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Gross Advance Received', 'Cess Amount'],
        labels: { 3: 'Total Advance Received', 4: 'Total Cess' },
    },
    atadj: {
        title: 'Summary For Advance Adjusted (11B) ',
        headers: ['Place Of Supply', 'Applicable % of Tax Rate', 'Rate', 'Gross Advance Adjusted', 'Cess Amount'],
        labels: { 3: 'Total Advance Adjusted', 4: 'Total Cess' },
    },
    exemp: {
        title: 'Summary For Nil rated, exempted and non GST outward supplies (8)',
        headers: ['Description', 'Nil Rated Supplies', 'Exempted(other than nil rated/non GST supply)', 'Non-GST Supplies'],
        labels: { 1: 'Total Nil Rated Supplies', 2: 'Total Exempted Supplies', 3: 'Total Non-GST Supplies' },
    },
    'hsn(b2b)': { title: 'Summary For HSN(12)', headers: HSN_HEADERS, labels: HSN_LABELS },
    'hsn(b2c)': { title: 'Summary For HSN(12)', headers: HSN_HEADERS, labels: HSN_LABELS },
    docs: {
        title: 'Summary of documents issued during the tax period (13)',
        headers: ['Nature of Document', 'Sr. No. From', 'Sr. No. To', 'Total Number', 'Cancelled'],
        labels: { 3: 'Total Number', 4: 'Total Cancelled' },
    },
    eco: {
        title: 'Summary For Supplies through ECO-14',
        headers: [
            'Nature of Supply', 'GSTIN of E-Commerce Operator', 'E-Commerce Operator Name', 'Net value of supplies',
            'Integrated tax', 'Central tax', 'State/UT tax', 'Cess',
        ],
        labels: { 1: 'No. of E-Commerce Operator', 3: 'Total Net Value of Supplies', 4: 'Total Integrated Tax', 5: 'Total Central Tax ', 6: 'Total State/UT Tax ', 7: 'Total Cess' },
    },
}

/** Sum of a numeric column, rounded to paise. */
function sumCol(rows: Gstr1Cell[][], col: number): number {
    return Math.round(rows.reduce((s, r) => s + (typeof r[col] === 'number' ? (r[col] as number) : 0), 0) * 100) / 100
}

function distinct(rows: Gstr1Cell[][], col: number): number {
    return new Set(rows.map((r) => r[col]).filter((v) => v !== null && v !== '')).size
}

/** Row 3 summary values per sheet, computed from the data rows (the template has formulas there). */
function summaryValues(name: SheetName, data: Gstr1Cell[][]): Record<number, number> {
    switch (name) {
        case 'b2b,sez,de':
            return { 0: distinct(data, 0), 2: distinct(data, 2), 4: sumCol(data, 4), 11: sumCol(data, 11), 12: sumCol(data, 12) }
        case 'b2cl':
            return { 0: distinct(data, 0), 2: sumCol(data, 2), 6: sumCol(data, 6), 7: sumCol(data, 7) }
        case 'b2cs':
            return { 4: sumCol(data, 4), 5: sumCol(data, 5) }
        case 'exemp':
            return { 1: sumCol(data, 1), 2: sumCol(data, 2), 3: sumCol(data, 3) }
        case 'hsn(b2b)':
        case 'hsn(b2c)':
            return { 0: distinct(data, 0), 4: sumCol(data, 4), 6: sumCol(data, 6), 7: sumCol(data, 7), 8: sumCol(data, 8), 9: sumCol(data, 9), 10: sumCol(data, 10) }
        case 'docs':
            return { 3: sumCol(data, 3), 4: sumCol(data, 4) }
        default:
            return {}
    }
}

function sparseRow(width: number, cells: Record<number, Gstr1Cell>): Gstr1Cell[] {
    return Array.from({ length: width }, (_, i) => (i in cells ? cells[i] : null))
}

function hsnData(rows: Gstr1HsnRow[]): Gstr1Cell[][] {
    return rows.map((r) => [r.hsn, HSN_DESCRIPTION, SERVICE_UQC, 0, r.totalValue, r.rate, r.taxableValue, r.igst, r.cgst, r.sgst, 0])
}

function dataRows(name: SheetName, plan: Gstr1Plan): Gstr1Cell[][] {
    switch (name) {
        case 'b2b,sez,de':
            return plan.b2b.map((r) => [
                r.gstin, r.receiverName, r.invoiceNumber, r.invoiceDate, r.invoiceValue, r.placeOfSupply,
                r.reverseCharge, null, 'Regular B2B', null, r.rate, r.taxableValue, 0,
            ])
        case 'b2cl':
            return plan.b2cl.map((r) => [r.invoiceNumber, r.invoiceDate, r.invoiceValue, r.placeOfSupply, null, r.rate, r.taxableValue, 0, null])
        case 'b2cs':
            return plan.b2cs.map((r) => [r.type, r.placeOfSupply, null, r.rate, r.taxableValue, 0, null])
        case 'exemp':
            return plan.exempt.map((r) => [r.description, 0, r.exempted, 0])
        case 'hsn(b2b)':
            return hsnData(plan.hsnB2b)
        case 'hsn(b2c)':
            return hsnData(plan.hsnB2c)
        case 'docs':
            return plan.docs.map((r) => [r.nature, r.from, r.to, r.total, r.cancelled])
        default:
            return []
    }
}

/** Every template sheet, in the template's order, with rows 1 to 4 as in the template and the data from row 5. */
export function buildGstr1Sheets(plan: Gstr1Plan): Gstr1Sheet[] {
    return GSTR1_SHEET_NAMES.map((name) => {
        const layout = LAYOUTS[name]
        const width = layout.headers.length
        const data = dataRows(name, plan)
        return {
            name,
            rows: [
                sparseRow(width, { 0: layout.title }),
                sparseRow(width, layout.labels),
                sparseRow(width, summaryValues(name, data)),
                [...layout.headers],
                ...data,
            ],
        }
    })
}
