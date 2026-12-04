// P1-5 — SensitiveField: masked by default, audited reveal with a required reason,
// value shown for 30 s then masked again, refusal shown as an alert, Escape cancels.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  reveal: vi.fn(),
}))

vi.mock('../../services/adminSupabaseApi', () => ({
  adminSensitiveFieldApi: { reveal: h.reveal },
}))

import SensitiveField, { REVEAL_REASON_MAX } from './SensitiveField'

let container: HTMLElement | null = null
let root: Root | null = null

const baseProps = {
  label: 'PAN',
  table: 'drivers' as const,
  subjectId: 'drv-1',
  field: 'pan_number',
  maskedValue: '••••234F',
}

async function render(overrides: Partial<typeof baseProps> = {}): Promise<HTMLElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  await act(async () => {
    root = createRoot(container as HTMLElement)
    root.render(createElement(SensitiveField, { ...baseProps, ...overrides }))
  })
  return container
}

function buttonNamed(name: string): HTMLButtonElement {
  const button = Array.from((container as HTMLElement).querySelectorAll('button')).find(
    (b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name,
  )
  if (!button) throw new Error(`button ${name} not found`)
  return button
}

function form(): HTMLFormElement {
  const found = (container as HTMLElement).querySelector('form')
  if (!found) throw new Error('reason form not found')
  return found
}

function reasonInput(): HTMLInputElement {
  const input = (container as HTMLElement).querySelector('input')
  if (!input) throw new Error('reason input not found')
  return input
}

function setReason(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(reasonInput(), value)
  reasonInput().dispatchEvent(new Event('input', { bubbles: true }))
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click()
  })
}

async function submit() {
  await act(async () => {
    form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

function text(): string {
  return (container as HTMLElement).textContent ?? ''
}

beforeEach(() => {
  vi.useFakeTimers()
  h.reveal.mockReset()
})

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount())
    root = null
  }
  container?.remove()
  container = null
  vi.useRealTimers()
})

describe('SensitiveField', () => {
  it('shows only the masked value and a Reveal control by default', async () => {
    await render()

    expect(text()).toContain('••••234F')
    expect(text()).not.toContain('ABCDE1234F')
    expect(buttonNamed('Reveal PAN')).toBeTruthy()
    expect(h.reveal).not.toHaveBeenCalled()
  })

  it('opens a reason form with a visible label and does not call the server yet', async () => {
    await render()
    await click(buttonNamed('Reveal PAN'))

    expect(form().getAttribute('aria-label')).toBe('Reveal PAN')
    const label = (container as HTMLElement).querySelector(`label[for="${reasonInput().id}"]`)
    expect(label?.textContent).toBe('Reason for revealing PAN')
    expect(h.reveal).not.toHaveBeenCalled()
  })

  it('refuses to submit an empty or blank reason and shows an alert', async () => {
    await render()
    await click(buttonNamed('Reveal PAN'))
    setReason('    ')
    await submit()

    const alert = (container as HTMLElement).querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('Enter a reason of 1 to 500 characters.')
    expect(h.reveal).not.toHaveBeenCalled()
  })

  it('refuses a reason longer than the server limit', async () => {
    await render()
    await click(buttonNamed('Reveal PAN'))
    setReason('x'.repeat(REVEAL_REASON_MAX + 1))
    await submit()

    expect((container as HTMLElement).querySelector('[role="alert"]')).not.toBeNull()
    expect(h.reveal).not.toHaveBeenCalled()
  })

  it('reveals the full value after a trimmed reason, then masks it again after 30 seconds', async () => {
    h.reveal.mockResolvedValue('ABCDE1234F')
    await render()
    await click(buttonNamed('Reveal PAN'))
    setReason('  GST filing check  ')
    await submit()

    expect(h.reveal).toHaveBeenCalledWith('drivers', 'drv-1', 'pan_number', 'GST filing check')
    expect(text()).toContain('ABCDE1234F')
    expect(text()).toContain('Hides in 30s')
    expect(buttonNamed('Hide PAN now')).toBeTruthy()

    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    expect(text()).toContain('Hides in 20s')

    await act(async () => {
      vi.advanceTimersByTime(20_000)
    })
    expect(text()).not.toContain('ABCDE1234F')
    expect(text()).toContain('••••234F')
    expect(buttonNamed('Reveal PAN')).toBeTruthy()
  })

  it('lets the admin hide a revealed value immediately', async () => {
    h.reveal.mockResolvedValue('ABCDE1234F')
    await render()
    await click(buttonNamed('Reveal PAN'))
    setReason('Support ticket 12')
    await submit()
    await click(buttonNamed('Hide PAN now'))

    expect(text()).not.toContain('ABCDE1234F')
    expect(text()).toContain('••••234F')
  })

  it('shows an error alert and keeps the value hidden when the server refuses', async () => {
    h.reveal.mockRejectedValue(new Error('The value could not be revealed. Check the reason and try again.'))
    await render()
    await click(buttonNamed('Reveal PAN'))
    setReason('Support ticket 12')
    await submit()

    const alert = (container as HTMLElement).querySelector('[role="alert"]')
    expect(alert?.textContent).toBe('The value could not be revealed. Check the reason and try again.')
    expect(text()).not.toContain('ABCDE1234F')
    expect(form()).toBeTruthy()
  })

  it('cancels the reason form with Escape and returns to the masked value', async () => {
    await render()
    await click(buttonNamed('Reveal PAN'))
    await act(async () => {
      form().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })

    expect(container?.querySelector('form')).toBeNull()
    expect(text()).toContain('••••234F')
    expect(h.reveal).not.toHaveBeenCalled()
  })

  it('cancel button also returns to the masked value', async () => {
    await render()
    await click(buttonNamed('Reveal PAN'))
    await click(buttonNamed('Cancel'))

    expect(container?.querySelector('form')).toBeNull()
    expect(buttonNamed('Reveal PAN')).toBeTruthy()
  })
})

describe('SensitiveField with a custom reveal (non-admin screens)', () => {
  async function renderCustom(reveal: (reason: string) => Promise<string>): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    await act(async () => {
      root = createRoot(container as HTMLElement)
      root.render(createElement(SensitiveField, { label: 'licence number for Ravi', maskedValue: 'XXXXXXXX1234', reveal }))
    })
    return container
  }

  it('uses the given reveal with the trimmed reason and never calls the admin RPC', async () => {
    const reveal = vi.fn().mockResolvedValue('DL-0420191234')
    await renderCustom(reveal)
    expect(text()).toContain('XXXXXXXX1234')
    await click(buttonNamed('Reveal licence number for Ravi'))
    setReason('  Licence renewal check  ')
    await submit()

    expect(reveal).toHaveBeenCalledWith('Licence renewal check')
    expect(h.reveal).not.toHaveBeenCalled()
    expect(text()).toContain('DL-0420191234')
  })

  it('shows the refusal from the custom reveal as an alert and keeps the value masked', async () => {
    const reveal = vi.fn().mockRejectedValue(new Error('Not authorized'))
    await renderCustom(reveal)
    await click(buttonNamed('Reveal licence number for Ravi'))
    setReason('Payroll check')
    await submit()

    expect((container as HTMLElement).querySelector('[role="alert"]')?.textContent).toBe('Not authorized')
    expect(text()).not.toContain('DL-0420191234')
  })
})
