import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpcMock = vi.hoisted(() => vi.fn())
const fromMock = vi.hoisted(() => vi.fn())

// The real SupabaseClient methods depend on `this`; a detached call crashes in the
// browser. These wrappers fail loudly unless the service calls them as methods.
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

import { agencyConsignmentsApi, TRACKING_LINK_NO_ORIGIN, trackingLinkUrl } from './agencyConsignmentsApi'
import { UserFacingError } from '../utils/userFacingError'

function mockOrdered(rows: unknown[], error: unknown = null) {
    const order = vi.fn().mockResolvedValue({ data: rows, error })
    const eq = vi.fn().mockReturnValue({ order })
    const select = vi.fn().mockReturnValue({ order, eq })
    fromMock.mockReturnValue({ select })
    return { select, order, eq }
}

const eventInput = { consignmentId: 'c-1', event: 'pickup_scanned' as const, expectedVersion: 1, idempotencyKey: 'k-1' }

describe('agencyConsignmentsApi', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    describe('createConsignment', () => {
        it('sends the exact RPC arguments and returns the typed success', async () => {
            rpcMock.mockResolvedValue({
                data: { ok: true, consignment_id: 'c-1', gr_number: 'AGY/2026-27/000001', status: 'created', version: 1 },
                error: null,
            })
            const result = await agencyConsignmentsApi.createConsignment('o-1', 'k-1')
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_create', { p_order_id: 'o-1', p_idempotency_key: 'k-1' })
            expect(result).toEqual({ ok: true, replay: false, consignmentId: 'c-1', grNumber: 'AGY/2026-27/000001', status: 'created', version: 1 })
        })

        it('flags a replay', async () => {
            rpcMock.mockResolvedValue({
                data: { ok: true, replay: true, consignment_id: 'c-1', gr_number: 'G', status: 'created', version: 1 },
                error: null,
            })
            expect(await agencyConsignmentsApi.createConsignment('o-1', 'k-1')).toMatchObject({ ok: true, replay: true })
        })

        it.each([
            ['forbidden_scope', /role does not allow/],
            ['key_too_long', /Reload the page/],
            ['order_not_found', /could not be found/],
            ['order_cancelled', /cancelled/],
            ['consignment_exists', /already exists/],
            ['idempotency_key_reused', /already used/],
        ])('maps %s to plain language', async (code, pattern) => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: code }, error: null })
            const result = await agencyConsignmentsApi.createConsignment('o-1', 'k-1')
            expect(result).toMatchObject({ ok: false, error: code })
            expect(result.ok === false && result.message).toMatch(pattern)
        })

        it('maps an unknown refusal to the fallback message', async () => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: 'mystery' }, error: null })
            expect(await agencyConsignmentsApi.createConsignment('o-1', 'k-1')).toEqual({
                ok: false, error: 'unknown', message: 'Failed to create GR',
            })
        })

        it('surfaces approved exceptions, redacts the rest and rejects malformed envelopes', async () => {
            rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'Agency approval is required.' } })
            await expect(agencyConsignmentsApi.createConsignment('o-1', 'k')).rejects.toThrow('Agency approval is required.')
            rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'relation "x" does not exist' } })
            const err = await agencyConsignmentsApi.createConsignment('o-1', 'k').catch((e) => e)
            expect(err).toBeInstanceOf(UserFacingError)
            expect(err.message).toBe('Failed to create GR')
            rpcMock.mockResolvedValueOnce({ data: { ok: true, consignment_id: 'c-1' }, error: null })
            await expect(agencyConsignmentsApi.createConsignment('o-1', 'k')).rejects.toThrow('Failed to create GR')
        })
    })

    describe('recordEvent', () => {
        it('sends the exact RPC arguments with a null note by default', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, status: 'picked_up', version: 2 }, error: null })
            const result = await agencyConsignmentsApi.recordEvent(eventInput)
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_event', {
                p_consignment_id: 'c-1',
                p_event: 'pickup_scanned',
                p_expected_version: 1,
                p_idempotency_key: 'k-1',
                p_note: null,
            })
            expect(result).toEqual({ ok: true, replay: false, status: 'picked_up', version: 2 })
        })

        it('passes a note through', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, status: 'disputed', version: 3 }, error: null })
            await agencyConsignmentsApi.recordEvent({ ...eventInput, event: 'dispute_raised', note: 'Damaged' })
            expect(rpcMock.mock.calls[0][1]).toMatchObject({ p_event: 'dispute_raised', p_note: 'Damaged' })
        })

        it('returns version_conflict with the current version', async () => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: 'version_conflict', current_version: 5 }, error: null })
            expect(await agencyConsignmentsApi.recordEvent(eventInput)).toMatchObject({
                ok: false, error: 'version_conflict', currentVersion: 5, message: 'This consignment changed. Reload to continue.',
            })
        })

        it.each([
            ['illegal_transition', /not allowed at this stage/],
            ['not_found', /could not be found/],
            ['unknown_event', /not recognised/],
            ['note_too_long', /500 characters/],
            ['forbidden_scope', /role does not allow/],
            ['idempotency_key_reused', /already used/],
        ])('maps %s to plain language', async (code, pattern) => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: code }, error: null })
            const result = await agencyConsignmentsApi.recordEvent(eventInput)
            expect(result).toMatchObject({ ok: false, error: code })
            expect(result.ok === false && result.message).toMatch(pattern)
        })

        it('rejects a malformed success envelope and an unknown status', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: true, status: 'weird', version: 2 }, error: null })
            await expect(agencyConsignmentsApi.recordEvent(eventInput)).rejects.toThrow('Failed to update the delivery')
        })
    })

    describe('getQrToken', () => {
        it('returns the token', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, qr_token: 'tok' }, error: null })
            expect(await agencyConsignmentsApi.getQrToken('c-1')).toEqual({ ok: true, token: 'tok' })
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_qr', { p_consignment_id: 'c-1' })
        })

        it('returns forbidden_scope and not_found as typed refusals', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'forbidden_scope' }, error: null })
            expect(await agencyConsignmentsApi.getQrToken('c-1')).toMatchObject({ ok: false, error: 'forbidden_scope' })
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'not_found' }, error: null })
            expect(await agencyConsignmentsApi.getQrToken('c-1')).toMatchObject({ ok: false, error: 'not_found' })
        })

        it('rejects a success envelope without a token', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true }, error: null })
            await expect(agencyConsignmentsApi.getQrToken('c-1')).rejects.toThrow('Failed to load the QR code')
        })
    })

    describe('reads', () => {
        it('lists orders and consignments from their tables without the QR token column', async () => {
            const { select } = mockOrdered([{ id: 'o-1' }])
            expect(await agencyConsignmentsApi.listOrders()).toEqual([{ id: 'o-1' }])
            expect(fromMock).toHaveBeenCalledWith('agency_orders')
            await agencyConsignmentsApi.listConsignments()
            expect(fromMock).toHaveBeenCalledWith('agency_consignments')
            expect(select.mock.calls[1][0]).not.toContain('qr_token')
        })

        it('filters events by consignment', async () => {
            const { eq } = mockOrdered([{ id: 'e-1' }])
            expect(await agencyConsignmentsApi.listEvents('c-1')).toEqual([{ id: 'e-1' }])
            expect(fromMock).toHaveBeenCalledWith('agency_consignment_events')
            expect(eq).toHaveBeenCalledWith('consignment_id', 'c-1')
        })

        it('throws the fallback when a read fails', async () => {
            mockOrdered([], { message: 'raw detail' })
            await expect(agencyConsignmentsApi.listConsignments()).rejects.toThrow('Failed to load consignments')
        })
    })

    describe('listOrderRoutes', () => {
        it('joins client name and pickup and drop labels by id from flat reads', async () => {
            const tables: Record<string, unknown[]> = {
                agency_orders: [
                    { id: 'o-1', agreement_id: 'ag-1' },
                    { id: 'o-2', agreement_id: 'ag-x' },
                ],
                agency_client_agreements: [{ id: 'ag-1', client_name: 'Sri Balaji Transport' }],
                agency_client_sites: [
                    { id: 's-1', label: 'Pune Depot' },
                    { id: 's-2', label: 'Delhi Store' },
                ],
                agency_order_lines: [
                    { order_id: 'o-1', pickup_site_id: 's-1', drop_site_id: 's-2' },
                    { order_id: 'o-1', pickup_site_id: 's-1', drop_site_id: null },
                ],
            }
            fromMock.mockImplementation((table: string) => {
                const rows = tables[table] ?? []
                const order = vi.fn().mockResolvedValue({ data: rows, error: null })
                return { select: vi.fn().mockReturnValue({ order }) }
            })
            expect(await agencyConsignmentsApi.listOrderRoutes()).toEqual([
                { orderId: 'o-1', clientName: 'Sri Balaji Transport', pickupLabels: ['Pune Depot'], dropLabels: ['Delhi Store'] },
                { orderId: 'o-2', clientName: null, pickupLabels: [], dropLabels: [] },
            ])
            expect(fromMock).toHaveBeenCalledWith('agency_order_lines')
        })

        it('throws the fallback when one of the reads fails', async () => {
            fromMock.mockImplementation((table: string) => {
                const order = vi.fn().mockResolvedValue(
                    table === 'agency_client_sites' ? { data: null, error: { message: 'raw detail' } } : { data: [], error: null }
                )
                return { select: vi.fn().mockReturnValue({ order }) }
            })
            await expect(agencyConsignmentsApi.listOrderRoutes()).rejects.toThrow('Failed to load routes')
        })
    })

    describe('goods invoices', () => {
        const savedRow = (over: Record<string, unknown> = {}) => ({
            consignment_id: 'c-1', position: 1, invoice_number: 'INV-1', invoice_date: '2026-11-30',
            invoice_value: 62500.5, eway_bill_number: '123456789012', packages: 12, ...over,
        })

        // Paged reads: select().order()...range(from, to). Each table answers from its row list by range.
        const rangeCalls: Array<[string, number, number]> = []
        const orderCalls: Array<[string, string]> = []
        function mockTables(tables: Record<string, { data: unknown; error: unknown }>) {
            fromMock.mockImplementation((table: string) => {
                const answer = tables[table] ?? { data: [], error: null }
                const builder: Record<string, unknown> = {}
                builder.order = vi.fn((col: string) => {
                    orderCalls.push([table, col])
                    return builder
                })
                builder.range = vi.fn(async (from: number, to: number) => {
                    rangeCalls.push([table, from, to])
                    return Array.isArray(answer.data) ? { data: answer.data.slice(from, to + 1), error: answer.error } : answer
                })
                return { select: vi.fn().mockReturnValue(builder) }
            })
        }

        beforeEach(() => {
            rangeCalls.length = 0
            orderCalls.length = 0
        })

        it('reads every page in a fixed order, past the 1,000-row API limit', async () => {
            const many = Array.from({ length: 2100 }, (_, i) =>
                savedRow({ consignment_id: `c-${Math.floor(i / 50)}`, position: (i % 50) + 1, invoice_number: `N-${i}` })
            )
            mockTables({
                agency_consignments: { data: [{ id: 'c-0', goods_revision: 1 }], error: null },
                agency_consignment_goods_invoices: { data: many, error: null },
            })
            const r = await agencyConsignmentsApi.listGoodsInvoices()
            const total = [...r.invoices.values()].reduce((n, list) => n + list.length, 0)
            expect(total).toBe(2100)
            expect(r.invoices.get('c-41')?.length).toBe(50)
            expect(rangeCalls.filter(([t]) => t === 'agency_consignment_goods_invoices').map(([, f, to]) => [f, to])).toEqual([
                [0, 999],
                [1000, 1999],
                [2000, 2999],
            ])
            expect(orderCalls.filter(([t]) => t === 'agency_consignment_goods_invoices').map(([, c]) => c).slice(0, 2)).toEqual([
                'consignment_id',
                'position',
            ])
        })

        it('reads one LR with its revision and status for the editor', async () => {
            rpcMock.mockResolvedValue({
                data: { ok: true, revision: 4, status: 'in_transit', invoices: [{ invoice_number: 'A', invoice_date: null, invoice_value: 10, eway_bill_number: null, packages: 2 }] },
                error: null,
            })
            expect(await agencyConsignmentsApi.readGoodsInvoices('c-1')).toEqual({
                ok: true, revision: 4, status: 'in_transit',
                invoices: [{ invoiceNumber: 'A', invoiceDate: null, invoiceValue: 10, ewayBillNumber: null, packages: 2 }],
            })
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_goods_invoices_read', { p_consignment_id: 'c-1' })
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'not_found' }, error: null })
            expect(await agencyConsignmentsApi.readGoodsInvoices('c-1')).toMatchObject({ ok: false, error: 'not_found' })
            rpcMock.mockResolvedValueOnce({ data: { ok: true, revision: 4, status: 'lost', invoices: [] }, error: null })
            await expect(agencyConsignmentsApi.readGoodsInvoices('c-1')).rejects.toThrow('Failed to load invoices')
        })

        it('groups invoices by consignment in position order and reads each revision', async () => {
            mockTables({
                agency_consignments: { data: [{ id: 'c-1', goods_revision: 2 }, { id: 'c-2', goods_revision: 0 }], error: null },
                agency_consignment_goods_invoices: {
                    data: [savedRow({ position: 2, invoice_number: 'INV-2', invoice_value: '18000.00', eway_bill_number: null, packages: null, invoice_date: null }), savedRow()],
                    error: null,
                },
            })
            const r = await agencyConsignmentsApi.listGoodsInvoices()
            expect(r.revisions.get('c-1')).toBe(2)
            expect(r.revisions.get('c-2')).toBe(0)
            expect(r.invoices.get('c-1')?.map((i) => i.invoiceNumber)).toEqual(['INV-1', 'INV-2'])
            expect(r.invoices.get('c-1')?.[1]).toEqual({ invoiceNumber: 'INV-2', invoiceDate: null, invoiceValue: 18000, ewayBillNumber: null, packages: null })
            expect(r.invoices.has('c-2')).toBe(false)
        })

        it('throws the fallback when a read fails or a row has an unexpected shape', async () => {
            mockTables({ agency_consignment_goods_invoices: { data: null, error: { message: 'relation does not exist' } } })
            await expect(agencyConsignmentsApi.listGoodsInvoices()).rejects.toThrow('Failed to load invoices')
            mockTables({
                agency_consignments: { data: [], error: null },
                agency_consignment_goods_invoices: { data: [savedRow({ eway_bill_number: '12' })], error: null },
            })
            await expect(agencyConsignmentsApi.listGoodsInvoices()).rejects.toThrow('Failed to load invoices')
        })

        it('sends the list in database shape with the expected revision', async () => {
            rpcMock.mockResolvedValue({
                data: { ok: true, revision: 3, invoices: [{ invoice_number: 'INV-1', invoice_date: null, invoice_value: 18000, eway_bill_number: null, packages: null }] },
                error: null,
            })
            const invoice = { invoiceNumber: 'INV-1', invoiceDate: null, invoiceValue: 18000, ewayBillNumber: null, packages: null }
            const r = await agencyConsignmentsApi.setGoodsInvoices({ consignmentId: 'c-1', invoices: [invoice], expectedRevision: 2 })
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_set_goods_invoices', {
                p_consignment_id: 'c-1',
                p_invoices: [{ invoice_number: 'INV-1', invoice_date: null, invoice_value: 18000, eway_bill_number: null, packages: null }],
                p_expected_revision: 2,
            })
            expect(r).toEqual({ ok: true, revision: 3, invoices: [invoice] })
        })

        it('#138: reads valid-until when present and sends it only when recorded', async () => {
            mockTables({
                agency_consignments: { data: [{ id: 'c-1', goods_revision: 4 }], error: null },
                agency_consignment_goods_invoices: {
                    data: [savedRow({ eway_valid_until: '2026-12-13T18:29:00+00:00' }), savedRow({ position: 2, invoice_number: 'INV-2', eway_bill_number: null, eway_valid_until: null })],
                    error: null,
                },
            })
            const list = await agencyConsignmentsApi.listGoodsInvoices()
            expect(list.invoices.get('c-1')?.[0].ewayValidUntil).toBe('2026-12-13T18:29:00+00:00')
            expect('ewayValidUntil' in (list.invoices.get('c-1')?.[1] ?? {})).toBe(false)

            rpcMock.mockResolvedValue({ data: { ok: true, revision: 5, invoices: [] }, error: null })
            const base = { invoiceNumber: 'INV-1', invoiceDate: null, invoiceValue: 1, ewayBillNumber: '123456789012', packages: null }
            await agencyConsignmentsApi.setGoodsInvoices({
                consignmentId: 'c-1',
                invoices: [{ ...base, ewayValidUntil: '2026-12-13T23:59:00+05:30' }, { ...base, invoiceNumber: 'INV-2', ewayBillNumber: null }],
                expectedRevision: 4,
            })
            const sent = (rpcMock.mock.calls.at(-1)?.[1] as { p_invoices: Record<string, unknown>[] }).p_invoices
            expect(sent[0].eway_valid_until).toBe('2026-12-13T23:59:00+05:30')
            expect('eway_valid_until' in sent[1]).toBe(false)
        })

        it('#138: still lists invoices from a database without the validity column', async () => {
            const selects: string[] = []
            fromMock.mockImplementation((table: string) => {
                const builder: Record<string, unknown> = {}
                let cols = ''
                builder.order = vi.fn(() => builder)
                builder.range = vi.fn(async () => {
                    if (table === 'agency_consignments') return { data: [{ id: 'c-1', goods_revision: 1 }], error: null }
                    if (cols.includes('eway_valid_until')) return { data: null, error: { code: '42703', message: 'column does not exist' } }
                    return { data: [savedRow()], error: null }
                })
                return {
                    select: vi.fn((c: string) => {
                        cols = c
                        selects.push(`${table}:${c}`)
                        return builder
                    }),
                }
            })
            const list = await agencyConsignmentsApi.listGoodsInvoices()
            expect(list.invoices.get('c-1')?.[0].invoiceNumber).toBe('INV-1')
            expect(selects.filter((x) => x.startsWith('agency_consignment_goods_invoices')).length).toBe(2)
        })

        it.each([
            [{ ok: false, error: 'invalid_invoice', index: 2, field: 'eway_bill_number' }, 'Invoice 2: an e-way bill number has 12 digits.'],
            [{ ok: false, error: 'duplicate_invoice', index: 3, field: 'invoice_number' }, 'Invoice 3: this invoice number is already on this LR.'],
            [{ ok: false, error: 'duplicate_eway_bill', index: 2, field: 'eway_bill_number' }, 'Invoice 2: this e-way bill number is already on this LR.'],
            [{ ok: false, error: 'invoices_locked' }, 'Invoices are locked once the consignment is delivered.'],
            [{ ok: false, error: 'too_many_invoices' }, 'An LR can carry up to 50 invoices.'],
            [{ ok: false, error: 'something_new' }, 'Failed to save the invoices'],
        ])('maps refusal %o to a plain message', async (data, message) => {
            rpcMock.mockResolvedValue({ data, error: null })
            const r = await agencyConsignmentsApi.setGoodsInvoices({ consignmentId: 'c-1', invoices: [], expectedRevision: 0 })
            expect(r.ok).toBe(false)
            if (!r.ok) expect(r.message).toBe(message)
        })

        it('passes the current revision on a conflict and rejects a malformed success', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'version_conflict', current_revision: 5 }, error: null })
            expect(await agencyConsignmentsApi.setGoodsInvoices({ consignmentId: 'c-1', invoices: [], expectedRevision: 0 })).toMatchObject({
                ok: false, error: 'version_conflict', currentRevision: 5,
            })
            rpcMock.mockResolvedValueOnce({ data: { ok: true, revision: 1, invoices: [{ invoice_number: 'A', invoice_value: 'x' }] }, error: null })
            await expect(agencyConsignmentsApi.setGoodsInvoices({ consignmentId: 'c-1', invoices: [], expectedRevision: 0 })).rejects.toBeInstanceOf(UserFacingError)
        })
    })

    describe('getTrackingLinkToken', () => {
        it('calls the link command and returns a well-formed token', async () => {
            const token = 'e'.repeat(64)
            rpcMock.mockResolvedValue({ data: { ok: true, tracking_token: token }, error: null })
            expect(await agencyConsignmentsApi.getTrackingLinkToken('c-1')).toEqual({ ok: true, token })
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_tracking_link', { p_consignment_id: 'c-1' })
        })

        it('maps a refusal to its message and rejects a malformed token', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'forbidden_scope' }, error: null })
            const refused = await agencyConsignmentsApi.getTrackingLinkToken('c-1')
            expect(refused.ok).toBe(false)
            rpcMock.mockResolvedValueOnce({ data: { ok: true, tracking_token: 'short' }, error: null })
            await expect(agencyConsignmentsApi.getTrackingLinkToken('c-1')).rejects.toBeInstanceOf(UserFacingError)
        })

        it('builds the link on the given site without a double slash', () => {
            expect(trackingLinkUrl('f'.repeat(64), 'https://www.truckopti.in/')).toBe(`https://www.truckopti.in/t/${'f'.repeat(64)}`)
        })

        it('refuses to build a link when there is no public website address', () => {
            expect(() => trackingLinkUrl('f'.repeat(64), null)).toThrow(TRACKING_LINK_NO_ORIGIN)
        })
    })
    describe('recordDelivery', () => {
        const input = {
            consignmentId: 'c-1', expectedVersion: 3, idempotencyKey: 'k-9', receivedBy: 'Suresh Kumar',
            condition: 'damaged' as const, note: '2 cartons wet', deliveryCode: '0427',
        }

        it('sends every field and returns the new state with the code result', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, status: 'delivered', version: 4, code_confirmed: true }, error: null })
            expect(await agencyConsignmentsApi.recordDelivery(input)).toEqual({
                ok: true, replay: false, status: 'delivered', version: 4, codeConfirmed: true,
            })
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_record_delivery', {
                p_consignment_id: 'c-1', p_expected_version: 3, p_idempotency_key: 'k-9', p_received_by: 'Suresh Kumar',
                p_condition: 'damaged', p_note: '2 cartons wet', p_delivery_code: '0427',
            })
        })

        it('sends nulls when no note or code was given', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, status: 'delivered', version: 4, code_confirmed: false }, error: null })
            await agencyConsignmentsApi.recordDelivery({ ...input, condition: 'good', note: undefined, deliveryCode: undefined })
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_record_delivery', expect.objectContaining({ p_note: null, p_delivery_code: null }))
        })

        it('says how many tries are left after a wrong code', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'code_incorrect', attempts_remaining: 4 }, error: null })
            const wrong = await agencyConsignmentsApi.recordDelivery(input)
            expect(wrong).toMatchObject({ ok: false, error: 'code_incorrect', attemptsRemaining: 4 })
            if (!wrong.ok) expect(wrong.message).toMatch(/ 4 tries left\.$/)
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'code_incorrect', attempts_remaining: 1 }, error: null })
            const last = await agencyConsignmentsApi.recordDelivery(input)
            if (!last.ok) expect(last.message).toMatch(/ 1 try left\.$/)
        })

        it('passes the current version on a conflict and rejects a malformed success', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'version_conflict', current_version: 5 }, error: null })
            expect(await agencyConsignmentsApi.recordDelivery(input)).toMatchObject({ ok: false, error: 'version_conflict', currentVersion: 5 })
            rpcMock.mockResolvedValueOnce({ data: { ok: true, status: 'delivered', version: 4 }, error: null })
            await expect(agencyConsignmentsApi.recordDelivery(input)).rejects.toBeInstanceOf(UserFacingError)
        })
    })

    describe('getDeliveryProof', () => {
        const proof = {
            ok: true, gr_number: 'AGY/2026-27/000123', status: 'delivered', created_at: '2026-12-01T04:30:00Z',
            agency: { company_name: 'Alpha Transport Pvt Ltd', gstin: null, city: 'Delhi' }, order: null,
            pickups: [], drops: [], invoices: [], delivery: null,
            events: [{ status: 'delivered', at: '2026-12-03T10:35:00Z' }],
        }

        it('reads the snapshot for the given LR', async () => {
            rpcMock.mockResolvedValue({ data: proof, error: null })
            const r = await agencyConsignmentsApi.getDeliveryProof('c-1')
            expect(r.ok).toBe(true)
            if (r.ok) expect(r.proof.grNumber).toBe('AGY/2026-27/000123')
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_delivery_proof', { p_consignment_id: 'c-1' })
        })

        it('maps a refusal and rejects a malformed snapshot', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'not_found' }, error: null })
            expect((await agencyConsignmentsApi.getDeliveryProof('c-1')).ok).toBe(false)
            rpcMock.mockResolvedValueOnce({ data: { ...proof, status: 'lost' }, error: null })
            await expect(agencyConsignmentsApi.getDeliveryProof('c-1')).rejects.toBeInstanceOf(UserFacingError)
        })
    })
    describe('getGrPrint (OPS-11)', () => {
        const env = {
            ok: true, gr_number: 'AGY/2026-27/000123', status: 'created', created_at: '2026-12-09T05:30:00Z',
            agency: { company_name: 'Alpha Transport Pvt Ltd', gstin: null, city: 'Delhi' }, consignor: null,
            consignee_name: null, pickups: [], drops: [], invoices: [], cartons: [], freight_terms: 'paid',
            cod_amount_paise: 0, vehicles: [{ vehicle_number: 'DL01AB1234', vehicle_type: 'eicher_14ft', driver_name: 'Ramesh Kumar' }],
        }

        it('reads what the GR prints for the given LR', async () => {
            rpcMock.mockResolvedValue({ data: env, error: null })
            const r = await agencyConsignmentsApi.getGrPrint('c-1')
            expect(r.ok && r.print.vehicles[0].vehicleNumber).toBe('DL01AB1234')
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_gr_print', { p_consignment_id: 'c-1' })
        })

        it('maps a refusal and rejects a malformed read', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'forbidden_scope' }, error: null })
            expect(await agencyConsignmentsApi.getGrPrint('c-1')).toMatchObject({ ok: false, error: 'forbidden_scope' })
            rpcMock.mockResolvedValueOnce({ data: { ...env, vehicles: 'one' }, error: null })
            await expect(agencyConsignmentsApi.getGrPrint('c-1')).rejects.toBeInstanceOf(UserFacingError)
        })
    })
    describe('cartons', () => {
        const env = {
            ok: true, revision: 3, status: 'created', gr_number: 'AGY/2026-27/000001', agency_name: 'Alpha Transport Pvt Ltd',
            client_name: null, pickups: [], drops: [],
            cartons: [{ description: 'Fans', carton_count: 2, weight_kg: 8.5, length_cm: null, width_cm: null, height_cm: null }],
        }
        const line = { description: 'Fans', count: 2, weightKg: 8.5, lengthCm: null, widthCm: null, heightCm: null }

        it('reads one LR\'s cartons and rejects a malformed read', async () => {
            rpcMock.mockResolvedValueOnce({ data: env, error: null })
            const r = await agencyConsignmentsApi.readCartons('c-1')
            expect(r.ok && r.read.lines).toEqual([line])
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_cartons_read', { p_consignment_id: 'c-1' })
            rpcMock.mockResolvedValueOnce({ data: { ...env, status: 'lost' }, error: null })
            await expect(agencyConsignmentsApi.readCartons('c-1')).rejects.toBeInstanceOf(UserFacingError)
        })

        it('saves every field against the revision and returns the saved lines', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, revision: 4, cartons: env.cartons }, error: null })
            expect(await agencyConsignmentsApi.setCartons({ consignmentId: 'c-1', lines: [line], expectedRevision: 3 })).toEqual({
                ok: true, revision: 4, lines: [line],
            })
            expect(rpcMock).toHaveBeenCalledWith('agency_consignment_set_cartons', {
                p_consignment_id: 'c-1',
                p_cartons: [{ description: 'Fans', carton_count: 2, weight_kg: 8.5, length_cm: null, width_cm: null, height_cm: null }],
                p_expected_revision: 3,
            })
        })

        it('names the line and field of a refused line, and passes the revision on a conflict', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'invalid_carton', index: 2, field: 'size' }, error: null })
            const bad = await agencyConsignmentsApi.setCartons({ consignmentId: 'c-1', lines: [], expectedRevision: 3 })
            expect(bad).toMatchObject({ ok: false, error: 'invalid_carton', index: 2, field: 'size' })
            if (!bad.ok) expect(bad.message).toBe('Line 2: enter length, width and height together, or leave all three empty.')
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'version_conflict', current_revision: 5 }, error: null })
            expect(await agencyConsignmentsApi.setCartons({ consignmentId: 'c-1', lines: [], expectedRevision: 3 })).toMatchObject({
                ok: false, error: 'version_conflict', currentRevision: 5,
            })
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'cartons_locked' }, error: null })
            const locked = await agencyConsignmentsApi.setCartons({ consignmentId: 'c-1', lines: [], expectedRevision: 3 })
            if (!locked.ok) expect(locked.message).toMatch(/before the truck leaves/)
        })
    })
})
