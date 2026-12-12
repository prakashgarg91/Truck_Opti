import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #136 detention: stop times on an LR and the charge beyond the client's free hours.

const h = vi.hoisted(() => ({ readDetention: vi.fn(), setStopTimes: vi.fn() }))

vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../../services/agencyDetentionApi', () => ({ readDetention: h.readDetention, setStopTimes: h.setStopTimes }))

import DetentionPanel, { type DetentionPanelProps } from './DetentionPanel'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const READ = {
  version: 3,
  pickup: { arrivedAt: '2026-12-11T08:00:00+05:30', releasedAt: '2026-12-11T13:10:00+05:30' },
  drop: { arrivedAt: null, releasedAt: null },
  clientName: 'Acme Traders',
  terms: { freeHours: 4, ratePaise: 50000, unit: 'hour' as const },
}

let root: Root | null = null
let container: HTMLElement | null = null

async function mount(over: Partial<DetentionPanelProps> = {}) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(DetentionPanel, { consignmentId: 'c-1', grNumber: 'GR-1', canManage: true, onSaved: vi.fn(), ...over }))
  })
}

const q = (id: string) => container!.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const text = () => container!.textContent || ''

async function click(el: HTMLElement | null) {
  expect(el).toBeTruthy()
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

async function type(el: HTMLElement | null, value: string) {
  expect(el).toBeTruthy()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
    el!.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  h.readDetention.mockReset().mockResolvedValue(READ)
  h.setStopTimes.mockReset().mockResolvedValue({ ok: true, version: 4 })
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('DetentionPanel (#136)', () => {
  it('stays collapsed and loads nothing until opened', async () => {
    await mount()
    expect(h.readDetention).not.toHaveBeenCalled()
    await click(q('detention-toggle-c-1'))
    expect(h.readDetention).toHaveBeenCalledWith('c-1')
    expect(q('detention-terms-c-1')?.textContent).toContain('4 free hours, then Rs 500 per hour')
  })

  it('works out the waiting time and the charge beyond the free hours', async () => {
    await mount()
    await click(q('detention-toggle-c-1'))
    expect(q('detention-pickup-charge-c-1')?.textContent).toContain('Waited 5 h 10 min')
    expect(q('detention-pickup-charge-c-1')?.textContent).toContain('2 hours = ₹1,000.00')
    expect(q('detention-total-c-1')?.textContent).toContain('₹1,000.00')
  })

  it('points to Clients when the client has no terms', async () => {
    h.readDetention.mockResolvedValue({ ...READ, terms: null })
    await mount()
    await click(q('detention-toggle-c-1'))
    expect(text()).toContain('has no detention terms yet')
    expect(q('detention-total-c-1')).toBeNull()
  })

  it('saves the drop times in India time at the version read, then reloads', async () => {
    const onSaved = vi.fn()
    await mount({ onSaved })
    await click(q('detention-toggle-c-1'))
    await type(q('detention-drop-arrived-c-1'), '2026-12-11T18:00')
    await type(q('detention-drop-released-c-1'), '2026-12-11T19:30')
    const form = q('detention-drop-save-c-1')!.closest('form') as HTMLFormElement
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(h.setStopTimes).toHaveBeenCalledWith({
      consignmentId: 'c-1',
      stop: 'drop',
      arrivedAt: '2026-12-11T18:00:00+05:30',
      releasedAt: '2026-12-11T19:30:00+05:30',
      expectedVersion: 3,
    })
    expect(h.readDetention).toHaveBeenCalledTimes(2)
    expect(onSaved).toHaveBeenCalled()
  })

  it('refuses a release before arrival without calling the server', async () => {
    await mount()
    await click(q('detention-toggle-c-1'))
    await type(q('detention-drop-arrived-c-1'), '2026-12-11T18:00')
    await type(q('detention-drop-released-c-1'), '2026-12-11T17:00')
    const form = q('detention-drop-save-c-1')!.closest('form') as HTMLFormElement
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(h.setStopTimes).not.toHaveBeenCalled()
    expect(text()).toContain('The release time must be after the arrival time.')
  })

  it('shows times read-only to staff who cannot manage the LR', async () => {
    await mount({ canManage: false })
    await click(q('detention-toggle-c-1'))
    expect(q('detention-drop-arrived-c-1')).toBeNull()
    expect(q('detention-pickup-charge-c-1')).toBeTruthy()
  })

  it('shows a load error with Retry', async () => {
    h.readDetention.mockRejectedValueOnce(new Error('Failed to load the stop times.'))
    await mount()
    await click(q('detention-toggle-c-1'))
    expect(text()).toContain('Failed to load the stop times.')
    const retry = Array.from(container!.querySelectorAll('button')).find((b) => b.textContent === 'Retry') as HTMLElement
    await click(retry)
    expect(q('detention-terms-c-1')).toBeTruthy()
  })
})
