import { describe, expect, it } from 'vitest'
import { recommendationReason } from './recommendationReason'
import type { TruckRecommendation } from './packing'

const rec = (over: Partial<TruckRecommendation>): TruckRecommendation => ({
  truck: { id: 't', name: 'T' } as unknown as TruckRecommendation['truck'],
  itemsFit: 10,
  totalItems: 10,
  volumeUtilization: 80,
  weightUtilization: 50,
  estimatedCost: 3000,
  packedBoxes: [],
  unfitItems: [],
  ...over,
})

describe('recommendationReason', () => {
  it('explains the best truck when every item fits', () => {
    expect(recommendationReason(rec({}), rec({}), true)).toBe('All items fit, 80% full')
  })

  it('explains the best truck when some items do not fit', () => {
    expect(recommendationReason(rec({ itemsFit: 7 }), rec({ itemsFit: 7 }), true)).toBe('Fits the most items (7 of 10)')
  })

  it('says another truck fits fewer items than the best', () => {
    expect(recommendationReason(rec({ itemsFit: 6 }), rec({}), false)).toBe('Fits fewer items than Best')
  })

  it('gives the extra cost of a pricier option', () => {
    expect(recommendationReason(rec({ estimatedCost: 4200 }), rec({}), false)).toBe('₹1,200 more than Best')
  })

  it('says why a cheaper option ranks lower', () => {
    expect(recommendationReason(rec({ estimatedCost: 2500, volumeUtilization: 40 }), rec({}), false)).toBe('₹500 cheaper, but only 40% full')
  })

  it('handles an equal cost', () => {
    expect(recommendationReason(rec({ volumeUtilization: 60 }), rec({}), false)).toBe('Same cost as Best, 60% full')
  })
})
