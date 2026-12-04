/**
 * Agency-side rate quote for two PIN codes (roadmap #70 item 4). Pure: no I/O, no clock.
 *
 * Pricing is not re-implemented here. The rate lookup and freight are the load planner's own
 * (loadFreight and findRate in ./loadFreight), so a quote and a planned load price the same way.
 * Distance is an estimate from the route helper (straight line times ROAD_FACTOR), never a road route.
 */

import { loadFreight, findRate, type FreightSite, type FreightTariff } from './loadFreight'
import { estimatedRoadKm, type GeoPoint } from './routeOptimizer/distance'
import type { TariffVersionRow } from '../services/agencyLoadPlansApi'

/** Six digits, the same rule the client form uses. */
export const PINCODE_PATTERN = /^[0-9]{6}$/

export const PINCODE_HINT = 'PIN code must be 6 digits.'

export function isValidPincode(value: string): boolean {
  return PINCODE_PATTERN.test(value.trim())
}

/** Maps one tariff version row from the API to the planner's freight tariff shape. */
export function freightTariffFromRow(t: TariffVersionRow): FreightTariff {
  return {
    agreementId: t.agreement_id,
    originLabel: t.origin_label,
    destinationLabel: t.destination_label,
    originPincode: t.origin_pincode,
    destinationPincode: t.destination_pincode,
    vehicleType: t.vehicle_type,
    rateBasis: t.rate_basis,
    rateAmount: t.rate_amount,
    effectiveFrom: t.effective_from,
    effectiveTo: t.effective_to,
  }
}

/** A rate is in force on the date (YYYY-MM-DD) when it has started and has not ended. */
function inForce(t: FreightTariff, asOf: string): boolean {
  return t.effectiveFrom <= asOf && (t.effectiveTo === null || asOf < t.effectiveTo)
}

/** True when the client has at least one rate in force on the date for this vehicle or any vehicle. */
export function hasActiveRateForVehicle(
  tariffs: readonly FreightTariff[],
  agreementId: string,
  vehicleType: string,
  asOf: string,
): boolean {
  return tariffs.some(
    (t) =>
      t.agreementId === agreementId &&
      (t.vehicleType === null || t.vehicleType === vehicleType) &&
      inForce(t, asOf),
  )
}

export type Serviceability = { ok: true } | { ok: false; reason: string }

/** Serviceable when both PIN codes are located and the client has a rate in force for the vehicle. */
export function serviceability(input: {
  pickup: GeoPoint | null
  drop: GeoPoint | null
  tariffs: readonly FreightTariff[]
  agreementId: string
  vehicleType: string
  vehicleLabel: string
  asOf: string
}): Serviceability {
  if (!input.pickup) return { ok: false, reason: 'The pickup PIN code is not in the PIN code table, so the stop cannot be placed.' }
  if (!input.drop) return { ok: false, reason: 'The drop PIN code is not in the PIN code table, so the stop cannot be placed.' }
  if (!hasActiveRateForVehicle(input.tariffs, input.agreementId, input.vehicleType, input.asOf)) {
    return { ok: false, reason: `This client has no rate in force for ${input.vehicleLabel}.` }
  }
  return { ok: true }
}

/** Estimated road distance in km, rounded to 0.1 km. Straight line times ROAD_FACTOR. */
export function estimateDistanceKm(a: GeoPoint, b: GeoPoint): number {
  return Math.round(estimatedRoadKm(a, b) * 10) / 10
}

export type QuoteFreight =
  | { kind: 'priced'; basis: 'per_trip' | 'per_tonne'; rate: number; amount: number }
  | { kind: 'per_km'; rate: number; estimateAmount: number }
  | { kind: 'needs_weight' }
  | { kind: 'none'; reason: 'no_rate' }

export interface QuoteFreightInput {
  tariffs: readonly FreightTariff[]
  agreementId: string
  pickupPin: string
  dropPin: string
  /** The place name as written on the rate card, optional. Used only when no rate matches by PIN code. */
  pickupName?: string
  dropName?: string
  vehicleType: string
  /** Load weight in kg. Needed only for a per-tonne rate. */
  weightKg: number | null
  distanceKm: number
  asOf: string
}

// The PIN code is the site's identity for a PIN match; the optional place name is the fallback match.
const site = (pin: string, name: string | undefined): FreightSite => ({
  label: pin,
  city: name?.trim() ? name.trim() : null,
  pincode: pin.trim(),
})

const roundRupees = (value: number) => Math.round(value * 100) / 100

/**
 * Freight for one quote, through the planner's loadFreight. A per-tonne rate with no weight is
 * reported as needs_weight, never priced at zero. A per-km rate is multiplied by the estimated
 * distance, and the result is labelled an estimate by the page.
 */
export function quoteFreight(input: QuoteFreightInput): QuoteFreight {
  const pickup = site(input.pickupPin, input.pickupName)
  const drop = site(input.dropPin, input.dropName)
  const rate = findRate(input.tariffs, input.agreementId, pickup, drop, input.vehicleType, input.asOf)
  if (!rate) return { kind: 'none', reason: 'no_rate' }
  if (rate.rateBasis === 'per_tonne' && input.weightKg === null) return { kind: 'needs_weight' }

  const freight = loadFreight({
    tariffs: input.tariffs,
    agreementIds: [input.agreementId],
    pickup,
    drop,
    vehicleType: input.vehicleType,
    totalKg: input.weightKg ?? 0,
    asOf: input.asOf,
  })
  if (freight.kind === 'priced') return { kind: 'priced', basis: freight.basis, rate: freight.rate, amount: freight.amount }
  if (freight.kind === 'per_km') {
    return { kind: 'per_km', rate: freight.rate, estimateAmount: roundRupees(freight.rate * input.distanceKm) }
  }
  return { kind: 'none', reason: 'no_rate' }
}
