import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => ({
  recordConsent: vi.fn(),
  revokeConsent: vi.fn(),
}))

// The client is never created in tests; only the two write commands are replaced. The active-consent
// lookup stays the real pure function.
vi.mock('../lib/supabase', () => ({ supabase: {} }))

vi.mock('../services/messagingConsentApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/messagingConsentApi')>()
  return {
    ...actual,
    messagingConsentApi: {
      ...actual.messagingConsentApi,
      recordConsent: (...args: unknown[]) => apiMock.recordConsent(...args),
      revokeConsent: (...args: unknown[]) => apiMock.revokeConsent(...args),
    },
  }
})

import { WhatsAppUpdateControl, type WhatsAppUpdateControlProps } from './WhatsAppUpdateControl'
import type { MessagingConsentRow } from '../services/messagingConsentApi'

const consentRow: MessagingConsentRow = {
  id: 'c-1',
  phone_e164: '+919810000000',
  subject_type: 'driver',
  purpose: 'trip',
  consent_source: 'in_app_checkbox',
  consented_at: '2026-12-04T10:00:00Z',
  recorded_by: 'u-1',
  revoked_at: null,
  revoked_by: null,
}

function renderControl(overrides: Partial<WhatsAppUpdateControlProps> = {}) {
  const onChanged = vi.fn()
  const props: WhatsAppUpdateControlProps = {
    phone: '98100 00000',
    subjectType: 'driver',
    purpose: 'trip',
    message: 'Hello Ramesh.',
    consents: [],
    canManage: true,
    onChanged,
    idPrefix: 'driver-1',
    ...overrides,
  }
  render(createElement(WhatsAppUpdateControl, props))
  return { onChanged }
}

afterEach(() => cleanup())

describe('WhatsAppUpdateControl', () => {
  it('with no consent: the send button is disabled, explains why, and offers Record consent first', () => {
    renderControl()
    const send = screen.getByText('Send WhatsApp update').closest('button')
    expect(send).not.toBeNull()
    expect(send!.disabled).toBe(true)
    expect(screen.getByText(/Record consent first\. The driver must agree/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Record WhatsApp consent for driver at \+919810000000/ })).toBeTruthy()
  })

  it('with an active consent: opens wa.me in a new tab with rel=noopener and the encoded text', () => {
    renderControl({ consents: [consentRow] })
    const link = screen.getByRole('link', { name: /Send WhatsApp update to driver at \+919810000000/ })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(link.getAttribute('href')).toBe('https://wa.me/919810000000?text=Hello%20Ramesh.')
    expect(screen.getByRole('button', { name: /Revoke WhatsApp consent/ })).toBeTruthy()
  })

  it('a revoked consent does not enable the button', () => {
    renderControl({ consents: [{ ...consentRow, revoked_at: '2026-12-04T11:00:00Z', revoked_by: 'u-1' }] })
    expect(screen.queryByRole('link', { name: /Send WhatsApp update/ })).toBeNull()
  })

  it('an invalid phone shows a message and no send control', () => {
    renderControl({ phone: '12345' })
    expect(screen.getByText(/cannot be used for WhatsApp/)).toBeTruthy()
    expect(screen.queryByText('Send WhatsApp update')).toBeNull()
  })

  it('staff who cannot manage consent see the state but no record or revoke action', () => {
    renderControl({ canManage: false })
    expect(screen.getByText(/Ask a dispatcher or fleet manager to record consent first/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Record WhatsApp consent/ })).toBeNull()
  })

  it('the consent dialog keeps Save disabled until a source is chosen and the box is ticked, then records and reloads', async () => {
    apiMock.recordConsent.mockResolvedValue({ ok: true, id: 'c-2', alreadyActive: false })
    const { onChanged } = renderControl()
    fireEvent.click(screen.getByRole('button', { name: /Record WhatsApp consent for driver/ }))
    const dialog = screen.getByRole('dialog', { name: 'Record WhatsApp consent' })
    const save = screen.getByRole('button', { name: 'Save consent' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('How was consent given?'), { target: { value: 'signed_form' } })
    expect(save.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    await waitFor(() => expect(apiMock.recordConsent).toHaveBeenCalledWith({ phone: '+919810000000', subjectType: 'driver', purpose: 'trip', source: 'signed_form' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(dialog).toBeTruthy()
  })

  it('a refused record shows the scope message in an alert and does not reload', async () => {
    apiMock.recordConsent.mockResolvedValue({ ok: false, error: 'forbidden_scope' })
    const { onChanged } = renderControl()
    fireEvent.click(screen.getByRole('button', { name: /Record WhatsApp consent for driver/ }))
    fireEvent.change(screen.getByLabelText('How was consent given?'), { target: { value: 'verbal_logged' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Save consent' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/cannot record consent/)
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('Escape closes the dialog', () => {
    renderControl()
    fireEvent.click(screen.getByRole('button', { name: /Record WhatsApp consent for driver/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('revoke calls the revoke command for the active row and reloads', async () => {
    apiMock.revokeConsent.mockResolvedValue({ ok: true, alreadyRevoked: false })
    const { onChanged } = renderControl({ consents: [consentRow] })
    fireEvent.click(screen.getByRole('button', { name: /Revoke WhatsApp consent/ }))
    await waitFor(() => expect(apiMock.revokeConsent).toHaveBeenCalledWith('c-1'))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })
})
