// P1-5 — adminSensitiveFieldApi.reveal calls admin_reveal_sensitive_field with the argument names the
// migration defines, and turns a refusal into a user-facing message (no raw server text).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpcMock = vi.hoisted(() => vi.fn())
const reportMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/supabase', () => ({
  supabase: {
    rpc: rpcMock,
  },
}))

vi.mock('../utils/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

vi.mock('../utils/userFacingError', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/userFacingError')>()
  return { ...actual, reportFunctionFailure: reportMock }
})

import { adminSensitiveFieldApi } from './adminSupabaseApi'
import { UserFacingError } from '../utils/userFacingError'

describe('adminSensitiveFieldApi.reveal', () => {
  beforeEach(() => {
    rpcMock.mockReset()
    reportMock.mockReset()
  })

  it('calls the reveal RPC with the table, id, field and reason arguments', async () => {
    rpcMock.mockResolvedValue({ data: 'ABCDE1234F', error: null })

    const value = await adminSensitiveFieldApi.reveal('transport_agencies', 'agency-9', 'pan_number', 'GST filing')

    expect(value).toBe('ABCDE1234F')
    expect(rpcMock).toHaveBeenCalledWith('admin_reveal_sensitive_field', {
      p_table: 'transport_agencies',
      p_id: 'agency-9',
      p_field: 'pan_number',
      p_reason: 'GST filing',
    })
  })

  it('turns a server refusal into a fixed user-facing message and reports the failure', async () => {
    const serverError = { code: '42501', message: 'Not authorized' }
    rpcMock.mockResolvedValue({ data: null, error: serverError })

    const failure = await adminSensitiveFieldApi.reveal('drivers', 'drv-1', 'bank_account', 'ticket').catch((e: unknown) => e)

    expect(failure).toBeInstanceOf(UserFacingError)
    expect((failure as Error).message).toBe('The value could not be revealed. Check the reason and try again.')
    expect(reportMock).toHaveBeenCalledWith('admin_reveal_sensitive_field', serverError)
  })

  it('treats an empty or non-string result as a failed reveal', async () => {
    rpcMock.mockResolvedValue({ data: '', error: null })

    await expect(adminSensitiveFieldApi.reveal('drivers', 'drv-1', 'upi_id', 'ticket')).rejects.toThrow(
      'The value could not be revealed. Please try again.',
    )
  })
})
