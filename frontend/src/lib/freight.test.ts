import { describe, expect, it } from 'vitest'
import { FREIGHT_PENDING_LABEL, formatFreight, formatShipmentFreight, freightAmount, shipmentFreight } from './freight'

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

// PR #104 follow-up: shipments booked on NewShipmentPage before #104 saved the declared goods value as the
// freight (estimated_cost = estimated_value, no truck_id). Data is not rewritten, so the reader treats such a
// row as not yet priced.
describe('shipmentFreight (legacy goods-value rows)', () => {
  it('treats estimated_cost equal to estimated_value on a row with no truck as not yet priced', () => {
    expect(shipmentFreight({ estimated_cost: 50000, estimated_value: 50000, truck_id: null })).toBeNull()
    expect(shipmentFreight({ estimated_cost: '50000.00', estimated_value: 50000, truck_id: null })).toBeNull()
    expect(shipmentFreight({ estimated_cost: 50000, estimated_value: '50000' })).toBeNull()
    expect(formatShipmentFreight({ estimated_cost: 50000, estimated_value: 50000, truck_id: null })).toBe('Price on confirmation')
  })

  it('keeps a real freight that differs from the goods value', () => {
    expect(shipmentFreight({ estimated_cost: 18500, estimated_value: 75000, truck_id: null })).toBe(18500)
    expect(shipmentFreight({ estimated_cost: 18500, estimated_value: null, truck_id: null })).toBe(18500)
    expect(shipmentFreight({ estimated_cost: 18500 })).toBe(18500)
  })

  it('keeps a packing booking (it has a truck) even when the amounts happen to match', () => {
    expect(shipmentFreight({ estimated_cost: 4200, estimated_value: 4200, truck_id: 'truck-1' })).toBe(4200)
  })

  it('still treats missing or zero freight as not yet priced', () => {
    expect(shipmentFreight({ estimated_cost: 0, estimated_value: 0, truck_id: null })).toBeNull()
    expect(shipmentFreight({ estimated_cost: null, estimated_value: 900 })).toBeNull()
    expect(shipmentFreight(null)).toBeNull()
    expect(shipmentFreight(undefined)).toBeNull()
  })

  it('accepts a PostgREST embed given as a one-row array', () => {
    expect(shipmentFreight([{ estimated_cost: 900, estimated_value: 900, truck_id: null }])).toBeNull()
    expect(shipmentFreight([{ estimated_cost: 900, estimated_value: 100, truck_id: null }])).toBe(900)
  })

  it('freightAmount applies the same rule when the shipment row is passed', () => {
    const row = { estimated_cost: 50000, estimated_value: 50000, truck_id: null }
    expect(freightAmount(row.estimated_cost, row)).toBeNull()
    expect(freightAmount(row.estimated_cost)).toBe(50000)
  })

  it('formatShipmentFreight uses the caller formatter for a priced row', () => {
    expect(formatShipmentFreight({ estimated_cost: 900, estimated_value: 100 }, (n) => `INR ${n}`)).toBe('INR 900')
  })
})
