/**
 * Per-trip opt-in for driver location sharing (GitHub issue #53).
 *
 * The driver is asked when a trip starts. Allow records consent for that job and only then starts
 * sharing; Not now starts the trip without sharing. Browser or Android location permission is requested
 * only by beginSharing(), which is never called before the driver has chosen Allow.
 *
 * Pure orchestration: the page passes the side effects in, so the ordering can be tested without React,
 * Supabase or a device.
 */

export type TripConsentChoice = 'granted' | 'declined'

export type StartJourneyOutcome =
  /** Trip started, consent recorded, sharing started for this job. */
  | 'sharing'
  /** Trip started, sharing is not on (Not now, or the consent row could not be saved). */
  | 'not_sharing'
  /** The trip did not start. Nothing is recorded and nothing is shared. */
  | 'failed'

export interface StartJourneyConsentDeps {
  /** Moves the job to in_transit on the server. Resolves true when the trip really started. */
  startJourney: () => Promise<boolean>
  /** Stores the active consent row for this job. Resolves true when it was saved. */
  recordGrant: () => Promise<boolean>
  /** Starts sharing for this job only. This is the only place location permission can be requested. */
  beginSharing: () => void
  /** Marks sharing as off for this job. */
  markNotSharing: () => void
}

/**
 * Runs the start-of-trip choice. Order matters:
 *  - Not now: the trip starts; no consent is stored; sharing is never started.
 *  - Allow: the trip starts first; consent is stored only after that succeeded; sharing starts last.
 *    If the consent cannot be stored the trip keeps running and sharing stays off.
 */
export async function startJourneyWithConsent(
  choice: TripConsentChoice,
  deps: StartJourneyConsentDeps
): Promise<StartJourneyOutcome> {
  const started = await deps.startJourney()
  if (!started) return 'failed'

  if (choice === 'declined') {
    deps.markNotSharing()
    return 'not_sharing'
  }

  const recorded = await deps.recordGrant()
  if (!recorded) {
    deps.markNotSharing()
    return 'not_sharing'
  }

  deps.beginSharing()
  return 'sharing'
}

export type ReconfirmOutcome = 'sharing' | 'not_sharing'

export interface ReconfirmTripConsentDeps {
  /** Closes the open consent left by an earlier session of this trip. Resolves true when it was closed. */
  endStaleConsent: () => Promise<boolean>
  /** Stores a fresh consent row for this job. Resolves true when it was saved. */
  recordGrant: () => Promise<boolean>
  /** Starts sharing for this job only. */
  beginSharing: () => void
  /** Marks sharing as off for this job. */
  markNotSharing: () => void
}

/**
 * A reopened trip that still has an open consent from an earlier session. Sharing never resumes by itself.
 *  - The old consent is closed first. If that fails, nothing is shared.
 *  - Allow records a fresh consent and only then starts sharing.
 *  - Not now leaves the trip alone and shares nothing.
 */
export async function reconfirmTripConsent(
  choice: TripConsentChoice,
  deps: ReconfirmTripConsentDeps
): Promise<ReconfirmOutcome> {
  const ended = await deps.endStaleConsent()
  if (!ended) {
    deps.markNotSharing()
    return 'not_sharing'
  }

  if (choice === 'declined') {
    deps.markNotSharing()
    return 'not_sharing'
  }

  const recorded = await deps.recordGrant()
  if (!recorded) {
    deps.markNotSharing()
    return 'not_sharing'
  }

  deps.beginSharing()
  return 'sharing'
}
