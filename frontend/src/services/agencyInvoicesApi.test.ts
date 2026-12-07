import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpcMock = vi.hoisted(() => vi.fn())
const fromMock = vi.hoisted(() => vi.fn())

// Fail loudly unless the service calls the client methods with the client as `this`.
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

import {
    agencyInvoicesApi,
    CANCEL_ERROR_MESSAGES,
    ISSUE_ERROR_MESSAGES,
    PAYMENT_ERROR_MESSAGES,
    REVERSE_ERROR_MESSAGES,
} from './agencyInvoicesApi'
import { UserFacingError } from '../utils/userFacingError'

const issueInput = {
    clientId: 'c-1',
    lines: [{ description: 'Freight Pune to Delhi', quantity: 2.5, ratePaise: 150000 }],
    supplierState: '27',
    placeOfSupplyState: '07',
    gstRatePct: 12,
    reverseCharge: false,
    roundOff: true,
    idempotencyKey: 'k-1',
}
const payInput = {
    invoiceId: 'i-1', amountPaise: 12345, method: 'upi' as const, reference: 'UTR1',
    receivedOn: '2026-11-10', expectedVersion: 1, idempotencyKey: 'k-2',
}

function mockOrdered(rows: unknown[], error: unknown = null) {
    const order = vi.fn().mockResolvedValue({ data: rows, error })
    const eq = vi.fn().mockReturnValue({ order })
    const select = vi.fn().mockReturnValue({ order, eq })
    fromMock.mockReturnValue({ select })
    return { select, order, eq }
}

/** A paged read: select -> order -> order -> range(from, to). Each range call pops the next page. */
function mockPaged(pages: unknown[][], error: unknown = null) {
    const range = vi.fn()
    for (const page of pages) range.mockResolvedValueOnce({ data: page, error })
    const chain: Record<string, unknown> = {}
    chain.order = vi.fn().mockReturnValue(chain)
    chain.range = range
    const select = vi.fn().mockReturnValue(chain)
    fromMock.mockReturnValue({ select })
    return { select, order: chain.order as ReturnType<typeof vi.fn>, range }
}

describe('agencyInvoicesApi', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    describe('listInvoiceableGrs', () => {
        it('keeps delivered and receipt-confirmed GRs and maps each to its order client', async () => {
            const tables: Record<string, unknown[]> = {
                agency_consignments: [
                    { id: 'g-1', order_id: 'o-1', gr_number: 'AGY/1', status: 'delivered' },
                    { id: 'g-2', order_id: 'o-2', gr_number: 'AGY/2', status: 'receipt_confirmed' },
                    { id: 'g-3', order_id: 'o-1', gr_number: 'AGY/3', status: 'in_transit' },
                    { id: 'g-4', order_id: 'o-missing', gr_number: 'AGY/4', status: 'delivered' },
                    { id: 'g-5', order_id: 'o-1', gr_number: 'AGY/5', status: 'disputed' },
                ],
                agency_orders: [
                    { id: 'o-1', agreement_id: 'ag-1' },
                    { id: 'o-2', agreement_id: 'ag-2' },
                ],
            }
            fromMock.mockImplementation((table: string) => {
                const chain: Record<string, unknown> = {}
                chain.order = vi.fn().mockReturnValue(chain)
                chain.range = vi.fn().mockResolvedValue({ data: tables[table] ?? [], error: null })
                return { select: vi.fn().mockReturnValue(chain) }
            })
            expect(await agencyInvoicesApi.listInvoiceableGrs()).toEqual([
                { consignmentId: 'g-1', grNumber: 'AGY/1', status: 'delivered', clientId: 'ag-1' },
                { consignmentId: 'g-2', grNumber: 'AGY/2', status: 'receipt_confirmed', clientId: 'ag-2' },
            ])
        })

        it('MONEY-19: reads every page of GRs and orders, so an older delivered GR past the first 1000 rows still shows', async () => {
            const newerGrs = Array.from({ length: 1000 }, (_, i) => ({
                id: `g-new-${i}`, order_id: `o-new-${i}`, gr_number: `AGY/N${i}`, status: 'in_transit',
            }))
            const newerOrders = Array.from({ length: 1000 }, (_, i) => ({ id: `o-new-${i}`, agreement_id: 'ag-1' }))
            const pages: Record<string, unknown[][]> = {
                agency_consignments: [newerGrs, [{ id: 'g-old', order_id: 'o-old', gr_number: 'AGY/OLD', status: 'delivered' }]],
                agency_orders: [newerOrders, [{ id: 'o-old', agreement_id: 'ag-9' }]],
            }
            const ranges: Record<string, ReturnType<typeof vi.fn>> = {}
            fromMock.mockImplementation((table: string) => {
                const chain: Record<string, unknown> = {}
                chain.order = vi.fn().mockReturnValue(chain)
                if (!ranges[table]) {
                    const range = vi.fn()
                    for (const page of pages[table] ?? [[]]) range.mockResolvedValueOnce({ data: page, error: null })
                    ranges[table] = range
                }
                chain.range = ranges[table]
                return { select: vi.fn().mockReturnValue(chain) }
            })
            expect(await agencyInvoicesApi.listInvoiceableGrs()).toEqual([
                { consignmentId: 'g-old', grNumber: 'AGY/OLD', status: 'delivered', clientId: 'ag-9' },
            ])
            expect(ranges.agency_consignments).toHaveBeenNthCalledWith(2, 1000, 1999)
            expect(ranges.agency_orders).toHaveBeenNthCalledWith(2, 1000, 1999)
        })

        it('throws the fallback when a read fails', async () => {
            mockPaged([[]], { message: 'raw detail' })
            await expect(agencyInvoicesApi.listInvoiceableGrs()).rejects.toThrow('Failed to load GRs')
        })
    })

    describe('listCodCollections (MONEY-14)', () => {
        it('reads the COD receipts of one consignment, oldest first', async () => {
            const rows = [{ id: 'k-1', amount_paise: 50000, mode: 'cash', collected_on: '2026-11-12', deposit_id: null }]
            const { select, eq, order } = mockOrdered(rows)
            expect(await agencyInvoicesApi.listCodCollections('g-9')).toEqual(rows)
            expect(fromMock).toHaveBeenCalledWith('agency_consignment_collections')
            expect(select).toHaveBeenCalledWith('id,amount_paise,mode,collected_on,deposit_id')
            expect(eq).toHaveBeenCalledWith('consignment_id', 'g-9')
            expect(order).toHaveBeenCalledWith('collected_on', { ascending: true })
        })

        it('throws the fallback when the read fails', async () => {
            mockOrdered([], { message: 'raw' })
            await expect(agencyInvoicesApi.listCodCollections('g-9')).rejects.toThrow('Failed to load COD collections')
        })
    })

    describe('issueInvoice', () => {
        it('sends the exact RPC arguments with snake_case lines and returns the number', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, invoice_id: 'i-1', invoice_number: 'INV/26-27/000001' }, error: null })
            const result = await agencyInvoicesApi.issueInvoice(issueInput)
            expect(rpcMock).toHaveBeenCalledWith('agency_invoice_issue', {
                p_client_id: 'c-1',
                p_lines: [{ description: 'Freight Pune to Delhi', quantity: 2.5, rate_paise: 150000 }],
                p_supplier_state: '27',
                p_place_of_supply_state: '07',
                p_gst_rate_pct: 12,
                p_reverse_charge: false,
                p_round_off: true,
                p_idempotency_key: 'k-1',
            })
            expect(result).toEqual({ ok: true, invoiceId: 'i-1', invoiceNumber: 'INV/26-27/000001', replay: false, gst: null })
        })

        it('returns the GST the server derived and whether it overrode the request', async () => {
            rpcMock.mockResolvedValue({
                data: { ok: true, invoice_id: 'i-2', invoice_number: 'INV/26-27/000002', gst_rate_pct: 5, reverse_charge: true, gst_overridden: true },
                error: null,
            })
            const result = await agencyInvoicesApi.issueInvoice(issueInput)
            expect(result).toMatchObject({ ok: true, gst: { ratePct: 5, reverseCharge: true, overridden: true } })
        })

        it('marks a replay as a typed success', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, replay: true, invoice_id: 'i-1', invoice_number: 'N' }, error: null })
            expect(await agencyInvoicesApi.issueInvoice(issueInput)).toMatchObject({ ok: true, replay: true, gst: null })
        })

        it('returns invalid_line with the server problems', async () => {
            rpcMock.mockResolvedValue({
                data: { ok: false, error: 'invalid_line', problems: [{ index: 1, message: 'Quantity must be greater than zero.' }, { x: 1 }] },
                error: null,
            })
            expect(await agencyInvoicesApi.issueInvoice(issueInput)).toMatchObject({
                ok: false, error: 'invalid_line', problems: [{ index: 1, message: 'Quantity must be greater than zero.' }],
            })
        })

        it.each(Object.keys(ISSUE_ERROR_MESSAGES))('maps %s to a plain message', async (code) => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: code }, error: null })
            const result = await agencyInvoicesApi.issueInvoice(issueInput)
            expect(result).toMatchObject({ ok: false, error: code })
            expect(result.ok === false && result.message).toBe(ISSUE_ERROR_MESSAGES[code as keyof typeof ISSUE_ERROR_MESSAGES])
        })

        it('maps an unknown refusal to the fallback', async () => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: 'mystery' }, error: null })
            expect(await agencyInvoicesApi.issueInvoice(issueInput)).toEqual({
                ok: false, error: 'unknown', message: 'Failed to issue invoice', problems: [],
            })
        })

        it('surfaces approved exceptions and redacts everything else', async () => {
            rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'Agency approval is required.' } })
            await expect(agencyInvoicesApi.issueInvoice(issueInput)).rejects.toThrow('Agency approval is required.')
            rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'relation "x" does not exist' } })
            const err = await agencyInvoicesApi.issueInvoice(issueInput).catch((e) => e)
            expect(err).toBeInstanceOf(UserFacingError)
            expect(err.message).toBe('Failed to issue invoice')
        })

        it('rejects a malformed success envelope', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true }, error: null })
            await expect(agencyInvoicesApi.issueInvoice(issueInput)).rejects.toThrow('Failed to issue invoice')
        })
    })

    describe('recordPayment', () => {
        it('sends the exact RPC arguments and returns the new balance state', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, paid_paise: 12345, status: 'partly_paid', version: 2 }, error: null })
            const result = await agencyInvoicesApi.recordPayment(payInput)
            expect(rpcMock).toHaveBeenCalledWith('agency_invoice_record_payment', {
                p_invoice_id: 'i-1',
                p_amount_paise: 12345,
                p_method: 'upi',
                p_reference: 'UTR1',
                p_received_on: '2026-11-10',
                p_expected_version: 1,
                p_idempotency_key: 'k-2',
                p_tds_paise: 0,
            })
            expect(result).toEqual({ ok: true, paidPaise: 12345, status: 'partly_paid', version: 2, replay: false })
        })

        it('sends the TDS as p_tds_paise when given, and the cash amount is unchanged', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, paid_paise: 15000, status: 'partly_paid', version: 2 }, error: null })
            await agencyInvoicesApi.recordPayment({ ...payInput, amountPaise: 12000, tdsPaise: 3000 })
            expect(rpcMock.mock.calls[0][1]).toMatchObject({ p_amount_paise: 12000, p_tds_paise: 3000 })
        })

        it('maps the TDS refusals to their plain messages and keeps the outstanding amount', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'tds_exceeds_balance', outstanding_paise: 500 }, error: null })
            expect(await agencyInvoicesApi.recordPayment(payInput)).toEqual({
                ok: false,
                error: 'tds_exceeds_balance',
                message: 'The TDS is more than the outstanding balance.',
                outstandingPaise: 500,
            })
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'invalid_tds' }, error: null })
            expect(await agencyInvoicesApi.recordPayment(payInput)).toMatchObject({ ok: false, error: 'invalid_tds' })
        })

        it('reads tds_paise with the invoice list and the payment rows', async () => {
            const { select } = mockPaged([[]])
            await agencyInvoicesApi.listInvoices()
            expect(String(select.mock.calls[0][0])).toContain('tds_paise')
            // MONEY-5 review: the supplier name and address stored at issue, for reprints.
            expect(String(select.mock.calls[0][0])).toContain('supplier_legal_name')
            expect(String(select.mock.calls[0][0])).toContain('supplier_address')
            const { select: paymentSelect } = mockOrdered([])
            await agencyInvoicesApi.getInvoiceDetail('i-1')
            expect(String(paymentSelect.mock.calls.at(-1)?.[0])).toContain('tds_paise')
        })

        it('returns overpayment with the outstanding amount and version_conflict with the current version', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'overpayment', outstanding_paise: 500 }, error: null })
            expect(await agencyInvoicesApi.recordPayment(payInput)).toMatchObject({ ok: false, error: 'overpayment', outstandingPaise: 500 })
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'version_conflict', current_version: 5 }, error: null })
            expect(await agencyInvoicesApi.recordPayment(payInput)).toMatchObject({ ok: false, error: 'version_conflict', currentVersion: 5 })
        })

        it.each(Object.keys(PAYMENT_ERROR_MESSAGES))('maps %s to a plain message', async (code) => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: code }, error: null })
            const result = await agencyInvoicesApi.recordPayment(payInput)
            expect(result).toMatchObject({ ok: false, error: code })
            expect(result.ok === false && result.message).toBe(PAYMENT_ERROR_MESSAGES[code as keyof typeof PAYMENT_ERROR_MESSAGES])
        })

        it('maps unknown and rejects a malformed success', async () => {
            rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'mystery' }, error: null })
            expect(await agencyInvoicesApi.recordPayment(payInput)).toEqual({ ok: false, error: 'unknown', message: 'Failed to record payment' })
            rpcMock.mockResolvedValueOnce({ data: { ok: true, paid_paise: 1, status: 'bogus', version: 2 }, error: null })
            await expect(agencyInvoicesApi.recordPayment(payInput)).rejects.toThrow('Failed to record payment')
        })
    })

    describe('cancelInvoice', () => {
        it('cancels with the expected version and reason', async () => {
            rpcMock.mockResolvedValue({ data: { ok: true, status: 'cancelled', version: 2 }, error: null })
            expect(await agencyInvoicesApi.cancelInvoice('i-1', 1, 'Wrong client')).toEqual({ ok: true, version: 2 })
            expect(rpcMock).toHaveBeenCalledWith('agency_invoice_cancel', { p_invoice_id: 'i-1', p_expected_version: 1, p_reason: 'Wrong client' })
        })

        it.each(Object.keys(CANCEL_ERROR_MESSAGES))('maps %s to a plain message', async (code) => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: code, current_version: 3 }, error: null })
            const result = await agencyInvoicesApi.cancelInvoice('i-1', 1, 'x')
            expect(result).toMatchObject({ ok: false, error: code, currentVersion: 3 })
            expect(result.ok === false && result.message).toBe(CANCEL_ERROR_MESSAGES[code as keyof typeof CANCEL_ERROR_MESSAGES])
        })

        it('maps unknown to the fallback', async () => {
            rpcMock.mockResolvedValue({ data: { ok: false, error: 'mystery' }, error: null })
            expect(await agencyInvoicesApi.cancelInvoice('i-1', 1, 'x')).toEqual({ ok: false, error: 'unknown', message: 'Failed to cancel invoice' })
        })
    })

    describe('reads', () => {
        it('lists invoices newest first', async () => {
            const { order } = mockPaged([[{ id: 'i-1' }]])
            expect(await agencyInvoicesApi.listInvoices()).toEqual([{ id: 'i-1' }])
            expect(fromMock).toHaveBeenCalledWith('agency_invoices')
            expect(order).toHaveBeenCalledWith('created_at', { ascending: false })
            expect(order).toHaveBeenCalledWith('id', { ascending: true })
        })

        it('reads every invoice page so the per-response cap cannot truncate totals', async () => {
            const full = Array.from({ length: 1000 }, (_, i) => ({ id: `a-${i}` }))
            const { range } = mockPaged([full, [{ id: 'last' }]])
            const rows = await agencyInvoicesApi.listInvoices()
            expect(rows).toHaveLength(1001)
            expect(range).toHaveBeenNthCalledWith(1, 0, 999)
            expect(range).toHaveBeenNthCalledWith(2, 1000, 1999)
            expect(range).toHaveBeenCalledTimes(2)
        })

        it('loads lines and payments filtered by invoice', async () => {
            const { eq } = mockOrdered([])
            expect(await agencyInvoicesApi.getInvoiceDetail('i-1')).toEqual({ lines: [], payments: [] })
            expect(fromMock).toHaveBeenCalledWith('agency_invoice_lines')
            expect(fromMock).toHaveBeenCalledWith('agency_invoice_payments')
            expect(eq).toHaveBeenCalledWith('invoice_id', 'i-1')
        })

        it('with the client id, also reads the client bill-to address (MONEY-5)', async () => {
            fromMock.mockImplementation((table: string) => {
                const rows =
                    table === 'agency_client_sites'
                        ? [
                              { site_kind: 'ship_to', status: 'active', address_line: 'Dock 4', city: 'Nashik', state: 'Maharashtra', pincode: '422001' },
                              { site_kind: 'bill_to', status: 'inactive', address_line: 'Old office', city: 'Pune', state: 'Maharashtra', pincode: '411002' },
                              { site_kind: 'bill_to', status: 'active', address_line: '5 MG Road', city: 'Delhi', state: 'Delhi', pincode: '110001' },
                          ]
                        : []
                const order = vi.fn().mockResolvedValue({ data: rows, error: null })
                const eq = vi.fn().mockReturnValue({ order })
                return { select: vi.fn().mockReturnValue({ order, eq }) }
            })
            const detail = await agencyInvoicesApi.getInvoiceDetail('i-1', 'c-1')
            expect(fromMock).toHaveBeenCalledWith('agency_client_sites')
            expect(detail.billTo).toBe('5 MG Road, Delhi, Delhi 110001')
        })

        it('a failed bill-to read does not fail the invoice detail', async () => {
            fromMock.mockImplementation((table: string) => {
                const order = vi.fn().mockResolvedValue(table === 'agency_client_sites' ? { data: null, error: { message: 'x' } } : { data: [], error: null })
                const eq = vi.fn().mockReturnValue({ order })
                return { select: vi.fn().mockReturnValue({ order, eq }) }
            })
            expect(await agencyInvoicesApi.getInvoiceDetail('i-1', 'c-1')).toEqual({ lines: [], payments: [], billTo: null })
        })

        it('lists clients and throws the fallback when a read fails', async () => {
            mockOrdered([{ id: 'c-1', client_name: 'A', status: 'active', payment_terms_days: 30 }])
            expect(await agencyInvoicesApi.listClients()).toHaveLength(1)
            expect(fromMock).toHaveBeenCalledWith('agency_client_agreements')
            mockPaged([[]], { message: 'raw detail' })
            await expect(agencyInvoicesApi.listInvoices()).rejects.toThrow('Failed to load invoices')
        })
    })
})

describe('agencyInvoicesApi GST treatment (issue #71)', () => {
    beforeEach(() => {
        rpcMock.mockReset()
    })

    it('reads the GST treatment and GSTIN from the owner or finance read command', async () => {
        rpcMock.mockResolvedValue({
            data: {
                ok: true, legal_name: 'Test Transport', gstin: '27ABCDE1234F1Z5', state: 'Maharashtra',
                gst_treatment: 'forward_18_itc', sac_code: '9965', confirmed: true, confirmed_at: '2026-12-01T00:00:00Z',
            },
            error: null,
        })
        const settings = await agencyInvoicesApi.getGstSettings()
        expect(rpcMock).toHaveBeenCalledWith('agency_gst_treatment_read', {})
        expect(settings).toEqual({
            legalName: 'Test Transport', gstin: '27ABCDE1234F1Z5', state: 'Maharashtra',
            treatment: 'forward_18_itc', sacCode: '9965', confirmed: true, confirmedAt: '2026-12-01T00:00:00Z',
            address: null,
        })
    })

    it('joins the stored business address for the printed invoice (MONEY-5)', async () => {
        rpcMock.mockResolvedValue({
            data: {
                ok: true, legal_name: 'Test Transport', gstin: null, state: null, gst_treatment: 'rcm_5', sac_code: '9965',
                confirmed: true, confirmed_at: null, address: ' 12 Ring Road ', city: 'Pune', pincode: '411001',
            },
            error: null,
        })
        expect((await agencyInvoicesApi.getGstSettings()).address).toBe('12 Ring Road, Pune 411001')
    })

    it('throws the fallback when the read is refused or malformed', async () => {
        rpcMock.mockResolvedValue({ data: { ok: false, error: 'not_found' }, error: null })
        await expect(agencyInvoicesApi.getGstSettings()).rejects.toThrow('Failed to load the GST treatment')
    })

    it('confirms the treatment with the exact arguments and returns the stamped acknowledgement', async () => {
        rpcMock.mockResolvedValue({
            data: { ok: true, gst_treatment: 'rcm_5', sac_code: '9965', confirmed_at: '2026-12-04T10:00:00Z' },
            error: null,
        })
        const result = await agencyInvoicesApi.confirmGstTreatment({ treatment: 'rcm_5', sacCode: '9965' })
        expect(rpcMock).toHaveBeenCalledWith('agency_gst_treatment_confirm', { p_treatment: 'rcm_5', p_sac_code: '9965' })
        expect(result).toEqual({ ok: true, confirmed: { treatment: 'rcm_5', sacCode: '9965', confirmedAt: '2026-12-04T10:00:00Z' } })
    })

    it('maps a typed refusal and an unknown one', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'gstin_required_for_forward_charge' }, error: null })
        const noGstin = await agencyInvoicesApi.confirmGstTreatment({ treatment: 'forward_18_itc', sacCode: '9965' })
        expect(noGstin.ok === false && noGstin.error).toBe('gstin_required_for_forward_charge')
        expect(noGstin.ok === false && noGstin.message).toContain('GSTIN')
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'invalid_sac_code' }, error: null })
        expect(await agencyInvoicesApi.confirmGstTreatment({ treatment: 'rcm_5', sacCode: '1' })).toEqual({
            ok: false, error: 'invalid_sac_code', message: 'The SAC code must be 4 to 8 digits.',
        })
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'something_else' }, error: null })
        expect(await agencyInvoicesApi.confirmGstTreatment({ treatment: 'rcm_5', sacCode: '9965' })).toEqual({
            ok: false, error: 'unknown', message: 'Failed to save the GST treatment',
        })
    })

    it('carries the not-confirmed refusal of issue with its plain message', () => {
        expect(ISSUE_ERROR_MESSAGES.gst_treatment_not_confirmed).toContain('Confirm your GST treatment')
        expect(ISSUE_ERROR_MESSAGES.gstin_required_for_forward_charge).toContain('GSTIN')
    })
})

describe('agencyInvoicesApi state codes from GSTINs (MONEY-2)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('names the GSTIN state in a supplier or place of supply mismatch', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'supplier_state_mismatch', expected_state: '27' }, error: null })
        const supplier = await agencyInvoicesApi.issueInvoice(issueInput)
        expect(supplier.ok === false && supplier.error).toBe('supplier_state_mismatch')
        expect(supplier.ok === false && supplier.message).toBe('The supplier state must be 27, the state in your GSTIN. Nothing was saved.')
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'place_of_supply_mismatch', expected_state: '07' }, error: null })
        const place = await agencyInvoicesApi.issueInvoice(issueInput)
        expect(place.ok === false && place.message).toBe('The place of supply must be 07, the state in the client GSTIN. Nothing was saved.')
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'place_of_supply_mismatch', expected_state: 'x<' }, error: null })
        const odd = await agencyInvoicesApi.issueInvoice(issueInput)
        expect(odd.ok === false && odd.message).toBe(ISSUE_ERROR_MESSAGES.place_of_supply_mismatch)
    })
})

describe('agencyInvoicesApi consignment link', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('sends p_consignment_id only when a consignment is given', async () => {
        rpcMock.mockResolvedValue({ data: { ok: true, invoice_id: 'i-1', invoice_number: 'N' }, error: null })
        await agencyInvoicesApi.issueInvoice({ ...issueInput, consignmentId: 'g-1' })
        expect(rpcMock).toHaveBeenLastCalledWith('agency_invoice_issue', expect.objectContaining({ p_consignment_id: 'g-1', p_idempotency_key: 'k-1' }))
        await agencyInvoicesApi.issueInvoice(issueInput)
        expect(Object.keys(rpcMock.mock.calls[1][1])).not.toContain('p_consignment_id')
        await agencyInvoicesApi.issueInvoice({ ...issueInput, consignmentId: null })
        expect(Object.keys(rpcMock.mock.calls[2][1])).not.toContain('p_consignment_id')
    })

    it('maps consignment_already_invoiced to a typed refusal carrying the existing invoice', async () => {
        rpcMock.mockResolvedValue({ data: { ok: false, error: 'consignment_already_invoiced', invoice_id: 'i-9', invoice_number: 'INV/26-27/000009' }, error: null })
        const result = await agencyInvoicesApi.issueInvoice({ ...issueInput, consignmentId: 'g-1' })
        expect(result).toEqual({
            ok: false,
            error: 'consignment_already_invoiced',
            message: ISSUE_ERROR_MESSAGES.consignment_already_invoiced,
            problems: [],
            invoiceId: 'i-9',
            invoiceNumber: 'INV/26-27/000009',
        })
    })

    it('maps consignment_not_found to its message without invoice fields', async () => {
        rpcMock.mockResolvedValue({ data: { ok: false, error: 'consignment_not_found', invoice_id: 'leak' }, error: null })
        const result = await agencyInvoicesApi.issueInvoice({ ...issueInput, consignmentId: 'g-1' })
        expect(result).toEqual({ ok: false, error: 'consignment_not_found', message: ISSUE_ERROR_MESSAGES.consignment_not_found, problems: [] })
    })

    it('ignores a non-string invoice id on an already-invoiced refusal', async () => {
        rpcMock.mockResolvedValue({ data: { ok: false, error: 'consignment_already_invoiced', invoice_id: 42 }, error: null })
        const result = await agencyInvoicesApi.issueInvoice({ ...issueInput, consignmentId: 'g-1' })
        expect(result.ok === false && result.invoiceId).toBeUndefined()
    })

    it('reads consignment_id with the invoice list columns', async () => {
        const { select } = mockPaged([[]])
        await agencyInvoicesApi.listInvoices()
        expect(String(select.mock.calls[0][0])).toContain('consignment_id')
    })
})

describe('agencyInvoicesApi reverse a receipt (MONEY-4)', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    const reverseInput = { paymentId: 'p-1', expectedVersion: 3, reason: '  Entered twice  ', idempotencyKey: 'k-r' }

    it('sends the exact RPC arguments with a trimmed reason and returns the new invoice state', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: true, paid_paise: 0, status: 'issued', version: 4, replay: false }, error: null })
        expect(await agencyInvoicesApi.reversePayment(reverseInput)).toEqual({ ok: true, paidPaise: 0, status: 'issued', version: 4, replay: false })
        expect(rpcMock).toHaveBeenCalledWith('agency_invoice_payment_reverse', {
            p_payment_id: 'p-1',
            p_expected_version: 3,
            p_reason: 'Entered twice',
            p_idempotency_key: 'k-r',
        })
    })

    it.each(Object.keys(REVERSE_ERROR_MESSAGES))('maps %s to a plain message', async (code) => {
        rpcMock.mockResolvedValue({ data: { ok: false, error: code, current_version: 7 }, error: null })
        const result = await agencyInvoicesApi.reversePayment(reverseInput)
        expect(result).toMatchObject({ ok: false, error: code, currentVersion: 7 })
        expect(result.ok === false && result.message).toBe(REVERSE_ERROR_MESSAGES[code as keyof typeof REVERSE_ERROR_MESSAGES])
    })

    it('maps unknown to the fallback, redacts raw database text and rejects a malformed success', async () => {
        rpcMock.mockResolvedValueOnce({ data: { ok: false, error: 'mystery' }, error: null })
        expect(await agencyInvoicesApi.reversePayment(reverseInput)).toEqual({ ok: false, error: 'unknown', message: 'Failed to reverse payment' })
        rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'Your access scope does not allow this action.' } })
        await expect(agencyInvoicesApi.reversePayment(reverseInput)).rejects.toThrow(new UserFacingError('Your access scope does not allow this action.'))
        rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'new row violates check constraint "x"' } })
        await expect(agencyInvoicesApi.reversePayment(reverseInput)).rejects.toThrow(new UserFacingError('Failed to reverse payment'))
        rpcMock.mockResolvedValueOnce({ data: { ok: true, paid_paise: 0, status: 'bogus', version: 4 }, error: null })
        await expect(agencyInvoicesApi.reversePayment(reverseInput)).rejects.toThrow('Failed to reverse payment')
    })

    it('reads the reversal link and reason with the payment rows', async () => {
        const { select } = mockOrdered([])
        await agencyInvoicesApi.getInvoiceDetail('i-1')
        const cols = String(select.mock.calls.at(-1)?.[0])
        expect(cols).toContain('reverses_payment_id')
        expect(cols).toContain('reversal_reason')
    })
})
