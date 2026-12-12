import { describe, expect, it } from 'vitest'
import {
    autoFuelTotal,
    formatRupees,
    parseFuelForm,
    parseTyreAddForm,
    parseTyreEventForm,
    truckFuelStats,
    tyreLifeKm,
    type FuelFormInput,
} from './fleetCare'

const TODAY = '2026-11-30'

describe('truckFuelStats', () => {
    it('averages km per litre and rupees per km over plausible segments, per truck', () => {
        const stats = truckFuelStats([
            { truckId: 'T1', filledOn: '2026-11-01', odometerKm: 1000, litres: 40, totalAmount: 4000 },
            { truckId: 'T1', filledOn: '2026-11-05', odometerKm: 1400, litres: 40, totalAmount: 4400 },
            { truckId: 'T1', filledOn: '2026-11-10', odometerKm: 1800, litres: 50, totalAmount: 5000 },
            { truckId: 'T0', filledOn: '2026-11-02', odometerKm: 500, litres: 20, totalAmount: 2000 },
        ])
        expect(stats.map((s) => s.truckId)).toEqual(['T0', 'T1'])
        const t1 = stats.find((s) => s.truckId === 'T1')!
        // 800 km over 90 litres = 8.89 km/L; 9400 rupees over 800 km = 11.75 per km.
        expect(t1).toMatchObject({ fills: 3, segments: 2, excludedSegments: 0, kmPerLitre: 8.89, costPerKm: 11.75 })
        expect(stats.find((s) => s.truckId === 'T0')).toMatchObject({ fills: 1, segments: 0, kmPerLitre: null, costPerKm: null })
    })

    it('sorts fills by odometer, not by entry order', () => {
        const stats = truckFuelStats([
            { truckId: 'T1', filledOn: '2026-11-05', odometerKm: 1400, litres: 40, totalAmount: 4400 },
            { truckId: 'T1', filledOn: '2026-11-01', odometerKm: 1000, litres: 40, totalAmount: 4000 },
        ])
        expect(stats[0]).toMatchObject({ segments: 1, kmPerLitre: 10, costPerKm: 11 })
    })

    it('excludes implausible mileage and repeated odometer readings instead of averaging them in', () => {
        const stats = truckFuelStats([
            { truckId: 'T1', filledOn: '2026-11-01', odometerKm: 1000, litres: 40, totalAmount: 4000 },
            { truckId: 'T1', filledOn: '2026-11-02', odometerKm: 1500, litres: 10, totalAmount: 1000 },
            { truckId: 'T1', filledOn: '2026-11-03', odometerKm: 1500, litres: 10, totalAmount: 1000 },
        ])
        expect(stats[0]).toMatchObject({ fills: 3, segments: 0, excludedSegments: 2, kmPerLitre: null, costPerKm: null })
    })

    it('returns no stats for an empty log', () => {
        expect(truckFuelStats([])).toEqual([])
    })
})

describe('tyreLifeKm', () => {
    it('counts a completed fit to remove, keeps the run through rotations, and ignores punctures', () => {
        const life = tyreLifeKm([
            { tyreId: 'A', event: 'fit', truckId: 'T1', odometerKm: 1000, eventOn: '2026-01-01' },
            { tyreId: 'A', event: 'rotate', truckId: 'T1', odometerKm: 1500, eventOn: '2026-03-01' },
            { tyreId: 'A', event: 'puncture', truckId: 'T1', odometerKm: 1800, eventOn: '2026-04-01' },
            { tyreId: 'A', event: 'remove', truckId: 'T1', odometerKm: 2200, eventOn: '2026-05-01' },
        ])
        expect(life).toEqual([{ tyreId: 'A', lifeKm: 1200, fitted: false, truckId: null, retreads: 0 }])
    })

    it('counts an open fit up to the last recorded odometer', () => {
        const life = tyreLifeKm([
            { tyreId: 'B', event: 'fit', truckId: 'T2', odometerKm: 500, eventOn: '2026-01-01' },
            { tyreId: 'B', event: 'puncture', truckId: 'T2', odometerKm: 900, eventOn: '2026-02-01' },
        ])
        expect(life[0]).toMatchObject({ tyreId: 'B', lifeKm: 400, fitted: true, truckId: 'T2' })
    })

    it('adds up separate runs on different trucks and counts retreads without resetting life', () => {
        const life = tyreLifeKm([
            { tyreId: 'D', event: 'fit', truckId: 'T1', odometerKm: 0, eventOn: '2026-01-01' },
            { tyreId: 'D', event: 'remove', truckId: 'T1', odometerKm: 300, eventOn: '2026-02-01' },
            { tyreId: 'D', event: 'retread', truckId: null, odometerKm: null, eventOn: '2026-02-05' },
            { tyreId: 'D', event: 'fit', truckId: 'T2', odometerKm: 300, eventOn: '2026-03-01' },
            { tyreId: 'D', event: 'remove', truckId: 'T2', odometerKm: 800, eventOn: '2026-04-01' },
        ])
        expect(life[0]).toMatchObject({ lifeKm: 800, fitted: false, retreads: 1 })
    })

    it('reports a stock tyre with no km', () => {
        const life = tyreLifeKm([{ tyreId: 'C', event: 'retread', truckId: null, odometerKm: null, eventOn: '2026-02-05' }])
        expect(life[0]).toMatchObject({ lifeKm: 0, fitted: false, retreads: 1 })
    })
})

const FUEL_OK: FuelFormInput = {
    truckId: 't1',
    filledOn: '2026-11-29',
    litres: '40.5',
    pricePerLitre: '98.75',
    totalAmount: '3998.44',
    odometerKm: '120,500',
    station: ' Pump 1 ',
    paymentMode: 'card',
    receiptRef: '',
}

describe('parseFuelForm', () => {
    it('parses a valid entry into typed values', () => {
        const r = parseFuelForm(FUEL_OK, TODAY)
        expect(r).toEqual({
            ok: true,
            value: {
                truckId: 't1',
                filledOn: '2026-11-29',
                litres: 40.5,
                pricePerLitre: 98.75,
                totalAmount: 3998.44,
                odometerKm: 120500,
                station: 'Pump 1',
                paymentMode: 'card',
                receiptRef: null,
            },
        })
    })

    it.each([
        ['truckId', { truckId: '' }],
        ['filledOn', { filledOn: '2026-12-01' }],
        ['filledOn', { filledOn: '2020-11-29' }],
        ['filledOn', { filledOn: '29/11/2026' }],
        ['litres', { litres: '0' }],
        ['litres', { litres: '1001' }],
        ['pricePerLitre', { pricePerLitre: '-1' }],
        ['totalAmount', { totalAmount: '1.234' }],
        ['odometerKm', { odometerKm: '12.5' }],
        ['paymentMode', { paymentMode: 'bitcoin' }],
        ['station', { station: 'x'.repeat(121) }],
        ['receiptRef', { receiptRef: 'r'.repeat(61) }],
    ] as const)('flags %s when the input is wrong', (field, override) => {
        const r = parseFuelForm({ ...FUEL_OK, ...override }, TODAY)
        expect(r.ok).toBe(false)
        if (!r.ok) expect(Object.keys(r.errors)).toContain(field)
    })
})

describe('parseTyreAddForm', () => {
    const OK = { serialNo: ' SN-1 ', brand: 'MRF', size: '295/80R22.5', purchaseDate: '2026-10-01', cost: '12,500' }

    it('parses a valid tyre', () => {
        expect(parseTyreAddForm(OK, TODAY)).toEqual({
            ok: true,
            value: { serialNo: 'SN-1', brand: 'MRF', size: '295/80R22.5', purchaseDate: '2026-10-01', cost: 12500 },
        })
    })

    it.each([
        ['serialNo', { serialNo: '   ' }],
        ['brand', { brand: '' }],
        ['size', { size: '' }],
        ['purchaseDate', { purchaseDate: '2026-12-02' }],
        ['cost', { cost: '' }],
    ] as const)('flags %s', (field, override) => {
        const r = parseTyreAddForm({ ...OK, ...override }, TODAY)
        expect(r.ok).toBe(false)
        if (!r.ok) expect(Object.keys(r.errors)).toContain(field)
    })
})

describe('parseTyreEventForm', () => {
    it('requires a position and an odometer to fit a tyre', () => {
        const ok = parseTyreEventForm({ event: 'fit', truckId: 't1', position: 'FL', odometerKm: '1000', eventOn: '2026-11-01', notes: '' }, TODAY)
        expect(ok).toEqual({ ok: true, value: { event: 'fit', truckId: 't1', position: 'FL', odometerKm: 1000, eventOn: '2026-11-01', notes: null } })
        const noPos = parseTyreEventForm({ event: 'fit', truckId: 't1', position: '', odometerKm: '1000', eventOn: '2026-11-01', notes: '' }, TODAY)
        expect(noPos.ok === false && Object.keys(noPos.errors)).toContain('position')
    })

    it('lets a retread skip the truck, the position and the odometer', () => {
        const r = parseTyreEventForm({ event: 'retread', truckId: '', position: '', odometerKm: '', eventOn: '2026-11-01', notes: 'Vendor A' }, TODAY)
        expect(r).toEqual({ ok: true, value: { event: 'retread', truckId: null, position: null, odometerKm: null, eventOn: '2026-11-01', notes: 'Vendor A' } })
    })

    it('requires a truck and an odometer for a puncture, and rejects an unknown event', () => {
        const p = parseTyreEventForm({ event: 'puncture', truckId: '', position: '', odometerKm: '', eventOn: '2026-11-01', notes: '' }, TODAY)
        expect(p.ok === false && Object.keys(p.errors).sort()).toEqual(['odometerKm', 'truckId'])
        const bad = parseTyreEventForm({ event: 'burst', truckId: 't1', position: '', odometerKm: '1', eventOn: '2026-11-01', notes: '' }, TODAY)
        expect(bad.ok === false && Object.keys(bad.errors)).toContain('event')
    })
})

describe('formatRupees', () => {
    it('groups digits the Indian way with two decimals', () => {
        expect(formatRupees(123456.5)).toBe('₹1,23,456.50')
        expect(formatRupees(0)).toBe('₹0.00')
    })
})

describe('autoFuelTotal (#132)', () => {
    it('multiplies and rounds to paise', () => {
        expect(autoFuelTotal('30', '101.5')).toBe('3045.00')
        expect(autoFuelTotal('33.5', '94.27')).toBe('3158.05')
        expect(autoFuelTotal('1,000', '90')).toBe('90000.00')
    })
    it('is empty when a value is missing or not a positive number', () => {
        expect(autoFuelTotal('', '90')).toBe('')
        expect(autoFuelTotal('30', ' ')).toBe('')
        expect(autoFuelTotal('abc', '90')).toBe('')
        expect(autoFuelTotal('0', '90')).toBe('')
        expect(autoFuelTotal('-5', '90')).toBe('')
    })
})
