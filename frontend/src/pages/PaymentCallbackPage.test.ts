import { createElement } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Payment return page (/payment-callback): pending, failed and verification-error states
// with their named recovery actions. Gateway and subscription services are mocked.

const h = vi.hoisted(() => ({
    checkPaymentStatus: vi.fn(),
    verifyAndActivateSubscription: vi.fn(),
    getRazorpayStatusSnapshot: vi.fn(),
}))

vi.mock('../services/phonepePayment', () => ({
    checkPaymentStatus: h.checkPaymentStatus,
    verifyAndActivateSubscription: h.verifyAndActivateSubscription,
}))
vi.mock('../services/supabaseApi', () => ({
    paymentSupabaseApi: { getRazorpayStatusSnapshot: h.getRazorpayStatusSnapshot },
}))
vi.mock('../stores/authStore', () => ({
    useAuthStore: () => ({ user: null }),
}))
vi.mock('../components/ProtectedRoute', () => ({
    getDefaultHomePathForRole: () => '/dashboard',
}))

import PaymentCallbackPage from './PaymentCallbackPage'

function renderAt(search: string) {
    return render(
        createElement(
            MemoryRouter,
            { initialEntries: [`/payment-callback${search}`] },
            createElement(PaymentCallbackPage),
        ),
    )
}

beforeEach(() => {
    h.checkPaymentStatus.mockReset()
    h.getRazorpayStatusSnapshot.mockReset()
})

afterEach(() => cleanup())

describe('PaymentCallbackPage', () => {
    it('shows the pending state with a Check Again action when no payment reference is present', () => {
        renderAt('')

        expect(screen.getByRole('heading', { name: 'Payment Pending' })).toBeTruthy()
        expect(screen.getByText(/Waiting for a payment update/)).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Check Again' })).toBeTruthy()
    })

    it('shows the failed state and named recovery actions when the gateway reports FAILED', async () => {
        h.checkPaymentStatus.mockResolvedValue({ status: 'FAILED', message: 'Card declined' })
        renderAt('?txnId=TXN-1')

        expect(await screen.findByRole('heading', { name: 'Payment Failed' })).toBeTruthy()
        expect(screen.getByText('Card declined')).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Go Home' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Contact Support' })).toBeTruthy()
    })

    it('shows an error message and failed state when verification throws', async () => {
        h.checkPaymentStatus.mockRejectedValue(new Error('gateway timeout'))
        renderAt('?txnId=TXN-2')

        expect(await screen.findByText('Unable to verify payment. Please contact support.')).toBeTruthy()
        expect(screen.getByRole('heading', { name: 'Payment Failed' })).toBeTruthy()
    })

    it('treats a Razorpay callback with status=failed as failed without a status lookup', async () => {
        renderAt('?payment_id=pay_1&status=failed')

        expect(await screen.findByRole('heading', { name: 'Payment Failed' })).toBeTruthy()
        expect(h.getRazorpayStatusSnapshot).not.toHaveBeenCalled()
    })
})
