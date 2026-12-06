import { UserFacingError } from './userFacingError'

/**
 * AUTH-3: the account already has an agency or driver profile. The database refuses a
 * second one (20261211010000_one_profile_per_user.sql, SQLSTATE 23505), so a retry after
 * a timed-out submit or a double tap lands here instead of creating a duplicate row.
 */
export class ProfileAlreadyExistsError extends UserFacingError {
  constructor(message = 'This account is already registered.') {
    super(message)
    this.name = 'ProfileAlreadyExistsError'
  }
}

/** True for the error the register services throw when the profile already exists. */
export function isProfileAlreadyExistsError(error: unknown): boolean {
  return error instanceof Error && error.name === 'ProfileAlreadyExistsError'
}

/** True for a PostgREST insert error that is the one-profile-per-account refusal. */
export function isDuplicateProfileDbError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { code, message } = error as { code?: unknown; message?: unknown }
  return code === '23505' || (typeof message === 'string' && /(agency|driver)_profile_exists/.test(message))
}
