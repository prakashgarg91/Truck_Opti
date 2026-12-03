import { describe, expect, it } from 'vitest'
import { publicWebOrigin } from './publicOrigin'

describe('publicWebOrigin', () => {
    it('uses the current site on the web', () => {
        expect(publicWebOrigin({ native: false, configured: 'https://app.truckopti.in', current: 'https://truckopti-pilot.pages.dev' })).toBe(
            'https://truckopti-pilot.pages.dev'
        )
    })

    it('uses the configured website, not localhost, in the Android app', () => {
        expect(publicWebOrigin({ native: true, configured: ' https://app.truckopti.in/ ', current: 'https://localhost' })).toBe(
            'https://app.truckopti.in'
        )
    })

    it('refuses in the Android app when no usable https website is configured', () => {
        for (const configured of [undefined, '', 'not a url', 'http://app.truckopti.in', 'https://localhost', 'http://localhost:5173']) {
            expect(publicWebOrigin({ native: true, configured, current: 'https://localhost' })).toBeNull()
        }
    })
})
