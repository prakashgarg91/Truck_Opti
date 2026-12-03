import type { ProofState } from './grLr'
import { UserFacingError } from '../utils/userFacingError'
import { QUIET_MODULES, code128Bars, code128Modules } from './code128'

// #70: master and child cartons. The LR is the master; its cartons are numbered 1 of N to N of N so
// each box carries its own label. Staff enter lines of identical boxes, not one row per box.

export const MAX_CARTON_LINES = 50
export const MAX_CARTONS = 2000

/** Cartons can change only before the truck leaves; afterwards their labels are already on the boxes. */
export const CARTON_EDIT_STATES: ReadonlySet<ProofState> = new Set(['created', 'picked_up'])

export interface CartonLine {
    description: string | null
    count: number
    /** Per carton, in kg. */
    weightKg: number | null
    lengthCm: number | null
    widthCm: number | null
    heightCm: number | null
}

export interface CartonSite {
    label: string
    city: string
    pincode: string | null
}

export interface CartonsRead {
    revision: number
    status: ProofState
    grNumber: string
    agencyName: string
    clientName: string | null
    pickups: CartonSite[]
    drops: CartonSite[]
    lines: CartonLine[]
}

export type CartonField = 'description' | 'carton_count' | 'weight_kg' | 'length_cm' | 'width_cm' | 'height_cm' | 'size'

export const CARTON_FIELD_PROBLEMS: Readonly<Record<CartonField, string>> = Object.freeze({
    description: 'keep the description under 80 characters.',
    carton_count: 'enter how many cartons, a whole number from 1 to 2,000.',
    weight_kg: 'enter the weight of one carton in kg, above 0 and up to 10,000, with at most 2 decimals.',
    length_cm: 'enter the length in cm, above 0 and up to 1,000, with at most 1 decimal.',
    width_cm: 'enter the width in cm, above 0 and up to 1,000, with at most 1 decimal.',
    height_cm: 'enter the height in cm, above 0 and up to 1,000, with at most 1 decimal.',
    size: 'enter length, width and height together, or leave all three empty.',
})

export const CARTON_FIELDS: ReadonlySet<string> = new Set(Object.keys(CARTON_FIELD_PROBLEMS))

const STATES: ReadonlySet<string> = new Set(['created', 'picked_up', 'in_transit', 'delivered', 'receipt_confirmed', 'disputed'])

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'

/** A numeric column may arrive as a JSON number or as a numeric string. */
function optNum(v: unknown): number | null | undefined {
    if (v === null || v === undefined) return null
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined
}

export function parseCartonLine(raw: unknown): CartonLine | null {
    if (!isObj(raw)) return null
    const { description, carton_count: count } = raw
    if (description !== null && description !== undefined && !str(description)) return null
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) return null
    const weightKg = optNum(raw.weight_kg)
    const lengthCm = optNum(raw.length_cm)
    const widthCm = optNum(raw.width_cm)
    const heightCm = optNum(raw.height_cm)
    if (weightKg === undefined || lengthCm === undefined || widthCm === undefined || heightCm === undefined) return null
    const dims = [lengthCm, widthCm, heightCm].filter((d) => d !== null).length
    if (dims !== 0 && dims !== 3) return null
    return { description: description ?? null, count, weightKg, lengthCm, widthCm, heightCm }
}

function parseSite(raw: unknown): CartonSite | null {
    if (!isObj(raw) || !str(raw.label) || !str(raw.city)) return null
    if (raw.pincode !== null && raw.pincode !== undefined && !str(raw.pincode)) return null
    return { label: raw.label, city: raw.city, pincode: raw.pincode ?? null }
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

/** Strict parse of agency_consignment_cartons_read's ok envelope; null when anything is off. */
export function parseCartonsRead(env: Record<string, unknown>): CartonsRead | null {
    const { revision, status, gr_number: gr, agency_name: agency, client_name: client } = env
    if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) return null
    if (!str(status) || !STATES.has(status) || !str(gr) || !str(agency)) return null
    if (client !== null && client !== undefined && !str(client)) return null
    const pickups = parseList(env.pickups, parseSite)
    const drops = parseList(env.drops, parseSite)
    const lines = parseList(env.cartons, parseCartonLine)
    if (!pickups || !drops || !lines) return null
    return {
        revision,
        status: status as ProofState,
        grNumber: gr,
        agencyName: agency,
        clientName: client ?? null,
        pickups,
        drops,
        lines,
    }
}

export interface CartonSummary {
    cartons: number
    /** Total of the lines that have a weight; complete is false when any line has none. */
    weightKg: number
    weightComplete: boolean
    volumeM3: number
    volumeComplete: boolean
}

export function summariseCartons(lines: CartonLine[]): CartonSummary {
    let cartons = 0
    let weightG = 0
    let volumeCm3 = 0
    let weightComplete = true
    let volumeComplete = true
    for (const l of lines) {
        cartons += l.count
        if (l.weightKg === null) weightComplete = false
        else weightG += Math.round(l.weightKg * 1000) * l.count
        if (l.lengthCm === null || l.widthCm === null || l.heightCm === null) volumeComplete = false
        else volumeCm3 += l.lengthCm * l.widthCm * l.heightCm * l.count
    }
    return {
        cartons,
        weightKg: weightG / 1000,
        weightComplete,
        volumeM3: Math.round(volumeCm3 / 1000) / 1000,
        volumeComplete,
    }
}

const kg = (n: number) => `${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg`
const cm = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 1 })

export function formatSize(l: CartonLine): string | null {
    if (l.lengthCm === null || l.widthCm === null || l.heightCm === null) return null
    return `${cm(l.lengthCm)} × ${cm(l.widthCm)} × ${cm(l.heightCm)} cm`
}

export function summaryText(lines: CartonLine[]): string {
    const s = summariseCartons(lines)
    const parts = [`${s.cartons.toLocaleString('en-IN')} ${s.cartons === 1 ? 'carton' : 'cartons'}`]
    if (s.weightKg > 0) parts.push(`${s.weightComplete ? '' : 'at least '}${kg(s.weightKg)}`)
    if (s.volumeM3 > 0) parts.push(`${s.volumeComplete ? '' : 'at least '}${s.volumeM3.toLocaleString('en-IN', { maximumFractionDigits: 3 })} m³`)
    return parts.join(' · ')
}

export function lineText(l: CartonLine): string {
    const parts = [`${l.count} × ${l.description ?? 'carton'}`]
    const size = formatSize(l)
    if (size) parts.push(size)
    if (l.weightKg !== null) parts.push(`${kg(l.weightKg)} each`)
    return parts.join(' · ')
}

/* ----------------------------------------------------------------- editor drafts */

export interface CartonDraft {
    description: string
    count: string
    weightKg: string
    lengthCm: string
    widthCm: string
    heightCm: string
}

export const emptyCartonDraft = (): CartonDraft => ({ description: '', count: '', weightKg: '', lengthCm: '', widthCm: '', heightCm: '' })

const plain = (n: number | null) => (n === null ? '' : String(n))

export function draftFromLine(l: CartonLine): CartonDraft {
    return {
        description: l.description ?? '',
        count: String(l.count),
        weightKg: plain(l.weightKg),
        lengthCm: plain(l.lengthCm),
        widthCm: plain(l.widthCm),
        heightCm: plain(l.heightCm),
    }
}

/** Reads an optional decimal with at most `places` decimals in (0, max]; undefined when invalid. */
function decimal(text: string, places: number, max: number): number | null | undefined {
    const t = text.trim()
    if (t === '') return null
    if (!new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(t)) return undefined
    const n = Number(t)
    return n > 0 && n <= max ? n : undefined
}

export type CheckedCartons =
    | { ok: true; lines: CartonLine[] }
    | { ok: false; index: number; field: CartonField | null; message: string }

/** Checks the editor's lines the way the server will, so most mistakes are caught before saving. */
export function checkCartonDrafts(drafts: CartonDraft[]): CheckedCartons {
    if (drafts.length > MAX_CARTON_LINES) {
        return { ok: false, index: 0, field: null, message: `An LR can have up to ${MAX_CARTON_LINES} carton lines.` }
    }
    const lines: CartonLine[] = []
    let total = 0
    for (let i = 0; i < drafts.length; i++) {
        const d = drafts[i]
        const index = i + 1
        const fail = (field: CartonField) => ({ ok: false as const, index, field, message: `Line ${index}: ${CARTON_FIELD_PROBLEMS[field]}` })
        const description = d.description.trim()
        if (description.length > 80) return fail('description')
        const countText = d.count.trim()
        if (!/^\d+$/.test(countText)) return fail('carton_count')
        const count = Number(countText)
        if (count < 1 || count > MAX_CARTONS) return fail('carton_count')
        total += count
        if (total > MAX_CARTONS) {
            return { ok: false, index, field: 'carton_count', message: `An LR can have up to ${MAX_CARTONS.toLocaleString('en-IN')} cartons in all.` }
        }
        const weightKg = decimal(d.weightKg, 2, 10000)
        if (weightKg === undefined) return fail('weight_kg')
        const lengthCm = decimal(d.lengthCm, 1, 1000)
        if (lengthCm === undefined) return fail('length_cm')
        const widthCm = decimal(d.widthCm, 1, 1000)
        if (widthCm === undefined) return fail('width_cm')
        const heightCm = decimal(d.heightCm, 1, 1000)
        if (heightCm === undefined) return fail('height_cm')
        const given = [lengthCm, widthCm, heightCm].filter((v) => v !== null).length
        if (given !== 0 && given !== 3) return fail('size')
        lines.push({ description: description === '' ? null : description, count, weightKg, lengthCm, widthCm, heightCm })
    }
    return { ok: true, lines }
}

/* ----------------------------------------------------------------- labels */

export interface CartonLabel {
    number: number
    of: number
    line: CartonLine
}

/** One label per carton, numbered across all lines: 1 of N to N of N. */
export function cartonLabels(lines: CartonLine[]): CartonLabel[] {
    const of = lines.reduce((sum, l) => sum + l.count, 0)
    const labels: CartonLabel[] = []
    let number = 0
    for (const line of lines) {
        for (let k = 0; k < line.count; k++) labels.push({ number: ++number, of, line })
    }
    return labels
}

/** Cuts text to `max` characters with an ellipsis, so one long name cannot crowd out the rest. */
export function clip(text: string, max: number): string {
    const t = text.trim()
    return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`
}

const place = (s: CartonSite) => [clip(s.label, 40), [s.city, s.pincode].filter(Boolean).join(' ')].filter(Boolean).join(', ')

/** A label names at most this many drop places; the rest are counted. */
export const LABEL_MAX_DROPS = 2

/** The text lines one label prints, top to bottom. Every line is bounded so the label always fits. */
export function labelLines(read: CartonsRead, label: CartonLabel): { heading: string; lines: string[] } {
    const lines: string[] = []
    if (read.drops.length > 0) {
        const shown = read.drops.slice(0, LABEL_MAX_DROPS).map(place).join('; ')
        const more = read.drops.length - LABEL_MAX_DROPS
        lines.push(`To: ${shown}${more > 0 ? ` and ${more} more` : ''}`)
    }
    if (read.clientName) lines.push(`Client: ${clip(read.clientName, 60)}`)
    if (read.pickups.length > 0) {
        const cities = read.pickups.map((s) => s.city).filter((c, i, a) => a.indexOf(c) === i)
        lines.push(`From: ${clip(cities.join(', '), 60)}`)
    }
    const detail = [label.line.description, formatSize(label.line), label.line.weightKg !== null ? kg(label.line.weightKg) : null].filter(Boolean)
    if (detail.length > 0) lines.push(detail.join(' · '))
    lines.push(`Carrier: ${clip(read.agencyName, 60)}`)
    return { heading: `${label.number} of ${label.of}`, lines }
}

/** What a carton's barcode holds: the LR number and the carton's number, e.g. AGY/2026-27/000123#4 */
export function labelBarcodeText(grNumber: string, number: number): string {
    return `${grNumber.trim()}#${number}`
}

/** A safe file name, e.g. Labels-AGY-2026-27-000123.pdf */
export function labelsFileName(grNumber: string): string {
    const safe = grNumber.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
    return `Labels-${safe || 'LR'}.pdf`
}

type PdfDoc = {
    setFont: (font: string, style: string) => unknown
    setFontSize: (size: number) => unknown
    setLineWidth: (w: number) => unknown
    text: (text: string | string[], x: number, y: number) => unknown
    getTextWidth: (text: string) => number
    line: (x1: number, y1: number, x2: number, y2: number) => unknown
    rect: (x: number, y: number, w: number, h: number, style: string) => unknown
    setFillColor: (r: number, g: number, b: number) => unknown
    splitTextToSize: (text: string, width: number) => string[]
    addPage: (format?: number[], orientation?: string) => unknown
    save: (name: string) => unknown
    output: (type: 'arraybuffer') => ArrayBuffer
    getNumberOfPages: () => number
}

/** Font sizes tried for the carton counter, largest first. */
export const COUNTER_SIZES = [32, 28, 24, 20, 16]

/** The largest of `sizes` at which `measure(size)` is within `width`; the smallest if none is. */
export function fitFontSize(measure: (size: number) => number, width: number, sizes: number[]): number {
    for (const size of sizes) if (measure(size) <= width) return size
    return sizes[sizes.length - 1]
}

/** 4 × 6 inch label pages, one carton each, for a thermal label printer or plain paper. */
const LABEL_MM: [number, number] = [101.6, 152.4]

/** Bars narrower than this (mm) don't scan reliably off a 203 dpi thermal printer. */
export const MIN_MODULE_MM = 0.25
/** Height of the bars, and the strip kept free for them and their caption at the foot of the label. */
const BARCODE_HEIGHT_MM = 16
const BARCODE_BLOCK_MM = BARCODE_HEIGHT_MM + 8

/** Draws a Code 128 barcode across `width`, quiet zones included. Refuses rather than print bars too thin to scan. */
function drawBarcode(doc: PdfDoc, text: string, x: number, y: number, width: number): void {
    const modules = code128Modules(text)
    if (!modules) throw new UserFacingError('This LR number cannot be printed as a barcode.')
    const module = width / (modules.length + 2 * QUIET_MODULES)
    if (module < MIN_MODULE_MM) throw new UserFacingError('This LR number is too long to print as a barcode on a 4 × 6 inch label.')
    const start = x + QUIET_MODULES * module
    doc.setFillColor(0, 0, 0)
    for (const [at, run] of code128Bars(modules)) doc.rect(start + at * module, y, run * module, BARCODE_HEIGHT_MM, 'F')
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(9)
    doc.text(text, x + (width - doc.getTextWidth(text)) / 2, y + BARCODE_HEIGHT_MM + 5)
}

export async function buildLabelsPdf(read: CartonsRead): Promise<PdfDoc> {
    const labels = cartonLabels(read.lines)
    if (labels.length === 0) throw new Error('No cartons to label')
    const { default: JsPdf } = await import('jspdf')
    const doc = new JsPdf({ orientation: 'p', unit: 'mm', format: LABEL_MM }) as unknown as PdfDoc
    const left = 6
    const width = LABEL_MM[0] - 12

    labels.forEach((label, i) => {
        if (i > 0) doc.addPage(LABEL_MM, 'p')
        const { heading, lines } = labelLines(read, label)
        let y = 12
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(9)
        doc.text('LR / GR number', left, y)
        y += 8
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(18)
        const gr = doc.splitTextToSize(read.grNumber, width)
        doc.text(gr, left, y)
        y += gr.length * 8
        doc.setLineWidth(0.4)
        doc.line(left, y, left + width, y)
        y += 6
        doc.setFontSize(10)
        doc.text('Carton', left, y)
        y += 12
        // The counter is the one thing read from across the floor: as large as fits, never clipped.
        doc.setFontSize(fitFontSize((size) => {
            doc.setFontSize(size)
            return doc.getTextWidth(heading)
        }, width, COUNTER_SIZES))
        doc.text(heading, left, y)
        y += 5
        doc.line(left, y, left + width, y)
        y += 7
        doc.setFont('helvetica', 'normal')
        // Every detail must print: use the largest size at which all of them fit, or refuse.
        const room = LABEL_MM[1] - 6 - BARCODE_BLOCK_MM - y
        let placed: { size: number; step: number; wrapped: string[][] } | null = null
        for (const size of [11, 10, 9, 8, 7]) {
            doc.setFontSize(size)
            const step = size * 0.5
            const wrapped = lines.map((line) => doc.splitTextToSize(line, width))
            const needed = wrapped.reduce((sum, w) => sum + w.length * step + 1.5, 0)
            if (needed <= room) {
                placed = { size, step, wrapped }
                break
            }
        }
        if (!placed) throw new UserFacingError('The carton details do not fit on a 4 × 6 inch label. Shorten the description.')
        doc.setFontSize(placed.size)
        for (const w of placed.wrapped) {
            doc.text(w, left, y)
            y += w.length * placed.step + 1.5
        }
        drawBarcode(doc, labelBarcodeText(read.grNumber, label.number), left, LABEL_MM[1] - 6 - BARCODE_BLOCK_MM + 2, width)
    })
    return doc
}

export async function downloadLabelsPdf(read: CartonsRead): Promise<void> {
    const doc = await buildLabelsPdf(read)
    doc.save(labelsFileName(read.grNumber))
}
