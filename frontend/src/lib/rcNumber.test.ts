import { describe, expect, it } from 'vitest'
import { normaliseRcNumber, rcNumberProblem } from './rcNumber'

// OPS-16: one vehicle number, one spelling. Spaces, hyphens and dots are dropped and letters
// uppercased, so "dl 01 ab-1234" and "DL01AB1234" are the same truck.
describe('normaliseRcNumber', () => {
    it('drops spaces, hyphens and dots and uppercases', () => {
        expect(normaliseRcNumber(' dl 01 ab-1234 ')).toBe('DL01AB1234')
        expect(normaliseRcNumber('MH.12.DE.1433')).toBe('MH12DE1433')
    })
})

describe('rcNumberProblem', () => {
    it('accepts the standard state format, including one-digit districts and no series letters', () => {
        for (const rc of ['DL01AB1234', 'MH12DE1433', 'DL3CAB1234', 'KA05EK1111', 'DL011234', 'TN1A0001']) {
            expect(rcNumberProblem(rc), rc).toBeNull()
        }
    })

    it('accepts the Bharat (BH) series', () => {
        expect(rcNumberProblem('22BH1234AB')).toBeNull()
        expect(rcNumberProblem('21BH0001A')).toBeNull()
    })

    it('accepts the pre-1989 three-letter format still carried by older vehicles', () => {
        for (const rc of ['DLC1234', 'MRT1', 'UPK123', 'WBA4521']) {
            expect(rcNumberProblem(rc), rc).toBeNull()
        }
    })

    it('refuses a four-letter series, which no state issues', () => {
        expect(rcNumberProblem('MH12JRNY0003')).toBe('Enter a valid vehicle number, like MH12AB1234')
    })

    it('normalises before checking', () => {
        expect(rcNumberProblem('dl 01 ab 1234')).toBeNull()
    })

    it('refuses an empty value and anything that is not a registration number', () => {
        expect(rcNumberProblem('   ')).toBe('RC number is required')
        for (const rc of ['RC-123', 'HELLO', '12345678', 'DL01AB123', 'DL01ABCD1234', 'D01AB1234']) {
            expect(rcNumberProblem(rc), rc).toBe('Enter a valid vehicle number, like MH12AB1234')
        }
    })
})
