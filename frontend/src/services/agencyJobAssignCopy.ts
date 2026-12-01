/**
 * Approved copy for an expected-unassigned driver assign that was refused because the job was
 * already given a driver (for example by another dispatcher from a stale screen).
 *
 * Kept in its own module, not in agencyPortalApi.ts, so pages can import the exact string without
 * pulling the RPC service (pages' tests mock that service module).
 */
export const JOB_ALREADY_ASSIGNED_MESSAGE = 'This job was just assigned by someone else. Refresh the plan.'
