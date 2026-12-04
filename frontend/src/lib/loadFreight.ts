/**
 * Freight for one planned load from the client's rate card (roadmap #67, part 2). Pure: no I/O.
 *
 * The lookup mirrors the database's agency_tariff_rate_at: a rate belongs to one client agreement,
 * an origin and a destination (matched case-insensitively on their trimmed text) and a vehicle type
 * or any vehicle; the version that started most recently on or before the date applies, and only
 * while the date is before its end. A rate for the load's own vehicle type beats an any-vehicle rate.
 * A site is matched by its city first, then by its label. When the rate carries both PIN codes and the
 * request carries both sites' PIN codes, a PIN match is tried before the name match.
 */

export type RateBasis = 'per_trip' | 'per_tonne' | 'per_km'

export interface FreightTariff {
  agreementId: string
  originLabel: string
  destinationLabel: string
  /** Six-digit PIN codes on the rate, optional. A rate matches by PIN only when both are present. */
  originPincode?: string | null
  destinationPincode?: string | null
  vehicleType: string | null
  rateBasis: RateBasis
  rateAmount: number
  effectiveFrom: string
  effectiveTo: string | null
}

export interface FreightSite {
  label: string
  city: string | null
  /** Six-digit PIN code of the site, optional. */
  pincode?: string | null
}

export type LoadFreight =
  | { kind: 'priced'; amount: number; basis: 'per_trip' | 'per_tonne'; rate: number }
  | { kind: 'per_km'; rate: number }
  | { kind: 'none'; reason: 'no_rate' | 'mixed_clients' | 'no_site' }

const key = (text: string | null | undefined) => (text ?? '').trim().toLowerCase()

/** The site's names to match against a rate, city first. */
function siteKeys(site: FreightSite | undefined): string[] {
  if (!site) return []
  return [...new Set([key(site.city), key(site.label)].filter((k) => k !== ''))]
}

/** The version that started most recently on or before the date, if it is still in force on that date. */
function latestInForce(candidates: readonly FreightTariff[], asOf: string): FreightTariff | null {
  let latest: FreightTariff | null = null
  for (const t of candidates) {
    if (t.effectiveFrom > asOf) continue
    if (!latest || t.effectiveFrom > latest.effectiveFrom) latest = t
  }
  if (!latest) return null
  return latest.effectiveTo === null || asOf < latest.effectiveTo ? latest : null
}

/** The rate in force on the date (YYYY-MM-DD) for one exact origin, destination and vehicle key. */
function rateInForce(
  tariffs: readonly FreightTariff[],
  agreementId: string,
  origin: string,
  destination: string,
  vehicleType: string | null,
  asOf: string,
): FreightTariff | null {
  return latestInForce(
    tariffs.filter(
      (t) =>
        t.agreementId === agreementId &&
        key(t.originLabel) === origin &&
        key(t.destinationLabel) === destination &&
        (t.vehicleType ?? null) === vehicleType,
    ),
    asOf,
  )
}

const pinOf = (value: string | null | undefined) => (value ?? '').trim()

/**
 * The rate in force on the date for one vehicle key whose PIN codes both equal the sites' PIN codes.
 * It applies only when both sites carry a PIN and the rate carries both of its PIN codes.
 */
function rateByPincodeInForce(
  tariffs: readonly FreightTariff[],
  agreementId: string,
  pickup: FreightSite | undefined,
  drop: FreightSite | undefined,
  vehicleType: string | null,
  asOf: string,
): FreightTariff | null {
  const pickupPin = pinOf(pickup?.pincode)
  const dropPin = pinOf(drop?.pincode)
  if (!pickupPin || !dropPin) return null
  return latestInForce(
    tariffs.filter(
      (t) =>
        t.agreementId === agreementId &&
        (t.vehicleType ?? null) === vehicleType &&
        pinOf(t.originPincode) === pickupPin &&
        pinOf(t.destinationPincode) === dropPin,
    ),
    asOf,
  )
}

/**
 * The rate for a load. For each vehicle key (the load's own type first, then any vehicle) a PIN match is
 * tried first; the place-name match is the fallback. A rate without PIN codes, or a request without them,
 * is matched by city or label exactly as before.
 */
export function findRate(
  tariffs: readonly FreightTariff[],
  agreementId: string,
  pickup: FreightSite | undefined,
  drop: FreightSite | undefined,
  vehicleType: string | null,
  asOf: string,
): FreightTariff | null {
  const vehicles = vehicleType ? [vehicleType, null] : [null]
  for (const vehicle of vehicles) {
    const byPin = rateByPincodeInForce(tariffs, agreementId, pickup, drop, vehicle, asOf)
    if (byPin) return byPin
    for (const origin of siteKeys(pickup)) {
      for (const destination of siteKeys(drop)) {
        const rate = rateInForce(tariffs, agreementId, origin, destination, vehicle, asOf)
        if (rate) return rate
      }
    }
  }
  return null
}

/**
 * Freight for a load whose lines come from the given client agreements.
 * A per-km rate needs a distance the plan does not have, so it is returned as the rate alone.
 */
export function loadFreight(input: {
  tariffs: readonly FreightTariff[]
  agreementIds: readonly string[]
  pickup: FreightSite | undefined
  drop: FreightSite | undefined
  vehicleType: string | null
  totalKg: number
  asOf: string
}): LoadFreight {
  const agreements = [...new Set(input.agreementIds)]
  if (agreements.length !== 1) return { kind: 'none', reason: agreements.length === 0 ? 'no_rate' : 'mixed_clients' }
  if (!input.pickup || !input.drop) return { kind: 'none', reason: 'no_site' }
  const rate = findRate(input.tariffs, agreements[0], input.pickup, input.drop, input.vehicleType, input.asOf)
  if (!rate) return { kind: 'none', reason: 'no_rate' }
  if (rate.rateBasis === 'per_km') return { kind: 'per_km', rate: rate.rateAmount }
  if (rate.rateBasis === 'per_tonne') {
    return { kind: 'priced', basis: 'per_tonne', rate: rate.rateAmount, amount: roundRupees((rate.rateAmount * input.totalKg) / 1000) }
  }
  return { kind: 'priced', basis: 'per_trip', rate: rate.rateAmount, amount: roundRupees(rate.rateAmount) }
}

function roundRupees(value: number): number {
  return Math.round(value * 100) / 100
}

/** Today's date in India (YYYY-MM-DD), the day rates are looked up for. */
export function todayInIndia(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

export const rupees = (amount: number) =>
  `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
