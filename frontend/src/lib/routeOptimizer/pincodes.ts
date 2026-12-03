/**
 * Places a route stop by its 6-digit Indian PIN code, from a table built by
 * scripts/build_pincode_centroids.mjs out of GeoNames postal codes (CC BY 4.0).
 *
 * The table holds about three in four PIN codes. PIN codes with only district-level estimates in
 * the source are left out on purpose, because those points can be tens of km off. A PIN code that
 * is not in the table is never guessed: the stop falls back to the city name in the same text, and
 * is reported as not located when there is none.
 *
 * Pure apart from loadPincodeTable, which lazy-loads the JSON so the main bundle stays small.
 */

import { locateCity, type GeoPoint } from './distance'

/** Finds one PIN code in a place's text. Several different ones is ambiguous: null. */
export function extractPincode(place: string | null | undefined): string | null {
  if (typeof place !== 'string') return null
  const found = new Set(place.match(/(?<![0-9])[1-9][0-9]{5}(?![0-9])/g) ?? [])
  return found.size === 1 ? [...found][0] : null
}

export interface PincodeTable {
  /** Credit line that must be shown wherever the points are used. */
  readonly credit: string
  lookup(pincode: string): GeoPoint | null
  readonly size: number
}

interface PincodeDoc {
  readonly credit?: unknown
  readonly data?: unknown
}

/** Builds a table from the JSON document. Throws on a malformed document. */
export function parsePincodeTable(doc: PincodeDoc): PincodeTable {
  const { credit, data } = doc
  if (typeof credit !== 'string' || credit.trim() === '') throw new Error('PIN code table has no credit line')
  if (!Array.isArray(data) || data.length % 3 !== 0) throw new Error('PIN code table data is malformed')

  const points = new Map<string, GeoPoint>()
  for (let i = 0; i < data.length; i += 3) {
    const [pin, lat, lng] = [data[i], data[i + 1], data[i + 2]]
    if (![pin, lat, lng].every((n) => Number.isInteger(n))) throw new Error('PIN code table data is malformed')
    points.set(String(pin), { lat: lat / 1000, lng: lng / 1000 })
  }

  return {
    credit,
    size: points.size,
    lookup: (pincode) => points.get(pincode) ?? null,
  }
}

let tablePromise: Promise<PincodeTable> | null = null

/** Loads the table once per page session. A failed load can be retried. */
export function loadPincodeTable(): Promise<PincodeTable> {
  if (!tablePromise) {
    tablePromise = import('./pincodeCentroids.json')
      .then((mod) => parsePincodeTable((mod.default ?? mod) as PincodeDoc))
      .catch((error: unknown) => {
        tablePromise = null
        throw error
      })
  }
  return tablePromise
}

export type PlaceSource = 'pincode' | 'city'

export interface LocatedPlace {
  readonly point: GeoPoint
  readonly source: PlaceSource
}

/**
 * Locates a place: by its PIN code when the table has it, else by a known city name in the text.
 * With no table (not loaded yet, or failed), only city names are used.
 */
export function locatePlace(place: string | null | undefined, table: PincodeTable | null): LocatedPlace | null {
  const pincode = table ? extractPincode(place) : null
  if (pincode && table) {
    const point = table.lookup(pincode)
    if (point) return { point, source: 'pincode' }
  }
  const city = locateCity(place)
  return city ? { point: city, source: 'city' } : null
}

/** A locator for orderStops and locateStops: the point only. */
export function placeLocator(table: PincodeTable | null): (place: string) => GeoPoint | null {
  return (place) => locatePlace(place, table)?.point ?? null
}
