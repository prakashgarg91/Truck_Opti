import { describe, expect, it } from 'vitest'
import {
  AVERAGE_TRUCK_SPEED_KMH,
  CITY_COORDINATES,
  ROAD_FACTOR,
  estimatedHours,
  estimatedRoadKm,
  haversineKm,
  locateCity,
} from './distance'

describe('locateCity', () => {
  it('resolves an exact city name, case and spacing insensitive', () => {
    expect(locateCity('Mumbai')).toEqual({ lat: 19.076, lng: 72.8777 })
    expect(locateCity('  PUNE  ')).toEqual({ lat: 18.5204, lng: 73.8567 })
  })

  it('resolves a place that contains a city name as whole words', () => {
    expect(locateCity('Mumbai Warehouse A')).toEqual(locateCity('mumbai'))
    expect(locateCity('Delhi, NCR depot')).toEqual(locateCity('delhi'))
  })

  it('returns null for unknown places instead of guessing', () => {
    expect(locateCity('Atlantis')).toBeNull()
    expect(locateCity('Pumpkin')).toBeNull()
    expect(locateCity('pur')).toBeNull()
  })

  it('returns null for blank, missing or non-string input', () => {
    expect(locateCity('')).toBeNull()
    expect(locateCity('   ')).toBeNull()
    expect(locateCity(null)).toBeNull()
    expect(locateCity(undefined)).toBeNull()
    expect(locateCity(42 as unknown as string)).toBeNull()
  })

  it('returns null when a place names two cities', () => {
    expect(locateCity('Mumbai to Pune')).toBeNull()
  })

  it('covers every city in the table under its own name', () => {
    for (const city of Object.keys(CITY_COORDINATES)) {
      const [lat, lng] = CITY_COORDINATES[city]
      expect(locateCity(city)).toEqual({ lat, lng })
    }
  })
})

describe('estimatedRoadKm', () => {
  const MUMBAI = { lat: 19.076, lng: 72.8777 }
  const PUNE = { lat: 18.5204, lng: 73.8567 }

  it('is the straight line multiplied by the documented road factor', () => {
    expect(ROAD_FACTOR).toBe(1.3)
    expect(estimatedRoadKm(MUMBAI, PUNE)).toBeCloseTo(haversineKm(MUMBAI, PUNE) * 1.3, 9)
  })

  it('is zero for the same point and symmetric', () => {
    expect(estimatedRoadKm(MUMBAI, MUMBAI)).toBe(0)
    expect(estimatedRoadKm(MUMBAI, PUNE)).toBeCloseTo(estimatedRoadKm(PUNE, MUMBAI), 9)
  })

  it('is never shorter than the straight line', () => {
    expect(estimatedRoadKm(MUMBAI, PUNE)).toBeGreaterThanOrEqual(haversineKm(MUMBAI, PUNE))
  })
})

describe('estimatedHours', () => {
  it('divides by the documented average truck speed', () => {
    expect(AVERAGE_TRUCK_SPEED_KMH).toBe(40)
    expect(estimatedHours(400)).toBe(10)
    expect(estimatedHours(0)).toBe(0)
  })

  it('returns zero for negative or non-finite distances', () => {
    expect(estimatedHours(-5)).toBe(0)
    expect(estimatedHours(Number.NaN)).toBe(0)
    expect(estimatedHours(Number.POSITIVE_INFINITY)).toBe(0)
  })
})
