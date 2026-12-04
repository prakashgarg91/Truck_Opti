import { beforeEach, describe, expect, it, vi } from 'vitest'
import supabaseApiSource from './supabaseApi.ts?raw'

// Driver reads must name their columns. Bank account, IFSC, UPI, PAN, licence number and Aadhaar last 4 are
// column-locked for the API roles (migration 20261204040000). The signed-in driver reads them only through
// driver_own_sensitive_profile(). See evidence/launch/p1-5-sensitive-fields-plan.md, steps M0.2 and M2.

const h = vi.hoisted(() => {
    const selects: string[] = []
    const rpcs: string[] = []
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
    const rpc = vi.fn((name: string) => {
        rpcs.push(name)
        return Promise.resolve({
            data: [{ driver_id: 'd-1', aadhaar_last4: '4321', pan_number: 'ABCDE1234F', license_number: 'DL01', bank_account: '5010', ifsc_code: 'HDFC0001234', upi_id: 'r@okhdfc' }],
            error: null,
        })
    })
    return { selects, rpcs, rpc, from: vi.fn(() => builder()) }
})

vi.mock('../lib/supabase', () => ({ supabase: { from: h.from, rpc: h.rpc } }))

import { DRIVER_PUBLIC_COLUMNS, driverSupabaseApi } from './supabaseApi'

const SENSITIVE = ['bank_account', 'ifsc_code', 'upi_id', 'pan_number', 'license_number', 'aadhaar_last4']

describe('driver column lists', () => {
    beforeEach(() => {
        h.selects.length = 0
        h.rpcs.length = 0
        h.from.mockClear()
        h.rpc.mockClear()
    })

    it('the public list excludes every sensitive driver column', () => {
        for (const column of SENSITIVE) {
            expect(DRIVER_PUBLIC_COLUMNS).not.toContain(column)
        }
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

    it('getOwnProfileByUserId reads public columns, then the sensitive fields from the owner RPC', async () => {
        const profile = await driverSupabaseApi.getOwnProfileByUserId('user-1')
        const cols = h.selects[0]
        expect(cols).not.toContain('*')
        for (const column of SENSITIVE) expect(cols).not.toContain(column)
        expect(h.rpcs).toEqual(['driver_own_sensitive_profile'])
        expect(profile).toMatchObject({
            id: 'd-1',
            pan_number: 'ABCDE1234F',
            aadhaar_last4: '4321',
            license_number: 'DL01',
            bank_account: '5010',
            ifsc_code: 'HDFC0001234',
            upi_id: 'r@okhdfc',
        })
    })

    it('getOwnProfileByUserId does not call the RPC when the user has no driver row', async () => {
        h.from.mockImplementationOnce(() => {
            const b: Record<string, unknown> = {}
            b.select = () => b
            b.eq = () => b
            b.maybeSingle = () => Promise.resolve({ data: null, error: null })
            return b
        })
        const profile = await driverSupabaseApi.getOwnProfileByUserId('user-2')
        expect(profile).toBeNull()
        expect(h.rpcs).toEqual([])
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
