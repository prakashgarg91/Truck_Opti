import { Capacitor } from '@capacitor/core'

/**
 * The public website origin to put in links that other people open (for example the
 * consignment tracking link /t/<token>).
 *
 * On the web this is the site the user is on. The Android app serves the bundled build from
 * https://localhost, which is useless to anyone else, so there the configured VITE_APP_URL
 * (set for Android builds, see docs/ANDROID-APP.md) is used. Returns null when the Android
 * build has no usable https VITE_APP_URL, so callers can refuse instead of sharing a localhost link.
 */
export function publicWebOrigin(
    env: { native: boolean; configured: string | undefined; current: string } = {
        native: Capacitor.isNativePlatform(),
        configured: import.meta.env.VITE_APP_URL,
        current: window.location.origin,
    }
): string | null {
    if (!env.native) return env.current
    const raw = env.configured?.trim()
    if (!raw) return null
    try {
        const url = new URL(raw)
        if (url.protocol !== 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1') return null
        return url.origin
    } catch {
        return null
    }
}
