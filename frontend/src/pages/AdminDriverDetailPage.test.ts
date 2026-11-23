/**
 * Component tests for AdminDriverDetailPage — the admin driver documents
 * view. The page is exercised through react-dom (no Testing Library in this
 * repo) with adminSupabaseApi mocked, so every assertion proves the screen
 * renders the merged document view per the server contract: KYC rows are
 * the source of truth for drivers who sign up now, the legacy dl_url/rc_url
 * columns appear presence-only for pre-KYC drivers, and a failed load shows
 * an error with Retry instead of an empty list.
 */
import { act } from 'react'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

import type { AdminDriverDocumentSummary, AdminDriverProfile } from '../services/adminSupabaseApi'
import { UserFacingError } from '../utils/userFacingError'

const getDriverKycDocumentsMock = vi.hoisted(() => vi.fn())

vi.mock('../services/adminSupabaseApi', () => ({
    adminSupabaseApi: {
        getDriverKycDocuments: getDriverKycDocumentsMock,
    },
}))

import AdminDriverDetailPage from './AdminDriverDetailPage'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const AT = '2026-10-03T08:00:00.000Z'
const DRIVER_ID = 'd1d1d1d1-2222-4333-8444-555555555555'
const LEGACY_DL_PATH = 'user-1/driving_license/legacy.pdf'

const DRIVER: AdminDriverProfile = {
    id: DRIVER_ID,
    user_id: 'uuuuuuuu-1111-4222-8333-444444444444',
    full_name: 'KYC Driver',
    phone: '+911234567890',
    aadhaar_last4: '1234',
    pan_number: 'ABCDE1234F',
    date_of_birth: '1990-01-01',
    vehicle_type: 'tata_407',
    rc_number: 'RC1234',
    license_number: 'DL1234',
    vehicle_capacity: 1,
    dl_url: null,
    rc_url: null,
    insurance_url: null,
    selfie_url: null,
    bank_account: null,
    ifsc_code: null,
    upi_id: null,
    status: 'pending',
    rejection_reason: null,
    approved_by: null,
    approved_at: null,
    home_city: 'Pune',
    rating: 4.5,
    total_trips: 3,
    is_online: false,
    created_at: AT,
    updated_at: AT,
}

/** New-driver document set: three KYC rows (accepted / pending review / rejected) and one missing. */
const NEW_DRIVER_DOCUMENTS: AdminDriverDocumentSummary[] = [
    { kind: 'rc_book', title: 'RC Book', source: 'kyc', status: 'accepted', version: 2, fileName: 'rc.pdf', uploadedAt: AT, reviewedAt: AT, rejectionReason: null },
    { kind: 'driving_license', title: 'Driving License', source: 'kyc', status: 'pending_review', version: 1, fileName: 'licence.jpg', uploadedAt: AT, reviewedAt: null, rejectionReason: null },
    { kind: 'aadhaar', title: 'Aadhaar (Combined)', source: 'kyc', status: 'rejected', version: 1, fileName: 'aadhaar.jpg', uploadedAt: AT, reviewedAt: AT, rejectionReason: 'Both sides not readable' },
    { kind: 'truck_photo', title: 'Truck Photo', source: 'missing', status: 'pending', version: 0, fileName: null, uploadedAt: null, reviewedAt: null, rejectionReason: null },
]

/** Legacy driver: dl_url/rc_url columns only, no KYC rows anywhere. */
const LEGACY_DRIVER_DOCUMENTS: AdminDriverDocumentSummary[] = [
    { kind: 'rc_book', title: 'RC Book', source: 'legacy', status: 'legacy', version: 0, fileName: null, uploadedAt: null, reviewedAt: null, rejectionReason: null },
    { kind: 'driving_license', title: 'Driving License', source: 'legacy', status: 'legacy', version: 0, fileName: null, uploadedAt: null, reviewedAt: null, rejectionReason: null },
    { kind: 'aadhaar', title: 'Aadhaar (Combined)', source: 'missing', status: 'pending', version: 0, fileName: null, uploadedAt: null, reviewedAt: null, rejectionReason: null },
    { kind: 'truck_photo', title: 'Truck Photo', source: 'missing', status: 'pending', version: 0, fileName: null, uploadedAt: null, reviewedAt: null, rejectionReason: null },
]

/** Driver with neither KYC rows nor legacy url columns. */
const EMPTY_DOCUMENTS: AdminDriverDocumentSummary[] = NEW_DRIVER_DOCUMENTS.map((doc) => ({
    ...doc,
    source: 'missing',
    status: 'pending',
    version: 0,
    fileName: null,
    uploadedAt: null,
    reviewedAt: null,
    rejectionReason: null,
}))

let root: Root | null = null
let container: HTMLElement | null = null

async function renderPage() {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            createElement(
                MemoryRouter,
                { initialEntries: [`/admin/drivers/${DRIVER_ID}`] },
                createElement(
                    Routes,
                    null,
                    createElement(Route, { path: '/admin/drivers/:id', element: createElement(AdminDriverDetailPage) }),
                ),
            ),
        )
    })
    return container
}

function bodyText(): string {
    return document.body.textContent ?? ''
}

function docSection(kind: AdminDriverDocumentSummary['kind']): HTMLElement | null {
    return document.getElementById(`admin-driver-doc-${kind}`)
}

function countText(text: string): number {
    return bodyText().split(text).length - 1
}

beforeEach(() => {
    getDriverKycDocumentsMock.mockResolvedValue({ driver: { ...DRIVER }, documents: NEW_DRIVER_DOCUMENTS.map((doc) => ({ ...doc })) })
})

afterEach(async () => {
    await act(async () => {
        root?.unmount()
    })
    container?.remove()
    root = null
    container = null
})

describe('AdminDriverDetailPage documents view', () => {
    it('new driver: renders each KYC document status and uploaded date from the real source', async () => {
        await renderPage()

        expect(getDriverKycDocumentsMock).toHaveBeenCalledWith(DRIVER_ID)
        const rc = docSection('rc_book')
        expect(rc?.textContent).toContain('Accepted')
        expect(rc?.textContent).toContain('v2')
        expect(rc?.textContent).toContain('rc.pdf')
        expect(rc?.textContent).toContain('Uploaded')
        expect(rc?.textContent).toContain('Reviewed')
        expect(docSection('driving_license')?.textContent).toContain('Pending review')
        const aadhaar = docSection('aadhaar')
        expect(aadhaar?.textContent).toContain('Review Needed')
        expect(aadhaar?.textContent).toContain('Both sides not readable')
        // Missing document is reported honestly as not uploaded.
        expect(docSection('truck_photo')?.textContent).toContain('No document uploaded yet')
        expect(bodyText()).toContain('3 of 4 documents through KYC upload')
    })

    it('legacy driver: falls back to the url columns presence-only, never as a link', async () => {
        getDriverKycDocumentsMock.mockResolvedValue({
            driver: { ...DRIVER, dl_url: LEGACY_DL_PATH },
            documents: LEGACY_DRIVER_DOCUMENTS.map((doc) => ({ ...doc })),
        })

        await renderPage()

        expect(docSection('driving_license')?.textContent).toContain('On file (legacy)')
        expect(docSection('rc_book')?.textContent).toContain('On file (legacy)')
        expect(docSection('aadhaar')?.textContent).toContain('No document uploaded yet')
        expect(docSection('truck_photo')?.textContent).toContain('No document uploaded yet')
        expect(bodyText()).toContain('0 of 4 documents through KYC upload')
        expect(bodyText()).toContain('2 legacy copies on file')
        // The stored legacy path is never rendered.
        expect(bodyText()).not.toContain(LEGACY_DL_PATH)
        expect([...document.querySelectorAll('a')].some((a) => (a.getAttribute('href') ?? '').includes('legacy'))).toBe(false)
    })

    it('driver with neither KYC rows nor legacy columns: every kind reports not uploaded', async () => {
        getDriverKycDocumentsMock.mockResolvedValue({
            driver: { ...DRIVER },
            documents: EMPTY_DOCUMENTS.map((doc) => ({ ...doc })),
        })

        await renderPage()

        expect(countText('No document uploaded yet')).toBe(4)
        expect(bodyText()).not.toContain('On file (legacy)')
        expect(bodyText()).toContain('0 of 4 documents through KYC upload')
    })

    it('a failed load shows the error with Retry, never an empty document list', async () => {
        getDriverKycDocumentsMock.mockRejectedValue(
            new UserFacingError('Could not load the driver’s KYC status. Please try again.'),
        )

        await renderPage()

        expect(bodyText()).toContain('Could not load the driver’s KYC status. Please try again.')
        expect(bodyText()).not.toContain('No document uploaded yet')
        const retry = [...document.querySelectorAll('button')].find((button) => button.textContent?.includes('Retry')) as HTMLButtonElement
        expect(retry).toBeDefined()

        getDriverKycDocumentsMock.mockResolvedValue({ driver: { ...DRIVER }, documents: NEW_DRIVER_DOCUMENTS.map((doc) => ({ ...doc })) })
        await act(async () => {
            retry.click()
        })
        expect(docSection('rc_book')?.textContent).toContain('Accepted')
    })

    it('a missing driver surfaces the not-found error', async () => {
        getDriverKycDocumentsMock.mockRejectedValue(new UserFacingError('Driver not found.'))

        await renderPage()

        expect(bodyText()).toContain('Driver not found.')
        expect(docSection('rc_book')).toBeNull()
    })
})
