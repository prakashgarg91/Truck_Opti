import { act } from 'react'
import { createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Regression pin for AdminDriversPage over adminSupabaseApi: the four status
// tabs, search across name/phone/city, approve/reject/suspend actions with
// their exact call arguments, the reject-reason validation, CSV export and
// the operational states (loading, empty per tab, fetch failure + Refresh).

// FINDING (a11y gap, pinned as-is — not asserted as correct): the reject
// modal is a plain div overlay without role="dialog"/aria-modal, a labelled
// title, focus trap or Escape handling, unlike the dialogs in AgencyTeamPage.

const h = vi.hoisted(() => ({
    getDriversByStatus: vi.fn(),
    getDriversPage: vi.fn(),
    approveDriver: vi.fn(),
    rejectDriver: vi.fn(),
    suspendDriver: vi.fn(),
    loggerError: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { error: h.toastError, success: h.toastSuccess } }))

vi.mock('../services/adminSupabaseApi', () => ({
    adminSupabaseApi: {
        getDriversByStatus: h.getDriversByStatus,
        getDriversPage: h.getDriversPage,
        approveDriver: h.approveDriver,
        rejectDriver: h.rejectDriver,
        suspendDriver: h.suspendDriver,
    },
}))

vi.mock('../utils/logger', () => ({
    logger: { log: vi.fn(), warn: vi.fn(), info: vi.fn(), error: h.loggerError },
}))

import AdminDriversPage from './AdminDriversPage'
import { UserFacingError } from '../utils/userFacingError'

// Pinned clock: exportCSV stamps the file name with the current date and the
// clock must never leak real "now" into assertions.
const PINNED_NOW = new Date('2026-11-07T12:00:00Z')

const PENDING_RAM = {
    id: 'drv-1',
    full_name: 'Ramesh Kumar',
    phone: '9876543210',
    pan_number: 'ABCDE1234F',
    vehicle_type: 'tata_407',
    home_city: 'Jaipur',
    rc_number: 'RC12345',
    license_number: 'LIC9999',
    aadhaar_last4: '1234',
    bank_account: '1234567890',
    ifsc_code: 'SBIN0001234',
    upi_id: 'ramesh@upi',
    status: 'pending',
    rating: null,
    total_trips: null,
    // midday UTC keeps the formatted day stable across realistic timezones
    created_at: '2026-01-15T12:00:00Z',
    approved_by: null,
    approved_at: null,
    rejection_reason: null,
}
const PENDING_SITA = {
    ...PENDING_RAM,
    id: 'drv-2',
    full_name: 'Sita Devi',
    phone: '9123456780',
    pan_number: null,
    vehicle_type: 'eicher_14ft',
    home_city: 'Pune',
    rc_number: null,
    license_number: null,
    aadhaar_last4: null,
    bank_account: null,
    ifsc_code: null,
    upi_id: null,
    created_at: '2026-03-02T12:00:00Z',
}
const APPROVED_VIK = {
    ...PENDING_RAM,
    id: 'drv-3',
    full_name: 'Vikram Singh',
    phone: '9812345678',
    vehicle_type: 'bharatbenz_32ft',
    home_city: 'Delhi',
    status: 'approved',
    rating: 4.8,
    total_trips: 12,
    approved_by: 'admin-1',
    approved_at: '2026-02-01T12:00:00Z',
}
const REJECTED_AMIT = {
    ...PENDING_RAM,
    id: 'drv-4',
    full_name: 'Amit Yadav',
    phone: '9898989898',
    vehicle_type: 'ashok_19ft',
    home_city: 'Kanpur',
    status: 'rejected',
    rejection_reason: 'Invalid documents',
}

let root: Root | null = null
let container: HTMLElement | null = null
let lastPathname = ''

function LocationProbe() {
    const location = useLocation()
    // recorded in an effect: the probe must not mutate outside state while rendering
    useEffect(() => {
        lastPathname = location.pathname
    }, [location.pathname])
    return null
}

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(createElement(MemoryRouter, null, createElement(LocationProbe), createElement(AdminDriversPage)))
        await new Promise((r) => setTimeout(r, 0))
    })
    return container
}

afterEach(async () => {
    vi.useRealTimers()
    if (root) {
        await act(async () => root!.unmount())
        root = null
    }
    container?.remove()
    container = null
})

const q = (sel: string) => (container as HTMLElement).querySelector(sel)
const text = () => (container as HTMLElement).textContent || ''
const allButtons = () => Array.from((container as HTMLElement).querySelectorAll('button'))
const exact = (label: string) => allButtons().filter((b) => (b.textContent || '').trim() === label)
const modal = () => q('div.fixed.inset-0') as HTMLElement
const refreshButton = () => q('button[aria-label="Refresh drivers"]') as HTMLButtonElement

async function click(button: HTMLButtonElement) {
    await act(async () => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 0))
    })
}

async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
    await act(async () => {
        const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
}

// jsdom's Blob has no .text(); FileReader is always available there
function blobText(blob: Blob): Promise<string> {
    if (typeof (blob as unknown as { text?: unknown }).text === 'function') {
        return blob.text()
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsText(blob)
    })
}

// jsdom has no URL.createObjectURL and anchor click would try to navigate;
// stub both so the export path can be asserted end to end.
function stubDownload() {
    const blobs: Blob[] = []
    const revoked: string[] = []
    const urlAny = URL as unknown as Record<string, unknown>
    const origCreate = urlAny.createObjectURL
    const origRevoke = urlAny.revokeObjectURL
    urlAny.createObjectURL = (b: Blob) => {
        blobs.push(b)
        return 'blob:mock-drivers'
    }
    urlAny.revokeObjectURL = (u: string) => {
        revoked.push(u)
    }
    const anchors: HTMLAnchorElement[] = []
    const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        anchors.push(this)
    })
    const restore = () => {
        spy.mockRestore()
        if (origCreate === undefined) delete urlAny.createObjectURL
        else urlAny.createObjectURL = origCreate
        if (origRevoke === undefined) delete urlAny.revokeObjectURL
        else urlAny.revokeObjectURL = origRevoke
    }
    return { blobs, revoked, getAnchor: () => anchors[anchors.length - 1] ?? null, restore }
}

describe('AdminDriversPage', () => {
    beforeEach(() => {
        // fake clock that still lets awaited setTimeout(0) ticks fire, so the
        // mount/click helpers keep working while Date stays pinned
        vi.useFakeTimers({ shouldAdvanceTime: true })
        vi.setSystemTime(PINNED_NOW)
        vi.clearAllMocks()
        h.getDriversByStatus.mockResolvedValue([PENDING_RAM, PENDING_SITA])
        h.getDriversPage.mockImplementation(servePage)
        h.approveDriver.mockResolvedValue({})
        h.rejectDriver.mockResolvedValue({})
        h.suspendDriver.mockResolvedValue({})
    })

    it('loads the pending tab first, showing a spinner and disabling Refresh', async () => {
        h.getDriversByStatus.mockReturnValue(new Promise(() => {}))
        await mountPage()
        expect(h.getDriversByStatus).toHaveBeenCalledTimes(1)
        expect(h.getDriversByStatus).toHaveBeenCalledWith('pending')
        expect(q('div.h-48 .animate-spin')).not.toBeNull()
        expect(refreshButton().disabled).toBe(true)
        expect(text()).not.toContain('No pending drivers')
        expect(text()).not.toContain('Ramesh Kumar')
    })

    it('renders the pending driver card with profile details and actions', async () => {
        h.getDriversByStatus.mockResolvedValue([PENDING_RAM])
        await mountPage()
        expect(text()).toContain('Driver Management')
        expect(text()).toContain('Approve or reject driver registrations')
        expect(text()).toContain('Ramesh Kumar')
        expect(q('.text-primary-700')?.textContent).toBe('R')
        expect(q('span.bg-amber-100')?.textContent).toBe('pending')
        expect(text()).toContain('9876543210')
        expect(text()).toContain('Tata 407 (2.5T)')
        expect(text()).toContain('Jan 2026')
        expect(text()).toContain('📍 Jaipur')
        expect(text()).toContain('PAN: ABCDE1234F')
        expect(text()).toContain('RC: RC12345')
        expect(exact('Details')).toHaveLength(1)
        expect(exact('Approve')).toHaveLength(1)
        expect(exact('Reject')).toHaveLength(1)
        expect(exact('Suspend')).toHaveLength(0)
    })

    it('renders an unknown vehicle type as Other truck type, never the raw code', async () => {
        h.getDriversByStatus.mockResolvedValue([{ ...PENDING_RAM, vehicle_type: 'custom_trike' }])
        await mountPage()
        expect(text()).toContain('Other truck type')
        expect(text()).not.toContain('custom_trike')
        expect(text()).not.toContain('Tata 407')
    })

    it('shows the pending-specific empty state when the tab has no drivers', async () => {
        h.getDriversByStatus.mockResolvedValue([])
        await mountPage()
        expect(text()).toContain('No pending drivers')
        expect(text()).toContain('New applications will appear here')
        expect(exact('CSV')).toHaveLength(0)
    })

    it('search filters by name case-insensitively and clearing restores the list', async () => {
        await mountPage()
        await type(q('input') as HTMLInputElement, 'SITA')
        expect(text()).toContain('Sita Devi')
        expect(text()).not.toContain('Ramesh Kumar')
        await type(q('input') as HTMLInputElement, '')
        expect(text()).toContain('Ramesh Kumar')
        expect(text()).toContain('Sita Devi')
    })

    it('search matches phone and home city; a non-matching term shows the empty card', async () => {
        await mountPage()
        await type(q('input') as HTMLInputElement, '9123456780')
        expect(text()).toContain('Sita Devi')
        expect(text()).not.toContain('Ramesh Kumar')
        await type(q('input') as HTMLInputElement, 'pune')
        expect(text()).toContain('Sita Devi')
        expect(text()).not.toContain('Ramesh Kumar')
        // pin current behaviour: a no-match search renders the pending empty
        // card including its "new applications" hint
        await type(q('input') as HTMLInputElement, 'zzz-no-match')
        expect(text()).toContain('No pending drivers')
        expect(text()).toContain('New applications will appear here')
    })

    it('a fetch failure toasts, logs and shows an error state with Retry; Refresh recovers', async () => {
        h.getDriversByStatus.mockRejectedValueOnce(new Error('network down'))
        await mountPage()
        expect(h.toastError).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith('Failed to load drivers.')
        expect(h.loggerError).toHaveBeenCalledTimes(1)
        expect(q('[data-testid="admin-load-error"]')).not.toBeNull()
        expect(text()).not.toContain('No pending drivers')

        await click(refreshButton())
        expect(h.getDriversByStatus).toHaveBeenCalledTimes(2)
        expect(h.getDriversByStatus.mock.calls.map((c) => c[0])).toEqual(['pending', 'pending'])
        expect(text()).toContain('Ramesh Kumar')
        expect(text()).toContain('Sita Devi')
        expect(refreshButton().disabled).toBe(false)
    })

    it('switching to Approved refetches by status and swaps actions to Suspend', async () => {
        h.getDriversByStatus.mockImplementation((status: string) =>
            Promise.resolve(status === 'approved' ? [APPROVED_VIK] : [PENDING_RAM, PENDING_SITA])
        )
        await mountPage()
        await click(exact('Approved')[0])
        expect(h.getDriversByStatus).toHaveBeenLastCalledWith('approved')
        expect(text()).toContain('Vikram Singh')
        expect(q('span.bg-emerald-100')?.textContent).toBe('approved')
        expect(exact('Suspend')).toHaveLength(1)
        expect(exact('Approve')).toHaveLength(0)
        expect(exact('Reject')).toHaveLength(0)
        expect(exact('Details')).toHaveLength(1)
    })

    it('the Rejected tab shows the stored rejection reason and no action buttons', async () => {
        h.getDriversByStatus.mockImplementation((status: string) =>
            Promise.resolve(status === 'rejected' ? [REJECTED_AMIT] : [PENDING_RAM, PENDING_SITA])
        )
        await mountPage()
        await click(exact('Rejected')[0])
        expect(h.getDriversByStatus).toHaveBeenLastCalledWith('rejected')
        expect(text()).toContain('Amit Yadav')
        expect(text()).toContain('Reason: Invalid documents')
        expect(exact('Approve')).toHaveLength(0)
        expect(exact('Reject')).toHaveLength(0)
        expect(exact('Suspend')).toHaveLength(0)
        expect(exact('Details')).toHaveLength(1)
    })

    it('an empty non-pending tab uses the status-specific empty message', async () => {
        h.getDriversByStatus.mockImplementation((status: string) =>
            Promise.resolve(status === 'suspended' ? [] : [PENDING_RAM, PENDING_SITA])
        )
        await mountPage()
        await click(exact('Suspended')[0])
        expect(text()).toContain('No suspended drivers')
        expect(text()).toContain('No drivers with suspended status')
        expect(text()).not.toContain('New applications will appear here')
    })

    it('Details navigates to the per-driver admin route', async () => {
        h.getDriversByStatus.mockResolvedValue([PENDING_RAM])
        await mountPage()
        expect(lastPathname).toBe('/')
        await click(exact('Details')[0])
        expect(lastPathname).toBe('/admin/drivers/drv-1')
    })

    it('Approve sends the driver id, toasts with the name and removes only that driver', async () => {
        await mountPage()
        await click(exact('Approve')[0])
        expect(h.approveDriver).toHaveBeenCalledTimes(1)
        expect(h.approveDriver).toHaveBeenCalledWith('drv-1')
        expect(h.toastSuccess).toHaveBeenCalledTimes(1)
        expect(h.toastSuccess).toHaveBeenCalledWith('Ramesh Kumar approved!')
        expect(text()).not.toContain('Ramesh Kumar')
        expect(text()).toContain('Sita Devi')
        expect(h.toastError).not.toHaveBeenCalled()
    })

    it('an Approve failure toasts the fallback message and keeps the driver listed', async () => {
        h.approveDriver.mockRejectedValue(new Error('edge function exploded'))
        await mountPage()
        await click(exact('Approve')[0])
        expect(h.toastError).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith('Approval failed')
        expect(text()).toContain('Ramesh Kumar')
        // action loading cleared: the button is usable again
        expect(exact('Approve')[0].disabled).toBe(false)
    })

    it('an Approve failure carrying a user-facing message surfaces it', async () => {
        h.approveDriver.mockRejectedValue(new UserFacingError('Driver record locked'))
        await mountPage()
        await click(exact('Approve')[0])
        expect(h.toastError).toHaveBeenCalledWith('Driver record locked')
        expect(h.toastError).not.toHaveBeenCalledWith('Approval failed')
    })

    it('Reject opens the named modal and Cancel closes it without calling the API', async () => {
        h.getDriversByStatus.mockResolvedValue([PENDING_RAM])
        await mountPage()
        await click(exact('Reject')[0])
        const dialog = modal()
        expect(dialog.textContent).toContain('Reject Application')
        expect(dialog.textContent).toContain('Provide a reason for rejecting')
        expect(dialog.textContent).toContain('Ramesh Kumar')
        expect(q('textarea')?.getAttribute('placeholder')).toBe('e.g. Invalid documents, duplicate application...')
        expect(h.rejectDriver).not.toHaveBeenCalled()

        const cancel = Array.from(dialog.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'Cancel') as HTMLButtonElement
        await click(cancel)
        expect(modal()).toBeNull()
        expect(h.rejectDriver).not.toHaveBeenCalled()
        expect(text()).toContain('Ramesh Kumar')
    })

    it('Reject with a blank or whitespace-only reason is rejected client-side', async () => {
        h.getDriversByStatus.mockResolvedValue([PENDING_RAM])
        await mountPage()
        await click(exact('Reject')[0])
        const dialog = modal()
        const confirm = dialog.querySelector('button.bg-red-500') as HTMLButtonElement

        await click(confirm)
        expect(h.toastError).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith('Enter a reason for rejection')
        expect(h.rejectDriver).not.toHaveBeenCalled()

        await type(q('textarea') as HTMLTextAreaElement, '   ')
        await click(dialog.querySelector('button.bg-red-500') as HTMLButtonElement)
        expect(h.toastError).toHaveBeenCalledTimes(2)
        expect(h.rejectDriver).not.toHaveBeenCalled()
        expect(modal()).not.toBeNull()
    })

    it('confirming Reject trims the reason, sends the exact arguments and removes the driver', async () => {
        h.getDriversByStatus.mockResolvedValue([PENDING_RAM, PENDING_SITA])
        await mountPage()
        await click(exact('Reject')[0])
        await type(q('textarea') as HTMLTextAreaElement, '  Duplicate application  ')
        await click(modal().querySelector('button.bg-red-500') as HTMLButtonElement)

        expect(h.rejectDriver).toHaveBeenCalledTimes(1)
        expect(h.rejectDriver).toHaveBeenCalledWith('drv-1', 'Duplicate application')
        expect(h.toastSuccess).toHaveBeenCalledTimes(1)
        expect(h.toastSuccess).toHaveBeenCalledWith('Ramesh Kumar rejected')
        expect(modal()).toBeNull()
        expect(text()).not.toContain('Ramesh Kumar')
        expect(text()).toContain('Sita Devi')
    })

    it('a Reject API failure toasts the fallback and keeps the modal open for retry', async () => {
        h.getDriversByStatus.mockResolvedValue([PENDING_RAM])
        h.rejectDriver.mockRejectedValue(new Error('db down'))
        await mountPage()
        await click(exact('Reject')[0])
        await type(q('textarea') as HTMLTextAreaElement, 'Blurry documents')
        await click(modal().querySelector('button.bg-red-500') as HTMLButtonElement)

        expect(h.toastError).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith('Rejection failed')
        expect(modal()).not.toBeNull()
        expect(modal().textContent).toContain('Ramesh Kumar')
        expect(text()).toContain('Ramesh Kumar')
    })

    it('Suspend sends the driver id, toasts with the name and removes the driver', async () => {
        h.getDriversByStatus.mockImplementation((status: string) =>
            Promise.resolve(status === 'approved' ? [APPROVED_VIK] : [PENDING_RAM, PENDING_SITA])
        )
        await mountPage()
        await click(exact('Approved')[0])
        await click(exact('Suspend')[0])
        expect(h.suspendDriver).toHaveBeenCalledTimes(1)
        expect(h.suspendDriver).toHaveBeenCalledWith('drv-3')
        expect(h.toastSuccess).toHaveBeenCalledTimes(1)
        expect(h.toastSuccess).toHaveBeenCalledWith('Vikram Singh suspended')
        expect(text()).not.toContain('Vikram Singh')
    })

    it('a Suspend failure surfaces the user-facing message and keeps the driver', async () => {
        h.getDriversByStatus.mockImplementation((status: string) =>
            Promise.resolve(status === 'approved' ? [APPROVED_VIK] : [PENDING_RAM, PENDING_SITA])
        )
        h.suspendDriver.mockRejectedValue(new UserFacingError('Driver has active trips'))
        await mountPage()
        await click(exact('Approved')[0])
        await click(exact('Suspend')[0])
        expect(h.toastError).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith('Driver has active trips')
        expect(text()).toContain('Vikram Singh')
        expect(exact('Suspend')[0].disabled).toBe(false)
    })

    it('CSV export writes the pinned file name, all visible rows and revokes the object URL', async () => {
        const dl = stubDownload()
        try {
            h.getDriversByStatus.mockResolvedValue([PENDING_RAM, PENDING_SITA])
            await mountPage()
            await click(exact('CSV')[0])

            expect(dl.blobs).toHaveLength(1)
            const csv = await blobText(dl.blobs[0])
            expect(csv.startsWith('"Name","Phone","Vehicle Type","Home City"')).toBe(true)
            expect(csv).not.toContain('PAN')
            expect(csv).not.toContain('ABCDE1234F')
            expect(csv).toContain('"Ramesh Kumar","9876543210","Tata 407 (2.5T)","Jaipur"')
            expect(csv).toContain('"Sita Devi"')
            expect(csv).toContain('"pending"')
            // audit DR1: no bank, IFSC, UPI or Aadhaar columns or values leave the screen in a CSV
            expect(csv).not.toMatch(/Bank Account|IFSC|UPI|Aadhaar/)
            expect(csv).not.toContain('1234567890')
            expect(h.toastSuccess).toHaveBeenCalledTimes(1)
            expect(h.toastSuccess).toHaveBeenCalledWith('Exported 2 drivers')
            const anchor = dl.getAnchor()
            expect(anchor?.download).toBe('drivers_pending_2026-11-07.csv')
            expect(anchor?.href).toContain('blob:mock-drivers')
            expect(dl.revoked).toEqual(['blob:mock-drivers'])
        } finally {
            dl.restore()
        }
    })

    it('CSV export honours the active search filter', async () => {
        const dl = stubDownload()
        try {
            await mountPage()
            await type(q('input') as HTMLInputElement, 'pune')
            await click(exact('CSV')[0])
            expect(h.toastSuccess).toHaveBeenCalledWith('Exported 1 drivers')
            const csv = await blobText(dl.blobs[0])
            expect(csv).toContain('Sita Devi')
            expect(csv).not.toContain('Ramesh Kumar')
        } finally {
            dl.restore()
        }
    })

    it('an in-flight action disables that row\'s buttons and shows the in-button spinner', async () => {
        h.approveDriver.mockReturnValue(new Promise(() => {}))
        await mountPage()
        const approveButtons = allButtons().filter((b) => b.classList.contains('bg-emerald-500'))
        expect(approveButtons).toHaveLength(2)

        await click(approveButtons[0] as HTMLButtonElement)
        expect(approveButtons[0].disabled).toBe(true)
        expect(approveButtons[0].querySelector('.animate-spin')).not.toBeNull()
        expect(approveButtons[0].textContent || '').not.toContain('Approve')
        // the same row's Reject button is blocked, the other row stays usable
        const rejectButton = q('button.bg-red-50') as HTMLButtonElement
        expect(rejectButton.disabled).toBe(true)
        expect(approveButtons[1].disabled).toBe(false)
        expect(h.toastSuccess).not.toHaveBeenCalled()
        expect(h.toastError).not.toHaveBeenCalled()
    })
})

// The page loads through getDriversPage(status, offset). This stands in for the server: it serves the rows a test set on
// getDriversByStatus, at most 200 per page, and reports whether rows remain past the page.
async function servePage(status: string, offset: number) {
    const rows = (await h.getDriversByStatus(status)) as Array<Record<string, unknown>>
    return { drivers: rows.slice(offset, offset + 200), hasMore: rows.length > offset + 200 }
}

const driverRows = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ ...PENDING_RAM, id: `drv-cap-${i}`, full_name: `Driver ${i}` }))

const loadMoreButton = () => allButtons().find((b) => /Load more|Loading more/.test(b.textContent || '')) as HTMLButtonElement | undefined
const countOf = (needle: string) => text().split(needle).length - 1

describe('AdminDriversPage Load more', () => {
    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        vi.setSystemTime(PINNED_NOW)
        vi.clearAllMocks()
        h.getDriversPage.mockImplementation(servePage)
        h.approveDriver.mockResolvedValue({})
    })

    it('shows no Load more and no 200-row notice when the server reports no further page', async () => {
        h.getDriversByStatus.mockResolvedValue(driverRows(199))
        await mountPage()
        expect(text()).toContain('Driver 198')
        expect(loadMoreButton()).toBeUndefined()
        expect(text()).not.toContain('Showing the first 200 only.')
    })

    it('shows Load more while rows remain, hides the 200-row notice, and appends each page by offset', async () => {
        h.getDriversByStatus.mockResolvedValue(driverRows(450))
        await mountPage()
        expect(h.getDriversPage).toHaveBeenLastCalledWith('pending', 0)
        expect(text()).toContain('Driver 199')
        expect(text()).not.toContain('Driver 200')
        expect(text()).not.toContain('Showing the first 200 only.')
        expect(loadMoreButton()?.textContent).toBe('Load more')

        await click(loadMoreButton()!)
        expect(h.getDriversPage).toHaveBeenLastCalledWith('pending', 200)
        expect(text()).toContain('Driver 200')
        expect(text()).toContain('Driver 199')
        expect(loadMoreButton()).toBeTruthy()

        await click(loadMoreButton()!)
        expect(h.getDriversPage).toHaveBeenLastCalledWith('pending', 400)
        expect(text()).toContain('Driver 449')
        expect(countOf('Driver 449')).toBe(1)
        expect(loadMoreButton()).toBeUndefined()
    })

    it('Load more is disabled and labelled while the next page loads, and the loaded rows stay', async () => {
        h.getDriversByStatus.mockResolvedValueOnce(driverRows(450)).mockReturnValue(new Promise(() => {}))
        await mountPage()
        await click(loadMoreButton()!)
        const busy = loadMoreButton()!
        expect(busy.disabled).toBe(true)
        expect(busy.textContent).toBe('Loading more...')
        expect(text()).toContain('Driver 199')
    })

    it('a Load more failure keeps the loaded rows, shows an inline error, and Retry appends the page', async () => {
        h.getDriversByStatus
            .mockResolvedValueOnce(driverRows(450))
            .mockRejectedValueOnce(new Error('network down'))
            .mockResolvedValue(driverRows(450))
        await mountPage()
        await click(loadMoreButton()!)
        expect(q('[role="alert"]')?.textContent).toContain('Could not load more drivers')
        expect(text()).toContain('Driver 199')
        expect(text()).not.toContain('Driver 200')
        expect(h.loggerError).toHaveBeenCalledTimes(1)

        await click(allButtons().find((b) => (b.textContent || '').trim() === 'Retry') as HTMLButtonElement)
        expect(h.getDriversPage).toHaveBeenLastCalledWith('pending', 200)
        expect(text()).toContain('Driver 200')
        expect(q('[role="alert"]')).toBeNull()
    })

    it('changing the tab resets to the first page and drops the appended pages', async () => {
        h.getDriversByStatus.mockImplementation(async (status: string) => (status === 'pending' ? driverRows(450) : [APPROVED_VIK]))
        await mountPage()
        await click(loadMoreButton()!)
        expect(text()).toContain('Driver 300')

        await click(allButtons().find((b) => (b.textContent || '').trim() === 'Approved') as HTMLButtonElement)
        expect(h.getDriversPage).toHaveBeenLastCalledWith('approved', 0)
        expect(text()).not.toContain('Driver 300')
        expect(text()).toContain(APPROVED_VIK.full_name)
        expect(loadMoreButton()).toBeUndefined()
    })

    it('Refresh reloads the first page and drops the appended pages', async () => {
        h.getDriversByStatus.mockResolvedValue(driverRows(450))
        await mountPage()
        await click(loadMoreButton()!)
        expect(text()).toContain('Driver 300')

        await click(refreshButton())
        expect(h.getDriversPage).toHaveBeenLastCalledWith('pending', 0)
        expect(text()).not.toContain('Driver 300')
        expect(loadMoreButton()).toBeTruthy()
    })

    it('an approve on a row from a later page keeps the next offset right: no row is skipped or repeated', async () => {
        let rows = driverRows(450)
        h.getDriversByStatus.mockImplementation(async () => rows)
        h.approveDriver.mockImplementation(async (id: string) => {
            rows = rows.filter((r) => r.id !== id)
            return {}
        })
        await mountPage()
        await click(loadMoreButton()!)

        const card = Array.from((container as HTMLElement).querySelectorAll('.rounded-2xl')).find((el) =>
            (el.textContent || '').includes('Driver 350'),
        ) as HTMLElement
        await click(Array.from(card.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'Approve') as HTMLButtonElement)
        expect(h.approveDriver).toHaveBeenCalledWith('drv-cap-350')
        expect(countOf('Driver 350')).toBe(0)

        await click(loadMoreButton()!)
        expect(h.getDriversPage).toHaveBeenLastCalledWith('pending', 399)
        expect(countOf('Driver 399')).toBe(1)
        expect(countOf('Driver 400')).toBe(1)
        expect(text()).toContain('Driver 449')
        expect(loadMoreButton()).toBeUndefined()
    })
})

describe('AdminDriversPage search/export scope note', () => {
    const NOTE = 'Search and export cover the rows loaded so far. Load more to include the rest.'

    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        vi.setSystemTime(PINNED_NOW)
        vi.clearAllMocks()
        h.getDriversPage.mockImplementation(servePage)
    })

    it('shows the scope note next to the search box and CSV export while has_more is true', async () => {
        h.getDriversByStatus.mockResolvedValue(driverRows(450))
        await mountPage()
        expect(q('[role="status"]')?.textContent).toBe(NOTE)
        expect(exact('CSV')).toHaveLength(1)
        expect(loadMoreButton()?.textContent).toBe('Load more')
    })

    it('hides the scope note when has_more is false', async () => {
        h.getDriversByStatus.mockResolvedValue(driverRows(199))
        await mountPage()
        expect(q('[role="status"]')).toBeNull()
        expect(text()).not.toContain('Search and export cover')
    })

    it('hides the scope note while loading', async () => {
        h.getDriversByStatus.mockReturnValue(new Promise(() => {}))
        await mountPage()
        expect(text()).not.toContain('Search and export cover')
    })

    it('hides the scope note in the error state', async () => {
        h.getDriversByStatus.mockRejectedValue(new Error('network down'))
        await mountPage()
        expect(q('[data-testid="admin-load-error"]')).not.toBeNull()
        expect(text()).not.toContain('Search and export cover')
    })
})
