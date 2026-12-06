import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ getTripCodes: vi.fn() }))

vi.mock('../../services/agencyTripCodesApi', () => ({ getTripCodes: h.getTripCodes }))

import TripCodesPanel from './TripCodesPanel'
import { UserFacingError } from '../../utils/userFacingError'

;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// OPS-2: the dispatcher sees the driver's pickup and delivery OTPs on the job card, on demand, labelled so
// they are never confused with the receiver's LR delivery code from the tracking link.

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  h.getTripCodes.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function mount(): Promise<void> {
  await act(async () => {
    root.render(createElement(TripCodesPanel, { jobId: 'job-1' }))
  })
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const toggle = () => container.querySelector('button[aria-controls="trip-codes-job-1"]') as HTMLButtonElement

async function open(): Promise<void> {
  await act(async () => {
    toggle().click()
  })
  await flush()
}

describe('TripCodesPanel', () => {
  it('loads nothing until opened, then shows both OTPs with clear labels', async () => {
    h.getTripCodes.mockResolvedValue({
      state: 'ready', offerStatus: 'accepted', pickupOtp: '0427', deliveryOtp: '9150',
      pickupVerified: false, pickupLockedUntil: null, deliveryLockedUntil: null,
    })
    await mount()
    expect(h.getTripCodes).not.toHaveBeenCalled()
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(toggle().textContent).toBe('Show driver trip OTPs')

    await open()
    expect(h.getTripCodes).toHaveBeenCalledWith('job-1')
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    const pickup = container.querySelector('[data-testid="trip-code-pickup"]')
    const delivery = container.querySelector('[data-testid="trip-code-delivery"]')
    expect(pickup?.textContent).toContain('Pickup OTP')
    expect(pickup?.textContent).toContain('0427')
    expect(delivery?.textContent).toContain('Delivery OTP')
    expect(delivery?.textContent).toContain('9150')
    const note = container.querySelector('#trip-codes-job-1')?.textContent ?? ''
    expect(note).toContain("not the receiver's LR delivery code")
  })

  it('says when the pickup OTP is already confirmed', async () => {
    h.getTripCodes.mockResolvedValue({
      state: 'ready', offerStatus: 'in_transit', pickupOtp: '0427', deliveryOtp: '9150',
      pickupVerified: true, pickupLockedUntil: null, deliveryLockedUntil: null,
    })
    await mount()
    await open()
    expect(container.querySelector('[data-testid="trip-code-pickup"]')?.textContent).toContain('Confirmed')
  })

  it('explains the no-driver and customer-booked cases without any code', async () => {
    h.getTripCodes.mockResolvedValueOnce({ state: 'no_driver_offer' })
    await mount()
    await open()
    expect(container.textContent).toContain('The codes appear once a driver is assigned to this job.')

    await act(async () => { toggle().click() })
    h.getTripCodes.mockResolvedValueOnce({ state: 'customer_holds_codes' })
    await open()
    expect(container.textContent).toContain('The customer gives these codes to the driver from their tracking page.')
    expect(container.querySelector('[data-testid="trip-code-pickup"]')).toBeNull()
  })

  it('shows the error with Try again, and a retry loads the codes', async () => {
    h.getTripCodes.mockRejectedValueOnce(new UserFacingError('Only the agency owner or a dispatcher can see trip codes.'))
    await mount()
    await open()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Only the agency owner or a dispatcher can see trip codes.')

    h.getTripCodes.mockResolvedValueOnce({
      state: 'ready', offerStatus: 'pending', pickupOtp: '1111', deliveryOtp: '2222',
      pickupVerified: false, pickupLockedUntil: null, deliveryLockedUntil: null,
    })
    const retry = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Try again') as HTMLButtonElement
    await act(async () => { retry.click() })
    await flush()
    expect(container.querySelector('[data-testid="trip-code-pickup"]')?.textContent).toContain('1111')
  })
})
