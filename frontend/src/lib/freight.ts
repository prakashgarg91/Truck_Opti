/**
 * Freight (shipments.estimated_cost) for display (BOOK-2).
 *
 * estimated_cost is the freight charge for moving the load. It is NOT the declared goods value
 * (shipments.estimated_value, used for the e-way bill). A booking made without a route distance has no real
 * freight estimate yet, so it is saved as NULL and shown as "Price on confirmation" until a fare is confirmed.
 * A missing, zero, negative or unreadable value is never shown as ₹0.
 */

export const FREIGHT_PENDING_LABEL = 'Price on confirmation'

/** The freight as a positive number, or null when it is not priced yet. */
export function freightAmount(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) && n > 0 ? n : null
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

/** "₹1,25,000" for a priced freight, "Price on confirmation" otherwise. */
export function formatFreight(raw: unknown, format: (n: number) => string = rupees): string {
  const n = freightAmount(raw)
  return n === null ? FREIGHT_PENDING_LABEL : format(n)
}
