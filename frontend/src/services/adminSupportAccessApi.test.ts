// Support access (20261205040000): adminSupportAccessApi calls the grant RPC and reads the admin's own grant rows,
// and turns each refusal into a fixed user-facing message (no raw server text).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  report: vi.fn(),
}))

vi.mock('../lib/supabase', () => ({
  supabase: {
    rpc: h.rpc,
    from: h.from,
  },
}))

vi.mock('../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock('../utils/userFacingError', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/userFacingError')>()
  return { ...actual, reportFunctionFailure: h.report }
})

import { adminSupportAccessApi } from './adminSupabaseApi'
import { UserFacingError } from '../utils/userFacingError'

const JOB = '3f2a9c1e-0b7d-4e8a-9c31-7d2b5a6e8f10'

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((e: unknown) => e)
}

describe('adminSupportAccessApi.grant', () => {
  beforeEach(() => {
    h.rpc.mockReset()
    h.from.mockReset()
    h.report.mockReset()
  })

  it('calls admin_location_access_grant with the job id and reason, and returns the grant id and expiry', async () => {
    h.rpc.mockResolvedValue({
      data: { ok: true, grant_id: 'grant-1', expires_at: '2026-12-04T11:00:00Z' },
      error: null,
    })

    const result = await adminSupportAccessApi.grant(JOB, 'Driver reports GPS drift')

    expect(result).toEqual({ grantId: 'grant-1', expiresAt: '2026-12-04T11:00:00Z' })
    expect(h.rpc).toHaveBeenCalledWith('admin_location_access_grant', {
      p_job_id: JOB,
      p_reason: 'Driver reports GPS drift',
    })
  })

  it.each([
    ['forbidden', 'Only platform admins can start support access.'],
    ['reason_required', 'Enter a reason of 1 to 500 characters.'],
    ['not_found', 'No job matches that ID. Check the ID and try again.'],
  ])('maps the refusal code %s to its fixed message', async (code, message) => {
    h.rpc.mockResolvedValue({ data: { ok: false, error: code }, error: null })

    const failure = await failureOf(adminSupportAccessApi.grant(JOB, 'ticket'))

    expect(failure).toBeInstanceOf(UserFacingError)
    expect((failure as Error).message).toBe(message)
  })

  it('falls back to a generic message for an unknown refusal code, without echoing it', async () => {
    h.rpc.mockResolvedValue({ data: { ok: false, error: 'pg: internal detail' }, error: null })

    const failure = await failureOf(adminSupportAccessApi.grant(JOB, 'ticket'))

    expect((failure as Error).message).toBe('Support access could not be started. Please try again.')
    expect((failure as Error).message).not.toContain('internal')
  })

  it('reports a transport error and shows the generic message', async () => {
    const serverError = { code: '42501', message: 'permission denied for function admin_location_access_grant' }
    h.rpc.mockResolvedValue({ data: null, error: serverError })

    const failure = await failureOf(adminSupportAccessApi.grant(JOB, 'ticket'))

    expect((failure as Error).message).toBe('Support access could not be started. Please try again.')
    expect(h.report).toHaveBeenCalledWith('admin_location_access_grant', serverError)
  })
})

describe('adminSupportAccessApi.listOwnGrants', () => {
  beforeEach(() => {
    h.rpc.mockReset()
    h.from.mockReset()
    h.report.mockReset()
  })

  it('reads the grant table newest first, limited, and maps the rows to camelCase', async () => {
    const limit = vi.fn().mockResolvedValue({
      data: [
        { id: 'g2', job_id: JOB, reason: 'GPS drift', granted_at: '2026-12-04T10:30:00Z', expires_at: '2026-12-04T11:30:00Z' },
      ],
      error: null,
    })
    const order = vi.fn().mockReturnValue({ limit })
    const select = vi.fn().mockReturnValue({ order })
    h.from.mockReturnValue({ select })

    const grants = await adminSupportAccessApi.listOwnGrants()

    expect(h.from).toHaveBeenCalledWith('admin_location_access_grants')
    expect(select).toHaveBeenCalledWith('id, job_id, reason, granted_at, expires_at')
    expect(order).toHaveBeenCalledWith('granted_at', { ascending: false })
    expect(limit).toHaveBeenCalledWith(50)
    expect(grants).toEqual([
      { id: 'g2', jobId: JOB, reason: 'GPS drift', grantedAt: '2026-12-04T10:30:00Z', expiresAt: '2026-12-04T11:30:00Z' },
    ])
  })

  it('a failed read is an error with a fixed message, never an empty list', async () => {
    const limit = vi.fn().mockResolvedValue({ data: null, error: { message: 'relation leaked' } })
    h.from.mockReturnValue({ select: vi.fn().mockReturnValue({ order: vi.fn().mockReturnValue({ limit }) }) })

    const failure = await failureOf(adminSupportAccessApi.listOwnGrants())

    expect(failure).toBeInstanceOf(UserFacingError)
    expect((failure as Error).message).toBe('Unable to load support access grants right now. Please try again.')
    expect(h.report).toHaveBeenCalledWith('admin_location_access_grants', { message: 'relation leaked' })
  })
})
