import { describe, expect, it } from 'vitest'
import { haversineKm } from './distance'
import { orderStops } from './orderStops'
import { extractPincode, loadPincodeTable, locatePlace, parsePincodeTable, placeLocator } from './pincodes'
import doc from './pincodeCentroids.json'

// Fixed fixture: three Delhi PIN codes as stored in the generated table (thousandths of a degree).
const fixture = parsePincodeTable({
  credit: 'PIN code locations: test',
  data: [110001, 28637, 77218, 110020, 28535, 77278, 110085, 28720, 77103],
})

describe('extractPincode', () => {
  it('finds one 6-digit PIN code in free text', () => {
    expect(extractPincode('Okhla Phase 1, New Delhi 110020')).toBe('110020')
    expect(extractPincode('110001')).toBe('110001')
  })

  it('ignores longer numbers, a leading zero and phone numbers', () => {
    expect(extractPincode('Call 9811012345')).toBeNull()
    expect(extractPincode('Plot 012345')).toBeNull()
    expect(extractPincode('Mumbai')).toBeNull()
    expect(extractPincode(null)).toBeNull()
  })

  it('treats two different PIN codes as ambiguous', () => {
    expect(extractPincode('110001 to 110020')).toBeNull()
    expect(extractPincode('110001 (110001)')).toBe('110001')
  })
})

describe('parsePincodeTable', () => {
  it('refuses a table with no credit line or broken data', () => {
    expect(() => parsePincodeTable({ data: [] })).toThrow(/credit/)
    expect(() => parsePincodeTable({ credit: 'x', data: [110001, 28637] })).toThrow(/malformed/)
    expect(() => parsePincodeTable({ credit: 'x', data: [110001, 28.6, 77] })).toThrow(/malformed/)
  })
})

describe('locatePlace', () => {
  it('uses the PIN code when the table has it', () => {
    expect(locatePlace('Okhla 110020', fixture)).toEqual({ point: { lat: 28.535, lng: 77.278 }, source: 'pincode' })
  })

  it('falls back to a city name when the PIN code is not in the table, and never guesses', () => {
    expect(locatePlace('Noida 201301', fixture)).toBeNull()
    expect(locatePlace('Delhi 201301', fixture)?.source).toBe('city')
    expect(locatePlace('Unknown place', fixture)).toBeNull()
  })

  it('uses city names only while the table is not loaded', () => {
    expect(locatePlace('Okhla 110020', null)).toBeNull()
    expect(locatePlace('Mumbai', null)?.source).toBe('city')
  })
})

describe('orderStops with PIN codes', () => {
  it('orders Delhi stops that the city table alone cannot place', () => {
    const destinations = ['Rohini 110085', 'Okhla 110020']
    const cityOnly = orderStops({ start: 'GPO 110001', destinations })
    expect(cityOnly.startLocated).toBe(false)

    const result = orderStops({ start: 'GPO 110001', destinations, locate: placeLocator(fixture) })
    expect(result.startLocated).toBe(true)
    expect(result.unlocated).toEqual([])
    expect(result.order).toHaveLength(2)
    expect(result.optimisedKm).toBeGreaterThan(0)
    expect(result.optimisedKm).toBeLessThan(80)
  })
})

describe('generated table', () => {
  it('carries the GeoNames credit and most Indian PIN codes', () => {
    expect(doc.credit).toMatch(/GeoNames.*CC BY 4\.0/)
    const table = parsePincodeTable(doc)
    expect(table.size).toBeGreaterThan(14000)
  })

  it('places New Delhi GPO (110001) within 2 km of Connaught Place', async () => {
    const table = await loadPincodeTable()
    const gpo = table.lookup('110001')
    expect(gpo).not.toBeNull()
    expect(haversineKm(gpo!, { lat: 28.6315, lng: 77.2167 })).toBeLessThan(2)
  })

  it('leaves out PIN codes the source only estimates at district level', () => {
    expect(parsePincodeTable(doc).lookup('201301')).toBeNull()
  })
})
