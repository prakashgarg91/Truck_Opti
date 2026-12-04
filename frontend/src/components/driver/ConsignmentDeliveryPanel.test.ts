import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  deliver: vi.fn(),
}))

vi.mock('../../services/driverConsignmentApi', () => ({
  listDriverTripConsignments: h.list,
  deliverDriverConsignment: h.deliver,
}))

import ConsignmentDeliveryPanel from './ConsignmentDeliveryPanel'

const inTransit = {
  consignmentId: 'con-1',
  grNumber: 'AGY/2026-27/000001',
  status: 'in_transit',
  version: 3,
  deliveryRecorded: false,
  attemptsRemaining: 5,
  lockedUntil: null,
  pickupSites: [{ label: 'Okhla Warehouse', city: 'Delhi' }],
  dropSites: [{ label: 'Pune Depot', city: 'Pune' }],
}

let container: HTMLElement | null = null
let root: Root | null = null

async function render(): Promise<HTMLElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  await act(async () => {
    root = createRoot(container as HTMLElement)
    root.render(createElement(ConsignmentDeliveryPanel, { jobOfferId: 'offer-1' }))
  })
  // Let the first load settle.
  await act(async () => {
    await Promise.resolve()
  })
  return container
}

function q<T extends Element = HTMLElement>(selector: string): T {
  const el = (container as HTMLElement).querySelector(selector) as T | null
  if (!el) throw new Error(`missing ${selector}`)
  return el
}

function setInput(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement
    ? HTMLSelectElement.prototype
    : el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}

async function submit() {
  await act(async () => {
    q<HTMLButtonElement>('button[type="submit"]').click()
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  h.list.mockReset()
  h.deliver.mockReset()
})

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount())
    root = null
  }
  container?.remove()
  container = null
})

describe('ConsignmentDeliveryPanel', () => {
  it('renders nothing when the trip carries no LR', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [] })
    const view = await render()
    expect(view.textContent).toBe('')
  })

  it('shows a retryable error when the trip read fails', async () => {
    h.list.mockResolvedValueOnce({ ok: false, error: 'unknown', message: 'Could not load the delivery proof for this trip.' })
    h.list.mockResolvedValueOnce({ ok: true, consignments: [inTransit] })
    await render()
    expect(q('[role="alert"]').textContent).toContain('Could not load the delivery proof')
    await act(async () => q<HTMLButtonElement>('section button').click())
    await act(async () => {
      await Promise.resolve()
    })
    expect(h.list).toHaveBeenCalledTimes(2)
    expect(q('form').textContent).toContain('AGY/2026-27/000001')
  })

  it('shows a labelled form with big controls for an LR in transit, and no code value', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [inTransit] })
    const view = await render()
    expect(view.querySelector('h2')?.textContent).toBe('Delivery proof')
    const received = q<HTMLInputElement>('input[id$="-received"]')
    expect(view.querySelector(`label[for="${received.id}"]`)?.textContent).toContain('Name of the person who received the goods')
    const code = q<HTMLInputElement>('input[id$="-code"]')
    expect(code.getAttribute('inputmode')).toBe('numeric')
    expect(code.getAttribute('maxlength')).toBe('4')
    expect(view.querySelector(`label[for="${code.id}"]`)?.textContent).toContain('Delivery code from the receiver')
    expect(q<HTMLButtonElement>('button[type="submit"]').className).toContain('min-h-[52px]')
    expect(view.innerHTML).not.toMatch(/delivery_code|tracking_token/)
  })

  it('shows a recorded state, not a form, for an LR already delivered', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [{ ...inTransit, status: 'delivered', deliveryRecorded: true }] })
    const view = await render()
    expect(view.querySelector('form')).toBeNull()
    expect(view.textContent).toContain('Delivery recorded for LR AGY/2026-27/000001')
  })

  it('asks the agency to mark an LR in transit when it is not on the way yet', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [{ ...inTransit, status: 'picked_up' }] })
    const view = await render()
    expect(view.querySelector('form')).toBeNull()
    expect(view.textContent).toContain('not on the way yet')
  })

  it('refuses an empty receiver name before it calls the server', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [inTransit] })
    await render()
    await submit()
    expect(h.deliver).not.toHaveBeenCalled()
    expect(q('[role="alert"]').textContent).toContain('Enter the name of the person who received the goods')
  })

  it('asks for a note when the goods are damaged or short', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [inTransit] })
    await render()
    setInput(q<HTMLInputElement>('input[id$="-received"]'), 'Suresh')
    setInput(q<HTMLSelectElement>('select'), 'damaged')
    expect(container!.querySelector('textarea')).not.toBeNull()
    await submit()
    expect(h.deliver).not.toHaveBeenCalled()
    expect(q('[role="alert"]').textContent).toContain('Add a note saying what was damaged or short')
  })

  it('refuses a code that is not 4 digits without counting it on the server', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [inTransit] })
    await render()
    setInput(q<HTMLInputElement>('input[id$="-received"]'), 'Suresh')
    setInput(q<HTMLInputElement>('input[id$="-code"]'), '12')
    await submit()
    expect(h.deliver).not.toHaveBeenCalled()
    expect(q('[role="alert"]').textContent).toContain('The delivery code is 4 digits')
  })

  it('records the delivery with the typed fields and the code, then reloads the trip', async () => {
    h.list.mockResolvedValueOnce({ ok: true, consignments: [inTransit] })
    h.list.mockResolvedValueOnce({ ok: true, consignments: [{ ...inTransit, status: 'delivered', deliveryRecorded: true }] })
    h.deliver.mockResolvedValue({ ok: true, replay: false, status: 'delivered', version: 4, codeConfirmed: true })
    const view = await render()
    setInput(q<HTMLInputElement>('input[id$="-received"]'), 'Suresh Kumar')
    setInput(q<HTMLInputElement>('input[id$="-code"]'), '4821')
    expect(q<HTMLButtonElement>('button[type="submit"]').textContent).toBe('Record delivery')
    await submit()
    expect(h.deliver).toHaveBeenCalledTimes(1)
    const args = h.deliver.mock.calls[0][0]
    expect(args).toMatchObject({
      jobOfferId: 'offer-1',
      consignmentId: 'con-1',
      expectedVersion: 3,
      receivedBy: 'Suresh Kumar',
      condition: 'good',
      deliveryCode: '4821',
    })
    expect(args.idempotencyKey).toMatch(/^drv-dlv-/)
    expect(h.list).toHaveBeenCalledTimes(2)
    expect(view.textContent).toContain('Delivery recorded for LR')
  })

  it('says the delivery is recorded without a code when the field is empty', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [inTransit] })
    await render()
    expect(q<HTMLButtonElement>('button[type="submit"]').textContent).toBe('Record delivery without code')
    setInput(q<HTMLInputElement>('input[id$="-received"]'), 'Gate Clerk')
    h.deliver.mockResolvedValue({ ok: true, replay: false, status: 'delivered', version: 4, codeConfirmed: false })
    await submit()
    expect(h.deliver.mock.calls[0][0].deliveryCode).toBeNull()
  })

  it('shows the wrong-code message with the tries left and keeps the form', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [inTransit] })
    h.deliver.mockResolvedValue({
      ok: false,
      error: 'code_incorrect',
      message: 'That delivery code is wrong. Check it with the receiver. 4 tries left.',
      attemptsRemaining: 4,
    })
    await render()
    setInput(q<HTMLInputElement>('input[id$="-received"]'), 'Suresh')
    setInput(q<HTMLInputElement>('input[id$="-code"]'), '1111')
    await submit()
    expect(q('[role="alert"]').textContent).toContain('4 tries left')
    expect(q<HTMLInputElement>('input[id$="-code"]').value).toBe('1111')
  })

  it('locks the code field and keeps the no-code path when the code is locked', async () => {
    h.list.mockResolvedValue({
      ok: true,
      consignments: [{ ...inTransit, attemptsRemaining: 0, lockedUntil: new Date(Date.now() + 15 * 60_000).toISOString() }],
    })
    await render()
    expect(q<HTMLInputElement>('input[id$="-code"]').disabled).toBe(true)
    expect(q('input[id$="-code-hint"], p[id$="-code-hint"]').textContent).toContain('locked until')
    expect(q<HTMLButtonElement>('button[type="submit"]').textContent).toBe('Record delivery without code')
  })

  it('does not send while offline and keeps the entry', async () => {
    h.list.mockResolvedValue({ ok: true, consignments: [inTransit] })
    await render()
    setInput(q<HTMLInputElement>('input[id$="-received"]'), 'Suresh')
    setInput(q<HTMLInputElement>('input[id$="-code"]'), '4821')
    await act(async () => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(container!.querySelector('[role="status"]')?.textContent).toContain('You are offline')
    await submit()
    expect(h.deliver).not.toHaveBeenCalled()
    expect(q<HTMLInputElement>('input[id$="-code"]').value).toBe('4821')
    expect(q('[role="alert"]').textContent).toContain('You are offline')
  })
})
