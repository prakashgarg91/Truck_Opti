import { describe, expect, it } from 'vitest'
import { BUILTIN_TRUCK_CATALOG } from './truckCatalog'
import { readRouteDraft, routeBookingDraft, routeBookingSummary, routeCost, routeDraftMatches } from './routeBooking'

// BOOK-28: route costs come from the truck rate card (catalog cost per km), and a planned route can be booked.

describe('routeCost', () => {
  it('prices the distance at the rate-card rate of the truck type', () => {
    expect(routeCost(512.4, 'eicher_14ft', BUILTIN_TRUCK_CATALOG)).toEqual({ amount: 11273, ratePerKm: 22, vehicleType: 'eicher_14ft' })
    expect(routeCost(100, 'tata_ace', BUILTIN_TRUCK_CATALOG)).toEqual({ amount: 1200, ratePerKm: 12, vehicleType: 'tata_ace' })
  })

  it('is not priced when the truck type is unknown, has no rate, or the distance is not usable', () => {
    expect(routeCost(100, 'no_such_truck', BUILTIN_TRUCK_CATALOG)).toEqual({ amount: null, ratePerKm: null, vehicleType: null })
    expect(routeCost(100, null, BUILTIN_TRUCK_CATALOG)).toEqual({ amount: null, ratePerKm: null, vehicleType: null })
    const free = [{ ...BUILTIN_TRUCK_CATALOG[0], costPerKm: 0 }]
    expect(routeCost(100, free[0].code, free)).toEqual({ amount: null, ratePerKm: null, vehicleType: free[0].code })
    expect(routeCost(Number.NaN, 'tata_ace', BUILTIN_TRUCK_CATALOG).amount).toBeNull()
    expect(routeCost(-5, 'tata_ace', BUILTIN_TRUCK_CATALOG).amount).toBeNull()
  })

  it('prices a zero-km route at zero', () => {
    expect(routeCost(0, 'tata_ace', BUILTIN_TRUCK_CATALOG)).toEqual({ amount: 0, ratePerKm: 12, vehicleType: 'tata_ace' })
  })
})

const route = {
  id: 'r-1',
  name: 'Delhi run',
  start_location: 'Delhi',
  destinations: ['Jaipur', 'Agra'],
  total_distance: 512,
  vehicle_type: 'eicher_14ft',
  cost_rate_per_km: 22,
}

describe('routeBookingDraft', () => {
  it('books from the start to the last stop, with the stops between as via', () => {
    expect(routeBookingDraft(route)).toEqual({
      routeId: 'r-1',
      routeName: 'Delhi run',
      origin: 'Delhi',
      destination: 'Agra',
      via: ['Jaipur'],
      vehicleType: 'eicher_14ft',
      km: 512,
    })
  })

  it('a round trip drops at the last stop before coming back to the start', () => {
    const draft = routeBookingDraft({ ...route, destinations: ['Jaipur', 'Agra', ' delhi '] })
    expect(draft?.destination).toBe('Agra')
    expect(draft?.via).toEqual(['Jaipur'])
  })

  it('has no draft without a start or a stop, and no truck type for a route saved before rate cards', () => {
    expect(routeBookingDraft({ ...route, destinations: [] })).toBeNull()
    expect(routeBookingDraft({ ...route, destinations: ['Delhi'] })).toBeNull()
    expect(routeBookingDraft({ ...route, start_location: '  ' })).toBeNull()
    expect(routeBookingDraft({ ...route, vehicle_type: undefined, cost_rate_per_km: undefined })?.vehicleType).toBeNull()
  })

  it('reads string numbers from the database and ignores a bad distance', () => {
    expect(routeBookingDraft({ ...route, total_distance: '512.40' as unknown as number })?.km).toBe(512.4)
    expect(routeBookingDraft({ ...route, total_distance: null as unknown as number })?.km).toBeNull()
  })
})

describe('readRouteDraft', () => {
  it('reads a draft passed in router state and rejects a malformed one', () => {
    const draft = routeBookingDraft(route)
    expect(readRouteDraft({ fromRoute: draft })).toEqual(draft)
    expect(readRouteDraft(null)).toBeNull()
    expect(readRouteDraft({ fromRoute: { ...draft, routeId: '' } })).toBeNull()
    expect(readRouteDraft({ fromRoute: { ...draft, origin: 3 } })).toBeNull()
    expect(readRouteDraft({ fromRoute: { ...draft, km: -1, via: 'x', vehicleType: 7 } })).toEqual({
      ...draft,
      km: null,
      via: [],
      vehicleType: null,
    })
  })
})

describe('routeBookingSummary', () => {
  const draft = routeBookingDraft(route)!

  it('names the route, its stops and the rate-card estimate for the truck type now chosen', () => {
    expect(routeBookingSummary(draft, 'eicher_14ft', BUILTIN_TRUCK_CATALOG)).toEqual({
      route: 'From your route "Delhi run": Delhi → Jaipur → Agra, about 512 km.',
      estimate: 'Estimated cost ₹11,264 at ₹22/km (rate card). Tolls are not included. The price is confirmed after booking.',
    })
    expect(routeBookingSummary(draft, 'tata_407', BUILTIN_TRUCK_CATALOG).estimate).toContain('₹9,216 at ₹18/km')
  })

  it('gives no estimate without a distance or a rate', () => {
    expect(routeBookingSummary({ ...draft, km: null }, 'eicher_14ft', BUILTIN_TRUCK_CATALOG)).toEqual({
      route: 'From your route "Delhi run": Delhi → Jaipur → Agra.',
      estimate: null,
    })
    expect(routeBookingSummary(draft, 'no_such_truck', BUILTIN_TRUCK_CATALOG).estimate).toBeNull()
  })
})

describe('routeDraftMatches', () => {
  const draft = routeBookingDraft(route)!

  it('holds while the pickup and drop are still the route\'s, ignoring case and outer spaces', () => {
    expect(routeDraftMatches(draft, 'Delhi', 'Agra')).toBe(true)
    expect(routeDraftMatches(draft, '  delhi ', 'AGRA  ')).toBe(true)
  })

  it('no longer holds once the pickup or the drop is changed', () => {
    expect(routeDraftMatches(draft, 'Gurgaon', 'Agra')).toBe(false)
    expect(routeDraftMatches(draft, 'Delhi', 'Mathura')).toBe(false)
    expect(routeDraftMatches(draft, '', 'Agra')).toBe(false)
  })
})
