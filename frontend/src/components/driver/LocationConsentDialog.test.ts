import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LocationConsentDialog from './LocationConsentDialog'

let container: HTMLElement | null = null
let root: Root | null = null

async function render(onAllow: () => void, onNotNow: () => void): Promise<HTMLElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  await act(async () => {
    root = createRoot(container as HTMLElement)
    root.render(createElement(LocationConsentDialog, { onAllow, onNotNow }))
  })
  return container
}

function buttonNamed(name: RegExp): HTMLButtonElement {
  const button = Array.from((container as HTMLElement).querySelectorAll('button')).find((b) => name.test(b.textContent || ''))
  if (!button) throw new Error(`button ${name} not found`)
  return button
}

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount())
    root = null
  }
  container?.remove()
  container = null
})

describe('LocationConsentDialog', () => {
  it('renders an accessible modal dialog with a labelled heading and plain-language body', async () => {
    const view = await render(() => {}, () => {})
    const dialog = view.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog).not.toBeNull()
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const labelledBy = dialog.getAttribute('aria-labelledby')!
    expect(document.getElementById(labelledBy)?.textContent).toBe('Share your live location for this trip?')
    const text = view.textContent || ''
    expect(text).toContain('What is shared:')
    expect(text).toContain('position and speed, about once a minute')
    expect(text).toContain('your agency')
    expect(text).toContain('the customer who booked this shipment')
    expect(text).toContain('TruckOpti platform administrators can view your position only with a logged support grant')
    expect(text).not.toContain('platform admins can also see it')
    expect(text).toContain('only for this trip')
    expect(text).toContain('Sharing stops when the trip ends or when you tap Stop')
    expect(text).toContain('the trip still starts, but nothing is shared')
  })

  it('shows an optional notice first in the body and nothing extra when there is none', async () => {
    const view = await render(() => {}, () => {})
    expect(view.querySelector('.bg-amber-50')).toBeNull()

    await act(async () => root!.unmount())
    root = null
    container?.remove()
    container = null
    const notice = 'Live location was on for this trip before.'
    container = document.createElement('div')
    document.body.appendChild(container)
    await act(async () => {
      root = createRoot(container as HTMLElement)
      root.render(createElement(LocationConsentDialog, { onAllow: () => {}, onNotNow: () => {}, notice }))
    })
    const body = document.getElementById((container as HTMLElement).querySelector('[role="dialog"]')!.getAttribute('aria-describedby')!)
    expect(body?.firstElementChild?.textContent).toBe(notice)
  })

  it('offers Allow and Not now buttons at least 44px tall', async () => {
    const view = await render(() => {}, () => {})
    const allow = buttonNamed(/^Allow$/)
    const notNow = buttonNamed(/^Not now$/)
    expect(view.querySelectorAll('button')).toHaveLength(2)
    expect(allow.className).toContain('min-h-[44px]')
    expect(notNow.className).toContain('min-h-[44px]')
  })

  it('Allow calls onAllow only', async () => {
    const onAllow = vi.fn()
    const onNotNow = vi.fn()
    await render(onAllow, onNotNow)
    await act(async () => {
      buttonNamed(/^Allow$/).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onAllow).toHaveBeenCalledTimes(1)
    expect(onNotNow).not.toHaveBeenCalled()
  })

  it('Not now calls onNotNow only', async () => {
    const onAllow = vi.fn()
    const onNotNow = vi.fn()
    await render(onAllow, onNotNow)
    await act(async () => {
      buttonNamed(/^Not now$/).dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onNotNow).toHaveBeenCalledTimes(1)
    expect(onAllow).not.toHaveBeenCalled()
  })

  it('Escape is the same as Not now', async () => {
    const onAllow = vi.fn()
    const onNotNow = vi.fn()
    const view = await render(onAllow, onNotNow)
    await act(async () => {
      ;(view.querySelector('[role="dialog"]') as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    })
    expect(onNotNow).toHaveBeenCalledTimes(1)
    expect(onAllow).not.toHaveBeenCalled()
  })

  it('moves focus into the dialog on open and returns it to the previous control on close', async () => {
    const opener = document.createElement('button')
    opener.textContent = 'Turn on live location sharing'
    document.body.appendChild(opener)
    opener.focus()
    expect(document.activeElement).toBe(opener)

    const view = await render(() => {}, () => {})
    const dialog = view.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog.contains(document.activeElement)).toBe(true)

    await act(async () => root!.unmount())
    root = null
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('Tab on the last button wraps focus back to the first button', async () => {
    const view = await render(() => {}, () => {})
    const allow = buttonNamed(/^Allow$/)
    const notNow = buttonNamed(/^Not now$/)
    notNow.focus()
    await act(async () => {
      view.querySelector('[role="dialog"]')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      )
    })
    expect(document.activeElement).toBe(allow)
  })
})
