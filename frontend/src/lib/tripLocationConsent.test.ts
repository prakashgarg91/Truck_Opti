import { describe, expect, it, vi } from 'vitest'
import { startJourneyWithConsent, type StartJourneyConsentDeps } from './tripLocationConsent'

// Per-trip opt-in (issue #53). The fake geolocation stands in for the browser / Android plugin: any call to it is
// a permission request. beginSharing is the only dependency allowed to touch it.
function harness({ started = true, recorded = true }: { started?: boolean; recorded?: boolean } = {}) {
  const calls: string[] = []
  const geo = {
    getCurrentPosition: vi.fn(),
    watchPosition: vi.fn(() => 1),
  }
  const deps: StartJourneyConsentDeps = {
    startJourney: vi.fn(async () => {
      calls.push('start')
      return started
    }),
    recordGrant: vi.fn(async () => {
      calls.push('grant')
      return recorded
    }),
    beginSharing: vi.fn(() => {
      calls.push('share')
      geo.getCurrentPosition()
      geo.watchPosition()
    }),
    markNotSharing: vi.fn(() => {
      calls.push('off')
    }),
  }
  return { deps, geo, calls }
}

describe('startJourneyWithConsent', () => {
  it('Not now starts the trip, records nothing, and never touches location', async () => {
    const { deps, geo, calls } = harness()

    const outcome = await startJourneyWithConsent('declined', deps)

    expect(outcome).toBe('not_sharing')
    expect(calls).toEqual(['start', 'off'])
    expect(deps.recordGrant).not.toHaveBeenCalled()
    expect(deps.beginSharing).not.toHaveBeenCalled()
    expect(geo.getCurrentPosition).not.toHaveBeenCalled()
    expect(geo.watchPosition).not.toHaveBeenCalled()
  })

  it('Allow starts the trip, records consent after it started, and only then starts sharing', async () => {
    const { deps, geo, calls } = harness()

    const outcome = await startJourneyWithConsent('granted', deps)

    expect(outcome).toBe('sharing')
    expect(calls).toEqual(['start', 'grant', 'share'])
    expect(deps.markNotSharing).not.toHaveBeenCalled()
    expect(geo.getCurrentPosition).toHaveBeenCalledTimes(1)
    expect(geo.watchPosition).toHaveBeenCalledTimes(1)
  })

  it('no location permission is requested before the driver has chosen Allow', async () => {
    const { deps, geo } = harness()
    const pending = startJourneyWithConsent('granted', {
      ...deps,
      // Simulate the dialog still open: the trip start is awaited, nothing has been granted yet.
      startJourney: () => new Promise<boolean>(() => {}),
    })

    await Promise.resolve()
    expect(deps.beginSharing).not.toHaveBeenCalled()
    expect(geo.getCurrentPosition).not.toHaveBeenCalled()
    expect(geo.watchPosition).not.toHaveBeenCalled()
    void pending
  })

  it('a trip that does not start with Allow records nothing and shares nothing', async () => {
    const { deps, geo, calls } = harness({ started: false })

    const outcome = await startJourneyWithConsent('granted', deps)

    expect(outcome).toBe('failed')
    expect(calls).toEqual(['start'])
    expect(deps.recordGrant).not.toHaveBeenCalled()
    expect(geo.watchPosition).not.toHaveBeenCalled()
  })

  it('a trip that does not start with Not now also reports failed and sets nothing', async () => {
    const { deps, calls } = harness({ started: false })

    const outcome = await startJourneyWithConsent('declined', deps)

    expect(outcome).toBe('failed')
    expect(calls).toEqual(['start'])
    expect(deps.markNotSharing).not.toHaveBeenCalled()
  })

  it('when the consent cannot be saved the trip runs, sharing stays off, and location is never touched', async () => {
    const { deps, geo, calls } = harness({ recorded: false })

    const outcome = await startJourneyWithConsent('granted', deps)

    expect(outcome).toBe('not_sharing')
    expect(calls).toEqual(['start', 'grant', 'off'])
    expect(deps.beginSharing).not.toHaveBeenCalled()
    expect(geo.getCurrentPosition).not.toHaveBeenCalled()
    expect(geo.watchPosition).not.toHaveBeenCalled()
  })
})
