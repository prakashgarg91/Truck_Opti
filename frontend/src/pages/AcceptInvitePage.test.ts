import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ accept: vi.fn(), retryAccess: vi.fn(), logout: vi.fn() }))

vi.mock('../services/agencyInvitesApi', () => ({
    agencyInvitesApi: { accept: h.accept },
    INVITE_FAILURE_MESSAGES: { unavailable: 'We could not accept the invitation right now.' },
}))

vi.mock('../stores/authStore', () => ({
    useAuthStore: Object.assign(() => ({}), { getState: () => ({ retryAccess: h.retryAccess, logout: h.logout }) }),
}))

import AcceptInvitePage from './AcceptInvitePage'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TOKEN = 'a'.repeat(64)
let root: Root
let host: HTMLDivElement
const text = () => host.textContent ?? ''
const q = (s: string) => host.querySelector(s)

const Landed = () => {
    const location = useLocation()
    const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname ?? ''
    return createElement('div', { id: 'landed' }, `landed=${location.pathname} from=${from}`)
}

async function click(el: Element) {
    await act(async () => {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function mount(path = `/invite/${TOKEN}`) {
    await act(async () => {
        root.render(
            createElement(
                MemoryRouter,
                { initialEntries: [path] },
                createElement(
                    Routes,
                    null,
                    createElement(Route, { path: '/invite/:token', element: createElement(AcceptInvitePage) }),
                    createElement(Route, { path: '*', element: createElement(Landed) }),
                )
            )
        )
    })
    await act(async () => {})
}

describe('AcceptInvitePage', () => {
    beforeEach(() => {
        h.accept.mockReset()
        h.retryAccess.mockReset()
        h.retryAccess.mockResolvedValue(undefined)
        h.logout.mockReset()
        h.logout.mockResolvedValue(undefined)
        sessionStorage.clear()
        host = document.createElement('div')
        document.body.appendChild(host)
        root = createRoot(host)
    })
    afterEach(() => {
        act(() => root.unmount())
        host.remove()
    })

    it('shows a loading state, then accepts once with the token from the URL', async () => {
        let release: (v: unknown) => void = () => {}
        h.accept.mockReturnValue(new Promise((r) => (release = r)))
        await mount()
        expect(q('[data-testid="invite-loading"]')).not.toBeNull()
        await act(async () => release({ status: 'accepted', kind: 'member', replay: false, alreadyJoined: false, scope: 'finance' }))
        expect(h.accept).toHaveBeenCalledTimes(1)
        expect(h.accept).toHaveBeenCalledWith(TOKEN)
        expect(q('[data-testid="invite-accepted"]')).not.toBeNull()
        expect(text()).toContain('You have joined the agency')
        expect(text()).toContain('Finance')
        expect((q('a') as HTMLAnchorElement).getAttribute('href')).toBe('/agency/dashboard')
    })

    it('sends an accepted driver to the driver dashboard', async () => {
        h.accept.mockResolvedValue({ status: 'accepted', kind: 'driver', replay: true, alreadyJoined: false, scope: null })
        await mount()
        expect(text()).toContain('already part of this agency')
        expect((q('a') as HTMLAnchorElement).getAttribute('href')).toBe('/driver/dashboard')
    })

    it('shows a calm failure with a next step', async () => {
        h.accept.mockResolvedValue({ status: 'failed', code: 'expired', message: 'This invitation has expired.' })
        await mount()
        expect(q('[data-testid="invite-failed"]')?.getAttribute('data-code')).toBe('expired')
        expect(text()).toContain('Invitation expired')
        expect(text()).toContain('This invitation has expired.')
        expect(q('[role="alert"]')).not.toBeNull()
        expect((q('a') as HTMLAnchorElement).getAttribute('href')).toBe('/')
    })

    it('points a driver-profile failure to driver registration', async () => {
        h.accept.mockResolvedValue({ status: 'failed', code: 'driver_profile_required', message: 'Register first.' })
        await mount()
        expect((q('a') as HTMLAnchorElement).getAttribute('href')).toBe('/driver/register')
    })

    it('AUTH-11: driver registration from an invite keeps the invite as the way back', async () => {
        h.accept.mockResolvedValue({ status: 'failed', code: 'driver_profile_required', message: 'Register first.' })
        await mount()
        await click(q('a') as HTMLAnchorElement)
        expect(text()).toContain(`landed=/driver/register from=/invite/${TOKEN}`)
        expect(sessionStorage.getItem('truckopti-auth-return-to')).toBe(`/invite/${TOKEN}`)
    })

    it('AUTH-11: a wrong-account failure offers sign out and switch account, back to this invite', async () => {
        h.accept.mockResolvedValue({ status: 'failed', code: 'wrong_account', message: 'This invite is for another account.' })
        await mount()
        const button = [...host.querySelectorAll('button')].find((b) => /Sign out and switch account/.test(b.textContent ?? ''))
        expect(button).toBeTruthy()
        expect(text()).toContain('Go to my account')
        await click(button as HTMLButtonElement)
        expect(h.logout).toHaveBeenCalledTimes(1)
        expect(text()).toContain(`landed=/login from=/invite/${TOKEN}`)
        expect(sessionStorage.getItem('truckopti-auth-return-to')).toBe(`/invite/${TOKEN}`)
    })

    it('AUTH-11: stays on the invite and says so when sign out fails', async () => {
        h.accept.mockResolvedValue({ status: 'failed', code: 'wrong_account', message: 'This invite is for another account.' })
        h.logout.mockRejectedValue(new Error('offline'))
        await mount()
        const button = [...host.querySelectorAll('button')].find((b) => /Sign out and switch account/.test(b.textContent ?? ''))
        await click(button as HTMLButtonElement)
        expect(text()).not.toContain('landed=')
        expect(text()).toContain('Could not sign out')
    })

    it('shows the plan-limit state for SB001 and retries only on click', async () => {
        h.accept.mockResolvedValue({ status: 'limit', kind: 'member', info: { code: 'SB001', kind: 'limit_reached' } })
        await mount()
        expect(q('[data-testid="invite-limit"]')).not.toBeNull()
        expect(text()).toContain('reached the limit of its plan')
        expect(h.accept).toHaveBeenCalledTimes(1)
        await act(async () => {
            ;(q('button') as HTMLButtonElement).click()
        })
        expect(h.accept).toHaveBeenCalledTimes(2)
    })

    it('offers Try again for a temporary failure', async () => {
        h.accept.mockResolvedValueOnce({ status: 'failed', code: 'unavailable', message: 'We could not accept the invitation right now.' })
        h.accept.mockResolvedValueOnce({ status: 'accepted', kind: 'member', replay: false, alreadyJoined: false, scope: null })
        await mount()
        await act(async () => {
            ;(q('button') as HTMLButtonElement).click()
        })
        expect(q('[data-testid="invite-accepted"]')).not.toBeNull()
    })

    // AUTH-4 / OPS-9: the role is only resolved on sign-in, so a new staff member opened the
    // agency workspace as role 'user' and saw Permission denied. The page refreshes access first.
    it('refreshes the signed-in role before offering the agency workspace link', async () => {
        let releaseRole: () => void = () => {}
        h.retryAccess.mockReturnValue(new Promise<void>((r) => (releaseRole = r)))
        h.accept.mockResolvedValue({ status: 'accepted', kind: 'member', replay: false, alreadyJoined: false, scope: 'dispatcher' })
        await mount()
        expect(h.retryAccess).toHaveBeenCalledTimes(1)
        expect(q('[data-testid="invite-accepted"]')).toBeNull()
        await act(async () => releaseRole())
        expect(q('[data-testid="invite-accepted"]')).not.toBeNull()
        expect((q('a') as HTMLAnchorElement).getAttribute('href')).toBe('/agency/dashboard')
    })

    it('still shows the accepted state when the role refresh fails', async () => {
        h.retryAccess.mockRejectedValue(new Error('offline'))
        h.accept.mockResolvedValue({ status: 'accepted', kind: 'driver', replay: false, alreadyJoined: false, scope: null })
        await mount()
        expect(q('[data-testid="invite-accepted"]')).not.toBeNull()
    })

    it('does not refresh the role when the invitation failed', async () => {
        h.accept.mockResolvedValue({ status: 'failed', code: 'expired', message: 'This invitation has expired.' })
        await mount()
        expect(h.retryAccess).not.toHaveBeenCalled()
    })

    it('shows a failure with Try again when the accept request rejects, instead of spinning forever', async () => {
        h.accept.mockRejectedValueOnce(new Error('network down'))
        h.accept.mockResolvedValueOnce({ status: 'accepted', kind: 'member', replay: false, alreadyJoined: false, scope: null })
        await mount()
        expect(q('[data-testid="invite-loading"]')).toBeNull()
        expect(q('[data-testid="invite-failed"]')?.getAttribute('data-code')).toBe('unavailable')
        await act(async () => {
            ;(q('button') as HTMLButtonElement).click()
        })
        expect(q('[data-testid="invite-accepted"]')).not.toBeNull()
    })
})
