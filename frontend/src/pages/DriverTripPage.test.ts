import { act } from 'react'
import { createElement } from 'react'
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Driver Trip Detail refresh (591699f3 → screen 98648447, 2026-10-24): the
// 7-step journey page must expose a labelled back action, an aria-live step
// announcer with aria-current, programmatically linked 4-digit OTP inputs,
// inline announced OTP rejections, honest loading/not-found states, and the
// GPS-failure state. Wiring stays TO-129/TO-130: progress runs through the
// single persist_driver_job_offer_progress RPC (real helpers, mocked RPC).

const h = vi.hoisted(() => ({
    getByUserId: vi.fn(),
    getTripByIdForDriver: vi.fn(),
    persistRpc: vi.fn(),
    storageUpload: vi.fn(),
    resolveTripPhotoUrl: vi.fn(async () => null),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
    resolveAgencyJobId: vi.fn(),
    sendPing: vi.fn(),
    upsertLocation: vi.fn(),
    hasActiveTripConsent: vi.fn(),
    grantTripConsent: vi.fn(),
    endTripConsent: vi.fn(async () => true),
    expireStaleTripConsents: vi.fn(async () => [] as Array<{ jobId: string; reason: 'expired' | 'closed' }>),
}))

vi.mock('react-hot-toast', () => ({
    default: {
        error: h.toastError,
        success: h.toastSuccess,
    },
}))

vi.mock('../lib/supabase', () => ({
    supabase: {
        storage: {
            from: vi.fn(() => ({ upload: h.storageUpload })),
        },
    },
    supabaseConfigResolution: { clientUrl: 'https://localhost.invalid' },
}))

vi.mock('../services/supabaseApi', () => ({
    driverSupabaseApi: {
        getByUserId: h.getByUserId,
        upsertLocation: h.upsertLocation,
    },
    driverTripsApi: {
        getTripByIdForDriver: h.getTripByIdForDriver,
    },
}))

vi.mock('../services/driverTripProgress', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    persistDriverJobProgressRpc: h.persistRpc,
}))

vi.mock('../services/driverTrackingApi', () => ({
    driverTrackingApi: {
        resolveAgencyJobId: h.resolveAgencyJobId,
        sendPing: h.sendPing,
        hasActiveTripConsent: h.hasActiveTripConsent,
        grantTripConsent: h.grantTripConsent,
        endTripConsent: h.endTripConsent,
        expireStaleTripConsents: h.expireStaleTripConsents,
    },
}))

vi.mock('../services/tripPhotoUrl', () => ({
    resolveTripPhotoUrl: h.resolveTripPhotoUrl,
}))

vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({ user: { id: 'auth-user-1' } }),
}))

import DriverTripPage from './DriverTripPage'
import { useLanguageStore } from '../stores/languageStore'

const DRIVER = {
    id: 'driver-1',
    full_name: 'Trip Driver',
    active_job_id: null,
    total_trips: 2,
}

function jobRow(status: string, overrides: Record<string, unknown> = {}) {
    return {
        id: 'job-1',
        shipment_id: 'TRK-1',
        status,
        photo_loading_url: null,
        photo_delivery_url: null,
        pickup_arrived_at: null,
        journey_started_at: null,
        delivery_arrived_at: null,
        delivered_at: null,
        shipments: {
            shipment_id: 'TRK-1',
            origin: 'Mumbai Yard',
            destination: 'Delhi Hub',
            total_weight: 900,
            estimated_cost: 4200,
            customer_id: 'cust-1',
        },
        ...overrides,
    }
}

let container: HTMLElement | null = null
let root: Root | null = null

function DashboardRouteProbe() {
    return createElement('div', { 'data-testid': 'dashboard-probe' }, 'DASHBOARD')
}

async function mountPage(): Promise<HTMLElement> {
    container = document.createElement('div')
    document.body.appendChild(container)
    const page = createElement(DriverTripPage) as ReactElement
    await act(async () => {
        root = createRoot(container as HTMLElement)
        root.render(
            createElement(
                MemoryRouter,
                { initialEntries: ['/driver/trip/job-1'] },
                createElement(
                    Routes,
                    null,
                    createElement(Route, { path: '/driver/trip/:jobId', element: page }),
                    // Completing delivery navigates here (DriverTripPage handleCompleteDelivery).
                    createElement(Route, { path: '/driver/dashboard', element: createElement(DashboardRouteProbe) }),
                ),
            )
        )
    })
    return container as HTMLElement
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        if (predicate()) return
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 25))
        })
    }
    throw new Error(`timed out waiting for ${label}`)
}

function setInputValue(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function clickButton(matcher: RegExp): Promise<void> {
    const buttons = Array.from((container as HTMLElement).querySelectorAll('button'))
    const button = buttons.find((b) => matcher.test(b.textContent || ''))
    if (!button) throw new Error(`button matching ${matcher} not found`)
    await act(async () => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((resolve) => setTimeout(resolve, 0))
    })
}

describe('DriverTripPage refresh states and a11y', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        // No consent is open. Sharing never resumes by itself, so the geolocation-path tests tap the switch and Allow.
        h.hasActiveTripConsent.mockResolvedValue(false)
        h.grantTripConsent.mockResolvedValue(true)
        h.getByUserId.mockResolvedValue(DRIVER)
        h.getTripByIdForDriver.mockResolvedValue(jobRow('accepted'))
        h.persistRpc.mockResolvedValue({ data: null, error: null })
    })

    it('a trip with no freight yet shows Price on confirmation next to the weight (BOOK-2)', async () => {
        h.getTripByIdForDriver.mockResolvedValue(
            jobRow('accepted', { shipments: { ...jobRow('accepted').shipments, estimated_cost: null } })
        )
        const view = await mountPage()
        await waitFor(() => (view.textContent || '').includes('900 kg'), 'shipment summary')
        expect(view.textContent || '').toContain('Price on confirmation')
        expect(view.textContent || '').not.toContain('₹4,200')
    })

    it('a trip booked from a route lists its stops on the way, in order, between pickup and drop (BOOK-28)', async () => {
        h.getTripByIdForDriver.mockResolvedValue(
            jobRow('accepted', { shipments: { ...jobRow('accepted').shipments, via_stops: ['Jaipur', 'Dausa'] } })
        )
        const view = await mountPage()
        await waitFor(() => (view.textContent || '').includes('900 kg'), 'shipment summary')
        const stops = view.querySelector('[data-testid="trip-via-stops"]')
        expect(stops).not.toBeNull()
        expect(stops?.textContent || '').toContain('Stops on the way')
        const items = Array.from(stops?.querySelectorAll('li') ?? []).map((li) => li.textContent)
        expect(items).toEqual(['Jaipur', 'Dausa'])
        const text = view.textContent || ''
        expect(text.indexOf('Mumbai Yard')).toBeLessThan(text.indexOf('Jaipur'))
        expect(text.indexOf('Dausa')).toBeLessThan(text.indexOf('Delhi Hub'))
    })

    it('a trip with no stops on the way shows no stops list', async () => {
        h.getTripByIdForDriver.mockResolvedValue(
            jobRow('accepted', { shipments: { ...jobRow('accepted').shipments, via_stops: [] } })
        )
        const view = await mountPage()
        await waitFor(() => (view.textContent || '').includes('900 kg'), 'shipment summary')
        expect(view.querySelector('[data-testid="trip-via-stops"]')).toBeNull()
        expect(view.textContent || '').not.toContain('Stops on the way')
    })

    it('Navigate to Destination routes through the stops on the way (BOOK-28)', async () => {
        const open = vi.spyOn(window, 'open').mockImplementation(() => null)
        try {
            h.getTripByIdForDriver.mockResolvedValue(
                jobRow('in_transit', { shipments: { ...jobRow('in_transit').shipments, via_stops: ['Jaipur', 'Dausa'] } })
            )
            const view = await mountPage()
            await waitFor(() => (view.textContent || '').includes('Journey in Progress'), 'in transit step')
            await clickButton(/Navigate to Destination/)
            const url = new URL(String(open.mock.calls[0][0]))
            expect(url.origin + url.pathname).toBe('https://www.google.com/maps/dir/')
            expect(url.searchParams.get('api')).toBe('1')
            expect(url.searchParams.get('destination')).toBe('Delhi Hub')
            expect(url.searchParams.get('waypoints')).toBe('Jaipur|Dausa')
        } finally {
            open.mockRestore()
        }
    })

    it('Navigate to Destination with no stops still searches the destination', async () => {
        const open = vi.spyOn(window, 'open').mockImplementation(() => null)
        try {
            h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
            const view = await mountPage()
            await waitFor(() => (view.textContent || '').includes('Journey in Progress'), 'in transit step')
            await clickButton(/Navigate to Destination/)
            expect(String(open.mock.calls[0][0])).toBe('https://www.google.com/maps/search/?api=1&query=Delhi%20Hub')
        } finally {
            open.mockRestore()
        }
    })

    it('loading renders a busy status region before data arrives', async () => {
        h.getTripByIdForDriver.mockReturnValue(new Promise(() => {}))
        const view = await mountPage()

        const status = view.querySelector('[role="status"]')
        expect(status).not.toBeNull()
        expect(status?.getAttribute('aria-busy')).toBe('true')
    })

    it('a missing trip renders the not-found alert with a back CTA', async () => {
        h.getTripByIdForDriver.mockResolvedValue(null)
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Trip Not Found'), 'trip not found state')
        expect(view.querySelector('[role="alert"]')).not.toBeNull()
        expect(Array.from(view.querySelectorAll('button')).some((b) => /Back to Dashboard/.test(b.textContent || ''))).toBe(true)
    })

    it('shows the trip screen in Hindi when the driver picks Hindi', async () => {
        useLanguageStore.setState({ language: 'hi' })
        try {
            const view = await mountPage()
            await waitFor(() => (view.textContent || '').includes('चालू ट्रिप'), 'Hindi trip header')
            expect(view.textContent || '').toContain('पिकअप तक जाएँ')
            expect(view.textContent || '').toContain('पिकअप पर पहुँचे')
            expect(view.querySelector('button[aria-label="डैशबोर्ड पर वापस"]')).not.toBeNull()
            expect(view.textContent || '').not.toContain('Active Trip')
        } finally {
            useLanguageStore.setState({ language: 'en' })
        }
    })

    it('the header exposes a labelled back action and the email support link (no phone)', async () => {
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Active Trip'), 'trip header')
        const back = view.querySelector('button[aria-label="Back to dashboard"]')
        expect(back).not.toBeNull()
        const support = view.querySelector('a[href^="mailto:"]')
        expect(support?.getAttribute('href')).toBe('mailto:support@truckopti.in')
        expect(support?.getAttribute('aria-label') || '').toContain('Email support')
        expect(view.querySelector('a[href^="tel:"]')).toBeNull()
    })

    it('the stepper announces the current step and marks it with aria-current', async () => {
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Navigate to Pickup'), 'navigate step content')
        expect(view.textContent || '').toContain('Step 1 of 7: Navigate')
        const current = view.querySelector('[aria-current="step"]')
        expect(current?.textContent || '').toContain('Navigate')
    })

    it('the pickup OTP input is programmatically labelled and gates Verify on 4 digits', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('pickup_arrived'))
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Enter Pickup OTP'), 'pickup otp step')
        const input = view.querySelector('#pickup-otp-input') as HTMLInputElement
        expect(input).not.toBeNull()
        const label = view.querySelector('label[for="pickup-otp-input"]')
        expect(label?.textContent || '').toContain('4-Digit OTP from Sender')
        expect((input.getAttribute('aria-describedby') || '')).toContain('pickup-otp-hint')
        expect(view.querySelector('#pickup-otp-hint')?.textContent || '').toContain('your dispatcher')

        const verify = Array.from(view.querySelectorAll('button')).find((b) => /Verify OTP/.test(b.textContent || '')) as HTMLButtonElement
        expect(verify.disabled).toBe(true)

        await act(async () => {
            setInputValue(input, '12')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(verify.disabled).toBe(true)

        await act(async () => {
            setInputValue(input, '1234')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(verify.disabled).toBe(false)

        await clickButton(/Verify OTP/)

        await waitFor(() => (view.textContent || '').includes('Capture Loading Photo'), 'loading photo step')
        expect(view.textContent || '').toContain('Step 3 of 7: Load Photo')
        expect(h.toastSuccess).toHaveBeenCalledWith('OTP entered — continue with loading photo')
    })

    it('a server OTP rejection returns to the OTP step with an inline announced error', async () => {
        h.getTripByIdForDriver.mockResolvedValue(
            jobRow('pickup_arrived', { photo_loading_url: 'https://localhost.invalid/storage/v1/object/sign/trip-photos/p.jpg' })
        )
        h.persistRpc.mockResolvedValue({
            data: {
                job_offer_id: 'job-1',
                status: 'pickup_arrived',
                pickup_arrived_at: '2026-10-24T09:00:00Z',
                journey_started_at: null,
                delivery_arrived_at: null,
                delivered_at: null,
                photo_loading_url: null,
                photo_delivery_url: null,
                total_trips: 2,
                result_code: 'OTP_INCORRECT',
                otp_attempts_remaining: 2,
            },
            error: null,
        })
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Enter Pickup OTP'), 'pickup otp step')
        await act(async () => {
            setInputValue(view.querySelector('#pickup-otp-input') as HTMLInputElement, '9999')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(/Verify OTP/)
        await waitFor(() => (view.textContent || '').includes('Start Journey'), 'loading photo step')
        await clickButton(/Start Journey/)

        // Start Journey asks the consent question first; Not now still attempts the trip start.
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent question')
        await clickButton(/^Not now$/)
        await waitFor(() => (view.textContent || '').includes('Incorrect OTP. 2 attempts remaining.'), 'inline OTP rejection')
        expect(h.toastError).toHaveBeenCalledWith('Incorrect OTP. 2 attempts remaining.')
        // Back on the pickup OTP step, input cleared, marked invalid.
        const input = view.querySelector('#pickup-otp-input') as HTMLInputElement
        expect(input).not.toBeNull()
        expect(input.value).toBe('')
        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect(h.persistRpc).toHaveBeenCalledTimes(1)
    })

    /** Turns sharing on from the in-transit switch and answers Allow in the consent dialog. */
    async function allowSharingForTrip(view: HTMLElement): Promise<void> {
        await waitFor(() => !!view.querySelector('[role="switch"]'), 'sharing switch')
        await act(async () => {
            ;(view.querySelector('[role="switch"]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent dialog')
        await clickButton(/^Allow$/)
    }

    it('in-transit explains that the browser cannot share location when Allow is given without geolocation', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Journey in Progress'), 'in transit step')
        await allowSharingForTrip(view)
        await waitFor(() => (view.textContent || '').includes('This device or browser cannot share location.'), 'unsupported state')
        expect(view.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
    })

    it('in-transit says the live location is shared for this trip only', async () => {
        Object.defineProperty(navigator, 'geolocation', {
            configurable: true,
            value: { getCurrentPosition: vi.fn(), watchPosition: vi.fn(() => 1), clearWatch: vi.fn() },
        })
        try {
            h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
            h.resolveAgencyJobId.mockResolvedValue('agency-job-1')
            h.sendPing.mockResolvedValue({ kind: 'ok' })
            const view = await mountPage()

            await waitFor(() => (view.textContent || '').includes('Journey in Progress'), 'in transit step')
            await allowSharingForTrip(view)
            await waitFor(() => (view.textContent || '').includes('Your live location is being shared for this trip. It stops when the trip ends or when you tap Stop.'), 'shared for this trip')
        } finally {
            delete (navigator as unknown as Record<string, unknown>).geolocation
        }
    })

    it('the delivery OTP step labels its own 4-digit input', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('delivery_arrived'))
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Enter Delivery OTP'), 'delivery otp step')
        const label = view.querySelector('label[for="delivery-otp-input"]')
        expect(label?.textContent || '').toContain('4-Digit OTP from Recipient')
        const input = view.querySelector('#delivery-otp-input') as HTMLInputElement
        expect(input.getAttribute('aria-describedby') || '').toContain('delivery-otp-hint')
        // OPS-2: the trip OTP is not the receiver's LR delivery code, and on own loads the dispatcher has it.
        const hint = view.querySelector('#delivery-otp-hint')?.textContent || ''
        expect(hint).toContain("not the receiver's LR delivery code")
        expect(hint).toContain('your dispatcher')
    })

    it('a delivered job renders the completion card', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('delivered'))
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Delivery Complete!'), 'complete step')
        expect(Array.from(view.querySelectorAll('button')).some((b) => /Back to Dashboard/.test(b.textContent || ''))).toBe(true)
    })
})

// Delivery & Proof sub-flow (180752ea → screen c241f6c1, 2026-10-24): the
// destination_otp → delivery_photo → complete steps must carry labelled
// capture/submit actions, a photo-gated completion, and a retryable
// failed-upload alert instead of a toast alone.
describe('DriverTripPage delivery and proof sub-flow', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.getByUserId.mockResolvedValue(DRIVER)
        h.getTripByIdForDriver.mockResolvedValue(jobRow('delivery_arrived'))
        h.persistRpc.mockResolvedValue({ data: null, error: null })
        h.storageUpload.mockResolvedValue({ error: null })
    })

    async function enterDeliveryOtpAndVerify(view: HTMLElement): Promise<void> {
        await waitFor(() => (view.textContent || '').includes('Enter Delivery OTP'), 'delivery otp step')
        await act(async () => {
            setInputValue(view.querySelector('#delivery-otp-input') as HTMLInputElement, '1234')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(/Verify OTP/)
        await waitFor(() => (view.textContent || '').includes('Proof of Delivery'), 'delivery photo step')
    }

    async function pickProofPhoto(view: HTMLElement): Promise<void> {
        const input = view.querySelector('input[type="file"]') as HTMLInputElement
        const file = new File(['proof-bytes'], 'proof.jpg', { type: 'image/jpeg' })
        await act(async () => {
            Object.defineProperty(input, 'files', { value: [file] })
            input.dispatchEvent(new Event('change', { bubbles: true }))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
    }

    it('labels the capture and submit actions and gates completion on the proof photo', async () => {
        const view = await mountPage()
        await enterDeliveryOtpAndVerify(view)

        const capture = view.querySelector('button[aria-label="Capture proof of delivery photo"]')
        expect(capture).not.toBeNull()
        expect((capture as HTMLElement).textContent || '').toContain('Take Photo')

        const complete = view.querySelector('button[aria-label="Complete delivery"]') as HTMLButtonElement
        expect(complete).not.toBeNull()
        expect(complete.disabled).toBe(true)
        expect(view.textContent || '').toContain('Upload proof of delivery before you can complete the trip.')
    })

    it('a failed proof upload shows a retryable alert and keeps completion gated', async () => {
        h.storageUpload.mockResolvedValue({ error: { message: 'bucket denied' } })
        const view = await mountPage()
        await enterDeliveryOtpAndVerify(view)

        await pickProofPhoto(view)

        await waitFor(() => (view.textContent || '').includes('Photo upload failed. Please retry before continuing.'), 'failed upload alert')
        const alert = view.querySelector('[role="alert"]')
        expect(alert?.textContent || '').toContain('Photo upload failed')
        const retry = Array.from(view.querySelectorAll('button')).find((b) => /Retry Upload/.test(b.textContent || ''))
        expect(retry).toBeDefined()
        // Completion stays photo-gated and no progress was written.
        expect((view.querySelector('button[aria-label="Complete delivery"]') as HTMLButtonElement).disabled).toBe(true)
        expect(h.persistRpc).not.toHaveBeenCalled()

        // Retry re-opens the camera capture.
        const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
        await clickButton(/Retry Upload/)
        expect(clickSpy).toHaveBeenCalledTimes(1)
        clickSpy.mockRestore()
    })

    it('a successful upload persists the proof and enables completing delivery through the RPC', async () => {
        h.persistRpc.mockResolvedValue({
            data: {
                job_offer_id: 'job-1',
                status: 'delivery_arrived',
                pickup_arrived_at: '2026-10-24T09:00:00Z',
                journey_started_at: '2026-10-24T09:10:00Z',
                delivery_arrived_at: '2026-10-24T10:00:00Z',
                delivered_at: null,
                photo_loading_url: null,
                photo_delivery_url: 'https://localhost.invalid/storage/v1/object/sign/trip-photos/d.jpg',
                total_trips: 2,
                result_code: 'OK',
                otp_attempts_remaining: null,
            },
            error: null,
        })
        const view = await mountPage()
        await enterDeliveryOtpAndVerify(view)

        await pickProofPhoto(view)

        await waitFor(() => h.toastSuccess.mock.calls.some((c) => c[0] === 'Photo captured!'), 'upload success toast')
        // The upload itself persisted the photo reference through the RPC.
        expect(h.persistRpc).toHaveBeenCalledTimes(1)
        expect(h.persistRpc.mock.calls[0][0].newStatus).toBeNull()
        expect(h.persistRpc.mock.calls[0][0].extra.photo_delivery_url).toContain('/storage/v1/object/sign/trip-photos/')

        const complete = view.querySelector('button[aria-label="Complete delivery"]') as HTMLButtonElement
        expect(complete).not.toBeNull()
        // Re-query inside the wait: the job patch re-renders the button node.
        await waitFor(() => {
            const btn = (container as HTMLElement).querySelector('button[aria-label="Complete delivery"]') as HTMLButtonElement | null
            return !!btn && !btn.disabled
        }, 'completion enabled after proof upload')

        await clickButton(/Complete Delivery/)

        // Success sets the complete step and navigates to the dashboard route.
        await waitFor(() => (container as HTMLElement).querySelector('[data-testid="dashboard-probe"]') !== null, 'navigation to the dashboard after completion')
        expect(h.toastSuccess).toHaveBeenCalledWith('🎉 Delivery complete! Great job.')
        expect(h.persistRpc).toHaveBeenCalledTimes(2)
        expect(h.persistRpc.mock.calls[1][0].newStatus).toBe('delivered')
        expect(h.persistRpc.mock.calls[1][0].extra.delivery_otp).toBe('1234')
    })
})

// Loading-photo upload failures: same retryable alert as proof of delivery; Start Journey stays gated.
describe('DriverTripPage loading photo upload failure', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.getByUserId.mockResolvedValue(DRIVER)
        h.getTripByIdForDriver.mockResolvedValue(jobRow('pickup_arrived'))
        h.persistRpc.mockResolvedValue({ data: null, error: null })
        h.storageUpload.mockResolvedValue({ error: { message: 'bucket denied' } })
    })

    it('a failed loading photo upload shows a retryable alert and keeps Start Journey gated', async () => {
        const view = await mountPage()
        await waitFor(() => (view.textContent || '').includes('Enter Pickup OTP'), 'pickup otp step')
        await act(async () => {
            setInputValue(view.querySelector('#pickup-otp-input') as HTMLInputElement, '1234')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(/Verify OTP/)
        await waitFor(() => (view.textContent || '').includes('Capture Loading Photo'), 'loading photo step')

        const input = view.querySelector('input[type="file"]') as HTMLInputElement
        const file = new File(['load-bytes'], 'load.jpg', { type: 'image/jpeg' })
        await act(async () => {
            Object.defineProperty(input, 'files', { value: [file] })
            input.dispatchEvent(new Event('change', { bubbles: true }))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })

        await waitFor(() => (view.textContent || '').includes('Photo upload failed. Please retry before continuing.'), 'failed upload alert')
        expect(view.querySelector('[role="alert"]')?.textContent || '').toContain('Photo upload failed')
        const retry = Array.from(view.querySelectorAll('button')).find((b) => /Retry Upload/.test(b.textContent || ''))
        expect(retry).toBeDefined()
        const start = Array.from(view.querySelectorAll('button')).find((b) => /Start Journey/.test(b.textContent || '')) as HTMLButtonElement
        expect(start.disabled).toBe(true)
        expect(h.persistRpc).not.toHaveBeenCalled()
    })
})

// Load failures: a thrown or rejected load must never leave the spinner or read
// as "Trip Not Found"; it gets its own error state with Retry.
describe('DriverTripPage load error state', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        h.getByUserId.mockResolvedValue(DRIVER)
        h.persistRpc.mockResolvedValue({ data: null, error: null })
    })

    it('a failed trip fetch shows an error with Retry, not Trip Not Found, and Retry recovers', async () => {
        h.getTripByIdForDriver.mockRejectedValueOnce(new Error('network down')).mockResolvedValue(jobRow('accepted'))
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Could not load this trip'), 'error state')
        expect(view.textContent || '').not.toContain('Trip Not Found')
        expect(view.querySelector('[role="status"][aria-busy="true"]')).toBeNull()

        await clickButton(/^Retry$/)
        await waitFor(() => (view.textContent || '').includes('Navigate to Pickup'), 'trip after retry')
        expect(h.getTripByIdForDriver).toHaveBeenCalledTimes(2)
    })

    it('a failed driver lookup also ends in the error state instead of spinning forever', async () => {
        h.getByUserId.mockRejectedValue(new Error('profile lookup failed'))
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Could not load this trip'), 'error state')
        expect(h.getTripByIdForDriver).not.toHaveBeenCalled()
    })

    it('a user without a driver profile stops loading and shows the not-found state', async () => {
        h.getByUserId.mockResolvedValue(null)
        const view = await mountPage()

        await waitFor(() => (view.textContent || '').includes('Trip Not Found'), 'not found')
        expect(view.querySelector('[role="status"][aria-busy="true"]')).toBeNull()
    })
})

// Opt-in per trip (issue #53): the consent question comes when the trip starts. Allow records consent for that
// job and only then starts sharing; Not now starts the trip without sharing. No location permission is requested
// before Allow.
describe('DriverTripPage per-trip location consent', () => {
    const OFF_MESSAGE = 'Live location sharing is off. Your customer will not see where you are. You can turn it on below.'
    type PositionCb = (p: unknown) => void
    const getCurrentPosition = vi.fn()
    const watchPosition = vi.fn(() => 7)
    const clearWatch = vi.fn()
    const position = {
        coords: { latitude: 19.07, longitude: 72.87, speed: 10, accuracy: 5, heading: null },
        timestamp: Date.UTC(2026, 10, 30, 6, 0, 0),
    }
    const LOADED_PHOTO = 'https://localhost.invalid/storage/v1/object/sign/trip-photos/l.jpg'
    const IN_TRANSIT_RESULT = {
        data: {
            job_offer_id: 'job-1', status: 'in_transit',
            pickup_arrived_at: null, journey_started_at: '2026-11-30T06:00:00Z', delivery_arrived_at: null,
            delivered_at: null, photo_loading_url: LOADED_PHOTO, photo_delivery_url: null,
            total_trips: 3, result_code: 'OK', otp_attempts_remaining: null,
        },
        error: null,
    }

    beforeEach(() => {
        vi.clearAllMocks()
        Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition, watchPosition, clearWatch } })
        h.getByUserId.mockResolvedValue(DRIVER)
        h.getTripByIdForDriver.mockResolvedValue(jobRow('accepted'))
        h.persistRpc.mockResolvedValue({ data: null, error: null })
        h.upsertLocation.mockResolvedValue(undefined)
        h.hasActiveTripConsent.mockResolvedValue(false)
        h.grantTripConsent.mockResolvedValue(true)
        h.endTripConsent.mockResolvedValue(true)
        h.resolveAgencyJobId.mockResolvedValue('agency-job-1')
        h.sendPing.mockResolvedValue({ kind: 'ok' })
    })

    afterEach(async () => {
        if (root) {
            await act(async () => root!.unmount())
            root = null
        }
        container?.remove()
        container = null
        delete (navigator as unknown as Record<string, unknown>).geolocation
    })

    /** Drives the journey to the Start Journey button: pickup OTP entered, loading photo already on file. */
    async function reachStartJourney(): Promise<HTMLElement> {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('pickup_arrived', { photo_loading_url: LOADED_PHOTO }))
        h.persistRpc.mockResolvedValue(IN_TRANSIT_RESULT)
        const view = await mountPage()
        await waitFor(() => !!view.querySelector('#pickup-otp-input'), 'pickup otp step')
        await act(async () => {
            setInputValue(view.querySelector('#pickup-otp-input') as HTMLInputElement, '1234')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(/Verify OTP/)
        await waitFor(() => (view.textContent || '').includes('Start Journey'), 'start journey button')
        return view
    }

    function dialogText(view: HTMLElement): string {
        return (view.querySelector('[role="dialog"]') as HTMLElement | null)?.textContent || ''
    }

    it('Start Journey asks the consent question first; the trip does not move and no location is read', async () => {
        const view = await reachStartJourney()
        await clickButton(/Start Journey/)
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent dialog')

        expect(dialogText(view)).toContain('Share your live location for this trip?')
        expect(dialogText(view)).toContain('only for this trip')
        expect(h.persistRpc).not.toHaveBeenCalled()
        expect(h.grantTripConsent).not.toHaveBeenCalled()
        expect(getCurrentPosition).not.toHaveBeenCalled()
        expect(watchPosition).not.toHaveBeenCalled()
        expect(h.resolveAgencyJobId).not.toHaveBeenCalled()
    })

    it('Allow starts the trip, records consent for this job after the trip started, then starts sharing', async () => {
        const view = await reachStartJourney()
        await clickButton(/Start Journey/)
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent dialog')
        await clickButton(/^Allow$/)
        await waitFor(() => (view.textContent || '').includes('Journey in Progress'), 'in transit step')

        expect(h.persistRpc).toHaveBeenCalledTimes(1)
        expect(h.grantTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
        expect(h.persistRpc.mock.invocationCallOrder[0]).toBeLessThan(h.grantTripConsent.mock.invocationCallOrder[0])
        expect(getCurrentPosition).toHaveBeenCalledTimes(1)
        expect(watchPosition).toHaveBeenCalled()
        expect(h.resolveAgencyJobId).toHaveBeenCalledWith('job-1')

        const onSuccess = getCurrentPosition.mock.calls[0][0] as PositionCb
        await act(async () => {
            onSuccess(position)
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(h.upsertLocation).toHaveBeenCalledWith(
            expect.objectContaining({ driver_id: 'driver-1', consent_job_id: 'job-1', lat: 19.07, lng: 72.87 })
        )
        expect(view.textContent || '').toContain('Live location is being shared for this trip.')
    })

    it('Not now starts the trip without recording consent or touching location', async () => {
        const view = await reachStartJourney()
        await clickButton(/Start Journey/)
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent dialog')
        await clickButton(/^Not now$/)
        await waitFor(() => (view.textContent || '').includes('Journey in Progress'), 'in transit step')
        await waitFor(() => (view.textContent || '').includes(OFF_MESSAGE), 'off message')

        expect(h.persistRpc).toHaveBeenCalledTimes(1)
        expect(view.querySelector('[role="dialog"]')).toBeNull()
        expect(h.grantTripConsent).not.toHaveBeenCalled()
        expect(getCurrentPosition).not.toHaveBeenCalled()
        expect(watchPosition).not.toHaveBeenCalled()
        expect(h.upsertLocation).not.toHaveBeenCalled()
        expect(h.resolveAgencyJobId).not.toHaveBeenCalled()
    })

    it('a trip that does not start records nothing and shares nothing', async () => {
        const view = await reachStartJourney()
        // Set after the journey is reached, so this refusal is the one the start attempt sees.
        h.persistRpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
        await clickButton(/Start Journey/)
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent dialog')
        await clickButton(/^Allow$/)
        await waitFor(() => !view.querySelector('[role="dialog"]'), 'dialog closed')
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0))
        })

        expect(h.persistRpc).toHaveBeenCalledTimes(1)
        expect(h.grantTripConsent).not.toHaveBeenCalled()
        expect(watchPosition).not.toHaveBeenCalled()
        expect(getCurrentPosition).not.toHaveBeenCalled()
    })

    it('when the consent cannot be saved the trip keeps running with sharing off and says so', async () => {
        h.grantTripConsent.mockResolvedValue(false)
        const view = await reachStartJourney()
        await clickButton(/Start Journey/)
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent dialog')
        await clickButton(/^Allow$/)
        await waitFor(() => (view.textContent || '').includes('Journey in Progress'), 'in transit step')

        expect(h.grantTripConsent).toHaveBeenCalledTimes(1)
        expect(h.toastError).toHaveBeenCalledWith(expect.stringContaining('could not be turned on'))
        expect(watchPosition).not.toHaveBeenCalled()
        expect(view.textContent || '').toContain('Your live location is not being shared for this trip.')
    })

    it('mid-trip: Share live location for this trip asks first and only Allow starts sharing', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
        const view = await mountPage()
        await clickButton(/^Share live location for this trip$/)
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent dialog')
        expect(h.grantTripConsent).not.toHaveBeenCalled()
        expect(watchPosition).not.toHaveBeenCalled()

        await clickButton(/^Allow$/)
        await waitFor(() => watchPosition.mock.calls.length > 0, 'watch started')
        expect(h.grantTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
        expect(h.persistRpc).not.toHaveBeenCalled()
    })

    it('mid-trip Not now changes nothing: no consent, no watch', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
        const view = await mountPage()
        await clickButton(/^Share live location for this trip$/)
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent dialog')
        await clickButton(/^Not now$/)
        expect(view.querySelector('[role="dialog"]')).toBeNull()
        expect(h.grantTripConsent).not.toHaveBeenCalled()
        expect(watchPosition).not.toHaveBeenCalled()
    })

    // Issue #53 follow-up: a reopened trip never resumes sharing by itself. An open consent from an earlier session
    // gets a fresh question; Allow closes the old consent, records a new one and only then starts sharing.
    const RECONFIRM_TEXT = 'It does not carry over when a trip is reopened'

    it('a consent still open after a reopen asks again and does not resume sharing by itself', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
        h.hasActiveTripConsent.mockResolvedValue(true)
        const view = await mountPage()
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'reconfirm dialog')
        expect(dialogText(view)).toContain(RECONFIRM_TEXT)
        expect(watchPosition).not.toHaveBeenCalled()
        expect(h.grantTripConsent).not.toHaveBeenCalled()

        await clickButton(/^Allow$/)
        await waitFor(() => watchPosition.mock.calls.length > 0, 'sharing after Allow')
        expect(h.endTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
        expect(h.grantTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
        expect(h.endTripConsent.mock.invocationCallOrder[0]).toBeLessThan(h.grantTripConsent.mock.invocationCallOrder[0])
        expect(h.grantTripConsent.mock.invocationCallOrder[0]).toBeLessThan(watchPosition.mock.invocationCallOrder[0])
    })

    it('Not now on a reopened trip closes the old consent and shares nothing', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
        h.hasActiveTripConsent.mockResolvedValue(true)
        const view = await mountPage()
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'reconfirm dialog')
        await clickButton(/^Not now$/)
        await waitFor(() => !view.querySelector('[role="dialog"]'), 'dialog closed')
        expect(h.endTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
        expect(h.grantTripConsent).not.toHaveBeenCalled()
        expect(watchPosition).not.toHaveBeenCalled()
    })

    it('a leftover open consent on a trip that has not started is closed without asking', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('accepted'))
        h.hasActiveTripConsent.mockResolvedValue(true)
        const view = await mountPage()
        await waitFor(() => h.endTripConsent.mock.calls.length > 0, 'leftover consent closed')
        expect(h.endTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
        expect(view.querySelector('[role="dialog"]')).toBeNull()
        expect(watchPosition).not.toHaveBeenCalled()
    })

    it('a consent the server reports as expired shows the expiry notice and does not share', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
        h.hasActiveTripConsent.mockResolvedValue(false)
        h.expireStaleTripConsents.mockResolvedValue([{ jobId: 'job-1', reason: 'expired' }])
        const view = await mountPage()
        await waitFor(() => (view.textContent || '').includes('stopped after 24 hours'), 'expiry notice')
        expect(view.querySelector('[role="dialog"]')).toBeNull()
        expect(watchPosition).not.toHaveBeenCalled()
        expect(h.expireStaleTripConsents).toHaveBeenCalled()
    })

    it('Stop after a reopen-and-Allow ends the consent for this trip, clears the watch and shows the off message', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
        h.hasActiveTripConsent.mockResolvedValue(true)
        const view = await mountPage()
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'reconfirm dialog')
        await clickButton(/^Allow$/)
        await waitFor(() => watchPosition.mock.calls.length > 0, 'watch started')
        await clickButton(/^Stop sharing live location$/)

        expect(clearWatch).toHaveBeenCalledWith(7)
        expect(h.endTripConsent).toHaveBeenLastCalledWith('job-1', 'driver-1')
        await waitFor(() => (view.textContent || '').includes(OFF_MESSAGE), 'off message')
        expect(view.querySelector('[role="dialog"]')).toBeNull()
    })
})

// Opt-in agency location sharing with a mocked Geolocation. The switch is offered only once the trip is underway,
// and turning it on asks the consent question first.
describe('DriverTripPage agency location sharing', () => {
    type PositionCb = (p: unknown) => void
    type ErrorCb = (e: { code: number }) => void
    // Both the page GPS loop and the agency loop register watchers; emit to every registered callback.
    let successCbs: PositionCb[] = []
    let errorCbs: ErrorCb[] = []
    const emitPosition = (p: unknown) => successCbs.forEach((cb) => cb(p))
    const emitError = (e: { code: number }) => errorCbs.forEach((cb) => cb(e))
    const watchPosition = vi.fn()
    const clearWatch = vi.fn()

    const position = (ts: number, speed: number | null = 10) => ({
        coords: { latitude: 19.07, longitude: 72.87, speed, accuracy: 5, heading: null },
        timestamp: ts,
    })

    const toggle = () => (container as HTMLElement).querySelector('[role="switch"]') as HTMLButtonElement

    /** Switch on, the consent dialog asks, Allow starts sharing for this trip. */
    async function turnOn(view: HTMLElement): Promise<void> {
        await waitFor(() => !!view.querySelector('[role="switch"]'), 'sharing toggle')
        await act(async () => {
            toggle().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await waitFor(() => !!view.querySelector('[role="dialog"]'), 'consent dialog')
        await clickButton(/^Allow$/)
        await waitFor(() => watchPosition.mock.calls.length > 0, 'sharing started')
    }

    function setGeolocation(value: unknown) {
        Object.defineProperty(navigator, 'geolocation', { configurable: true, value })
    }

    beforeEach(() => {
        vi.clearAllMocks()
        successCbs = []
        errorCbs = []
        watchPosition.mockImplementation((ok: PositionCb, err: ErrorCb) => {
            successCbs.push(ok)
            errorCbs.push(err)
            return 7
        })
        setGeolocation({ watchPosition, clearWatch, getCurrentPosition: vi.fn() })
        h.getByUserId.mockResolvedValue(DRIVER)
        h.getTripByIdForDriver.mockResolvedValue(jobRow('in_transit'))
        h.persistRpc.mockResolvedValue({ data: null, error: null })
        h.hasActiveTripConsent.mockResolvedValue(false)
        h.grantTripConsent.mockResolvedValue(true)
        h.endTripConsent.mockResolvedValue(true)
        h.resolveAgencyJobId.mockResolvedValue('agency-job-1')
        h.sendPing.mockResolvedValue({ kind: 'ok' })
    })

    afterEach(async () => {
        if (root) {
            await act(async () => root!.unmount())
            root = null
        }
        container?.remove()
        container = null
        // Restore the jsdom default (no geolocation) for the other suites.
        delete (navigator as unknown as Record<string, unknown>).geolocation
    })

    it('is OFF by default, explains what is shared, and never touches geolocation on load', async () => {
        const view = await mountPage()
        await waitFor(() => (view.textContent || '').includes('Share live location with your agency'), 'sharing card')

        expect(toggle().getAttribute('aria-checked')).toBe('false')
        expect(toggle().className).toContain('min-h-[44px]')
        const text = view.textContent || ''
        expect(text).toContain('Shares your position and speed with your agency for this trip only, after you tap Allow.')
        expect(text).toContain('It stops when the trip ends or when you tap Stop.')
        expect(text).not.toContain('Sharing location')
        expect(watchPosition).not.toHaveBeenCalled()
        expect(h.resolveAgencyJobId).not.toHaveBeenCalled()
        expect(h.sendPing).not.toHaveBeenCalled()
    })

    it('the sharing card is not offered before the trip starts', async () => {
        h.getTripByIdForDriver.mockResolvedValue(jobRow('accepted'))
        const view = await mountPage()
        await waitFor(() => (view.textContent || '').includes('Navigate to Pickup'), 'navigate step')
        expect(toggle()).toBeNull()
    })

    it('turning it on asks first, then shows the indicator and Stop, and sends the position with its own timestamp', async () => {
        const view = await mountPage()
        await turnOn(view)

        expect(h.grantTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
        expect(h.resolveAgencyJobId).toHaveBeenCalledWith('job-1')
        expect(toggle().getAttribute('aria-checked')).toBe('true')
        expect(view.textContent || '').toContain('Sharing location')
        expect(Array.from(view.querySelectorAll('button')).some((b) => /^Stop$/.test(b.textContent || ''))).toBe(true)

        const ts = Date.UTC(2026, 10, 18, 6, 30, 0)
        await act(async () => {
            emitPosition(position(ts, 10))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(h.sendPing).toHaveBeenCalledTimes(1)
        expect(h.sendPing).toHaveBeenCalledWith('agency-job-1', {
            lat: 19.07,
            lng: 72.87,
            speedKmph: 36,
            recordedAt: '2026-11-18T06:30:00.000Z',
        })
    })

    it('sends at most one ping per minute however often the position changes', async () => {
        const view = await mountPage()
        await turnOn(view)
        const base = Date.UTC(2026, 10, 18, 6, 30, 0)
        for (let i = 0; i < 5; i++) {
            await act(async () => {
                emitPosition(position(base + i * 3000))
                await new Promise((resolve) => setTimeout(resolve, 0))
            })
        }
        expect(h.sendPing).toHaveBeenCalledTimes(1)
    })

    it('Stop ends sharing, ends the consent, clears the watch and hides the indicator', async () => {
        const view = await mountPage()
        await turnOn(view)
        await clickButton(/^Stop$/)

        expect(clearWatch).toHaveBeenCalledWith(7)
        expect(h.endTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
        expect(toggle().getAttribute('aria-checked')).toBe('false')
        expect(view.textContent || '').not.toContain('Sharing location')
    })

    it('leaving the page stops the watch', async () => {
        const view = await mountPage()
        await turnOn(view)
        expect(view).toBeTruthy()
        await act(async () => root!.unmount())
        root = null
        expect(clearWatch).toHaveBeenCalledWith(7)
    })

    it('a blocked permission ends sharing calmly, closes the consent and says so', async () => {
        const view = await mountPage()
        await turnOn(view)
        await act(async () => {
            emitError({ code: 1 })
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(view.textContent || '').toContain('Location permission is blocked')
        expect(toggle().getAttribute('aria-checked')).toBe('false')
        expect(h.endTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
        expect(h.sendPing).not.toHaveBeenCalled()
        expect(clearWatch).toHaveBeenCalled()
    })

    it('a timeout or unavailable position keeps sharing and shows a calm note', async () => {
        const view = await mountPage()
        await turnOn(view)
        await act(async () => {
            emitError({ code: 3 })
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(view.textContent || '').toContain('Still waiting for a GPS signal')
        expect(toggle().getAttribute('aria-checked')).toBe('true')
        await act(async () => {
            emitError({ code: 2 })
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(view.textContent || '').toContain('Your location is not available right now')
        expect(toggle().getAttribute('aria-checked')).toBe('true')
    })

    it('when the agency job cannot be resolved sharing for this trip is turned off and the consent closes', async () => {
        h.resolveAgencyJobId.mockResolvedValue(null)
        const view = await mountPage()
        await turnOn(view)
        await waitFor(() => (view.textContent || '').includes('not available for this trip'), 'unavailable message')
        await waitFor(() => toggle().getAttribute('aria-checked') === 'false', 'switch off')
        expect(h.sendPing).not.toHaveBeenCalled()
        expect(h.endTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
    })

    it('a browser without geolocation says so and does not start the agency loop', async () => {
        setGeolocation(undefined)
        const view = await mountPage()
        await waitFor(() => !!view.querySelector('[role="switch"]'), 'sharing toggle')
        await act(async () => {
            toggle().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(/^Allow$/)
        await waitFor(() => (view.textContent || '').includes('cannot share location'), 'unsupported message')
        expect(h.resolveAgencyJobId).not.toHaveBeenCalled()
    })

    it('stops by itself when the server says the job is no longer active', async () => {
        h.sendPing.mockResolvedValue({ kind: 'refused', code: 'job_not_active' })
        const view = await mountPage()
        await turnOn(view)
        await act(async () => {
            emitPosition(position(Date.UTC(2026, 10, 18, 6, 30, 0)))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(view.textContent || '').toContain('no longer active')
        expect(toggle().getAttribute('aria-checked')).toBe('false')
        expect(clearWatch).toHaveBeenCalledWith(7)
    })

    it('stops by itself when the trip ends', async () => {
        const photo = 'https://localhost.invalid/storage/v1/object/sign/trip-photos/d.jpg'
        h.persistRpc.mockResolvedValue({
            data: {
                job_offer_id: 'job-1', status: 'delivered',
                pickup_arrived_at: null, journey_started_at: null, delivery_arrived_at: null,
                delivered_at: '2026-11-18T07:00:00Z', photo_loading_url: null,
                photo_delivery_url: photo,
                total_trips: 3, result_code: 'OK', otp_attempts_remaining: null,
            },
            error: null,
        })
        h.getTripByIdForDriver.mockResolvedValue(jobRow('delivery_arrived', { photo_delivery_url: photo }))
        const view = await mountPage()
        await turnOn(view)
        await waitFor(() => (view.textContent || '').includes('Enter Delivery OTP'), 'delivery otp step')
        await act(async () => {
            setInputValue(view.querySelector('#delivery-otp-input') as HTMLInputElement, '1234')
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        await clickButton(/Verify OTP/)
        await waitFor(() => (view.textContent || '').includes('Proof of Delivery'), 'delivery photo step')
        await clickButton(/Complete Delivery/)

        await waitFor(() => (container as HTMLElement).querySelector('[data-testid="dashboard-probe"]') !== null, 'navigation after delivery')
        expect(clearWatch).toHaveBeenCalledWith(7)
        expect(h.endTripConsent).toHaveBeenCalledWith('job-1', 'driver-1')
    })

    it('24 hours after Allow sharing stops by itself, says so, and asks the server to close the consent', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            const view = await mountPage()
            await turnOn(view)
            // The page sweeps on every load, so count the calls made after Allow.
            const callsAfterAllow = h.expireStaleTripConsents.mock.calls.length

            await act(async () => {
                vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1000)
            })

            await waitFor(() => (view.textContent || '').includes('stopped after 24 hours'), 'expiry notice')
            expect(h.expireStaleTripConsents.mock.calls.length).toBeGreaterThan(callsAfterAllow)
            expect(clearWatch).toHaveBeenCalledWith(7)
            expect(toggle().getAttribute('aria-checked')).toBe('false')
        } finally {
            vi.useRealTimers()
        }
    })
})
