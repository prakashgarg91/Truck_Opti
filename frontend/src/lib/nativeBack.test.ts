import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  appAddListener: vi.fn(),
  minimizeApp: vi.fn(async () => undefined),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: h.isNativePlatform },
}))

vi.mock('@capacitor/app', () => ({
  App: { addListener: h.appAddListener, minimizeApp: h.minimizeApp },
}))

import {
  type NativeBackDeps,
  createNativeBackDeps,
  handleNativeBackPress,
  installNativeBackButton,
} from './nativeBack'

function makeDeps(overrides: Partial<NativeBackDeps> = {}): NativeBackDeps {
  return {
    canGoBack: vi.fn(() => true),
    goBack: vi.fn(),
    minimise: vi.fn(),
    ...overrides,
  }
}

describe('nativeBack', () => {
  beforeEach(() => {
    h.isNativePlatform.mockReturnValue(false)
    h.appAddListener.mockReset()
  })

  describe('handleNativeBackPress', () => {
    it('goes back in history when the app has an earlier in-app entry', () => {
      const deps = makeDeps({ canGoBack: () => true })
      handleNativeBackPress(deps)
      expect(deps.goBack).toHaveBeenCalledTimes(1)
      expect(deps.minimise).not.toHaveBeenCalled()
    })

    it('minimises the app when there is nothing to go back to', () => {
      const deps = makeDeps({ canGoBack: () => false })
      handleNativeBackPress(deps)
      expect(deps.minimise).toHaveBeenCalledTimes(1)
      expect(deps.goBack).not.toHaveBeenCalled()
    })
  })

  describe('createNativeBackDeps', () => {
    it('reads the react-router index from history state', () => {
      const deps = createNativeBackDeps()
      window.history.replaceState({ idx: 0 }, '')
      expect(deps.canGoBack()).toBe(false)
      window.history.replaceState({ idx: 2 }, '')
      expect(deps.canGoBack()).toBe(true)
      window.history.replaceState(null, '')
    })

    it('falls back to history length when no index is stored', () => {
      const deps = createNativeBackDeps()
      window.history.replaceState(null, '')
      const expected = window.history.length > 1
      expect(deps.canGoBack()).toBe(expected)
    })
  })

  describe('installNativeBackButton', () => {
    it('does nothing on the web', async () => {
      h.isNativePlatform.mockReturnValue(false)
      const cleanup = await installNativeBackButton(makeDeps())
      expect(h.appAddListener).not.toHaveBeenCalled()
      expect(() => cleanup()).not.toThrow()
    })

    it('registers a backButton listener on native and routes presses to the handler', async () => {
      h.isNativePlatform.mockReturnValue(true)
      const remove = vi.fn(async () => undefined)
      let listener: (() => void) | undefined
      h.appAddListener.mockImplementation(async (_event: string, fn: () => void) => {
        listener = fn
        return { remove }
      })
      const deps = makeDeps({ canGoBack: () => false })

      await installNativeBackButton(deps)

      expect(h.appAddListener).toHaveBeenCalledWith('backButton', expect.any(Function))
      listener?.()
      expect(deps.minimise).toHaveBeenCalledTimes(1)
    })

    it('removes the listener when cleaned up', async () => {
      h.isNativePlatform.mockReturnValue(true)
      const remove = vi.fn(async () => undefined)
      h.appAddListener.mockResolvedValue({ remove })

      const cleanup = await installNativeBackButton(makeDeps())
      cleanup()

      expect(remove).toHaveBeenCalledTimes(1)
    })
  })
})
