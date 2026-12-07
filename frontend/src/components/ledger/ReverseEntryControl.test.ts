import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ReverseEntryControl } from './ReverseEntryControl'

// MONEY-4: the shared "Reverse" action. It asks for a reason, never calls without one, keeps one request key
// per unchanged retry and shows a refusal in place.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

async function mount(onReverse: (reason: string, key: string) => Promise<string | null>, disabled = false) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(ReverseEntryControl, { entryLabel: 'payment of ₹500.00', idPrefix: 'p-1', onReverse, disabled }))
  })
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  container?.remove()
  container = null
})

const q = (sel: string) => (container as HTMLElement).querySelector(sel)
const button = (re: RegExp) =>
  Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => re.test(b.textContent || '') || re.test(b.getAttribute('aria-label') || '')) as
    | HTMLButtonElement
    | undefined
async function click(b: HTMLButtonElement) {
  await act(async () => {
    b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}
async function type(el: Element, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('ReverseEntryControl', () => {
  it('names the entry on the button and asks for a reason before calling', async () => {
    const onReverse = vi.fn().mockResolvedValue(null)
    await mount(onReverse)
    expect(button(/Reverse payment of ₹500.00/)).toBeDefined()
    await click(button(/^Reverse$/)!)
    await click(button(/Confirm reverse/)!)
    expect(onReverse).not.toHaveBeenCalled()
    expect(q('[role="alert"]')?.textContent).toContain('Enter a reason')
  })

  it('sends the trimmed reason with one key for an unchanged retry, and closes on success', async () => {
    const onReverse = vi.fn().mockResolvedValueOnce('This invoice changed since you opened it. Reload to continue.').mockResolvedValueOnce(null)
    await mount(onReverse)
    await click(button(/^Reverse$/)!)
    await type(q('textarea')!, '  Entered twice  ')
    await click(button(/Confirm reverse/)!)
    expect(onReverse).toHaveBeenCalledWith('Entered twice', expect.any(String))
    expect(q('[role="alert"]')?.textContent).toContain('This invoice changed')
    await click(button(/Confirm reverse/)!)
    expect(onReverse.mock.calls[1][1]).toBe(onReverse.mock.calls[0][1])
    expect(q('textarea')).toBeNull()
  })

  it('a changed reason gets a new key', async () => {
    const onReverse = vi.fn().mockResolvedValue('Refused')
    await mount(onReverse)
    await click(button(/^Reverse$/)!)
    await type(q('textarea')!, 'First')
    await click(button(/Confirm reverse/)!)
    await type(q('textarea')!, 'Second')
    await click(button(/Confirm reverse/)!)
    expect(onReverse.mock.calls[1][1]).not.toBe(onReverse.mock.calls[0][1])
  })

  it('Keep it closes the form without a call, and a disabled control cannot open', async () => {
    const onReverse = vi.fn()
    await mount(onReverse)
    await click(button(/^Reverse$/)!)
    await click(button(/Keep it/)!)
    expect(q('textarea')).toBeNull()
    expect(onReverse).not.toHaveBeenCalled()
    await act(async () => root!.unmount())
    root = null
    container?.remove()
    await mount(onReverse, true)
    expect(button(/^Reverse$/)!.disabled).toBe(true)
  })
})
