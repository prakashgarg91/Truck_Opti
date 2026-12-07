import { FREIGHT_TERMS_LABEL, isFreightTerms, type FreightTerms } from './codCollections'
import { formatIndiaTime } from './deliveryProof'
import type { ProofState } from './grLr'
import { encodeQr } from './qrCode'
import { vehicleTypeLabel } from './vehicleLabels'

/**
 * Printable GR / LR (bilty) for a consignment (OPS-11): the shape of agency_consignment_gr_print, a strict
 * parser for it, and the PDF built from it. Like the proof-of-delivery PDF it prints only what the database
 * returned, under plain labels; the QR image carries the existing QR payload (lib/grLr buildQrPayload).
 */

export interface GrSite {
    label: string
    address: string
    city: string
    state: string
    pincode: string
}

export interface GrInvoice {
    invoiceNumber: string
    invoiceDate: string | null
    invoiceValue: number
    ewayBillNumber: string | null
    packages: number | null
}

export interface GrCartonLine {
    description: string | null
    count: number
    weightKg: number | null
}

export interface GrVehicle {
    vehicleNumber: string | null
    vehicleType: string | null
    driverName: string | null
}

export interface GrPrint {
    grNumber: string
    status: ProofState
    createdAt: string
    agency: { companyName: string; gstin: string | null; city: string | null }
    consignor: { clientName: string | null; clientOrderRef: string } | null
    consigneeName: string | null
    pickups: GrSite[]
    drops: GrSite[]
    invoices: GrInvoice[]
    cartons: GrCartonLine[]
    freightTerms: FreightTerms
    codAmountPaise: number
    vehicles: GrVehicle[]
}

const STATES: ReadonlySet<string> = new Set(['created', 'picked_up', 'in_transit', 'delivered', 'receipt_confirmed', 'disputed'])

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const optStr = (v: unknown): v is string | null | undefined => v === null || v === undefined || typeof v === 'string'
const num = (v: unknown): number | null => {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
    return typeof n === 'number' && Number.isFinite(n) ? n : null
}

function parseSite(raw: unknown): GrSite | null {
    if (!isObj(raw)) return null
    const { label, address, city, state, pincode } = raw
    if (!str(label) || !str(address) || !str(city) || !str(state) || !str(pincode)) return null
    return { label, address, city, state, pincode }
}

function parseInvoice(raw: unknown): GrInvoice | null {
    if (!isObj(raw)) return null
    const value = num(raw.invoice_value)
    const { invoice_number: n, invoice_date: d, eway_bill_number: e, packages: p } = raw
    if (!str(n) || value === null || !optStr(d) || !optStr(e)) return null
    if (p !== null && p !== undefined && (typeof p !== 'number' || !Number.isInteger(p))) return null
    return { invoiceNumber: n, invoiceDate: d ?? null, invoiceValue: value, ewayBillNumber: e ?? null, packages: (p as number | null) ?? null }
}

function parseCarton(raw: unknown): GrCartonLine | null {
    if (!isObj(raw)) return null
    const { description, carton_count: count, weight_kg: weight } = raw
    if (!optStr(description) || typeof count !== 'number' || !Number.isInteger(count)) return null
    const weightKg = weight === null || weight === undefined ? null : num(weight)
    if (weight !== null && weight !== undefined && weightKg === null) return null
    return { description: description ?? null, count, weightKg }
}

function parseVehicle(raw: unknown): GrVehicle | null {
    if (!isObj(raw)) return null
    const { vehicle_number: v, vehicle_type: t, driver_name: d } = raw
    if (!optStr(v) || !optStr(t) || !optStr(d)) return null
    return { vehicleNumber: v ?? null, vehicleType: t ?? null, driverName: d ?? null }
}

function parseList<T>(raw: unknown, one: (v: unknown) => T | null): T[] | null {
    if (!Array.isArray(raw)) return null
    const out: T[] = []
    for (const item of raw) {
        const parsed = one(item)
        if (parsed === null) return null
        out.push(parsed)
    }
    return out
}

/** Strict parse of agency_consignment_gr_print's ok envelope; null when anything is off. */
export function parseGrPrint(env: Record<string, unknown>): GrPrint | null {
    const { gr_number: gr, status, created_at: createdAt, agency, consignor, consignee_name: consignee } = env
    if (!str(gr) || !str(status) || !STATES.has(status) || !str(createdAt)) return null
    if (!isObj(agency) || !str(agency.company_name) || !optStr(agency.gstin) || !optStr(agency.city)) return null
    if (!optStr(consignee) || !isFreightTerms(env.freight_terms)) return null
    const cod = num(env.cod_amount_paise)
    if (cod === null || cod < 0) return null

    let parsedConsignor: GrPrint['consignor'] = null
    if (consignor !== null && consignor !== undefined) {
        if (!isObj(consignor) || !str(consignor.client_order_ref) || !optStr(consignor.client_name)) return null
        parsedConsignor = { clientName: consignor.client_name ?? null, clientOrderRef: consignor.client_order_ref }
    }

    const pickups = parseList(env.pickups, parseSite)
    const drops = parseList(env.drops, parseSite)
    const invoices = parseList(env.invoices, parseInvoice)
    const cartons = parseList(env.cartons, parseCarton)
    const vehicles = parseList(env.vehicles, parseVehicle)
    if (!pickups || !drops || !invoices || !cartons || !vehicles) return null

    return {
        grNumber: gr,
        status: status as ProofState,
        createdAt,
        agency: { companyName: agency.company_name, gstin: agency.gstin ?? null, city: agency.city ?? null },
        consignor: parsedConsignor,
        consigneeName: consignee ?? null,
        pickups,
        drops,
        invoices,
        cartons,
        freightTerms: env.freight_terms as FreightTerms,
        codAmountPaise: cod,
        vehicles,
    }
}

const site = (s: GrSite) => `${s.label}, ${s.address}, ${s.city}, ${s.state} ${s.pincode}`
const rupees = (n: number) => `Rs. ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const kg = (n: number) => `${Number(n.toFixed(2))} kg`

export interface GrSection {
    heading: string
    lines: string[]
}

/** The document's text, section by section. The PDF draws exactly this. */
export function grSections(p: GrPrint): GrSection[] {
    const header = [`Transporter: ${p.agency.companyName}${p.agency.city ? `, ${p.agency.city}` : ''}`]
    if (p.agency.gstin) header.push(`GSTIN: ${p.agency.gstin}`)
    header.push(`GR / LR number: ${p.grNumber}`, `GR date: ${formatIndiaTime(p.createdAt)}`)

    const consignor: string[] = []
    if (p.consignor) {
        consignor.push(`Consignor: ${p.consignor.clientName ?? 'not recorded'}`)
        consignor.push(`Client order reference: ${p.consignor.clientOrderRef}`)
    } else {
        consignor.push('Consignor: not recorded')
    }
    for (const s of p.pickups) consignor.push(`From: ${site(s)}`)

    const consignee = [`Consignee: ${p.consigneeName ?? 'not recorded'}`]
    for (const s of p.drops) consignee.push(`To: ${site(s)}`)

    const goods: string[] = []
    for (const i of p.invoices) {
        goods.push(
            [
                `Invoice ${i.invoiceNumber}`,
                i.invoiceDate ? `dated ${i.invoiceDate}` : null,
                rupees(i.invoiceValue),
                i.ewayBillNumber ? `e-way bill ${i.ewayBillNumber}` : null,
                i.packages !== null ? `${i.packages} package${i.packages === 1 ? '' : 's'}` : null,
            ]
                .filter(Boolean)
                .join(', ')
        )
    }
    for (const c of p.cartons) {
        const what = c.description ? `${c.count} x ${c.description}` : `${c.count} carton${c.count === 1 ? '' : 's'}`
        goods.push(c.weightKg !== null ? `${what}, ${kg(c.weightKg)} each` : what)
    }
    if (goods.length === 0) goods.push('Goods: not recorded')

    const freight = [`Freight: ${FREIGHT_TERMS_LABEL[p.freightTerms]}`]
    if (p.codAmountPaise > 0) freight.push(`COD amount: ${rupees(p.codAmountPaise / 100)}`)

    const vehicle =
        p.vehicles.length === 0
            ? ['Vehicle: not assigned']
            : p.vehicles.map((v) =>
                  [
                      `Vehicle: ${v.vehicleNumber ?? 'not recorded'}`,
                      v.vehicleType ? vehicleTypeLabel(v.vehicleType) : null,
                      `driver ${v.driverName ?? 'not assigned'}`,
                  ]
                      .filter(Boolean)
                      .join(', ')
              )

    return [
        { heading: 'Consignment', lines: header },
        { heading: 'Consignor', lines: consignor },
        { heading: 'Consignee', lines: consignee },
        { heading: 'Goods', lines: goods },
        { heading: 'Freight', lines: freight },
        { heading: 'Vehicle and driver', lines: vehicle },
    ]
}

/** A safe file name, e.g. GR-AGY-2026-27-000123.pdf */
export function grFileName(grNumber: string): string {
    const safe = grNumber.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
    return `GR-${safe || 'LR'}.pdf`
}

type PdfDoc = {
    setFont: (font: string, style: string) => unknown
    setFontSize: (size: number) => unknown
    setFillColor: (r: number, g: number, b: number) => unknown
    rect: (x: number, y: number, w: number, h: number, style: string) => unknown
    text: (text: string | string[], x: number, y: number) => unknown
    splitTextToSize: (text: string, width: number) => string[]
    addPage: () => unknown
    save: (name: string) => unknown
    output: (type: 'arraybuffer') => ArrayBuffer
}

const QR_SIZE_MM = 40

/** Draws the QR symbol (with its 4-module quiet zone) as filled squares, top-left corner at (x, y). */
function drawQr(doc: PdfDoc, payload: string, x: number, y: number): void {
    const qr = encodeQr(payload)
    const cell = QR_SIZE_MM / (qr.size + 8)
    doc.setFillColor(0, 0, 0)
    for (let row = 0; row < qr.size; row++) {
        // One rectangle per horizontal run of dark modules keeps the file small.
        let col = 0
        while (col < qr.size) {
            if (!qr.modules[row][col]) {
                col++
                continue
            }
            const start = col
            while (col < qr.size && qr.modules[row][col]) col++
            doc.rect(x + (start + 4) * cell, y + (row + 4) * cell, (col - start) * cell, cell, 'F')
        }
    }
}

/** Builds the A4 PDF. jspdf is loaded only when a GR is printed. With no payload the QR image is left out. */
export async function buildGrPdf(p: GrPrint, qrPayload: string | null, generatedAt: Date = new Date()): Promise<PdfDoc> {
    const { default: JsPdf } = await import('jspdf')
    const doc = new JsPdf('p', 'mm', 'a4') as unknown as PdfDoc
    const left = 15
    const fullWidth = 180
    const bottom = 280
    const qrTop = 12
    const qrLeft = 195 - QR_SIZE_MM
    let y = 20

    if (qrPayload) drawQr(doc, qrPayload, qrLeft, qrTop)
    // Text runs beside the QR image until it is below it.
    const widthAt = (yy: number) => (qrPayload && yy < qrTop + QR_SIZE_MM ? qrLeft - left - 5 : fullWidth)

    const ensure = (needed: number) => {
        if (y + needed > bottom) {
            doc.addPage()
            y = 20
        }
    }

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(16)
    doc.text('Lorry receipt (GR / LR)', left, y)
    y += 10

    for (const section of grSections(p)) {
        ensure(12)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(11)
        doc.text(section.heading, left, y)
        y += 6
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(10)
        for (const line of section.lines) {
            const wrapped = doc.splitTextToSize(line, widthAt(y))
            ensure(wrapped.length * 5)
            doc.text(wrapped, left, y)
            y += wrapped.length * 5
        }
        y += 4
    }

    ensure(8)
    doc.setFontSize(8)
    doc.text(`Generated by Truck Opti on ${formatIndiaTime(generatedAt.toISOString())} from the LR's recorded details.`, left, y)
    return doc
}

export async function downloadGrPdf(p: GrPrint, qrPayload: string | null): Promise<void> {
    const doc = await buildGrPdf(p, qrPayload)
    doc.save(grFileName(p.grNumber))
}
