import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #136: a client's detention terms (free hours, then a rate per hour or per day).

const h = vi.hoisted(() => ({ getDetentionTerms: vi.fn(), setDetentionTerms: vi.fn() }))

vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../../services/agencyDetentionApi', () => ({ getDetentionTerms: h.getDetentionTerms, setDetentionTerms: h.setDetentionTerms }))

import DetentionTermsEditor from './DetentionTermsEditor'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mount(canEdit = true) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(DetentionTermsEditor, { agreementId: 'a-1', clientName: 'Acme', canEdit }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

const q = (id: string) => container!.querySelector(`[data-testid="${id}"]`) as HTMLElement | null

async function type(el: HTMLElement | null, value: string) {
  expect(el).toBeTruthy()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
    el!.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function save() {
  const form = q('detention-terms-save')!.closest('form') as HTMLFormElement
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

beforeEach(() => {
  h.getDetentionTerms.mockReset().mockResolvedValue({ freeHours: 4, ratePaise: 50000, unit: 'hour' })
  h.setDetentionTerms.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('DetentionTermsEditor (#136)', () => {
  it('shows the saved terms and fills the form', async () => {
    await mount()
    expect(q('detention-terms-summary')?.textContent).toBe('4 free hours, then Rs 500 per hour')
    expect((q('detention-terms-rate') as HTMLInputElement).value).toBe('500.00')
  })

  it('saves new terms in paise', async () => {
    await mount()
    await type(q('detention-terms-free-hours'), '6')
    await type(q('detention-terms-rate'), '750')
    await save()
    expect(h.setDetentionTerms).toHaveBeenCalledWith('a-1', { freeHours: 6, ratePaise: 75000, unit: 'hour' })
    expect(q('detention-terms-summary')?.textContent).toBe('6 free hours, then Rs 750 per hour')
  })

  it('clears the terms when both boxes are blank', async () => {
    await mount()
    await type(q('detention-terms-free-hours'), '')
    await type(q('detention-terms-rate'), '')
    await save()
    expect(h.setDetentionTerms).toHaveBeenCalledWith('a-1', null)
    expect(q('detention-terms-summary')?.textContent).toBe('No detention terms')
  })

  it('refuses bad input without calling the server, and shows server refusals', async () => {
    await mount()
    await type(q('detention-terms-free-hours'), '100')
    await save()
    expect(h.setDetentionTerms).not.toHaveBeenCalled()
    expect(container!.textContent).toContain('Free hours must be between 0 and 72')
    await type(q('detention-terms-free-hours'), '4')
    h.setDetentionTerms.mockRejectedValueOnce(new Error('Client agreement not found or access denied.'))
    await save()
    expect(container!.textContent).toContain('Client agreement not found or access denied.')
  })

  it('is read-only without finance access', async () => {
    await mount(false)
    expect(q('detention-terms-summary')).toBeTruthy()
    expect(q('detention-terms-save')).toBeNull()
  })
})
