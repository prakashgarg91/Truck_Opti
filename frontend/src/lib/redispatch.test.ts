import { describe, expect, it } from 'vitest'
import { bookingDispatchMessage, parseRedispatchReply, redispatchMessage } from './redispatch'

// BOOK-8: "Find drivers again" replies and the honest booking outcome.
describe('parseRedispatchReply', () => {
  it('reads a successful retry', () => {
    expect(parseRedispatchReply({ ok: true, notified: 4 })).toEqual({ ok: true, notified: 4 })
  })

  it('reads each refusal; anything unexpected is unavailable', () => {
    expect(parseRedispatchReply({ ok: false, error: 'too_soon', retry_after_seconds: 125 })).toEqual({
      ok: false,
      error: 'too_soon',
      retryAfterSeconds: 125,
    })
    expect(parseRedispatchReply({ ok: false, error: 'has_driver' })).toEqual({ ok: false, error: 'has_driver' })
    expect(parseRedispatchReply({ ok: false, error: 'not_open' })).toEqual({ ok: false, error: 'not_open' })
    expect(parseRedispatchReply({ ok: false, error: 'no_vehicle_type' })).toEqual({ ok: false, error: 'no_vehicle_type' })
    expect(parseRedispatchReply({ ok: false, error: 'too_many_rounds' })).toEqual({ ok: false, error: 'too_many_rounds' })
    expect(parseRedispatchReply({ ok: false, error: 'weird' })).toEqual({ ok: false, error: 'unavailable' })
    expect(parseRedispatchReply(null)).toEqual({ ok: false, error: 'unavailable' })
    expect(parseRedispatchReply({ ok: true, notified: -1 })).toEqual({ ok: false, error: 'unavailable' })
  })
})

describe('redispatchMessage', () => {
  it('words each outcome plainly', () => {
    expect(redispatchMessage({ ok: true, notified: 1 })).toEqual({ tone: 'success', text: 'Sent to 1 driver.' })
    expect(redispatchMessage({ ok: true, notified: 3 })).toEqual({ tone: 'success', text: 'Sent to 3 drivers.' })
    expect(redispatchMessage({ ok: true, notified: 0 })).toEqual({
      tone: 'error',
      text: 'No driver with this truck type is free right now. Try again in a few minutes.',
    })
    expect(redispatchMessage({ ok: false, error: 'too_soon', retryAfterSeconds: 125 })).toEqual({
      tone: 'error',
      text: 'Drivers were just contacted. You can search again in 3 min.',
    })
    expect(redispatchMessage({ ok: false, error: 'has_driver' }).text).toBe('A driver has already taken this shipment.')
    expect(redispatchMessage({ ok: false, error: 'not_open' }).text).toBe('This shipment is no longer open for drivers.')
    expect(redispatchMessage({ ok: false, error: 'too_many_rounds' }).text).toBe(
      'We searched for drivers 5 times for this shipment. Cancel it and book again if you still need a truck.'
    )
    expect(redispatchMessage({ ok: false, error: 'unavailable' }).text).toBe('Could not search for drivers. Please try again.')
  })
})

describe('bookingDispatchMessage', () => {
  it('tells the customer what really happened at booking', () => {
    expect(bookingDispatchMessage({ kind: 'notified', count: 2 })).toBe(
      'Your booking was sent to 2 drivers. You will see the driver on the Tracking page once one accepts.'
    )
    expect(bookingDispatchMessage({ kind: 'notified', count: 0 })).toBe(
      'No driver with this truck type is free right now. Open Tracking and use Find drivers again in a few minutes.'
    )
    expect(bookingDispatchMessage({ kind: 'failed' })).toBe(
      'Your booking is saved, but drivers could not be contacted just now. Open Tracking and use Find drivers again.'
    )
  })
})

// BOOK-23: offers reach drivers near the pickup first; the reply says how far this round looked.
describe('redispatch reach', () => {
    it('keeps a known reach and drops anything else', () => {
        expect(parseRedispatchReply({ ok: true, notified: 2, reach: '150km' })).toEqual({ ok: true, notified: 2, reach: '150km' })
        expect(parseRedispatchReply({ ok: true, notified: 2, reach: 'state' })).toEqual({ ok: true, notified: 2, reach: 'state' })
        const odd = parseRedispatchReply({ ok: true, notified: 2, reach: 'mars' })
        expect(odd).toEqual({ ok: true, notified: 2 })
        expect('reach' in odd).toBe(false)
    })

    it('says how far the search reached', () => {
        expect(redispatchMessage({ ok: true, notified: 1, reach: '50km' }).text).toBe('Sent to 1 driver within 50 km of the pickup.')
        expect(redispatchMessage({ ok: true, notified: 3, reach: '150km' }).text).toBe('Sent to 3 drivers within 150 km of the pickup.')
        expect(redispatchMessage({ ok: true, notified: 2, reach: 'state' }).text).toBe("Sent to 2 drivers in the pickup's state.")
        expect(redispatchMessage({ ok: true, notified: 5, reach: 'all' }).text).toBe('Sent to 5 drivers.')
    })
})
