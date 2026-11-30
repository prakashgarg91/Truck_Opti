import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// React Testing Library coverage for the agency owner's Company Profile page: render smoke,
// loading, empty (no saved identity), error with Retry, and the single primary Save action.
// Mocks mirror CompanyProfilePage.test.ts.

const h = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(),
  updateUser: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  user: { id: 'u-1', user_metadata: {} } as unknown,
  isAgencyOwner: true as boolean | undefined,
  snapshot: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../lib/supabase', () => ({ supabase: { auth: { updateUser: h.updateUser } } }))
vi.mock('../stores/authStore', () => ({ useAuthStore: () => ({ user: h.user, isAgencyOwner: h.isAgencyOwner }) }))
vi.mock('../utils/logger', () => ({ logger: { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../components/BackupSection', () => ({ default: () => null }))
vi.mock('../services/agencyIdentityApi', () => ({ agencyIdentityApi: { load: h.load, save: h.save } }))
vi.mock('../services/agencyPortalApi', () => ({ agencyDashboardApi: { getSnapshot: h.snapshot } }))

import CompanyProfilePage from './CompanyProfilePage'
import { UserFacingError } from '../utils/userFacingError'

function renderPage() {
  return render(createElement(CompanyProfilePage))
}

beforeEach(() => {
  h.user = { id: 'u-1', user_metadata: {} }
  h.isAgencyOwner = true
  h.load.mockReset().mockResolvedValue(null)
  h.save.mockReset()
  h.updateUser.mockReset().mockResolvedValue({ error: null })
  h.snapshot.mockReset()
  h.toastError.mockReset()
  h.toastSuccess.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('CompanyProfilePage (RTL) render smoke', () => {
  it('renders the owner profile form with its title and save action', async () => {
    renderPage()

    expect(await screen.findByRole('button', { name: /Save Company Profile/ })).toBeTruthy()
    expect(document.title).toBe('Company Settings - TruckOpti')
    expect(h.load).toHaveBeenCalledWith('u-1')
  })
})

describe('CompanyProfilePage (RTL) loading state', () => {
  it('shows only the spinner and no form while the agency row is pending', () => {
    h.load.mockReturnValue(new Promise(() => {}))
    const { container } = renderPage()

    expect(container.querySelector('.animate-spin')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /Save Company Profile/ })).toBeNull()
  })
})

describe('CompanyProfilePage (RTL) empty state', () => {
  it('shows an empty, editable form when no agency identity or company metadata is saved', async () => {
    renderPage()
    await screen.findByRole('button', { name: /Save Company Profile/ })

    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByTestId('agency-identity-note')).toBeNull()
  })
})

describe('CompanyProfilePage (RTL) error state', () => {
  it('shows the load error with a Retry action when the agency row cannot be read', async () => {
    h.load.mockRejectedValueOnce(new UserFacingError('Failed to load company details'))
    renderPage()

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Failed to load company details')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })
})

describe('CompanyProfilePage (RTL) primary action', () => {
  it('Save Company Profile with no company name shows a validation toast and saves nothing', async () => {
    renderPage()
    const saveButtons = await screen.findAllByRole('button', { name: /Save Company Profile/ })
    expect(saveButtons).toHaveLength(1)

    fireEvent.click(saveButtons[0])

    await waitFor(() => {
      expect(h.toastError).toHaveBeenCalledWith('Company name is required')
    })
    expect(h.save).not.toHaveBeenCalled()
    expect(h.updateUser).not.toHaveBeenCalled()
  })
})
