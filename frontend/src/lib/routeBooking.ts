import type { TruckCatalogEntry } from './truckCatalog'
import { formatCurrency } from '../utils/formatters'

/**
 * BOOK-28: route costs and "Book this route".
 *
 * A route is priced from the truck rate card: the chosen truck type's rupees per km in the one truck catalog
 * (public.trucks.cost_per_km, the same rate the Packing page booking estimate uses). The old fixed Rs 12/km fuel
 * plus Rs 1.5/km toll is gone. Tolls are not estimated separately. The figure is an estimate only: it is never
 * saved as a shipment's fare (BOOK-2, "Price on confirmation").
 *
 * A saved route can be booked: /booking/new receives the route's start, last stop, truck type and distance, and the
 * shipment keeps the route's id and its stops on the way (shipments.route_id and shipments.via_stops, 20261212091000)
 * while the form's pickup and drop are still the route's (routeDraftMatches).
 */

export interface RouteCost {
  /** Whole rupees, or null when the route cannot be priced from the rate card. */
  amount: number | null
  /** The rate-card rupees per km used, or null when there is none. */
  ratePerKm: number | null
  /** The catalog truck code priced, or null when the code is not in the catalog. */
  vehicleType: string | null
}

export function routeCost(
  km: number,
  vehicleType: string | null | undefined,
  catalog: readonly TruckCatalogEntry[],
): RouteCost {
  const entry = vehicleType ? catalog.find((e) => e.code === vehicleType) : undefined
  if (!entry) return { amount: null, ratePerKm: null, vehicleType: null }
  const rate = entry.costPerKm
  if (!(Number.isFinite(rate) && rate > 0)) return { amount: null, ratePerKm: null, vehicleType: entry.code }
  if (!(Number.isFinite(km) && km >= 0)) return { amount: null, ratePerKm: rate, vehicleType: entry.code }
  return { amount: Math.round(km * rate), ratePerKm: rate, vehicleType: entry.code }
}

/** What the Routes page hands to /booking/new in router state ({ fromRoute }). */
export interface RouteBookingDraft {
  routeId: string
  routeName: string
  origin: string
  destination: string
  /** Stops between the start and the drop, in route order. */
  via: string[]
  /** Catalog truck code the route was priced for, or null for routes saved before rate cards. */
  vehicleType: string | null
  /** Route distance in km, or null when it is not a usable number. */
  km: number | null
}

export interface BookableRoute {
  id: string
  name: string
  start_location: string
  destinations: readonly string[]
  total_distance: number | string | null
  vehicle_type?: string | null
  cost_rate_per_km?: number | string | null
}

const samePlace = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

const kmOf = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * The booking a saved route stands for: pickup at the start, drop at the last stop. A round trip's final return to
 * the start is not the drop. Null when the route has no start or no stop other than the start.
 */
export function routeBookingDraft(route: BookableRoute): RouteBookingDraft | null {
  const origin = route.start_location.trim()
  if (!origin) return null
  const stops = route.destinations.map((d) => d.trim()).filter((d) => d !== '')
  while (stops.length > 0 && samePlace(stops[stops.length - 1], origin)) stops.pop()
  if (stops.length === 0) return null
  return {
    routeId: route.id,
    routeName: route.name,
    origin,
    destination: stops[stops.length - 1],
    via: stops.slice(0, -1),
    vehicleType: route.vehicle_type ? route.vehicle_type : null,
    km: kmOf(route.total_distance),
  }
}

/** Reads a draft passed in router state ({ fromRoute }); null when absent or malformed. */
export function readRouteDraft(state: unknown): RouteBookingDraft | null {
  const raw = (state as { fromRoute?: unknown } | null | undefined)?.fromRoute as Record<string, unknown> | undefined
  if (!raw || typeof raw !== 'object') return null
  const { routeId, routeName, origin, destination } = raw
  if (typeof routeId !== 'string' || !routeId) return null
  if (typeof origin !== 'string' || !origin.trim()) return null
  if (typeof destination !== 'string' || !destination.trim()) return null
  return {
    routeId,
    routeName: typeof routeName === 'string' ? routeName : '',
    origin,
    destination,
    via: Array.isArray(raw.via) ? raw.via.filter((v): v is string => typeof v === 'string') : [],
    vehicleType: typeof raw.vehicleType === 'string' && raw.vehicleType ? raw.vehicleType : null,
    km: kmOf(raw.km),
  }
}

/**
 * Whether the booking form still describes the route the draft came from: its pickup and drop are the draft's
 * (trimmed, case-insensitive). Once either is edited, the route link, its stops and its estimate no longer apply.
 * The truck type is not compared: the estimate already follows the truck type chosen.
 */
export function routeDraftMatches(draft: RouteBookingDraft, origin: string, destination: string): boolean {
  return samePlace(draft.origin, origin) && samePlace(draft.destination, destination)
}

/** The lines the booking form shows for a booking started from a route. The estimate follows the truck type chosen. */
export function routeBookingSummary(
  draft: RouteBookingDraft,
  vehicleType: string,
  catalog: readonly TruckCatalogEntry[],
): { route: string; estimate: string | null } {
  const stops = [draft.origin, ...draft.via, draft.destination].join(' → ')
  const km = draft.km === null ? '' : `, about ${Math.round(draft.km).toLocaleString('en-IN')} km`
  const route = `From your route "${draft.routeName}": ${stops}${km}.`
  if (draft.km === null) return { route, estimate: null }
  const cost = routeCost(draft.km, vehicleType, catalog)
  if (cost.amount === null || cost.ratePerKm === null) return { route, estimate: null }
  return {
    route,
    estimate: `Estimated cost ${formatCurrency(cost.amount)} at ${formatCurrency(cost.ratePerKm)}/km (rate card). Tolls are not included. The price is confirmed after booking.`,
  }
}
