import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// ProfilePage accessibility pins (2026-11-18): the avatar change control and
// the hidden photo file input carry accessible names, so the icon-only camera
// badge is announced by screen readers.

const h = vi.hoisted(() => ({
    user: null as Record<string, unknown> | null,
    load: vi.fn(async (): Promise<unknown> => null),
    savePan: vi.fn(),
    getUser: vi.fn(),
    updateUser: vi.fn(),
    storeUpdateUser: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))
vi.mock('../utils/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() } }))
vi.mock('../lib/supabase', () => ({ supabase: { storage: { from: vi.fn() }, auth: { updateUser: h.updateUser, getUser: h.getUser } } }))
vi.mock('../services/agencyIdentityApi', () => ({ agencyIdentityApi: { load: h.load, savePan: h.savePan } }))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({ user: h.user, logout: vi.fn(async () => {}), updateUser: h.storeUpdateUser }),
}))

import ProfilePage from './ProfilePage'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null
let container: HTMLElement | null = null

afterEach(async () => {
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

describe('ProfilePage accessibility', () => {
    beforeEach(() => {
        h.user = {
            id: 'user-1',
            name: 'Asha Rao',
            email: 'asha@example.com',
            role: 'user',
            user_metadata: {},
        }
    })

    it('names the icon-only avatar camera control and the photo file input', async () => {
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        await act(async () => {
            root!.render(createElement(MemoryRouter, null, createElement(ProfilePage)))
        })

        const camera = container.querySelector('button[aria-label="Change profile photo"]')
        expect(camera).not.toBeNull()
        expect(camera?.querySelector('svg')).not.toBeNull()

        const fileInput = container.querySelector('input[type="file"]')
        expect(fileInput?.getAttribute('aria-label')).toBe('Upload profile photo')
    })

    it('every button on the page has an accessible name', async () => {
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        await act(async () => {
            root!.render(createElement(MemoryRouter, null, createElement(ProfilePage)))
        })
        const unnamed = Array.from(container.querySelectorAll('button')).filter((b) => {
            const name = b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent?.trim() || ''
            return name === ''
        })
        expect(unnamed).toHaveLength(0)
    })
})

describe('ProfilePage PAN', () => {
    const ROW = {
        agencyId: 'a-1', status: 'approved', legalName: 'Sethi Roadlines', gstin: '08ABCDE1234F1Z5', phone: '9829011111',
        address: '5 MI Road', state: 'Rajasthan', city: 'Jaipur', pincode: '302001', pan: 'ABCDE1234F', updatedAt: '2026-11-18T10:00:00.1+00:00',
    }

    const buttonByText = (text: string) =>
        Array.from(container!.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!

    async function mountProfile() {
        container = document.createElement('div')
        document.body.appendChild(container)
        root = createRoot(container)
        await act(async () => {
            root!.render(createElement(MemoryRouter, null, createElement(ProfilePage)))
            await new Promise((r) => setTimeout(r, 0))
        })
    }

    async function openCompanyEdit() {
        await act(async () => {
            buttonByText('Edit').click()
        })
    }

    beforeEach(() => {
        vi.clearAllMocks()
        h.user = {
            id: 'user-1',
            name: 'Asha Rao',
            email: 'asha@example.com',
            role: 'user',
            user_metadata: { company: { name: 'Solo Co', gstin: '', address: '' } },
        }
        h.load.mockResolvedValue(null)
        h.getUser.mockResolvedValue({ data: { user: h.user } })
        h.updateUser.mockResolvedValue({ error: null })
    })

    it('shows the agency-owner note instead of a PAN input for an account without an agency row', async () => {
        await mountProfile()
        expect(container!.querySelector('[data-testid="profile-pan-value"]')?.textContent).toBe('Added by the agency owner')
        await openCompanyEdit()
        expect(container!.querySelector('#profile-field-5')).toBeNull()
        expect(container!.querySelector('[data-testid="profile-pan-note"]')?.textContent).toContain('PAN is added by the agency owner.')
    })

    it('saves company details without requiring PAN for an account without an agency row', async () => {
        await mountProfile()
        await openCompanyEdit()
        await act(async () => {
            buttonByText('Save').click()
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(h.toastError).not.toHaveBeenCalledWith('PAN is required')
        expect(h.savePan).not.toHaveBeenCalled()
        expect(h.updateUser).toHaveBeenCalledTimes(1)
        const company = (h.updateUser.mock.calls[0][0] as { data: { company: Record<string, unknown> } }).data.company
        expect(company).not.toHaveProperty('pan')
        expect(h.toastSuccess).toHaveBeenCalledWith('Company info updated!')
    })

    it('shows and saves PAN through the agency row for an agency owner', async () => {
        h.load.mockResolvedValue(ROW)
        h.savePan.mockResolvedValue('2026-11-18T10:06:00.1+00:00')
        await mountProfile()
        expect(container!.querySelector('[data-testid="profile-pan-value"]')?.textContent).toBe('ABCDE1234F')
        await openCompanyEdit()
        expect(container!.querySelector('[data-testid="profile-pan-value"]')).toBeNull()
        const pan = container!.querySelector('#profile-field-5') as HTMLInputElement
        expect(pan).not.toBeNull()
        expect(pan.value).toBe('ABCDE1234F')
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(pan, 'xyzab1234q')
            pan.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await act(async () => {
            buttonByText('Save').click()
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(h.savePan).toHaveBeenCalledWith('a-1', 'XYZAB1234Q')
        const company = (h.updateUser.mock.calls[0][0] as { data: { company: Record<string, unknown> } }).data.company
        expect(company).not.toHaveProperty('pan')
        expect(JSON.stringify(h.updateUser.mock.calls)).not.toContain('XYZAB1234Q')
    })

    it('does not show "Added by the agency owner" for an owner while the agency lookup is pending', async () => {
        h.load.mockReturnValue(new Promise(() => {}))
        await mountProfile()
        expect(container!.querySelector('[data-testid="profile-pan-value"]')?.textContent).not.toBe('Added by the agency owner')
    })

    // AUTH-8: the card read the store's user_metadata, which nobody updated after the save,
    // so it kept showing the old values; GSTIN was saved with no format check.
    async function typeInto(selector: string, value: string) {
        const input = container!.querySelector(selector) as HTMLInputElement
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
            input.dispatchEvent(new Event('input', { bubbles: true }))
        })
    }

    it('after a save the store holds the new company details, so the card shows them', async () => {
        await mountProfile()
        await openCompanyEdit()
        await typeInto('#profile-field-3', 'New Name Co')
        await typeInto('#profile-field-4', '27aabcu9603r1zx')
        await act(async () => {
            buttonByText('Save').click()
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(h.toastSuccess).toHaveBeenCalledWith('Company info updated!')
        expect(h.storeUpdateUser).toHaveBeenCalledTimes(1)
        const meta = (h.storeUpdateUser.mock.calls[0][0] as { user_metadata: { company: Record<string, unknown> } }).user_metadata
        expect(meta.company).toMatchObject({ name: 'New Name Co', gstin: '27AABCU9603R1ZX' })
        expect(meta.company).not.toHaveProperty('pan')
    })

    it('refuses a malformed GSTIN and saves nothing', async () => {
        await mountProfile()
        await openCompanyEdit()
        await typeInto('#profile-field-4', '12345')
        await act(async () => {
            buttonByText('Save').click()
            await new Promise((r) => setTimeout(r, 0))
        })
        expect(h.toastError).toHaveBeenCalledWith('Invalid GSTIN format')
        expect(h.updateUser).not.toHaveBeenCalled()
        expect(h.storeUpdateUser).not.toHaveBeenCalled()
    })
})
