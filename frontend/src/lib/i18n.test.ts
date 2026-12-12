import { afterEach, describe, expect, it } from 'vitest'
import { DRIVER_EN, DRIVER_HI, type DriverKey } from '../i18n/driver'
import { driverText, driverTextNow } from './i18n'
import { useLanguageStore } from '../stores/languageStore'

describe('driver text (#135)', () => {
  afterEach(() => useLanguageStore.setState({ language: 'en' }))

  it('has a non-empty Hindi line for every English key', () => {
    for (const key of Object.keys(DRIVER_EN) as DriverKey[]) {
      expect(DRIVER_HI[key]?.trim(), key).toBeTruthy()
    }
    expect(Object.keys(DRIVER_HI).sort()).toEqual(Object.keys(DRIVER_EN).sort())
  })

  it('picks Hindi or English, and falls back to English for languages without a dictionary', () => {
    expect(driverText('hi', 'trip.title')).toBe('चालू ट्रिप')
    expect(driverText('en', 'trip.title')).toBe('Active Trip')
    expect(driverText('gu', 'trip.title')).toBe('Active Trip')
  })

  it('reads the language chosen right now for toasts', () => {
    useLanguageStore.setState({ language: 'hi' })
    expect(driverTextNow('earn.toastSubmitted')).toBe('निकासी अनुरोध भेज दिया!')
  })
})
