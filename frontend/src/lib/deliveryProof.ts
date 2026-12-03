import type { ProofState } from './grLr'

/**
 * Proof of delivery (e-POD) for an LR (#70 item 3): the shape of agency_consignment_delivery_proof,
 * a strict parser for it, and the PDF built from it. The PDF prints only what the database returned;
 * it never adds or infers anything.
 */

export type DeliveryCondition = 'good' | 'damaged' | 'short'

export const DELIVERY_CONDITIONS: readonly DeliveryCondition[] = ['good', 'damaged', 'short']

export const CONDITION_LABELS: Readonly<Record<DeliveryCondition, string>> = Object.freeze({
    good: 'Good',
    damaged: 'Damaged',
    short: 'Short (fewer goods than sent)',
})

export interface ProofSite {
    label: string
    address: string
    city: string
    state: string
    pincode: string
}

export interface ProofInvoice {
    invoiceNumber: string
    invoiceDate: string | null
    invoiceValue: number
    ewayBillNumber: string | null
    packages: number | null
}

export interface ProofDelivery {
    receivedBy: string
    condition: DeliveryCondition
    note: string | null
    codeConfirmed: boolean
    deliveredAt: string
}

export interface DeliveryProof {
    grNumber: string
    status: ProofState
    createdAt: string
    agency: { companyName: string; gstin: string | null; city: string | null }
    order: { clientOrderRef: string; clientName: string | null } | null
    pickups: ProofSite[]
    drops: ProofSite[]
    invoices: ProofInvoice[]
    delivery: ProofDelivery | null
    events: { status: ProofState; at: string }[]
}

const STATES: ReadonlySet<string> = new Set(['created', 'picked_up', 'in_transit', 'delivered', 'receipt_confirmed', 'disputed'])

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const optStr = (v: unknown): v is string | null => v === null || v === undefined || typeof v === 'string'

function parseSite(raw: unknown): ProofSite | null {
    if (!isObj(raw)) return null
    const { label, address, city, state, pincode } = raw
    if (!str(label) || !str(address) || !str(city) || !str(state) || !str(pincode)) return null
    return { label, address, city, state, pincode }
}

function parseInvoice(raw: unknown): ProofInvoice | null {
    if (!isObj(raw)) return null
    const value = typeof raw.invoice_value === 'string' ? Number(raw.invoice_value) : raw.invoice_value
    const { invoice_number: n, invoice_date: d, eway_bill_number: e, packages: p } = raw
    if (!str(n) || typeof value !== 'number' || !Number.isFinite(value)) return null
    if (!optStr(d) || !optStr(e)) return null
    if (p !== null && p !== undefined && (typeof p !== 'number' || !Number.isInteger(p))) return null
    return { invoiceNumber: n, invoiceDate: d ?? null, invoiceValue: value, ewayBillNumber: e ?? null, packages: (p as number | null) ?? null }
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

/** Strict parse of agency_consignment_delivery_proof's ok envelope; null when anything is off. */
export function parseDeliveryProof(env: Record<string, unknown>): DeliveryProof | null {
    const { gr_number: gr, status, created_at: createdAt, agency, order, delivery } = env
    if (!str(gr) || !str(status) || !STATES.has(status) || !str(createdAt) || !isObj(agency) || !str(agency.company_name)) return null
    if (!optStr(agency.gstin) || !optStr(agency.city)) return null

    let parsedOrder: DeliveryProof['order'] = null
    if (order !== null && order !== undefined) {
        if (!isObj(order) || !str(order.client_order_ref) || !optStr(order.client_name)) return null
        parsedOrder = { clientOrderRef: order.client_order_ref, clientName: order.client_name ?? null }
    }

    let parsedDelivery: ProofDelivery | null = null
    if (delivery !== null && delivery !== undefined) {
        if (!isObj(delivery)) return null
        const { received_by: by, condition, note, code_confirmed: confirmed, delivered_at: at } = delivery
        if (!str(by) || !str(condition) || !(DELIVERY_CONDITIONS as readonly string[]).includes(condition)) return null
        if (!optStr(note) || typeof confirmed !== 'boolean' || !str(at)) return null
        parsedDelivery = { receivedBy: by, condition: condition as DeliveryCondition, note: note ?? null, codeConfirmed: confirmed, deliveredAt: at }
    }

    const pickups = parseList(env.pickups, parseSite)
    const drops = parseList(env.drops, parseSite)
    const invoices = parseList(env.invoices, parseInvoice)
    const events = parseList(env.events, (e) =>
        isObj(e) && str(e.status) && STATES.has(e.status) && str(e.at) ? { status: e.status as ProofState, at: e.at } : null
    )
    if (!pickups || !drops || !invoices || !events) return null

    return {
        grNumber: gr,
        status: status as ProofState,
        createdAt,
        agency: { companyName: agency.company_name, gstin: agency.gstin ?? null, city: agency.city ?? null },
        order: parsedOrder,
        pickups,
        drops,
        invoices,
        delivery: parsedDelivery,
        events,
    }
}

const STATUS_WORDS: Readonly<Record<ProofState, string>> = {
    created: 'LR created',
    picked_up: 'Picked up',
    in_transit: 'In transit',
    delivered: 'Delivered',
    receipt_confirmed: 'Receipt confirmed',
    disputed: 'Disputed',
}

/** India time, as printed on the document, e.g. "3 Dec 2026, 4:05 pm". */
export function formatIndiaTime(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
    }).format(d)
}

const site = (s: ProofSite) => `${s.label}, ${s.address}, ${s.city}, ${s.state} ${s.pincode}`
const rupees = (n: number) => `Rs. ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export interface ProofSection {
    heading: string
    lines: string[]
}

/** The document's text, section by section. The PDF draws exactly this. */
export function proofSections(p: DeliveryProof): ProofSection[] {
    const sections: ProofSection[] = []
    const header = [`Transporter: ${p.agency.companyName}${p.agency.city ? `, ${p.agency.city}` : ''}`]
    if (p.agency.gstin) header.push(`GSTIN: ${p.agency.gstin}`)
    header.push(`LR / GR number: ${p.grNumber}`, `LR date: ${formatIndiaTime(p.createdAt)}`)
    if (p.order) {
        if (p.order.clientName) header.push(`Client: ${p.order.clientName}`)
        header.push(`Client order reference: ${p.order.clientOrderRef}`)
    }
    sections.push({ heading: 'Consignment', lines: header })

    const route: string[] = []
    for (const s of p.pickups) route.push(`From: ${site(s)}`)
    for (const s of p.drops) route.push(`To: ${site(s)}`)
    if (route.length > 0) sections.push({ heading: 'Route', lines: route })

    if (p.invoices.length > 0) {
        sections.push({
            heading: 'Goods',
            lines: p.invoices.map((i) =>
                [
                    `Invoice ${i.invoiceNumber}`,
                    i.invoiceDate ? `dated ${i.invoiceDate}` : null,
                    rupees(i.invoiceValue),
                    i.ewayBillNumber ? `e-way bill ${i.ewayBillNumber}` : null,
                    i.packages !== null ? `${i.packages} package${i.packages === 1 ? '' : 's'}` : null,
                ]
                    .filter(Boolean)
                    .join(', ')
            ),
        })
    }

    if (p.delivery) {
        const d = p.delivery
        const lines = [
            `Delivered on: ${formatIndiaTime(d.deliveredAt)}`,
            `Received by: ${d.receivedBy}`,
            `Condition of goods: ${CONDITION_LABELS[d.condition]}`,
            d.codeConfirmed
                ? "Receiver's delivery code: confirmed (the receiver gave the code shown on their tracking page)"
                : "Receiver's delivery code: not given (marked delivered by the transporter's staff)",
        ]
        if (d.note) lines.push(`Note: ${d.note}`)
        sections.push({ heading: 'Delivery', lines })
    } else {
        const markedAt = p.events.find((e) => e.status === 'delivered')?.at
        sections.push({
            heading: 'Delivery',
            lines: [
                markedAt
                    ? `Marked delivered on ${formatIndiaTime(markedAt)} without a delivery record (no receiver's name or code).`
                    : 'No delivery has been recorded for this LR yet.',
            ],
        })
    }

    sections.push({
        heading: 'Status history',
        lines: p.events.map((e) => `${formatIndiaTime(e.at)}: ${STATUS_WORDS[e.status]}`),
    })
    return sections
}

/** A safe file name, e.g. POD-AGY-2026-27-000123.pdf */
export function proofFileName(grNumber: string): string {
    const safe = grNumber.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
    return `POD-${safe || 'LR'}.pdf`
}

type PdfDoc = {
    setFont: (font: string, style: string) => unknown
    setFontSize: (size: number) => unknown
    text: (text: string | string[], x: number, y: number) => unknown
    splitTextToSize: (text: string, width: number) => string[]
    addPage: () => unknown
    save: (name: string) => unknown
    output: (type: 'arraybuffer') => ArrayBuffer
}

/** Builds the A4 PDF. jspdf is loaded only when a proof is downloaded. */
export async function buildProofPdf(p: DeliveryProof, generatedAt: Date = new Date()): Promise<PdfDoc> {
    const { default: JsPdf } = await import('jspdf')
    const doc = new JsPdf('p', 'mm', 'a4') as unknown as PdfDoc
    const left = 15
    const width = 180
    const bottom = 280
    let y = 20

    const ensure = (needed: number) => {
        if (y + needed > bottom) {
            doc.addPage()
            y = 20
        }
    }

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(16)
    doc.text('Proof of delivery', left, y)
    y += 10

    for (const section of proofSections(p)) {
        ensure(12)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(11)
        doc.text(section.heading, left, y)
        y += 6
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(10)
        for (const line of section.lines) {
            const wrapped = doc.splitTextToSize(line, width)
            ensure(wrapped.length * 5)
            doc.text(wrapped, left, y)
            y += wrapped.length * 5
        }
        y += 4
    }

    ensure(8)
    doc.setFontSize(8)
    doc.text(`Generated by Truck Opti on ${formatIndiaTime(generatedAt.toISOString())} from the LR's recorded history.`, left, y)
    return doc
}

export async function downloadProofPdf(p: DeliveryProof): Promise<void> {
    const doc = await buildProofPdf(p)
    doc.save(proofFileName(p.grNumber))
}
