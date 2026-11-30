/**
 * Distance and time estimates for the route optimiser. Pure: no I/O, no clock, no randomness.
 *
 * There is no road network here. A road distance is the straight-line (haversine) distance
 * multiplied by ROAD_FACTOR, and a travel time is that distance divided by AVERAGE_TRUCK_SPEED_KMH.
 * Both are estimates. Live traffic, exact road routes, tolls and restrictions are not used.
 *
 * Place names are resolved only against CITY_COORDINATES. A place that does not match a known
 * city (or matches more than one, such as "Mumbai to Pune") returns null. It is never guessed.
 */

import { haversineKm, type GeoPoint } from '../truckSelection/scoreTrucks'

/** Straight-line distance is multiplied by this factor to estimate road distance. */
export const ROAD_FACTOR = 1.3

/** Average planning speed for a loaded truck on Indian highways, in km per hour. */
export const AVERAGE_TRUCK_SPEED_KMH = 40

/** Major Indian cities as [latitude, longitude]. The single city table for route code. */
export const CITY_COORDINATES: Readonly<Record<string, readonly [number, number]>> = {
  mumbai: [19.076, 72.8777],
  delhi: [28.6139, 77.209],
  bangalore: [12.9716, 77.5946],
  hyderabad: [17.385, 78.4867],
  chennai: [13.0827, 80.2707],
  kolkata: [22.5726, 88.3639],
  pune: [18.5204, 73.8567],
  ahmedabad: [23.0225, 72.5714],
  jaipur: [26.9124, 75.7873],
  lucknow: [26.8467, 80.9462],
  kanpur: [26.4499, 80.3319],
  nagpur: [21.1458, 79.0882],
  indore: [22.7196, 75.8577],
  thane: [19.2183, 72.9781],
  bhopal: [23.2599, 77.4126],
  visakhapatnam: [17.6868, 83.2185],
  vadodara: [22.3072, 73.1812],
  firozabad: [27.1592, 78.3952],
  ludhiana: [30.901, 75.8573],
  rajkot: [22.3039, 70.8022],
  agra: [27.1767, 78.0081],
  siliguri: [26.7271, 88.3953],
  durgapur: [23.5204, 87.3119],
  chandigarh: [30.7333, 76.7794],
  coimbatore: [11.0168, 76.9558],
  madurai: [9.9252, 78.1198],
  mysore: [12.2958, 76.6394],
  guwahati: [26.1445, 91.7362],
  bhubaneswar: [20.2961, 85.8245],
  patna: [25.5941, 85.1376],
}

/**
 * Road distances and durations between a start point and located stops, from a road routing server
 * (see roadProvider.ts). Node 0 is the start. Node k is the k-th located destination in typed order.
 * `km[a][b]` and `hours[a][b]` are the road cost of driving from node a to node b. Driving is not
 * always symmetric (one-way streets), so the two directions are kept separate.
 */
export interface RoadMatrix {
  readonly km: readonly (readonly number[])[]
  readonly hours: readonly (readonly number[])[]
}

/** Normalises a place name for matching: lower case, punctuation to spaces, single spaces. */
function normalisePlace(place: string): string {
  return place
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Resolves a free-text place name to a known city. Returns null when the name is blank,
 * matches no known city, or names more than one city (for example "Mumbai to Pune").
 * A city matches when its name appears as whole words in the place, so "Mumbai Warehouse A"
 * resolves to Mumbai but "Pumpkin" does not resolve to Pune.
 */
export function locateCity(place: string | null | undefined): GeoPoint | null {
  if (typeof place !== 'string') return null
  const text = normalisePlace(place)
  if (text.length === 0) return null

  const padded = ` ${text} `
  const matches = Object.keys(CITY_COORDINATES).filter((city) => padded.includes(` ${city} `))
  if (matches.length !== 1) return null

  const [lat, lng] = CITY_COORDINATES[matches[0]]
  return { lat, lng }
}

/** Estimated road distance in km between two points: straight line times ROAD_FACTOR. */
export function estimatedRoadKm(a: GeoPoint, b: GeoPoint): number {
  return haversineKm(a, b) * ROAD_FACTOR
}

/** Estimated travel time in hours for a distance at AVERAGE_TRUCK_SPEED_KMH. */
export function estimatedHours(km: number): number {
  if (!Number.isFinite(km) || km <= 0) return 0
  return km / AVERAGE_TRUCK_SPEED_KMH
}

export { haversineKm, type GeoPoint }
