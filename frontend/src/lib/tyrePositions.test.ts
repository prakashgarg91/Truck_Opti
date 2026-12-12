import { describe, expect, it } from 'vitest'
import { describePosition, guessLayout, isKnownPositionCode, labelForCode, positionsFor } from './tyrePositions'

// Issue #134: fixed tyre position codes per axle layout.

describe('tyrePositions', () => {
    it('lists each layout front to back with one spare', () => {
        expect(positionsFor('6W').map((p) => p.code)).toEqual(['FL', 'FR', 'R1LO', 'R1LI', 'R1RI', 'R1RO', 'SP'])
        expect(positionsFor('10W').map((p) => p.code)).toEqual(['FL', 'FR', 'R1LO', 'R1LI', 'R1RI', 'R1RO', 'R2LO', 'R2LI', 'R2RI', 'R2RO', 'SP'])
        expect(positionsFor('12W').map((p) => p.code)).toEqual(['FL', 'FR', 'F2L', 'F2R', 'R1LO', 'R1LI', 'R1RI', 'R1RO', 'R2LO', 'R2LI', 'R2RI', 'R2RO', 'SP'])
        expect(positionsFor('14W').map((p) => p.code)).toEqual(['FL', 'FR', 'R1LO', 'R1LI', 'R1RI', 'R1RO', 'R2LO', 'R2LI', 'R2RI', 'R2RO', 'R3LO', 'R3LI', 'R3RI', 'R3RO', 'SP'])
        expect(positionsFor('16W')).toHaveLength(17)
    })

    it('has as many road wheels as the layout name, plus one spare', () => {
        for (const [layout, wheels] of [['6W', 6], ['10W', 10], ['12W', 12], ['14W', 14], ['16W', 16]] as const) {
            const all = positionsFor(layout)
            expect(all.filter((p) => p.code !== 'SP')).toHaveLength(wheels)
            expect(all.filter((p) => p.code === 'SP')).toHaveLength(1)
        }
    })

    it('keeps every code short enough for the database column', () => {
        for (const p of positionsFor('16W')) expect(p.code).toMatch(/^[A-Z0-9]{2,4}$/)
    })

    it('gives plain labels and leaves older typed values unchanged', () => {
        expect(labelForCode('FL')).toBe('Front left')
        expect(labelForCode('F2R')).toBe('Front axle 2, right')
        expect(labelForCode('R3RO')).toBe('Rear axle 3, right outer')
        expect(labelForCode('RR2')).toBe('RR2')
        expect(describePosition('R1LI')).toBe('Rear axle 1, left inner (R1LI)')
        expect(describePosition('RR2')).toBe('RR2')
        expect(describePosition('')).toBe('')
        expect(isKnownPositionCode('SP')).toBe(true)
        expect(isKnownPositionCode('sp')).toBe(false)
    })

    it('guesses the smallest layout that holds the fitted codes', () => {
        expect(guessLayout(['FL', 'RR2'])).toBe('6W')
        expect(guessLayout(['R2LO'])).toBe('10W')
        expect(guessLayout(['F2L'])).toBe('12W')
        expect(guessLayout(['R3RO'])).toBe('14W')
        expect(guessLayout(['F2L', 'R3RO'])).toBe('16W')
        expect(guessLayout(['RR2', ''])).toBeNull()
    })
})
