/**
 * Internal PIN-code serviceability for the agency rate quote (roadmap #70 item 4). Pure: no I/O, no clock.
 *
 * Staff-only. A route is serviceable when an ACTIVE agency tariff lane matches both PIN codes of the
 * route (origin_pincode = pickup, destination_pincode = drop) for the chosen vehicle and client.
 * A lane matches by its two PIN codes only: a lane written with place names and no PIN codes never
 * counts here, even when the place-name fallback prices a quote. Vehicle matching follows findRate:
 * a lane for the vehicle, or a lane for any vehicle (vehicleType null), applies.
 *
 * "Active" means the lane is in force on the date (YYYY-MM-DD): it has started and has not ended.
 */

import type { FreightTariff } from './loadFreight'

export type PinServiceability =
  | { kind: 'serviceable'; lane: FreightTariff; clientName: string }
  | { kind: 'pins_unknown'; missing: Array<'pickup' | 'drop'> }
  | { kind: 'no_active_lane'; clientName: string; reason: NoActiveLaneReason }

/**
 * Why no active lane serves the PIN pair for this client and vehicle.
 * - no_lane: no lane carries this PIN pair at all for the client.
 * - other_vehicle: the client has a lane for these PINs, but only for a different vehicle.
 * - expired: a lane for these PINs for this vehicle (or any vehicle) has ended.
 * - not_started: a lane for these PINs for this vehicle (or any vehicle) starts after the date.
 */
export type NoActiveLaneReason = 'no_lane' | 'other_vehicle' | 'expired' | 'not_started'

export interface ClientPinCoverage {
  agreementId: string
  clientName: string
  clientStatus: string
  /** 'active': at least one lane in force today for the PIN pair, any vehicle. */
  status: 'active' | 'inactive_lane' | 'no_lane'
  /** Vehicle codes with an active lane for the PIN pair. null means an any-vehicle lane. */
  activeVehicleTypes: Array<string | null>
  /** The earliest start date among active lanes, for display. */
  activeFrom: string | null
}

export const pinPairLanes = (tariffs: readonly FreightTariff[], pickupPin: string, dropPin: string): FreightTariff[] =>
  tariffs.filter(
    (t) =>
      !!t.originPincode &&
      !!t.destinationPincode &&
      t.originPincode.trim() === pickupPin.trim() &&
      t.destinationPincode.trim() === dropPin.trim(),
  )

/** A lane is active on the date when it has started (on or before) and has not ended (before effectiveTo). */
export function isLaneActive(t: FreightTariff, asOf: string): boolean {
  return t.effectiveFrom <= asOf && (t.effectiveTo === null || asOf < t.effectiveTo)
}

const vehicleApplies = (laneVehicle: string | null, vehicleType: string) => laneVehicle === null || laneVehicle === vehicleType

export function pinServiceability(input: {
  pickupPin: string
  dropPin: string
  pickupLocated: boolean
  dropLocated: boolean
  tariffs: readonly FreightTariff[]
  agreementId: string
  clientName: string
  vehicleType: string
  asOf: string
}): PinServiceability {
  const forClient = pinPairLanes(input.tariffs, input.pickupPin, input.dropPin).filter(
    (t) => t.agreementId === input.agreementId && vehicleApplies(t.vehicleType, input.vehicleType),
  )
  const active = forClient.find((t) => isLaneActive(t, input.asOf))
  if (active) return { kind: 'serviceable', lane: active, clientName: input.clientName }

  const missing: Array<'pickup' | 'drop'> = []
  if (!input.pickupLocated) missing.push('pickup')
  if (!input.dropLocated) missing.push('drop')
  if (missing.length > 0) return { kind: 'pins_unknown', missing }

  let reason: NoActiveLaneReason = 'no_lane'
  if (forClient.length > 0) {
    const allNotStarted = forClient.every((t) => t.effectiveFrom > input.asOf)
    reason = allNotStarted ? 'not_started' : 'expired'
  } else {
    const otherVehicle = pinPairLanes(input.tariffs, input.pickupPin, input.dropPin).some(
      (t) => t.agreementId === input.agreementId && isLaneActive(t, input.asOf),
    )
    if (otherVehicle) reason = 'other_vehicle'
  }
  return { kind: 'no_active_lane', clientName: input.clientName, reason }
}

/**
 * For the two PIN codes, every client with an active lane (any vehicle) and the vehicles it covers.
 * Computed from the tariff rows only; the clients come from the agreements the page already loads.
 * Clients keep the order given; the page decides how to sort them.
 */
export function clientPinCoverage(input: {
  clients: ReadonlyArray<{ id: string; client_name: string; status: string }>
  tariffs: readonly FreightTariff[]
  pickupPin: string
  dropPin: string
  asOf: string
}): ClientPinCoverage[] {
  const lanes = pinPairLanes(input.tariffs, input.pickupPin, input.dropPin)
  return input.clients.map((client) => {
    const own = lanes.filter((t) => t.agreementId === client.id)
    const active = own.filter((t) => isLaneActive(t, input.asOf))
    const status: ClientPinCoverage['status'] = active.length > 0 ? 'active' : own.length > 0 ? 'inactive_lane' : 'no_lane'
    const vehicles = [...new Set(active.map((t) => t.vehicleType))].sort((a, b) => (a ?? '').localeCompare(b ?? ''))
    const starts = active.map((t) => t.effectiveFrom).sort()
    return {
      agreementId: client.id,
      clientName: client.client_name,
      clientStatus: client.status,
      status,
      activeVehicleTypes: vehicles,
      activeFrom: starts.length > 0 ? starts[0] : null,
    }
  })
}
