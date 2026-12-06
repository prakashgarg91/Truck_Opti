import { describe, expect, it } from 'vitest'
import { formatInr, paiseToWords, parseQuantity, rupeesToPaise, STATE_CODE_PATTERN, gstinStateCode } from './invoiceMoney'

describe('formatInr', () => {
  it.each([
    [0, '₹0.00'],
    [5, '₹0.05'],
    [99999, '₹999.99'],
    [100000, '₹1,000.00'],
    [12345678, '₹1,23,456.78'],
    [123456789, '₹12,34,567.89'],
    [1000000000, '₹1,00,00,000.00'],
    [-250, '-₹2.50'],
  ])('formats %i paise', (paise, expected) => {
    expect(formatInr(paise)).toBe(expected)
  })
})

describe('rupeesToPaise', () => {
  it.each([
    ['0', 0],
    ['1', 100],
    ['1.5', 150],
    ['1.05', 105],
    ['0.1', 10],
    ['19.99', 1999],
    ['1,234.50', 123450],
    ['  12 ', 1200],
    ['4.35', 435],
    ['1.15', 115],
  ])('converts %s exactly', (text, paise) => {
    expect(rupeesToPaise(text)).toBe(paise)
  })

  it.each(['', 'abc', '-1', '1.234', '1.', '.5', '1e3', '1,2,3x'])('rejects %j', (text) => {
    expect(rupeesToPaise(text)).toBeNull()
  })
})

describe('parseQuantity', () => {
  it('accepts up to three decimals and rejects zero or garbage', () => {
    expect(parseQuantity('2.5')).toBe(2.5)
    expect(parseQuantity('0.001')).toBe(0.001)
    expect(parseQuantity('0')).toBeNull()
    expect(parseQuantity('1.2345')).toBeNull()
    expect(parseQuantity('-1')).toBeNull()
    expect(parseQuantity('')).toBeNull()
  })
})

describe('STATE_CODE_PATTERN', () => {
  it('accepts 01 to 38 only', () => {
    expect(STATE_CODE_PATTERN.test('07')).toBe(true)
    expect(STATE_CODE_PATTERN.test('38')).toBe(true)
    expect(STATE_CODE_PATTERN.test('00')).toBe(false)
    expect(STATE_CODE_PATTERN.test('39')).toBe(false)
    expect(STATE_CODE_PATTERN.test('7')).toBe(false)
  })
})

describe('paiseToWords', () => {
  it('writes rupees and paise in the Indian system', () => {
    expect(paiseToWords(0)).toBe('Indian Rupees Zero Only')
    expect(paiseToWords(100)).toBe('Indian Rupees One Only')
    expect(paiseToWords(58882)).toBe('Indian Rupees Five Hundred Eighty Eight and Eighty Two Paise Only')
    expect(paiseToWords(123456700)).toBe('Indian Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven Only')
    expect(paiseToWords(1_00_00_000_00)).toBe('Indian Rupees One Crore Only')
    expect(paiseToWords(50)).toBe('Indian Rupees Zero and Fifty Paise Only')
    expect(paiseToWords(1900)).toBe('Indian Rupees Nineteen Only')
  })
  it('refuses a negative, fractional or unsafe amount', () => {
    expect(paiseToWords(-1)).toBeNull()
    expect(paiseToWords(10.5)).toBeNull()
    expect(paiseToWords(Number.MAX_SAFE_INTEGER + 2)).toBeNull()
  })
})

describe('gstinStateCode (MONEY-2)', () => {
    it('reads the state code from the first two digits of a GSTIN', () => {
        expect(gstinStateCode('27ABCDE1234F1Z5')).toBe('27')
        expect(gstinStateCode(' 07ABCDE1234F1Z5 ')).toBe('07')
    })
    it('returns null with no GSTIN or a prefix that is not a state code', () => {
        expect(gstinStateCode(null)).toBeNull()
        expect(gstinStateCode(undefined)).toBeNull()
        expect(gstinStateCode('')).toBeNull()
        expect(gstinStateCode('99ABCDE1234F1Z5')).toBeNull()
        expect(gstinStateCode('AB')).toBeNull()
    })
})
