import { DRIVER_EN, DRIVER_HI, type DriverKey } from '../i18n/driver'
import { useLanguageStore, type Language } from '../stores/languageStore'

/**
 * Keyed text for the driver screens (#135). The language comes from the app's language store (the existing
 * English / Hindi toggle). Languages without a dictionary yet fall back to English.
 */
const DICTIONARIES: Partial<Record<Language, Record<DriverKey, string>>> = { hi: DRIVER_HI }

export function driverText(language: Language, key: DriverKey): string {
  return DICTIONARIES[language]?.[key] ?? DRIVER_EN[key]
}

/** Text in the language chosen right now; for toasts and other code outside render. */
export function driverTextNow(key: DriverKey): string {
  return driverText(useLanguageStore.getState().language, key)
}
