/**
 * "Find drivers again" (gap audit BOOK-8): reads redispatch_shipment replies (20261211021000) and words the
 * outcome of a booking's dispatch honestly.
 */

/** How far a dispatch round looked (20261212090000, gap audit BOOK-23): nearest drivers first, wider each round. */
export type DispatchReach = '50km' | '150km' | 'state' | 'all'

const REACHES: readonly DispatchReach[] = ['50km', '150km', 'state', 'all']

export type RedispatchResult =
  | { ok: true; notified: number; reach?: DispatchReach }
  | { ok: false; error: 'too_soon'; retryAfterSeconds: number }
  | { ok: false; error: 'has_driver' | 'not_open' | 'no_vehicle_type' | 'too_many_rounds' | 'unavailable' }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseRedispatchReply(data: unknown): RedispatchResult {
  const reply = Array.isArray(data) ? data[0] : data
  if (!isObj(reply)) return { ok: false, error: 'unavailable' }
  if (reply.ok === true) {
    const n = reply.notified
    if (!(typeof n === 'number' && Number.isInteger(n) && n >= 0)) return { ok: false, error: 'unavailable' }
    const reach = REACHES.find((r) => r === reply.reach)
    return reach ? { ok: true, notified: n, reach } : { ok: true, notified: n }
  }
  switch (reply.error) {
    case 'too_soon': {
      const s = Number(reply.retry_after_seconds)
      return { ok: false, error: 'too_soon', retryAfterSeconds: Number.isFinite(s) && s > 0 ? s : 600 }
    }
    case 'has_driver':
    case 'not_open':
    case 'no_vehicle_type':
    case 'too_many_rounds':
      return { ok: false, error: reply.error }
    default:
      return { ok: false, error: 'unavailable' }
  }
}

const drivers = (n: number) => `${n} driver${n === 1 ? '' : 's'}`

const REACH_TEXT: Record<DispatchReach, string> = {
  '50km': ' within 50 km of the pickup',
  '150km': ' within 150 km of the pickup',
  state: " in the pickup's state",
  all: '',
}

export function redispatchMessage(result: RedispatchResult): { tone: 'success' | 'error'; text: string } {
  if (result.ok) {
    return result.notified > 0
      ? { tone: 'success', text: `Sent to ${drivers(result.notified)}${result.reach ? REACH_TEXT[result.reach] : ''}.` }
      : { tone: 'error', text: 'No driver with this truck type is free right now. Try again in a few minutes.' }
  }
  switch (result.error) {
    case 'too_soon':
      return {
        tone: 'error',
        text: `Drivers were just contacted. You can search again in ${Math.max(1, Math.ceil(result.retryAfterSeconds / 60))} min.`,
      }
    case 'has_driver':
      return { tone: 'error', text: 'A driver has already taken this shipment.' }
    case 'not_open':
      return { tone: 'error', text: 'This shipment is no longer open for drivers.' }
    case 'no_vehicle_type':
      return { tone: 'error', text: 'This booking has no truck type, so no driver can be matched. Book again with a truck type.' }
    case 'too_many_rounds':
      return {
        tone: 'error',
        text: 'We searched for drivers 5 times for this shipment. Cancel it and book again if you still need a truck.',
      }
    default:
      return { tone: 'error', text: 'Could not search for drivers. Please try again.' }
  }
}

export type BookingDispatch = { kind: 'notified'; count: number } | { kind: 'failed' }

/** The success screen line after a booking: never "matching will begin" when nobody was contacted. */
export function bookingDispatchMessage(outcome: BookingDispatch): string {
  if (outcome.kind === 'failed') {
    return 'Your booking is saved, but drivers could not be contacted just now. Open Tracking and use Find drivers again.'
  }
  return outcome.count > 0
    ? `Your booking was sent to ${drivers(outcome.count)}. You will see the driver on the Tracking page once one accepts.`
    : 'No driver with this truck type is free right now. Open Tracking and use Find drivers again in a few minutes.'
}
