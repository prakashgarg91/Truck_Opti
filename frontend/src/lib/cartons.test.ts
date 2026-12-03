import { describe, expect, it } from 'vitest'
import {
    buildLabelsPdf,
    cartonLabels,
    checkCartonDrafts,
    clip,
    COUNTER_SIZES,
    fitFontSize,
    draftFromLine,
    emptyCartonDraft,
    labelLines,
    labelBarcodeText,
    labelsFileName,
    lineText,
    parseCartonsRead,
    summariseCartons,
    summaryText,
    type CartonLine,
} from './cartons'

const envelope = (over: Record<string, unknown> = {}) => ({
    ok: true,
    revision: 2,
    status: 'created',
    gr_number: 'AGY/2026-27/000123',
    agency_name: 'Alpha Transport Pvt Ltd',
    client_name: 'Acme Foods',
    pickups: [{ label: 'Okhla Warehouse', city: 'Delhi', pincode: '110020' }],
    drops: [{ label: 'Jaipur Depot', city: 'Jaipur', pincode: '302001' }],
    cartons: [
        { description: 'Ceiling fans', carton_count: 2, weight_kg: 8.5, length_cm: 40, width_cm: 30, height_cm: 30.5 },
        { description: null, carton_count: 1, weight_kg: null, length_cm: null, width_cm: null, height_cm: null },
    ],
    ...over,
})

const FANS: CartonLine = { description: 'Ceiling fans', count: 2, weightKg: 8.5, lengthCm: 40, widthCm: 30, heightCm: 30.5 }
const SACK: CartonLine = { description: null, count: 1, weightKg: null, lengthCm: null, widthCm: null, heightCm: null }

describe('parseCartonsRead', () => {
    it('reads a full envelope, numbers given as strings too', () => {
        const r = parseCartonsRead(envelope({ cartons: [{ ...envelope().cartons[0], weight_kg: '8.50' }] }))
        expect(r?.grNumber).toBe('AGY/2026-27/000123')
        expect(r?.lines).toEqual([FANS])
        expect(r?.drops[0]).toEqual({ label: 'Jaipur Depot', city: 'Jaipur', pincode: '302001' })
    })

    it('refuses anything with an unexpected shape', () => {
        expect(parseCartonsRead(envelope({ status: 'lost' }))).toBeNull()
        expect(parseCartonsRead(envelope({ revision: -1 }))).toBeNull()
        expect(parseCartonsRead(envelope({ agency_name: null }))).toBeNull()
        expect(parseCartonsRead(envelope({ cartons: [{ carton_count: 0 }] }))).toBeNull()
        expect(parseCartonsRead(envelope({ cartons: [{ carton_count: 1, length_cm: 40 }] }))).toBeNull()
        expect(parseCartonsRead(envelope({ cartons: [{ carton_count: 1, weight_kg: 'abc' }] }))).toBeNull()
        expect(parseCartonsRead(envelope({ drops: [{ label: 'x' }] }))).toBeNull()
    })
})

describe('summaries', () => {
    it('totals cartons, weight and volume, and says when a total is only a floor', () => {
        expect(summariseCartons([FANS])).toEqual({ cartons: 2, weightKg: 17, weightComplete: true, volumeM3: 0.073, volumeComplete: true })
        const s = summariseCartons([FANS, SACK])
        expect(s.cartons).toBe(3)
        expect(s.weightComplete).toBe(false)
        expect(summaryText([FANS, SACK])).toBe('3 cartons · at least 17 kg · at least 0.073 m³')
        expect(summaryText([SACK])).toBe('1 carton')
        expect(lineText(FANS)).toBe('2 × Ceiling fans · 40 × 30 × 30.5 cm · 8.5 kg each')
        expect(lineText(SACK)).toBe('1 × carton')
    })
})

describe('checkCartonDrafts', () => {
    it('turns drafts into lines and round-trips a saved line', () => {
        const r = checkCartonDrafts([draftFromLine(FANS), { ...emptyCartonDraft(), count: ' 1 ' }])
        expect(r).toEqual({ ok: true, lines: [FANS, SACK] })
    })

    it('points at the line and field the server would refuse', () => {
        const base = { ...emptyCartonDraft(), count: '2' }
        const cases: [Partial<typeof base>, string][] = [
            [{ count: '' }, 'carton_count'],
            [{ count: '2.5' }, 'carton_count'],
            [{ count: '0' }, 'carton_count'],
            [{ description: 'x'.repeat(81) }, 'description'],
            [{ weightKg: '0' }, 'weight_kg'],
            [{ weightKg: '1.005' }, 'weight_kg'],
            [{ lengthCm: '40', widthCm: '30', heightCm: '1001' }, 'height_cm'],
            [{ lengthCm: '40', widthCm: '30' }, 'size'],
        ]
        for (const [over, field] of cases) {
            const r = checkCartonDrafts([base, { ...base, ...over }])
            expect(r.ok).toBe(false)
            if (!r.ok) {
                expect(r.index).toBe(2)
                expect(r.field).toBe(field)
                expect(r.message).toMatch(/^Line 2: /)
            }
        }
    })

    it('caps the total at 2,000 cartons and 50 lines', () => {
        const big = { ...emptyCartonDraft(), count: '1500' }
        const r = checkCartonDrafts([big, { ...big, count: '501' }])
        expect(r.ok === false && r.message).toBe('An LR can have up to 2,000 cartons in all.')
        const many = Array.from({ length: 51 }, () => ({ ...emptyCartonDraft(), count: '1' }))
        expect(checkCartonDrafts(many).ok).toBe(false)
    })
})

describe('labels', () => {
    it('numbers every carton across lines, 1 of N to N of N', () => {
        const labels = cartonLabels([FANS, SACK])
        expect(labels.map((l) => `${l.number}/${l.of}`)).toEqual(['1/3', '2/3', '3/3'])
        expect(labels[2].line).toBe(SACK)
    })

    it('prints where the carton goes, the client, where from, what it is and the carrier', () => {
        const read = parseCartonsRead(envelope())!
        const { heading, lines } = labelLines(read, cartonLabels(read.lines)[0])
        expect(heading).toBe('1 of 3')
        expect(lines).toEqual([
            'To: Jaipur Depot, Jaipur 302001',
            'Client: Acme Foods',
            'From: Delhi',
            'Ceiling fans · 40 × 30 × 30.5 cm · 8.5 kg',
            'Carrier: Alpha Transport Pvt Ltd',
        ])
        expect(labelsFileName('AGY/2026-27/000123')).toBe('Labels-AGY-2026-27-000123.pdf')
    })

    it('builds a 4 × 6 inch PDF with one page per carton', async () => {
        const doc = await buildLabelsPdf(parseCartonsRead(envelope())!)
        expect(doc.getNumberOfPages()).toBe(3)
        const text = new TextDecoder('latin1').decode(new Uint8Array(doc.output('arraybuffer')))
        expect(text.startsWith('%PDF-')).toBe(true)
        expect(text).toContain('(3 of 3)')
        expect(text).toContain('(Carton)')
    })

    it('bounds long routing text so every field still prints', async () => {
        const long = 'Very Long Warehouse Name '.repeat(10)
        const drops = Array.from({ length: 5 }, (_, i) => ({ label: `${long}${i}`, city: 'Jaipur', pincode: '302001' }))
        const read = parseCartonsRead(envelope({ drops, client_name: 'C'.repeat(300) }))!
        const { lines } = labelLines(read, cartonLabels(read.lines)[0])
        expect(lines[0]).toMatch(/ and 3 more$/)
        expect(lines[0].length).toBeLessThan(140)
        expect(lines[1].length).toBeLessThanOrEqual('Client: '.length + 60)
        expect(clip('abcdef', 4)).toBe('abc…')
        const doc = await buildLabelsPdf(read)
        const text = new TextDecoder('latin1').decode(new Uint8Array(doc.output('arraybuffer')))
        expect(text).toContain('Carrier: Alpha Transport Pvt Ltd')
        expect(text).toContain('and 3 more')
    })

    it('shrinks the carton counter until the largest count fits the label width', async () => {
        const { default: JsPdf } = await import('jspdf')
        const doc = new JsPdf({ unit: 'mm', format: [101.6, 152.4] })
        doc.setFont('helvetica', 'bold')
        const width = 101.6 - 12
        const measure = (size: number) => {
            doc.setFontSize(size)
            return doc.getTextWidth('2000 of 2000')
        }
        const size = fitFontSize(measure, width, COUNTER_SIZES)
        expect(measure(size)).toBeLessThanOrEqual(width)
        expect(fitFontSize(() => 1000, width, COUNTER_SIZES)).toBe(16)
        expect(fitFontSize(() => 1, width, COUNTER_SIZES)).toBe(32)
    })

    it('prints a scannable barcode of the LR and carton number on every label', async () => {
        expect(labelBarcodeText(' AGY/2026-27/000123 ', 4)).toBe('AGY/2026-27/000123#4')
        const read = parseCartonsRead(envelope())!
        const doc = await buildLabelsPdf(read)
        const text = new TextDecoder('latin1').decode(new Uint8Array(doc.output('arraybuffer')))
        for (const n of [1, 2, 3]) expect(text).toContain(`(${labelBarcodeText(read.grNumber, n)})`)
        // One filled rectangle per bar: start B alone has three bars, so a page carries many more.
        const fills = text.match(/ re\s*\n?f\b/g) ?? []
        expect(fills.length).toBeGreaterThan(3 * 20)
    })

    it('refuses an LR number too long to scan rather than printing thin bars', async () => {
        const read = parseCartonsRead(envelope({ gr_number: 'X'.repeat(40) }))!
        await expect(buildLabelsPdf(read)).rejects.toThrow(/too long to print as a barcode/)
    })

    it('refuses to build labels when there are no cartons', async () => {
        await expect(buildLabelsPdf(parseCartonsRead(envelope({ cartons: [] }))!)).rejects.toThrow()
    })
})
