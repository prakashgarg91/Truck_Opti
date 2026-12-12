import { useCallback } from 'react'
import { driverText } from '../lib/i18n'
import type { DriverKey } from '../i18n/driver'
import { useLanguageStore } from '../stores/languageStore'

/** t(key) for the driver screens; re-renders when the driver switches English / Hindi (#135). */
export function useDriverText(): (key: DriverKey) => string {
  const language = useLanguageStore((s) => s.language)
  return useCallback((key: DriverKey) => driverText(language, key), [language])
}
