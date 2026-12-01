import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

const rpcMock = vi.hoisted(() => vi.fn())
const fromMock = vi.hoisted(() => vi.fn())

// The real SupabaseClient methods depend on `this`; these wrappers fail loudly
// unless the service calls them as methods.
vi.mock('../lib/supabase', () => {
    const client: Record<string, unknown> = {}
    client.rpc = function (this: unknown, ...args: unknown[]) {
        if (this !== client) throw new TypeError('supabase.rpc called without its client as this')
        return rpcMock(...args)
    }
    client.from = function (this: unknown, ...args: unknown[]) {
        if (this !== client) throw new TypeError('supabase.from called without its client as this')
        return fromMock(...args)
    }
    return { supabase: client }
})

import { agencyFleetCareApi } from './agencyFleetCareApi'
import { SubscriptionLimitError } from '../lib/subscriptionGuard'
import { UserFacingError } from '../utils/userFacingError'

const fuelInput = {
    truckId: 't-1',
    filledOn: '2026-11-10',
    litres: 40.5,
    pricePerLitre: 98.75,
    totalAmount: 3998.44,
    odometerKm: 120500,
    station: 'Pump 1',
    paymentMode: 'card' as const,
    receiptRef: null,
    idempotencyKey: 'fuel-1',
}
const tyreAddInput = { serialNo: 'SN-1', brand: 'MRF', size: '295/80R22.5', purchaseDate: '2026-10-01', cost: 12500, idempotencyKey: 'tyre-1' }
const eventInput = {
    tyreId: 'tyre-1',
    event: 'fit' as const,
    truckId: 't-1',
    position: 'FL',
    odometerKm: 1000,
    eventOn: '2026-11-10',
    notes: null,
    idempotencyKey: 'evt-1',
}

type PagedBuilder = { select: Mock; gte: Mock; lte: Mock; order: Mock; range: Mock }

/**
 * Chainable stand-in for a supabase read: select, filters and order return the builder, and
 * range(from, to) resolves the slice of rows it asks for, like the server does. Records every
 * filter and page request so tests can prove the pagination walked the whole table.
 */
function pagedBuilder(rows: unknown[], error: { message: string } | null = null) {
    const calls = { filters: [] as unknown[][], ranges: [] as [number, number][] }
    const builder: PagedBuilder = {
        select: vi.fn(),
        gte: vi.fn(),
        lte: vi.fn(),
        order: vi.fn(),
        range: vi.fn(),
    }
    builder.select.mockImplementation(() => builder)
    builder.order.mockImplementation(() => builder)
    builder.gte.mockImplementation((...args: unknown[]) => {
        calls.filters.push(['gte', ...args])
        return builder
    })
    builder.lte.mockImplementation((...args: unknown[]) => {
        calls.filters.push(['lte', ...args])
        return builder
    })
    builder.range.mockImplementation((from: number, to: number) => {
        calls.ranges.push([from, to])
        return Promise.resolve({ data: error ? null : rows.slice(from, to + 1), error })
    })
    return { builder, calls }
}

const fuelRows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
        id: `l-${i}`,
        truck_id: 't-1',
        filled_on: '2026-11-01',
        odometer_km: String(i),
        litres: '1',
        price_per_litre: '1',
        total_amount: '1',
    }))

describe('agencyFleetCareApi', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    describe('recordFuelLog', () => {
        it('sends the exact RPC arguments and returns a typed success', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, log_id: 'l-1', replay: false }, error: null })
            const result = await agencyFleetCareApi.recordFuelLog(fuelInput)
            expect(rpcMock).toHaveBeenCalledWith('agency_fuel_log_record', {
                p_truck_id: 't-1',
                p_filled_on: '2026-11-10',
                p_litres: 40.5,
                p_price_per_litre: 98.75,
                p_total_amount: 3998.44,
                p_odometer_km: 120500,
                p_station: 'Pump 1',
                p_payment_mode: 'card',
                p_receipt_ref: null,
                p_idempotency_key: 'fuel-1',
            })
            expect(result).toEqual({ ok: true, logId: 'l-1', replay: false })
        })

        it('includes the previous reading for odometer refusals', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'odometer_not_increasing', previous_km: 120000 }, error: null })
            const a = await agencyFleetCareApi.recordFuelLog(fuelInput)
            expect(a).toMatchObject({ ok: false, error: 'odometer_not_increasing', previousKm: 120000 })
            expect(a.ok === false && a.message).toContain('1,20,000 km')
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'odometer_jump_too_large', previous_km: 100000 }, error: null })
            const b = await agencyFleetCareApi.recordFuelLog(fuelInput)
            expect(b.ok === false && b.message).toMatch(/5,000 km/)
        })

        it.each([
            ['forbidden_scope', /fleet managers and finance/],
            ['idempotency_key_reused', /different details/],
            ['truck_not_found', /not found/],
            ['invalid_litres', /between 1 and 1,000/],
            ['invalid_price', /10,000/],
            ['invalid_payment_mode', /payment mode/],
            ['station_too_long', /120/],
        ])('maps %s to plain language', async (code, pattern) => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: code }, error: null })
            const result = await agencyFleetCareApi.recordFuelLog(fuelInput)
            expect(result).toMatchObject({ ok: false, error: code })
            expect(result.ok === false && result.message).toMatch(pattern)
        })

        it('maps an unknown refusal to the fallback message', async () => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: 'mystery' }, error: null })
            expect(await agencyFleetCareApi.recordFuelLog(fuelInput)).toEqual({ ok: false, error: 'unknown', message: 'Failed to save fuel log' })
        })

        it('rejects a success envelope without a log id', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true }, error: null })
            await expect(agencyFleetCareApi.recordFuelLog(fuelInput)).rejects.toThrow('Failed to save fuel log')
        })

        it('turns a subscription refusal into a SubscriptionLimitError', async () => {
            rpcMock.mockResolvedValue({
                data: null,
                error: { message: 'SB002 SUBSCRIPTION_READ_ONLY', code: 'SB002', details: null, hint: null },
            })
            const err = await agencyFleetCareApi.recordFuelLog(fuelInput).catch((e) => e)
            expect(err).toBeInstanceOf(SubscriptionLimitError)
        })

        it('redacts unapproved database text to the fallback', async () => {
            rpcMock.mockResolvedValue({ data: null, error: { message: 'relation "agency_fuel_logs" does not exist' } })
            const err = await agencyFleetCareApi.recordFuelLog(fuelInput).catch((e) => e)
            expect(err).toBeInstanceOf(UserFacingError)
            expect(err.message).toBe('Failed to save fuel log')
        })
    })

    describe('addTyre', () => {
        it('sends the exact RPC arguments and reports a replay', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, tyre_id: 'tyre-9', replay: true }, error: null })
            const result = await agencyFleetCareApi.addTyre(tyreAddInput)
            expect(rpcMock).toHaveBeenCalledWith('agency_tyre_add', {
                p_serial_no: 'SN-1',
                p_brand: 'MRF',
                p_size: '295/80R22.5',
                p_purchase_date: '2026-10-01',
                p_cost: 12500,
                p_idempotency_key: 'tyre-1',
            })
            expect(result).toEqual({ ok: true, tyreId: 'tyre-9', replay: true })
        })

        it('maps duplicate serials and bad fields to plain language', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'serial_exists' }, error: null })
            const dup = await agencyFleetCareApi.addTyre(tyreAddInput)
            expect(dup.ok === false && dup.message).toMatch(/already recorded/)
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'date_too_old' }, error: null })
            const old = await agencyFleetCareApi.addTyre(tyreAddInput)
            expect(old.ok === false && old.message).toMatch(/5 years/)
        })
    })

    describe('recordTyreEvent', () => {
        it('sends the exact RPC arguments and returns the new status', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, event_id: 'e-1', replay: false, status: 'fitted' }, error: null })
            const result = await agencyFleetCareApi.recordTyreEvent(eventInput)
            expect(rpcMock).toHaveBeenCalledWith('agency_tyre_event_record', {
                p_tyre_id: 'tyre-1',
                p_event: 'fit',
                p_truck_id: 't-1',
                p_position: 'FL',
                p_odometer_km: 1000,
                p_event_on: '2026-11-10',
                p_notes: null,
                p_idempotency_key: 'evt-1',
            })
            expect(result).toEqual({ ok: true, eventId: 'e-1', replay: false, status: 'fitted' })
        })

        it.each([
            ['tyre_already_fitted', /already fitted/],
            ['tyre_not_on_truck', /not fitted on that truck/],
            ['tyre_not_in_stock', /stock/],
            ['tyre_retired', /retired/],
            ['position_occupied', /Another tyre/],
            ['invalid_odometer', /odometer/],
            ['tyre_not_found', /not found/],
        ])('maps %s to plain language', async (code, pattern) => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: code }, error: null })
            const result = await agencyFleetCareApi.recordTyreEvent(eventInput)
            expect(result.ok === false && result.message).toMatch(pattern)
        })

        it('explains an odometer below the last tyre event with that reading', async () => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: 'odometer_before_last_event', last_km: 2500 }, error: null })
            const result = await agencyFleetCareApi.recordTyreEvent(eventInput)
            expect(result.ok === false && result.message).toContain('2,500 km')
        })
    })

    describe('retireTyre', () => {
        it('sends the version and returns the new version', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, replay: false, version: 4 }, error: null })
            expect(await agencyFleetCareApi.retireTyre({ tyreId: 'tyre-1', expectedVersion: 3 })).toEqual({ ok: true, replay: false, version: 4 })
            expect(rpcMock).toHaveBeenCalledWith('agency_tyre_retire', { p_tyre_id: 'tyre-1', p_expected_version: 3 })
        })

        it('reports a fitted tyre as a refusal', async () => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: 'tyre_fitted' }, error: null })
            const result = await agencyFleetCareApi.retireTyre({ tyreId: 'tyre-1', expectedVersion: 3 })
            expect(result.ok === false && result.message).toMatch(/Remove the tyre/)
        })
    })

    describe('reads', () => {
        it('lists fuel logs ordered by odometer and converts numeric strings', async () => {
            const { builder } = pagedBuilder([{ id: 'l-1', truck_id: 't-1', odometer_km: '1000', litres: '40.5', price_per_litre: '98', total_amount: '3969' }])
            fromMock.mockReturnValue(builder)
            const rows = await agencyFleetCareApi.listFuelLogs()
            expect(fromMock).toHaveBeenCalledWith('agency_fuel_logs')
            expect(builder.order).toHaveBeenNthCalledWith(1, 'odometer_km', { ascending: true })
            expect(builder.order).toHaveBeenNthCalledWith(2, 'id', { ascending: true })
            expect(rows[0]).toMatchObject({ odometer_km: 1000, litres: 40.5, price_per_litre: 98, total_amount: 3969 })
        })

        it('keeps the no-argument call unfiltered by date and reads every page', async () => {
            const { builder, calls } = pagedBuilder(fuelRows(2500))
            fromMock.mockReturnValue(builder)
            const rows = await agencyFleetCareApi.listFuelLogs()
            expect(calls.filters).toEqual([])
            expect(calls.ranges).toEqual([
                [0, 999],
                [1000, 1999],
                [2000, 2999],
            ])
            expect(rows).toHaveLength(2500)
            expect(new Set(rows.map((r) => r.id)).size).toBe(2500)
        })

        it('filters fuel logs by filled_on when a date range is given', async () => {
            const { builder, calls } = pagedBuilder(fuelRows(3))
            fromMock.mockReturnValue(builder)
            await agencyFleetCareApi.listFuelLogs({ from: '2026-10-01', to: '2026-11-30' })
            expect(calls.filters).toEqual([
                ['gte', 'filled_on', '2026-10-01'],
                ['lte', 'filled_on', '2026-11-30'],
            ])
        })

        it('reads one more page after a full page of 1,000 and stops on the short page', async () => {
            const { builder, calls } = pagedBuilder(fuelRows(1000))
            fromMock.mockReturnValue(builder)
            const rows = await agencyFleetCareApi.listFuelLogs({ from: '2026-10-01', to: '2026-11-30' })
            expect(calls.ranges).toEqual([
                [0, 999],
                [1000, 1999],
            ])
            expect(rows).toHaveLength(1000)
        })

        it('pages tyres and tyre events past the 1,000-row cap', async () => {
            const tyres = pagedBuilder(Array.from({ length: 1200 }, (_, i) => ({ id: `ty-${i}`, serial_no: `S${i}`, cost: '10', version: '1' })))
            fromMock.mockReturnValue(tyres.builder)
            expect(await agencyFleetCareApi.listTyres()).toHaveLength(1200)
            expect(tyres.calls.ranges).toEqual([
                [0, 999],
                [1000, 1999],
            ])

            const events = pagedBuilder(Array.from({ length: 1001 }, (_, i) => ({ id: `e-${i}`, odometer_km: null })))
            fromMock.mockReturnValue(events.builder)
            expect(await agencyFleetCareApi.listTyreEvents()).toHaveLength(1001)
            expect(events.calls.ranges.length).toBe(2)
        })

        it('fails with a plain message when a list cannot be read', async () => {
            const { builder } = pagedBuilder([], { message: 'permission denied' })
            fromMock.mockReturnValue(builder)
            await expect(agencyFleetCareApi.listTyres()).rejects.toThrow('Failed to load tyres')
        })
    })
})
