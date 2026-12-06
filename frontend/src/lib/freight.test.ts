import { describe, expect, it } from 'vitest'
import { FREIGHT_PENDING_LABEL, formatFreight, freightAmount } from './freight'

// BOOK-2: shipments.estimated_cost is the freight. It is NULL until a fare is confirmed, and must never be shown
// as ₹0 or replaced by the declared goods value.
describe('freightAmount', () => {
  it.each([
    [4200, 4200],
    ['1850.50', 1850.5],
    [0.5, 0.5],
  ])('keeps a positive freight %s as %s', (raw, expected) => {
    expect(freightAmount(raw)).toBe(expected)
  })

  it.each([[null], [undefined], [0], ['0'], [''], [-10], ['abc'], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    'treats %s as not yet priced (null)',
    (raw) => {
      expect(freightAmount(raw)).toBeNull()
    }
  )
})

describe('formatFreight', () => {
  it('formats a known freight in rupees, Indian grouping', () => {
    expect(formatFreight(125000)).toBe('₹1,25,000')
  })

  it('says "Price on confirmation" for a missing or zero freight, never ₹0', () => {
    expect(FREIGHT_PENDING_LABEL).toBe('Price on confirmation')
    expect(formatFreight(null)).toBe('Price on confirmation')
    expect(formatFreight(0)).toBe('Price on confirmation')
    expect(formatFreight(undefined)).not.toContain('₹')
  })

  it('uses the caller formatter for a known freight only', () => {
    const fmt = (n: number) => `INR ${n}`
    expect(formatFreight(900, fmt)).toBe('INR 900')
    expect(formatFreight(null, fmt)).toBe('Price on confirmation')
  })
})
