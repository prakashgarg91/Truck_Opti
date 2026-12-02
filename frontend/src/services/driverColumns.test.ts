import { beforeEach, describe, expect, it, vi } from 'vitest'
import supabaseApiSource from './supabaseApi.ts?raw'

// Driver reads must name their columns. Bank account, IFSC, UPI, PAN, licence number and Aadhaar last 4 are
// only selected by the owner profile read (which masks them in the UI). See
// evidence/launch/p1-5-sensitive-fields-plan.md, step M0.2.

const h = vi.hoisted(() => {
    const selects: string[] = []
    const builder = (): Record<string, unknown> => {
        const b: Record<string, unknown> = {}
        const settle = () => Promise.resolve({ data: { id: 'd-1' }, error: null })
        b.select = (cols: string) => { selects.push(cols); return b }
        b.eq = () => b
        b.update = () => b
        b.insert = () => b
        b.maybeSingle = settle
        b.single = settle
        return b
    }
    return { selects, from: vi.fn(() => builder()) }
})

vi.mock('../lib/supabase', () => ({ supabase: { from: h.from } }))

import { DRIVER_OWNER_PROFILE_COLUMNS, DRIVER_PUBLIC_COLUMNS, driverSupabaseApi } from './supabaseApi'

const SENSITIVE = ['bank_account', 'ifsc_code', 'upi_id', 'pan_number', 'license_number', 'aadhaar_last4']

describe('driver column lists', () => {
    beforeEach(() => {
        h.selects.length = 0
        h.from.mockClear()
    })

    it('the public list excludes every sensitive driver column', () => {
        for (const column of SENSITIVE) {
            expect(DRIVER_PUBLIC_COLUMNS).not.toContain(column)
        }
    })

    it('the owner profile list adds only the payout and licence columns its screen uses', () => {
        const extra = DRIVER_OWNER_PROFILE_COLUMNS.filter((c) => !(DRIVER_PUBLIC_COLUMNS as readonly string[]).includes(c))
        expect(extra.sort()).toEqual(['bank_account', 'ifsc_code', 'license_number', 'upi_id'])
        expect(DRIVER_OWNER_PROFILE_COLUMNS).not.toContain('pan_number')
        expect(DRIVER_OWNER_PROFILE_COLUMNS).not.toContain('aadhaar_last4')
    })

    it('getByUserId (dashboard and trip screens) selects explicit public columns only', async () => {
        await driverSupabaseApi.getByUserId('user-1')
        const cols = h.selects[0]
        expect(cols).not.toContain('*')
        for (const column of SENSITIVE) expect(cols).not.toContain(column)
        expect(cols.split(', ')).toEqual([...DRIVER_PUBLIC_COLUMNS])
    })

    it('getById and the approve, reject and suspend writes return public columns only', async () => {
        await driverSupabaseApi.getById('d-1')
        await driverSupabaseApi.approve('d-1', null)
        await driverSupabaseApi.reject('d-1', 'docs unclear')
        await driverSupabaseApi.suspend('d-1')
        expect(h.selects).toHaveLength(4)
        for (const cols of h.selects) {
            expect(cols).not.toContain('*')
            for (const column of SENSITIVE) expect(cols).not.toContain(column)
        }
    })

    it('getOwnProfileByUserId selects the owner columns, without PAN or Aadhaar', async () => {
        await driverSupabaseApi.getOwnProfileByUserId('user-1')
        const cols = h.selects[0]
        expect(cols).not.toContain('*')
        expect(cols).toContain('bank_account')
        expect(cols).toContain('ifsc_code')
        expect(cols).toContain('upi_id')
        expect(cols).toContain('license_number')
        expect(cols).not.toContain('pan_number')
        expect(cols).not.toContain('aadhaar_last4')
    })

    it('no query on the drivers table in supabaseApi.ts uses select(\'*\')', () => {
        const blocks = supabaseApiSource.split("from('").slice(1)
        const driverBlocks = blocks.filter((b) => b.startsWith("drivers')"))
        expect(driverBlocks.length).toBeGreaterThanOrEqual(6)
        for (const block of driverBlocks) {
            // A block runs from one from(' call to the next, so it covers that query's chained calls only.
            expect(block).not.toMatch(/\.select\('\*'\)/)
        }
    })
})
