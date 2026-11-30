import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  requestPermissions: vi.fn(),
  getCurrentPosition: vi.fn(),
  watchPosition: vi.fn(),
  clearWatch: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: h.isNativePlatform },
}))

vi.mock('@capacitor/geolocation', () => ({
  Geolocation: {
    requestPermissions: h.requestPermissions,
    getCurrentPosition: h.getCurrentPosition,
    watchPosition: h.watchPosition,
    clearWatch: h.clearWatch,
  },
}))

import {
  LOCATION_PERMISSION_CODE_DENIED,
  LOCATION_PERMISSION_CODE_TIMEOUT,
  LOCATION_PERMISSION_CODE_UNAVAILABLE,
  createNativeDeviceGeolocation,
  getDeviceGeolocation,
  toDevicePositionError,
} from './deviceLocation'

const capPosition = {
  timestamp: 1700000000000,
  coords: {
    latitude: 19.07,
    longitude: 72.87,
    accuracy: 8,
    altitude: null,
    altitudeAccuracy: null,
    heading: 90,
    speed: 12.5,
  },
}

const nativeGeo = () =>
  createNativeDeviceGeolocation({
    requestPermissions: h.requestPermissions,
    getCurrentPosition: h.getCurrentPosition,
    watchPosition: h.watchPosition,
    clearWatch: h.clearWatch,
  } as never)

describe('deviceLocation', () => {
  beforeEach(() => {
    h.isNativePlatform.mockReturnValue(false)
    h.requestPermissions.mockResolvedValue({ location: 'granted', coarseLocation: 'granted' })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('web', () => {
    it('forwards to navigator.geolocation and never to the native plugin', () => {
      const nav = {
        getCurrentPosition: vi.fn(),
        watchPosition: vi.fn(() => 42),
        clearWatch: vi.fn(),
      }
      vi.stubGlobal('navigator', { geolocation: nav })

      const geo = getDeviceGeolocation()
      expect(geo).not.toBeNull()
      const success = vi.fn()
      geo?.getCurrentPosition(success, undefined, { enableHighAccuracy: true })
      expect(nav.getCurrentPosition).toHaveBeenCalledWith(success, null, { enableHighAccuracy: true })

      expect(geo?.watchPosition(success)).toBe(42)
      expect(nav.watchPosition).toHaveBeenCalled()
      geo?.clearWatch(42)
      expect(nav.clearWatch).toHaveBeenCalledWith(42)
      expect(h.getCurrentPosition).not.toHaveBeenCalled()
      expect(h.watchPosition).not.toHaveBeenCalled()
    })

    it('returns null when the browser has no geolocation', () => {
      vi.stubGlobal('navigator', {})
      expect(getDeviceGeolocation()).toBeNull()
    })
  })

  describe('native', () => {
    it('uses the Capacitor plugin on the Android app', async () => {
      h.isNativePlatform.mockReturnValue(true)
      h.getCurrentPosition.mockResolvedValue(capPosition)
      const geo = getDeviceGeolocation()
      const success = vi.fn()

      geo?.getCurrentPosition(success, undefined, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 })
      await vi.waitFor(() => expect(success).toHaveBeenCalledTimes(1))

      expect(h.requestPermissions).toHaveBeenCalled()
      expect(h.getCurrentPosition).toHaveBeenCalledWith({ enableHighAccuracy: true, maximumAge: 0, timeout: 30000 })
      expect(success.mock.calls[0][0]).toEqual({ timestamp: capPosition.timestamp, coords: { ...capPosition.coords } })
    })

    it('reports a denied permission as PERMISSION_DENIED without reading GPS', async () => {
      h.requestPermissions.mockResolvedValue({ location: 'denied', coarseLocation: 'denied' })
      const geo = nativeGeo()
      const error = vi.fn()

      geo.getCurrentPosition(vi.fn(), error)
      await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1))

      expect(h.getCurrentPosition).not.toHaveBeenCalled()
      expect(error.mock.calls[0][0]).toMatchObject({
        code: LOCATION_PERMISSION_CODE_DENIED,
        PERMISSION_DENIED: LOCATION_PERMISSION_CODE_DENIED,
      })
    })

    it('streams watch positions and clears the plugin watch on clearWatch', async () => {
      h.watchPosition.mockImplementation(async (_opts: unknown, cb: (p: unknown, e?: unknown) => void) => {
        cb(capPosition)
        return 'cap-1'
      })
      const geo = nativeGeo()
      const success = vi.fn()

      const id = geo.watchPosition(success, vi.fn(), { enableHighAccuracy: true })
      expect(typeof id).toBe('number')
      await vi.waitFor(() => expect(success).toHaveBeenCalledTimes(1))

      geo.clearWatch(id)
      await vi.waitFor(() => expect(h.clearWatch).toHaveBeenCalledWith({ id: 'cap-1' }))
    })

    it('clears a watch that resolves after clearWatch was already called', async () => {
      let resolveWatch: (id: string) => void = () => undefined
      h.watchPosition.mockReturnValue(new Promise<string>((resolve) => (resolveWatch = resolve)))
      const geo = nativeGeo()

      const id = geo.watchPosition(vi.fn(), vi.fn())
      await vi.waitFor(() => expect(h.watchPosition).toHaveBeenCalled())
      geo.clearWatch(id)
      resolveWatch('late-id')

      await vi.waitFor(() => expect(h.clearWatch).toHaveBeenCalledWith({ id: 'late-id' }))
    })

    it('passes watch errors through and stops calling success after clearWatch', async () => {
      let emit: (p: unknown, e?: unknown) => void = () => undefined
      h.watchPosition.mockImplementation(async (_opts: unknown, cb: (p: unknown, e?: unknown) => void) => {
        emit = cb
        return 'cap-2'
      })
      const geo = nativeGeo()
      const success = vi.fn()
      const error = vi.fn()

      const id = geo.watchPosition(success, error)
      await vi.waitFor(() => expect(h.watchPosition).toHaveBeenCalled())
      await vi.waitFor(() => expect(h.clearWatch).not.toHaveBeenCalled())

      emit(null, new Error('Location services are turned off'))
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: LOCATION_PERMISSION_CODE_UNAVAILABLE }))

      geo.clearWatch(id)
      emit(capPosition)
      expect(success).not.toHaveBeenCalled()
    })
  })

  describe('toDevicePositionError', () => {
    it('maps plugin messages onto browser error codes', () => {
      expect(toDevicePositionError(new Error('User denied location permission')).code).toBe(
        LOCATION_PERMISSION_CODE_DENIED
      )
      expect(toDevicePositionError(new Error('Location request timed out')).code).toBe(LOCATION_PERMISSION_CODE_TIMEOUT)
      expect(toDevicePositionError(new Error('Something else')).code).toBe(LOCATION_PERMISSION_CODE_UNAVAILABLE)
      expect(toDevicePositionError(undefined).code).toBe(LOCATION_PERMISSION_CODE_UNAVAILABLE)
    })
  })
})
