import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'

// Android hardware back button for the Capacitor app. Web is untouched:
// installNativeBackButton() returns early when Capacitor is not native.

export interface NativeBackDeps {
  /** True when the SPA has an earlier in-app entry to return to. */
  canGoBack: () => boolean
  goBack: () => void
  /** Send the app to the background instead of killing it. */
  minimise: () => void
}

export function createNativeBackDeps(): NativeBackDeps {
  return {
    canGoBack: () => {
      // react-router keeps a per-entry index in history.state; idx 0 is the first page
      // the app opened on, so there is nothing in-app to return to.
      const idx = (window.history.state as { idx?: unknown } | null)?.idx
      if (typeof idx === 'number') return idx > 0
      return window.history.length > 1
    },
    goBack: () => window.history.back(),
    minimise: () => {
      void App.minimizeApp()
    },
  }
}

export function handleNativeBackPress(deps: NativeBackDeps): void {
  if (deps.canGoBack()) {
    deps.goBack()
    return
  }
  deps.minimise()
}

/**
 * Registers the back-button listener on native Android. Returns a cleanup
 * function. On the web it does nothing and returns a no-op cleanup.
 */
export async function installNativeBackButton(
  deps: NativeBackDeps = createNativeBackDeps(),
): Promise<() => void> {
  if (!Capacitor.isNativePlatform()) return () => undefined
  const handle = await App.addListener('backButton', () => handleNativeBackPress(deps))
  return () => {
    void handle.remove()
  }
}
