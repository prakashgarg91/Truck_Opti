/**
 * Freight (shipments.estimated_cost) for display (BOOK-2).
 *
 * estimated_cost is the freight charge for moving the load. It is NOT the declared goods value
 * (shipments.estimated_value, used for the e-way bill). A booking made without a route distance has no real
 * freight estimate yet, so it is saved as NULL and shown as "Price on confirmation" until a fare is confirmed.
 * A missing, zero, negative or unreadable value is never shown as ₹0.
 *
 * Legacy rows (PR #104 follow-up): before #104, NewShipmentPage saved the goods value as the freight, so an
 * old row has estimated_cost equal to estimated_value and no truck_id. The data is not rewritten; readers that
 * pass the shipment row treat such a row as not yet priced.
 */

export const FREIGHT_PENDING_LABEL = 'Price on confirmation'

/** The shipment columns the freight reader needs. truck_id is set only on Packing-page bookings. */
export interface FreightShipment {
  estimated_cost?: unknown
  estimated_value?: unknown
  truck_id?: unknown
}

/** Columns to add to a shipments select (or embed) so shipmentFreight can apply the legacy rule. */
export const FREIGHT_COLUMNS = 'estimated_cost, estimated_value, truck_id'

const toNumber = (raw: unknown): number | null => {
  if (raw === null || raw === undefined || raw === '') return null
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) ? n : null
}

/**
 * True for a NewShipmentPage row saved before #104: no truck, and the "freight" is exactly the declared goods
 * value. Such a value was never a freight quote.
 */
export function isGoodsValueAsFreight(shipment: FreightShipment | null | undefined): boolean {
  if (!shipment) return false
  if (shipment.truck_id !== null && shipment.truck_id !== undefined && shipment.truck_id !== '') return false
  const cost = toNumber(shipment.estimated_cost)
  const value = toNumber(shipment.estimated_value)
  return cost !== null && value !== null && cost > 0 && cost === value
}

/**
 * The freight as a positive number, or null when it is not priced yet. Pass the shipment row as well where the
 * caller has it, so a legacy goods-value row is not shown as freight.
 */
export function freightAmount(raw: unknown, shipment?: FreightShipment | null): number | null {
  if (shipment && isGoodsValueAsFreight(shipment)) return null
  const n = toNumber(raw)
  return n !== null && n > 0 ? n : null
}

/** A PostgREST many-to-one embed can arrive as an object or as a one-row array. */
function oneRow(shipment: unknown): FreightShipment | null {
  const row = Array.isArray(shipment) ? shipment[0] : shipment
  return row && typeof row === 'object' ? (row as FreightShipment) : null
}

/** The freight of a shipment row (or embed), or null when it is not priced yet. */
export function shipmentFreight(shipment: unknown): number | null {
  const row = oneRow(shipment)
  if (!row) return null
  return freightAmount(row.estimated_cost, row)
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

/** "₹1,25,000" for a priced freight, "Price on confirmation" otherwise. */
export function formatFreight(raw: unknown, format: (n: number) => string = rupees): string {
  const n = freightAmount(raw)
  return n === null ? FREIGHT_PENDING_LABEL : format(n)
}

/** formatFreight for a shipment row, applying the legacy goods-value rule. */
export function formatShipmentFreight(shipment: unknown, format: (n: number) => string = rupees): string {
  const n = shipmentFreight(shipment)
  return n === null ? FREIGHT_PENDING_LABEL : format(n)
}
