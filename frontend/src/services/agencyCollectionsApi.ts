import { supabase } from '../lib/supabase'
import { UserFacingError } from '../utils/userFacingError'
import { codErrorMessage } from '../lib/codCollections'

/**
 * Freight terms, COD collections and deposits (#70). Every write is a SECURITY DEFINER command in
 * 20261208030000_cod_collections.sql; the reads are RLS-scoped (dispatcher, fleet manager, finance).
 * The platform records these figures only. It does not take, hold or move money.
 */

type Envelope = { ok?: unknown; error?: unknown; [key: string]: unknown }

export interface CollectionRow {
    id: string
    consignment_id: string
    amount_paise: number
    mode: string
    collected_on: string
    reference: string | null
    deposit_id: string | null
    created_at: string
}

export interface ReconciliationRow {
    consignment_id: string
    gr_number: string
    status: string
    freight_terms: string
    expected_paise: number
    collected_paise: number
    deposited_paise: number
    variance_paise: number
}

export type Refusal = { ok: false; error: string; message: string }

export type SetTermsResult = { ok: true; version: number } | (Refusal & { currentVersion?: number })
export type RecordCollectionResult = { ok: true; collectionId: string; replay: boolean } | Refusal
export type DepositResult = { ok: true; depositId: string; replay: boolean } | Refusal
export type ReconciliationResult = { ok: true; rows: ReconciliationRow[] } | Refusal

type RpcClient = {
    rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: unknown } | null }>
}

async function callRpc(name: string, args: Record<string, unknown>, fallback: string): Promise<Envelope> {
    // Call as a method: the client's rpc() relies on `this`; a detached call crashes.
    const client = supabase as unknown as RpcClient
    const { data, error } = await client.rpc(name, args)
    if (error) throw new UserFacingError(fallback)
    const envelope = (Array.isArray(data) ? data[0] : data) as Envelope | null | undefined
    if (!envelope || typeof envelope.ok !== 'boolean') throw new UserFacingError(fallback)
    return envelope
}

function refusal(envelope: Envelope, fallback: string): Refusal {
    const code = typeof envelope.error === 'string' ? envelope.error : 'unknown'
    return { ok: false, error: code, message: codErrorMessage(code, fallback) }
}

function asNumber(value: unknown): number {
    const n = typeof value === 'string' ? Number(value) : value
    return typeof n === 'number' && Number.isFinite(n) ? n : 0
}

/** Freight terms and COD, saved at the LR version the caller last read. Refused once picked up. */
export async function setFreightTerms(input: {
    consignmentId: string
    terms: string
    codAmountPaise: number
    expectedVersion: number
}): Promise<SetTermsResult> {
    const fallback = 'Failed to save the freight terms'
    const envelope = await callRpc(
        'agency_consignment_set_freight_terms',
        {
            p_consignment_id: input.consignmentId,
            p_terms: input.terms,
            p_cod_amount_paise: input.codAmountPaise,
            p_expected_version: input.expectedVersion,
        },
        fallback
    )
    if (envelope.ok === true) {
        if (typeof envelope.version === 'number') return { ok: true, version: envelope.version }
        throw new UserFacingError(fallback)
    }
    const refused = refusal(envelope, fallback)
    return typeof envelope.current_version === 'number' ? { ...refused, currentVersion: envelope.current_version } : refused
}

/** Records one cash or UPI receipt from the consignee. The key makes a retry return the same row. */
export async function recordCollection(input: {
    consignmentId: string
    amountPaise: number
    mode: string
    collectedOn: string
    reference: string | null
    idempotencyKey: string
}): Promise<RecordCollectionResult> {
    const fallback = 'Failed to record the collection'
    const envelope = await callRpc(
        'agency_consignment_collection_record',
        {
            p_consignment_id: input.consignmentId,
            p_amount_paise: input.amountPaise,
            p_mode: input.mode,
            p_collected_on: input.collectedOn,
            p_reference: input.reference,
            p_idempotency_key: input.idempotencyKey,
        },
        fallback
    )
    if (envelope.ok === true) {
        if (typeof envelope.collection_id === 'string') {
            return { ok: true, collectionId: envelope.collection_id, replay: envelope.replay === true }
        }
        throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
}

/** Hands the ticked collections over to the company. The amount must equal their total exactly. */
export async function depositCollections(input: {
    collectionIds: readonly string[]
    depositedPaise: number
    depositedOn: string
    reference: string | null
    idempotencyKey: string
}): Promise<DepositResult> {
    const fallback = 'Failed to record the deposit'
    const envelope = await callRpc(
        'agency_collection_deposit',
        {
            p_collection_ids: [...input.collectionIds],
            p_deposited_paise: input.depositedPaise,
            p_deposited_on: input.depositedOn,
            p_reference: input.reference,
            p_idempotency_key: input.idempotencyKey,
        },
        fallback
    )
    if (envelope.ok === true) {
        if (typeof envelope.deposit_id === 'string') {
            return { ok: true, depositId: envelope.deposit_id, replay: envelope.replay === true }
        }
        throw new UserFacingError(fallback)
    }
    return refusal(envelope, fallback)
}

/** Expected, collected, deposited and variance per LR for a created-date range (finance only). */
export async function readReconciliation(from: string, to: string): Promise<ReconciliationResult> {
    const fallback = 'Failed to load the reconciliation'
    const envelope = await callRpc('agency_collection_reconciliation', { p_from: from, p_to: to }, fallback)
    if (envelope.ok === true) {
        const raw = Array.isArray(envelope.rows) ? (envelope.rows as Record<string, unknown>[]) : []
        const rows: ReconciliationRow[] = raw.map((r) => ({
            consignment_id: String(r.consignment_id ?? ''),
            gr_number: String(r.gr_number ?? ''),
            status: String(r.status ?? ''),
            freight_terms: String(r.freight_terms ?? ''),
            expected_paise: asNumber(r.expected_paise),
            collected_paise: asNumber(r.collected_paise),
            deposited_paise: asNumber(r.deposited_paise),
            variance_paise: asNumber(r.variance_paise),
        }))
        return { ok: true, rows }
    }
    return refusal(envelope, fallback)
}

const COLLECTION_COLUMNS = 'id,consignment_id,amount_paise,mode,collected_on,reference,deposit_id,created_at'

type SelectQuery = {
    eq: (col: string, v: string) => SelectQuery
    is: (col: string, v: null) => SelectQuery
    in: (col: string, v: string[]) => SelectQuery
    order: (col: string, opts: { ascending: boolean }) => SelectQuery
    then: (onFulfilled: (value: { data: unknown; error: unknown }) => unknown) => unknown
}

/** Collections recorded for one LR, oldest first. Viewers see none (RLS). */
export async function listConsignmentCollections(consignmentId: string): Promise<CollectionRow[]> {
    const client = supabase as unknown as { from: (t: string) => { select: (c: string) => SelectQuery } }
    const query = client.from('agency_consignment_collections').select(COLLECTION_COLUMNS).eq('consignment_id', consignmentId).order('created_at', { ascending: true })
    const { data, error } = (await query) as { data: unknown; error: unknown }
    if (error) throw new UserFacingError('Failed to load the collections')
    return ((data ?? []) as CollectionRow[]).map((r) => ({ ...r, amount_paise: asNumber(r.amount_paise) }))
}

/** Collections not yet deposited, oldest first, with the LR number of each (finance only). */
export async function listUndepositedCollections(): Promise<{ collections: CollectionRow[]; grByConsignment: Map<string, string> }> {
    const client = supabase as unknown as { from: (t: string) => { select: (c: string) => SelectQuery } }
    const query = client
        .from('agency_consignment_collections')
        .select(COLLECTION_COLUMNS)
        .is('deposit_id', null)
        .order('created_at', { ascending: true })
    const { data, error } = (await query) as { data: unknown; error: unknown }
    if (error) throw new UserFacingError('Failed to load the collections')
    const collections = ((data ?? []) as CollectionRow[]).map((r) => ({ ...r, amount_paise: asNumber(r.amount_paise) }))
    const ids = [...new Set(collections.map((c) => c.consignment_id))]
    const grByConsignment = new Map<string, string>()
    if (ids.length > 0) {
        const consignments = client.from('agency_consignments').select('id,gr_number').in('id', ids)
        const { data: cdata, error: cerror } = (await consignments) as { data: unknown; error: unknown }
        if (cerror) throw new UserFacingError('Failed to load the LR numbers')
        for (const row of (cdata ?? []) as { id: string; gr_number: string }[]) grByConsignment.set(row.id, row.gr_number)
    }
    return { collections, grByConsignment }
}
