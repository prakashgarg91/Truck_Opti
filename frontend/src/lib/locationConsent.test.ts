import { describe, expect, it } from 'vitest'
import {
  LOCATION_CONSENT_STORAGE_KEY,
  clearLocationConsent,
  getLocationConsent,
  setLocationConsent,
  type LocationConsentStorage,
} from './locationConsent'

function memoryStorage(initial: Record<string, string> = {}): LocationConsentStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    setItem: (key, value) => { data.set(key, value) },
    removeItem: (key) => { data.delete(key) },
  }
}

const blockedStorage: LocationConsentStorage = {
  getItem: () => { throw new Error('SecurityError: storage blocked') },
  setItem: () => { throw new Error('QuotaExceededError') },
  removeItem: () => { throw new Error('SecurityError') },
}

describe('locationConsent storage helpers', () => {
  it('uses the versioned key', () => {
    expect(LOCATION_CONSENT_STORAGE_KEY).toBe('truckopti.driverLocationConsent.v1')
  })

  it('reads unknown when nothing has been stored yet', () => {
    expect(getLocationConsent(memoryStorage())).toBe('unknown')
  })

  it('stores a grant as a JSON object with value and an ISO timestamp', () => {
    const store = memoryStorage()
    expect(setLocationConsent('granted', store)).toBe(true)
    const parsed = JSON.parse(store.data.get(LOCATION_CONSENT_STORAGE_KEY)!)
    expect(parsed.value).toBe('granted')
    expect(new Date(parsed.at).toISOString()).toBe(parsed.at)
    expect(getLocationConsent(store)).toBe('granted')
  })

  it('reads a stored decline', () => {
    const store = memoryStorage()
    setLocationConsent('declined', store)
    expect(getLocationConsent(store)).toBe('declined')
  })

  it('clear forgets the answer so the driver is asked again', () => {
    const store = memoryStorage()
    setLocationConsent('declined', store)
    expect(clearLocationConsent(store)).toBe(true)
    expect(getLocationConsent(store)).toBe('unknown')
  })

  it('blocked storage never throws and reads as unknown', () => {
    expect(getLocationConsent(blockedStorage)).toBe('unknown')
    expect(setLocationConsent('granted', blockedStorage)).toBe(false)
    expect(clearLocationConsent(blockedStorage)).toBe(false)
  })

  it('a missing storage object (null) never throws', () => {
    expect(getLocationConsent(null)).toBe('unknown')
    expect(setLocationConsent('declined', null)).toBe(false)
  })

  it('corrupt JSON reads as unknown', () => {
    const store = memoryStorage({ [LOCATION_CONSENT_STORAGE_KEY]: '{not json' })
    expect(getLocationConsent(store)).toBe('unknown')
  })

  it('an unexpected shape or value reads as unknown', () => {
    expect(getLocationConsent(memoryStorage({ [LOCATION_CONSENT_STORAGE_KEY]: '"granted"' }))).toBe('unknown')
    expect(getLocationConsent(memoryStorage({ [LOCATION_CONSENT_STORAGE_KEY]: '{"value":"maybe"}' }))).toBe('unknown')
    expect(getLocationConsent(memoryStorage({ [LOCATION_CONSENT_STORAGE_KEY]: 'null' }))).toBe('unknown')
  })
})
