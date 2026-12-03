import { describe, expect, it } from 'vitest'
import { CODE128_PATTERNS, code128Bars, code128Encodable, code128Modules, code128Values } from './code128'

const digits = (p: string) => Array.from(p, Number)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

describe('code 128 table', () => {
    it('has 107 symbols, each 11 modules wide and the stop 13', () => {
        expect(CODE128_PATTERNS).toHaveLength(107)
        CODE128_PATTERNS.slice(0, 106).forEach((p, v) => {
            expect(p, `symbol ${v}`).toMatch(/^[1-4]{6}$/)
            expect(sum(digits(p)), `symbol ${v}`).toBe(11)
        })
        expect(CODE128_PATTERNS[106]).toBe('2331112')
    })

    it('gives every symbol an even number of bar modules, the code\'s own parity check', () => {
        CODE128_PATTERNS.forEach((p, v) => {
            const bars = digits(p).filter((_, i) => i % 2 === 0)
            expect(sum(bars) % 2, `symbol ${v}`).toBe(0)
        })
    })

    it('has no two symbols alike', () => {
        expect(new Set(CODE128_PATTERNS).size).toBe(107)
    })
})

describe('code 128 encoding', () => {
    it('accepts printable ASCII only', () => {
        expect(code128Encodable('AGY/2026-27/000123#4')).toBe(true)
        expect(code128Encodable('')).toBe(false)
        expect(code128Encodable('LR\n1')).toBe(false)
        expect(code128Encodable('AGY/२०२६')).toBe(false)
        expect(code128Modules('é')).toBeNull()
    })

    it('frames the data with start B, a weighted modulo-103 check and stop', () => {
        // 104 + 33·1 + 34·2 + 35·3 = 310, and 310 mod 103 = 1
        expect(code128Values('ABC')).toEqual([104, 33, 34, 35, 1, 106])
    })

    it('draws 11 modules a character plus 35 for start, check and stop', () => {
        const text = 'AGY/2026-27/000123#12'
        const modules = code128Modules(text)!
        expect(modules).toHaveLength(text.length * 11 + 35)
        expect(modules.startsWith('11010010000')).toBe(true) // start B
        expect(modules.endsWith('1100011101011')).toBe(true) // stop
    })

    it('turns modules into bars', () => {
        expect(code128Bars('1101000111')).toEqual([[0, 2], [3, 1], [7, 3]])
    })
})
