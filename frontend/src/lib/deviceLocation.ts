import { Geolocation, type Position } from '@capacitor/geolocation'
import { Capacitor } from '@capacitor/core'

// Device GPS for the driver trip page. On the Android app the Capacitor
// Geolocation plugin is used (it runs the native runtime permission prompt);
// on the web the browser's navigator.geolocation is used unchanged. Callers
// stay gated by the driver's per-trip location consent (lib/tripLocationConsent).

export const LOCATION_PERMISSION_CODE_DENIED = 1
export const LOCATION_PERMISSION_CODE_UNAVAILABLE = 2
export const LOCATION_PERMISSION_CODE_TIMEOUT = 3

export interface DevicePosition {
  coords: {
    latitude: number
    longitude: number
    accuracy: number
    altitude: number | null
    altitudeAccuracy: number | null
    heading: number | null
    speed: number | null
  }
  timestamp: number
}

export interface DevicePositionError {
  code: number
  message: string
  PERMISSION_DENIED: number
  POSITION_UNAVAILABLE: number
  TIMEOUT: number
}

export interface DevicePositionOptions {
  enableHighAccuracy?: boolean
  maximumAge?: number
  timeout?: number
}

export interface DeviceGeolocation {
  getCurrentPosition(
    success: (position: DevicePosition) => void,
    error?: (error: DevicePositionError) => void,
    options?: DevicePositionOptions
  ): void
  watchPosition(
    success: (position: DevicePosition) => void,
    error?: (error: DevicePositionError) => void,
    options?: DevicePositionOptions
  ): number
  clearWatch(id: number): void
}

const ERROR_CONSTANTS = {
  PERMISSION_DENIED: LOCATION_PERMISSION_CODE_DENIED,
  POSITION_UNAVAILABLE: LOCATION_PERMISSION_CODE_UNAVAILABLE,
  TIMEOUT: LOCATION_PERMISSION_CODE_TIMEOUT,
} as const

function makeError(code: number, message: string): DevicePositionError {
  return { code, message, ...ERROR_CONSTANTS }
}

/** Maps a Capacitor plugin error (untyped) onto the browser's error codes. */
export function toDevicePositionError(error: unknown): DevicePositionError {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Location unavailable.'
  if (/denied|permission/i.test(message)) return makeError(LOCATION_PERMISSION_CODE_DENIED, message)
  if (/timeout|timed out/i.test(message)) return makeError(LOCATION_PERMISSION_CODE_TIMEOUT, message)
  return makeError(LOCATION_PERMISSION_CODE_UNAVAILABLE, message)
}

function toDevicePosition(position: Position): DevicePosition {
  return {
    coords: {
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracy: position.coords.accuracy,
      altitude: position.coords.altitude ?? null,
      altitudeAccuracy: position.coords.altitudeAccuracy ?? null,
      heading: position.coords.heading ?? null,
      speed: position.coords.speed ?? null,
    },
    timestamp: position.timestamp,
  }
}

/**
 * Capacitor adapter with the browser's callback-style shape. watchPosition
 * must return a number synchronously, so the plugin's async callback id is
 * tracked per local id and cleared even when the watch resolves late.
 */
export function createNativeDeviceGeolocation(plugin: typeof Geolocation = Geolocation): DeviceGeolocation {
  let nextId = 1
  const watches = new Map<number, { cancelled: boolean; callbackId: string | null }>()

  async function ensurePermission(): Promise<void> {
    const status = await plugin.requestPermissions()
    if (status.location !== 'granted' && status.coarseLocation !== 'granted') {
      throw new Error('Location permission was denied.')
    }
  }

  return {
    getCurrentPosition(success, error, options) {
      void (async () => {
        try {
          await ensurePermission()
          const position = await plugin.getCurrentPosition({
            enableHighAccuracy: options?.enableHighAccuracy,
            maximumAge: options?.maximumAge,
            timeout: options?.timeout,
          })
          success(toDevicePosition(position))
        } catch (caught) {
          error?.(toDevicePositionError(caught))
        }
      })()
    },
    watchPosition(success, error, options) {
      const id = nextId++
      const entry = { cancelled: false, callbackId: null as string | null }
      watches.set(id, entry)
      void (async () => {
        try {
          await ensurePermission()
          const callbackId = await plugin.watchPosition(
            {
              enableHighAccuracy: options?.enableHighAccuracy,
              maximumAge: options?.maximumAge,
              timeout: options?.timeout,
            },
            (position, err) => {
              if (entry.cancelled) return
              if (!position) {
                error?.(toDevicePositionError(err ?? 'Location unavailable.'))
                return
              }
              success(toDevicePosition(position))
            }
          )
          if (entry.cancelled) {
            await plugin.clearWatch({ id: callbackId })
            return
          }
          entry.callbackId = callbackId
        } catch (caught) {
          if (!entry.cancelled) error?.(toDevicePositionError(caught))
        }
      })()
      return id
    },
    clearWatch(id) {
      const entry = watches.get(id)
      if (!entry) return
      watches.delete(id)
      entry.cancelled = true
      if (entry.callbackId) void plugin.clearWatch({ id: entry.callbackId })
    },
  }
}

let nativeGeolocation: DeviceGeolocation | null = null

/**
 * Returns the GPS API for this platform, or null when the device has none.
 * Web: navigator.geolocation (read at call time, so tests can stub it).
 */
export function getDeviceGeolocation(): DeviceGeolocation | null {
  if (Capacitor.isNativePlatform()) {
    nativeGeolocation ??= createNativeDeviceGeolocation()
    return nativeGeolocation
  }
  if (typeof navigator === 'undefined' || !navigator.geolocation) return null
  const geo = navigator.geolocation
  return {
    getCurrentPosition: (success, error, options) => geo.getCurrentPosition(success, error ?? null, options),
    watchPosition: (success, error, options) => geo.watchPosition(success, error ?? null, options),
    clearWatch: (id) => geo.clearWatch(id),
  }
}
