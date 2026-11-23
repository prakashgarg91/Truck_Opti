import { beforeEach, describe, expect, it, vi } from 'vitest'

const invokeMock = vi.hoisted(() => vi.fn())
const loggerErrorMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/supabase', () => ({
    supabase: {
        functions: {
            invoke: invokeMock,
        },
    },
}))

vi.mock('../utils/logger', () => ({
    logger: {
        error: loggerErrorMock,
    },
}))

import {
    adminAgenciesApi,
    adminPayoutsApi,
    adminDashboardApi,
    adminSupabaseApi,
    buildDriverDocumentSummaries,
    type Agency,
    type DriverPayout,
    type AdminDriverProfile,
} from './adminSupabaseApi'
import type { KycApiSubmissionState } from './driverKycApi'
import {
    KYC_DOC_KINDS,
    createInitialKycState,
    type KycDocKind,
    type KycDocument,
} from './driverKycDocuments'

describe('adminSupabaseApi', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        loggerErrorMock.mockReset()
    })

    describe('adminAgenciesApi.getSnapshot', () => {
        it('returns empty snapshot when no agencies exist', async () => {
            invokeMock.mockResolvedValue({
                data: {
                    agencies: [],
                    counts: { pending: 0, approved: 0, rejected: 0, suspended: 0 },
                },
                error: null,
            })
            
            const result = await adminAgenciesApi.getSnapshot('pending')
            
            expect(result.agencies).toEqual([])
            expect(result.counts).toEqual({ pending: 0, approved: 0, rejected: 0, suspended: 0 })
        })

        it('returns agencies and counts when data exists', async () => {
            const mockAgencies: Agency[] = [
                {
                    id: 'agency_1',
                    company_name: 'Test Agency',
                    status: 'pending',
                    rating: null,
                    total_jobs: null,
                    fleet_size: null,
                    city: null,
                    gstin: null,
                    pan_number: null,
                    transport_license: 'LIC123',
                    contact_name: null,
                    contact_phone: null,
                    state: null,
                    operating_routes: null,
                    created_at: '2024-01-01T00:00:00Z',
                    approved_at: null,
                    rejection_reason: null,
                },
            ]
            
            invokeMock.mockResolvedValue({
                data: {
                    agencies: mockAgencies,
                    counts: { pending: 1, approved: 0, rejected: 0, suspended: 0 },
                },
                error: null,
            })
            
            const result = await adminAgenciesApi.getSnapshot('pending')
            
            expect(result.agencies).toEqual(mockAgencies)
            expect(result.counts.pending).toBe(1)
        })

        it('handles missing data gracefully', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: null,
            })
            
            const result = await adminAgenciesApi.getSnapshot('pending')
            
            expect(result.agencies).toEqual([])
            expect(result.counts).toEqual({ pending: 0, approved: 0, rejected: 0, suspended: 0 })
        })

        it('throws UserFacingError on function failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Function error' },
            })
            
            await expect(adminAgenciesApi.getSnapshot('pending'))
                .rejects.toThrow('Failed to load agencies')
        })
    })

    describe('adminAgenciesApi.approve', () => {
        it('approves agency successfully', async () => {
            const mockAgency: Agency = {
                id: 'agency_1',
                company_name: 'Test Agency',
                status: 'approved',
                rating: null,
                total_jobs: null,
                fleet_size: null,
                city: null,
                gstin: null,
                pan_number: null,
                transport_license: 'LIC123',
                contact_name: null,
                contact_phone: null,
                state: null,
                operating_routes: null,
                created_at: '2024-01-01T00:00:00Z',
                approved_at: '2024-01-02T00:00:00Z',
                rejection_reason: null,
            }
            
            invokeMock.mockResolvedValue({
                data: { agency: mockAgency },
                error: null,
            })
            
            const result = await adminAgenciesApi.approve('agency_1')
            
            expect(result).toEqual(mockAgency)
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-agencies', { body: {
                action: 'approve',
                agencyId: 'agency_1',
            } })
        })

        it('throws UserFacingError on approval failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Approval failed' },
            })
            
            await expect(adminAgenciesApi.approve('agency_1'))
                .rejects.toThrow('Failed to approve agency. Please try again.')
        })
    })

    describe('adminAgenciesApi.reject', () => {
        it('rejects agency successfully', async () => {
            const mockAgency: Agency = {
                id: 'agency_1',
                company_name: 'Test Agency',
                status: 'rejected',
                rating: null,
                total_jobs: null,
                fleet_size: null,
                city: null,
                gstin: null,
                pan_number: null,
                transport_license: 'LIC123',
                contact_name: null,
                contact_phone: null,
                state: null,
                operating_routes: null,
                created_at: '2024-01-01T00:00:00Z',
                approved_at: null,
                rejection_reason: 'Insufficient documents',
            }
            
            invokeMock.mockResolvedValue({
                data: { agency: mockAgency },
                error: null,
            })
            
            const result = await adminAgenciesApi.reject('agency_1', 'Insufficient documents')
            
            expect(result).toEqual(mockAgency)
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-agencies', { body: {
                action: 'reject',
                agencyId: 'agency_1',
                rejectionReason: 'Insufficient documents',
            } })
        })

        it('throws UserFacingError on rejection failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Rejection failed' },
            })
            
            await expect(adminAgenciesApi.reject('agency_1', 'Reason'))
                .rejects.toThrow('Failed to reject agency. Please try again.')
        })
    })

    describe('adminAgenciesApi.suspend', () => {
        it('suspends agency successfully', async () => {
            const mockAgency: Agency = {
                id: 'agency_1',
                company_name: 'Test Agency',
                status: 'suspended',
                rating: null,
                total_jobs: null,
                fleet_size: null,
                city: null,
                gstin: null,
                pan_number: null,
                transport_license: 'LIC123',
                contact_name: null,
                contact_phone: null,
                state: null,
                operating_routes: null,
                created_at: '2024-01-01T00:00:00Z',
                approved_at: null,
                rejection_reason: null,
            }
            
            invokeMock.mockResolvedValue({
                data: { agency: mockAgency },
                error: null,
            })
            
            const result = await adminAgenciesApi.suspend('agency_1')
            
            expect(result).toEqual(mockAgency)
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-agencies', { body: {
                action: 'suspend',
                agencyId: 'agency_1',
            } })
        })

        it('throws UserFacingError on suspension failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Suspension failed' },
            })
            
            await expect(adminAgenciesApi.suspend('agency_1'))
                .rejects.toThrow('Failed to suspend agency. Please try again.')
        })
    })

    describe('adminPayoutsApi.getAll', () => {
        it('returns empty array when no payouts exist', async () => {
            invokeMock.mockResolvedValue({
                data: { payouts: [] },
                error: null,
            })
            
            const result = await adminPayoutsApi.getAll()
            
            expect(result).toEqual([])
        })

        it('returns payouts when data exists', async () => {
            const mockPayouts: DriverPayout[] = [
                {
                    id: 'payout_1',
                    driver_id: 'driver_1',
                    amount: 1000,
                    status: 'pending',
                    requested_at: '2024-01-01T00:00:00Z',
                    processed_at: null,
                    note: null,
                    drivers: {
                        full_name: 'Test Driver',
                        phone: '9876543210',
                    },
                },
            ]
            
            invokeMock.mockResolvedValue({
                data: { payouts: mockPayouts },
                error: null,
            })
            
            const result = await adminPayoutsApi.getAll()
            
            expect(result).toEqual(mockPayouts)
        })

        it('handles missing payouts data gracefully', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: null,
            })
            
            const result = await adminPayoutsApi.getAll()
            
            expect(result).toEqual([])
        })

        it('throws UserFacingError on function failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Function error' },
            })
            
            await expect(adminPayoutsApi.getAll())
                .rejects.toThrow('Failed to load payouts')
        })
    })

    describe('adminPayoutsApi.approve', () => {
        it('approves payout successfully', async () => {
            const mockPayout: DriverPayout = {
                id: 'payout_1',
                driver_id: 'driver_1',
                amount: 1000,
                status: 'approved',
                requested_at: '2024-01-01T00:00:00Z',
                processed_at: '2024-01-02T00:00:00Z',
                note: null,
                drivers: null,
            }
            
            invokeMock.mockResolvedValue({
                data: { payout: mockPayout },
                error: null,
            })
            
            const result = await adminPayoutsApi.approve('payout_1')
            
            expect(result).toEqual(mockPayout)
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-payouts', { body: {
                action: 'approve',
                payoutId: 'payout_1',
            } })
        })

        it('throws UserFacingError on approval failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Approval failed' },
            })
            
            await expect(adminPayoutsApi.approve('payout_1'))
                .rejects.toThrow('Failed to approve payout. Please try again.')
        })
    })

    describe('adminPayoutsApi.reject', () => {
        it('rejects payout successfully', async () => {
            const mockPayout: DriverPayout = {
                id: 'payout_1',
                driver_id: 'driver_1',
                amount: 1000,
                status: 'rejected',
                requested_at: '2024-01-01T00:00:00Z',
                processed_at: '2024-01-02T00:00:00Z',
                note: 'Insufficient balance',
                drivers: null,
            }
            
            invokeMock.mockResolvedValue({
                data: { payout: mockPayout },
                error: null,
            })
            
            const result = await adminPayoutsApi.reject('payout_1', 'Insufficient balance')
            
            expect(result).toEqual(mockPayout)
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-payouts', { body: {
                action: 'reject',
                payoutId: 'payout_1',
                rejectionNote: 'Insufficient balance',
            } })
        })

        it('throws UserFacingError on rejection failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Rejection failed' },
            })
            
            await expect(adminPayoutsApi.reject('payout_1', 'Reason'))
                .rejects.toThrow('Failed to reject payout. Please try again.')
        })
    })

    describe('adminPayoutsApi.markAsPaid', () => {
        it('marks payout as paid successfully', async () => {
            const mockPayout: DriverPayout = {
                id: 'payout_1',
                driver_id: 'driver_1',
                amount: 1000,
                status: 'paid',
                requested_at: '2024-01-01T00:00:00Z',
                processed_at: '2024-01-02T00:00:00Z',
                note: null,
                drivers: null,
            }
            
            invokeMock.mockResolvedValue({
                data: { payout: mockPayout },
                error: null,
            })
            
            const result = await adminPayoutsApi.markAsPaid('payout_1')
            
            expect(result).toEqual(mockPayout)
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-payouts', { body: {
                action: 'mark-paid',
                payoutId: 'payout_1',
            } })
        })

        it('throws UserFacingError on mark as paid failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Mark as paid failed' },
            })
            
            await expect(adminPayoutsApi.markAsPaid('payout_1'))
                .rejects.toThrow('Failed to mark payout as paid. Please try again.')
        })
    })

    describe('adminDashboardApi.getSnapshot', () => {
        it('returns dashboard snapshot', async () => {
            const mockAnalytics = {
                totalRevenue: 100000,
                agencyRevenue: 60000,
                driverRevenue: 30000,
                directAppRevenue: 10000,
                directAppBookingValue: 5000,
                directAppBookingCount: 10,
                totalAgencies: 5,
                totalDrivers: 20,
                totalShipments: 100,
                platformFee: 10000,
            }
            
            invokeMock.mockResolvedValue({
                data: {
                    analytics: mockAnalytics,
                    recentJobs: [],
                },
                error: null,
            })
            
            const result = await adminDashboardApi.getSnapshot()
            
            expect(result.analytics).toEqual(mockAnalytics)
            expect(result.recentJobs).toEqual([])
        })

        it('applies limit parameter', async () => {
            invokeMock.mockResolvedValue({
                data: {
                    analytics: {},
                    recentJobs: [],
                },
                error: null,
            })
            
            await adminDashboardApi.getSnapshot(50)
            
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-dashboard', { body: {
                action: 'snapshot',
                limit: 50,
            } })
        })

        it('throws UserFacingError on function failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Function error' },
            })
            
            await expect(adminDashboardApi.getSnapshot())
                .rejects.toThrow('Failed to load dashboard analytics. Please try again.')
        })
    })

    describe('adminSupabaseApi.getAdminDashboardData', () => {
        it('returns analytics from snapshot', async () => {
            const mockAnalytics = {
                totalRevenue: 100000,
                agencyRevenue: 60000,
                driverRevenue: 30000,
                directAppRevenue: 10000,
                directAppBookingValue: 5000,
                directAppBookingCount: 10,
                totalAgencies: 5,
                totalDrivers: 20,
                totalShipments: 100,
                platformFee: 10000,
            }
            
            invokeMock.mockResolvedValue({
                data: {
                    analytics: mockAnalytics,
                    recentJobs: [],
                },
                error: null,
            })
            
            const result = await adminSupabaseApi.getAdminDashboardData()
            
            expect(result).toEqual(mockAnalytics)
        })
    })

    describe('adminSupabaseApi.getAdminUsers', () => {
        it('returns empty array when no users exist', async () => {
            invokeMock.mockResolvedValue({
                data: { users: [] },
                error: null,
            })
            
            const result = await adminSupabaseApi.getAdminUsers()
            
            expect(result).toEqual([])
        })

        it('returns users when data exists', async () => {
            const mockUsers = [
                {
                    id: 'user_1',
                    email: 'admin@example.com',
                    role: 'admin',
                    created_at: '2024-01-01T00:00:00Z',
                    updated_at: '2024-01-01T00:00:00Z',
                    account_status: 'active' as const,
                },
            ]
            
            invokeMock.mockResolvedValue({
                data: { users: mockUsers },
                error: null,
            })
            
            const result = await adminSupabaseApi.getAdminUsers()
            
            expect(result).toEqual(mockUsers)
        })

        it('handles missing users data gracefully', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: null,
            })
            
            const result = await adminSupabaseApi.getAdminUsers()
            
            expect(result).toEqual([])
        })

        it('throws UserFacingError on function failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Function error' },
            })
            
            await expect(adminSupabaseApi.getAdminUsers())
                .rejects.toThrow('Unable to load users right now. Please try again.')
        })
    })

    describe('adminSupabaseApi.deleteUser', () => {
        it('deletes user successfully', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: null,
            })
            
            await expect(adminSupabaseApi.deleteUser('user_1'))
                .resolves.not.toThrow()
            
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-users', { body: {
                action: 'delete',
                userId: 'user_1',
            } })
        })

        it('throws UserFacingError on deletion failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Deletion failed' },
            })
            
            await expect(adminSupabaseApi.deleteUser('user_1'))
                .rejects.toThrow('Failed to delete the user account')
        })
    })

    describe('adminSupabaseApi.banUser', () => {
        it('bans user successfully', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: null,
            })
            
            await expect(adminSupabaseApi.banUser('user_1'))
                .resolves.not.toThrow()
            
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-users', { body: {
                action: 'set-disabled',
                userId: 'user_1',
                disabled: true,
            } })
        })

        it('throws UserFacingError on ban failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Ban failed' },
            })
            
            await expect(adminSupabaseApi.banUser('user_1'))
                .rejects.toThrow('Failed to disable the user account')
        })
    })

    describe('adminSupabaseApi.unbanUser', () => {
        it('unbans user successfully', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: null,
            })
            
            await expect(adminSupabaseApi.unbanUser('user_1'))
                .resolves.not.toThrow()
            
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-users', { body: {
                action: 'set-disabled',
                userId: 'user_1',
                disabled: false,
            } })
        })

        it('throws UserFacingError on unban failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Unban failed' },
            })
            
            await expect(adminSupabaseApi.unbanUser('user_1'))
                .rejects.toThrow('Failed to re-enable the user account')
        })
    })

    describe('adminSupabaseApi.getContactInquiries', () => {
        it('returns empty array when no inquiries exist', async () => {
            invokeMock.mockResolvedValue({
                data: { inquiries: [] },
                error: null,
            })
            
            const result = await adminSupabaseApi.getContactInquiries()
            
            expect(result).toEqual([])
        })

        it('returns inquiries when data exists', async () => {
            const mockInquiries = [
                {
                    id: 'inquiry_1',
                    name: 'John Doe',
                    email: 'john@example.com',
                    phone: '9876543210',
                    subject: 'Test Subject',
                    message: 'Test message',
                    status: 'open' as const,
                    created_at: '2024-01-01T00:00:00Z',
                },
            ]
            
            invokeMock.mockResolvedValue({
                data: { inquiries: mockInquiries },
                error: null,
            })
            
            const result = await adminSupabaseApi.getContactInquiries()
            
            expect(result).toEqual(mockInquiries)
        })

        it('handles missing inquiries data gracefully', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: null,
            })
            
            const result = await adminSupabaseApi.getContactInquiries()
            
            expect(result).toEqual([])
        })

        it('throws UserFacingError on function failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Function error' },
            })
            
            await expect(adminSupabaseApi.getContactInquiries())
                .rejects.toThrow('Unable to load contact inquiries right now. Please try again.')
        })
    })

    // TO-131: safe admin error boundaries. Raw provider/edge-function error
    // strings must never reach the user; only approved typed status codes may
    // influence the user-facing message.
    describe('safe error boundary (TO-131)', () => {
        const FALLBACK = 'Unable to load users right now. Please try again.'
        const SQL_DETAIL = 'SQLSTATE 42703: relation "public.profiles" does not exist, column "otp_hash"'
        const JWT_LIKE = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhZG1pbiIsInJvbGUiOiJzZXJ2aWNlIn0.f4k3s1gn4tur3'

        function functionHttpError(status: number, body: string, contentType = 'application/json') {
            return {
                name: 'FunctionsHttpError',
                message: 'Edge Function returned a non-2xx status code',
                context: new Response(body, { status, headers: { 'Content-Type': contentType } }),
            }
        }

        it('does not surface SQL table/column details', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: functionHttpError(500, JSON.stringify({ error: SQL_DETAIL })),
            })

            await expect(adminSupabaseApi.getAdminUsers()).rejects.toThrow(FALLBACK)
        })

        it('does not surface JWT-like response payloads', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: functionHttpError(502, JSON.stringify({ error: `upstream auth failed: ${JWT_LIKE}` })),
            })

            await expect(adminSupabaseApi.getAdminUsers()).rejects.toThrow(FALLBACK)
        })

        it('does not surface stack traces from raw error messages', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: new Error(`TypeError: x is not a function\n    at handler (file:///srv/index.ts:42:15)\n    at ${JWT_LIKE}`),
            })

            await expect(adminSupabaseApi.getAdminUsers()).rejects.toThrow(FALLBACK)
        })

        it('does not surface HTML provider responses', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: functionHttpError(502, '<html><body><h1>502 Bad Gateway</h1><p>nginx/1.24.0</p></body></html>', 'text/html'),
            })

            await expect(adminSupabaseApi.getAdminUsers()).rejects.toThrow(FALLBACK)
        })

        it('does not surface malformed JSON responses', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: functionHttpError(500, '{not valid json'),
            })

            await expect(adminSupabaseApi.getAdminUsers()).rejects.toThrow(FALLBACK)
        })

        it('does not surface network failure internals', async () => {
            invokeMock.mockRejectedValue(new Error('Failed to send a request to the Edge Function: getaddrinfo ENOTFOUND'))

            await expect(adminSupabaseApi.getAdminUsers()).rejects.toThrow(FALLBACK)
        })

        it('does not surface unknown error shapes', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { code: 'PGRST116', details: SQL_DETAIL, hint: null },
            })

            await expect(adminSupabaseApi.getAdminUsers()).rejects.toThrow(FALLBACK)
        })

        it('maps an approved 401 code to a sign-in message', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: functionHttpError(401, JSON.stringify({ error: 'Authentication is required.' })),
            })

            await expect(adminSupabaseApi.getAdminUsers())
                .rejects.toThrow('Your session has expired. Please sign in again.')
        })

        it('maps an approved 403 code to a permission message', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: functionHttpError(403, JSON.stringify({ error: 'Admin access is required.' })),
            })

            await expect(adminSupabaseApi.getAdminUsers())
                .rejects.toThrow('You do not have permission to perform this action.')
        })

        it('maps an approved 409 code to an account-guard message', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: functionHttpError(409, JSON.stringify({ error: 'Portal admins cannot be disabled or deleted from this screen.' })),
            })

            await expect(adminSupabaseApi.banUser('user_1'))
                .rejects.toThrow('This account cannot be modified from this screen.')
        })

        it('logs bounded diagnostics without internal details', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: functionHttpError(500, JSON.stringify({ error: SQL_DETAIL })),
            })

            await expect(adminSupabaseApi.getAdminUsers()).rejects.toThrow(FALLBACK)

            expect(loggerErrorMock).toHaveBeenCalledTimes(1)
            const logged = loggerErrorMock.mock.calls.map((call) => call.join(' ')).join(' ')
            expect(logged).toContain('admin-portal-users')
            expect(logged).toContain('500')
            expect(logged).not.toContain(SQL_DETAIL)
            expect(logged).not.toContain('otp_hash')
            expect(logged).not.toContain('Edge Function returned a non-2xx status code')
        })
    })

    describe('adminSupabaseApi.resolveContactInquiry', () => {
        it('resolves inquiry successfully', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: null,
            })
            
            await expect(adminSupabaseApi.resolveContactInquiry('inquiry_1'))
                .resolves.not.toThrow()
            
            expect(invokeMock).toHaveBeenCalledWith('admin-portal-contact', { body: {
                action: 'resolve',
                inquiryId: 'inquiry_1',
            } })
        })

        it('throws UserFacingError on resolve failure', async () => {
            invokeMock.mockResolvedValue({
                data: null,
                error: { message: 'Resolve failed' },
            })
            
            await expect(adminSupabaseApi.resolveContactInquiry('inquiry_1'))
                .rejects.toThrow('Unable to update this inquiry right now. Please try again.')
        })
    })
})
describe('admin list paging (agencies and users)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('agency snapshot sends offset (default 0) and maps has_more to hasMore', async () => {
        invokeMock.mockResolvedValue({ data: { agencies: [], counts: { pending: 0, approved: 0, rejected: 0, suspended: 0 }, has_more: true }, error: null })
        const first = await adminAgenciesApi.getSnapshot('pending')
        expect(invokeMock).toHaveBeenLastCalledWith('admin-portal-agencies', { body: { action: 'list', status: 'pending', offset: 0 } })
        expect(first.hasMore).toBe(true)

        invokeMock.mockResolvedValue({ data: { agencies: [], counts: { pending: 0, approved: 0, rejected: 0, suspended: 0 } }, error: null })
        const next = await adminAgenciesApi.getSnapshot('pending', 200)
        expect(invokeMock).toHaveBeenLastCalledWith('admin-portal-agencies', { body: { action: 'list', status: 'pending', offset: 200 } })
        expect(next.hasMore).toBe(false)
    })

    it('user page sends offset and maps has_more; getAdminUsers still returns only the rows', async () => {
        invokeMock.mockResolvedValue({ data: { users: [], has_more: true }, error: null })
        const page = await adminSupabaseApi.getAdminUsersPage(200)
        expect(invokeMock).toHaveBeenLastCalledWith('admin-portal-users', { body: { action: 'list', offset: 200 } })
        expect(page).toEqual({ users: [], hasMore: true })

        invokeMock.mockResolvedValue({ data: { users: [] }, error: null })
        expect(await adminSupabaseApi.getAdminUsers()).toEqual([])
        expect(invokeMock).toHaveBeenLastCalledWith('admin-portal-users', { body: { action: 'list', offset: 0 } })
    })
})

// ============= ADMIN DRIVER KYC DOCUMENTS =============
// New drivers register documents through driver-kyc (dl_url/rc_url stay
// null); the legacy url columns are only a fallback for pre-KYC drivers.
const AT = '2026-10-03T08:00:00.000Z'
const DRIVER_ID = 'd1d1d1d1-2222-4333-8444-555555555555'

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

function kycState(opts: {
    versions?: Partial<Record<KycDocKind, number>>
    docs?: Partial<Record<KycDocKind, Partial<KycDocument>>>
} = {}): KycApiSubmissionState {
    const state = createInitialKycState() as KycApiSubmissionState
    state.versions = { rc_book: 0, driving_license: 0, aadhaar: 0, truck_photo: 0 }
    for (const kind of KYC_DOC_KINDS) {
        state.versions[kind] = opts.versions?.[kind] ?? 0
        if (opts.docs?.[kind]) {
            state.docs[kind] = { ...state.docs[kind], ...opts.docs?.[kind] }
        }
    }
    return state
}

/** Server payload shape returned by the driver-kyc 'state' action (camelCase). */
function kycServerPayload(opts: Parameters<typeof kycState>[0]): Record<string, unknown> {
    const state = kycState(opts)
    return {
        docs: state.docs,
        versions: state.versions,
        submitted: false,
        submittedAt: null,
        locked: false,
        lockedAt: null,
    }
}

/** Serves admin-portal-drivers and driver-kyc from one invoke mock. */
function mockDriverPortals(driverRow: AdminDriverProfile | null, kyc: { payload?: unknown; error?: unknown }) {
    invokeMock.mockImplementation(async (fn: string) => {
        if (fn === 'admin-portal-drivers') return { data: { driver: driverRow }, error: null }
        if (fn === 'driver-kyc') {
            return kyc.error ? { data: null, error: kyc.error } : { data: { state: kyc.payload }, error: null }
        }
        return { data: null, error: { message: `unexpected function: ${fn}` } }
    })
}

describe('buildDriverDocumentSummaries (KYC source of truth, legacy fallback)', () => {
    it('new driver with KYC rows: every row comes from the KYC state with status and uploaded date', () => {
        const summaries = buildDriverDocumentSummaries(
            DRIVER,
            kycState({
                versions: { rc_book: 2, driving_license: 1, aadhaar: 1, truck_photo: 0 },
                docs: {
                    rc_book: { status: 'accepted', fileName: 'rc.pdf', updatedAt: AT, reviewedAt: AT },
                    driving_license: { status: 'pending_review', fileName: 'licence.jpg', updatedAt: AT },
                    aadhaar: { status: 'rejected', rejectionReason: 'Both sides not readable', fileName: 'aadhaar.jpg', updatedAt: AT, reviewedAt: AT },
                },
            }),
        )

        expect(summaries.map((s) => s.kind)).toEqual(['rc_book', 'driving_license', 'aadhaar', 'truck_photo'])
        expect(summaries[0]).toMatchObject({ source: 'kyc', status: 'accepted', version: 2, fileName: 'rc.pdf', uploadedAt: AT, reviewedAt: AT })
        expect(summaries[1]).toMatchObject({ source: 'kyc', status: 'pending_review', version: 1, uploadedAt: AT, reviewedAt: null })
        expect(summaries[2]).toMatchObject({ source: 'kyc', status: 'rejected', rejectionReason: 'Both sides not readable' })
        expect(summaries[3]).toMatchObject({ source: 'missing', status: 'pending', version: 0, uploadedAt: null })
    })

    it('legacy driver with url columns only: dl_url/rc_url surface as legacy rows, never as links', () => {
        const legacyDriver = { ...DRIVER, dl_url: 'user-1/driving_license/legacy.pdf', rc_url: 'user-1/rc_book/legacy.pdf' }
        const summaries = buildDriverDocumentSummaries(legacyDriver, kycState())

        expect(summaries[0]).toMatchObject({ kind: 'rc_book', source: 'legacy', status: 'legacy', version: 0, uploadedAt: null, fileName: null })
        expect(summaries[1]).toMatchObject({ kind: 'driving_license', source: 'legacy', status: 'legacy', version: 0 })
        expect(summaries[2]).toMatchObject({ kind: 'aadhaar', source: 'missing', status: 'pending' })
        expect(summaries[3]).toMatchObject({ kind: 'truck_photo', source: 'missing', status: 'pending' })
    })

    it('driver with neither KYC rows nor legacy columns: every kind is missing', () => {
        const summaries = buildDriverDocumentSummaries(DRIVER, kycState())

        expect(summaries).toHaveLength(4)
        for (const summary of summaries) {
            expect(summary.source).toBe('missing')
            expect(summary.status).toBe('pending')
            expect(summary.uploadedAt).toBeNull()
        }
    })

    it('a KYC row always wins over a legacy url column', () => {
        const legacyDriver = { ...DRIVER, dl_url: 'user-1/driving_license/legacy.pdf' }
        const summaries = buildDriverDocumentSummaries(
            legacyDriver,
            kycState({ versions: { driving_license: 1 }, docs: { driving_license: { status: 'pending_review', updatedAt: AT } } }),
        )

        expect(summaries[1]).toMatchObject({ kind: 'driving_license', source: 'kyc', status: 'pending_review', version: 1 })
    })
})

describe('adminSupabaseApi.getDriverKycDocuments', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        loggerErrorMock.mockReset()
    })

    it('reads the driver row and the KYC state, and merges them per kind', async () => {
        mockDriverPortals(DRIVER, {
            payload: kycServerPayload({
                versions: { rc_book: 2, driving_license: 1, aadhaar: 0, truck_photo: 0 },
                docs: {
                    rc_book: { status: 'accepted', fileName: 'rc.pdf', updatedAt: AT, reviewedAt: AT },
                    driving_license: { status: 'pending_review', fileName: 'licence.jpg', updatedAt: AT },
                },
            }),
        })

        const result = await adminSupabaseApi.getDriverKycDocuments(DRIVER_ID)

        expect(result.driver.id).toBe(DRIVER_ID)
        expect(result.driver.dl_url).toBeNull()
        expect(result.documents[0]).toMatchObject({ kind: 'rc_book', source: 'kyc', status: 'accepted', version: 2 })
        expect(result.documents[1]).toMatchObject({ kind: 'driving_license', source: 'kyc', status: 'pending_review' })
        expect(result.documents[2]).toMatchObject({ kind: 'aadhaar', source: 'missing' })
        expect(invokeMock).toHaveBeenCalledWith('admin-portal-drivers', { body: { action: 'get', driverId: DRIVER_ID } })
        expect(invokeMock).toHaveBeenCalledWith('driver-kyc', { body: { action: 'state', driverId: DRIVER_ID } })
    })

    it('legacy driver with url columns and no KYC rows gets legacy fallback rows', async () => {
        mockDriverPortals({ ...DRIVER, dl_url: 'user-1/driving_license/legacy.pdf', rc_url: 'user-1/rc_book/legacy.pdf' }, { payload: kycServerPayload({}) })

        const result = await adminSupabaseApi.getDriverKycDocuments(DRIVER_ID)

        expect(result.documents[0]).toMatchObject({ kind: 'rc_book', source: 'legacy', status: 'legacy' })
        expect(result.documents[1]).toMatchObject({ kind: 'driving_license', source: 'legacy', status: 'legacy' })
        expect(result.documents[2]).toMatchObject({ kind: 'aadhaar', source: 'missing' })
        expect(result.documents[3]).toMatchObject({ kind: 'truck_photo', source: 'missing' })
    })

    it('throws Driver not found when the driver row is absent', async () => {
        mockDriverPortals(null, { payload: kycServerPayload({}) })

        await expect(adminSupabaseApi.getDriverKycDocuments(DRIVER_ID)).rejects.toThrow('Driver not found.')
    })

    it('a failed KYC read throws instead of returning an empty document list', async () => {
        mockDriverPortals(DRIVER, { error: { message: 'Function error' } })

        await expect(adminSupabaseApi.getDriverKycDocuments(DRIVER_ID))
            .rejects.toThrow('Could not load the driver’s KYC status. Please try again.')
    })
})
