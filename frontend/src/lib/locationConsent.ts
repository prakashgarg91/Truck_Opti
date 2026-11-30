// Driver consent for automatic in-transit location sharing (customer, agency and
// platform admins). Consent is stored per device in localStorage. This is a
// device-level choice, enough for the pilot; it is NOT a server-side audit record.
// Blocked or corrupt storage never throws: it reads as 'unknown' (ask again).

export type LocationConsentValue = 'granted' | 'declined' | 'unknown'
export type LocationConsentDecision = Exclude<LocationConsentValue, 'unknown'>

export interface LocationConsentStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export const LOCATION_CONSENT_STORAGE_KEY = 'truckopti.driverLocationConsent.v1'

function defaultStorage(): LocationConsentStorage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    // Accessing localStorage throws when the browser blocks storage.
    return null
  }
}

function resolveStorage(storage?: LocationConsentStorage | null): LocationConsentStorage | null {
  return storage === undefined ? defaultStorage() : storage
}

/** Reads the stored consent. Missing, blocked or corrupt data is 'unknown'. */
export function getLocationConsent(storage?: LocationConsentStorage | null): LocationConsentValue {
  const store = resolveStorage(storage)
  if (!store) return 'unknown'
  try {
    const raw = store.getItem(LOCATION_CONSENT_STORAGE_KEY)
    if (raw === null) return 'unknown'
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      const value = (parsed as { value?: unknown }).value
      if (value === 'granted' || value === 'declined') return value
    }
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Stores the driver's answer. Returns false when storage is blocked (the page keeps the answer for this visit). */
export function setLocationConsent(value: LocationConsentDecision, storage?: LocationConsentStorage | null): boolean {
  const store = resolveStorage(storage)
  if (!store) return false
  try {
    store.setItem(LOCATION_CONSENT_STORAGE_KEY, JSON.stringify({ value, at: new Date().toISOString() }))
    return true
  } catch {
    return false
  }
}

/** Forgets the stored answer so the driver is asked again. */
export function clearLocationConsent(storage?: LocationConsentStorage | null): boolean {
  const store = resolveStorage(storage)
  if (!store) return false
  try {
    store.removeItem(LOCATION_CONSENT_STORAGE_KEY)
    return true
  } catch {
    return false
  }
}
