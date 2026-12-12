import { supabase } from '../lib/supabase'
import { UserFacingError } from '../utils/userFacingError'
import { termsFrom, type DetentionTerms, type StopKind } from '../lib/detention'

/**
 * Detention (#136): the client's free hours and rate, and the arrival and release times at each stop of an LR.
 * Every write is a SECURITY DEFINER command in 20261212130000_consignment_detention.sql.
 */

type Envelope = { ok?: unknown; error?: unknown; [key: string]: unknown }

type RpcClient = {
    rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: unknown } | null }>
}

export interface DetentionRead {
    version: number
    pickup: { arrivedAt: string | null; releasedAt: string | null }
    drop: { arrivedAt: string | null; releasedAt: string | null }
    clientName: string | null
    terms: DetentionTerms | null
}

export type StopTimesResult =
    | { ok: true; version: number }
    | { ok: false; error: string; message: string; currentVersion?: number }

const STOP_TIMES_MESSAGES: Record<string, string> = {
    forbidden_scope: 'Only a dispatcher or fleet manager can record stop times.',
    invalid_stop: 'Choose the pickup or the drop.',
    invalid_times:
        'Check the times: release must be after arrival, neither in the future, and no more than 30 days apart.',
    not_found: 'This LR was not found.',
    version_conflict: 'This LR changed since you opened it. Reload and try again.',
}

const TERMS_SERVER_MESSAGES = new Set([
    'Enter free hours, a rate and per hour or per day together.',
    'Free hours must be between 0 and 72.',
    'Detention rate must be between Rs 0.01 and Rs 1,00,000.',
    'Choose per hour or per day.',
    'Client agreement not found or access denied.',
])

function client(): RpcClient {
    // Call as a method: the client's rpc() relies on `this`; a detached call crashes.
    return supabase as unknown as RpcClient
}

function envelopeOf(data: unknown): Envelope | null {
    const envelope = (Array.isArray(data) ? data[0] : data) as Envelope | null | undefined
    return envelope && typeof envelope.ok === 'boolean' ? envelope : null
}

function text(value: unknown): string | null {
    return typeof value === 'string' && value !== '' ? value : null
}

function num(value: unknown): number {
    const n = typeof value === 'string' ? Number(value) : value
    return typeof n === 'number' && Number.isFinite(n) ? n : 0
}

/** Stop times of one LR plus its client's detention terms. */
export async function readDetention(consignmentId: string): Promise<DetentionRead> {
    const { data, error } = await client().rpc('agency_consignment_detention_read', { p_consignment_id: consignmentId })
    const envelope = envelopeOf(data)
    if (error || !envelope) throw new UserFacingError('Failed to load the stop times.')
    if (envelope.ok !== true) throw new UserFacingError(STOP_TIMES_MESSAGES[String(envelope.error)] ?? 'Failed to load the stop times.')
    return {
        version: num(envelope.version),
        pickup: { arrivedAt: text(envelope.pickup_arrived_at), releasedAt: text(envelope.pickup_released_at) },
        drop: { arrivedAt: text(envelope.drop_arrived_at), releasedAt: text(envelope.drop_released_at) },
        clientName: text(envelope.client_name),
        terms: termsFrom(envelope.free_hours, envelope.rate_paise, envelope.rate_unit),
    }
}

/** Records (or clears, with nulls) the arrival and release at one stop, at the LR version last read. */
export async function setStopTimes(input: {
    consignmentId: string
    stop: StopKind
    arrivedAt: string | null
    releasedAt: string | null
    expectedVersion: number
}): Promise<StopTimesResult> {
    const { data, error } = await client().rpc('agency_consignment_set_stop_times', {
        p_consignment_id: input.consignmentId,
        p_stop: input.stop,
        p_arrived_at: input.arrivedAt,
        p_released_at: input.releasedAt,
        p_expected_version: input.expectedVersion,
    })
    const envelope = envelopeOf(data)
    if (error || !envelope) throw new UserFacingError('Failed to save the stop times.')
    if (envelope.ok === true) return { ok: true, version: num(envelope.version) }
    const code = typeof envelope.error === 'string' ? envelope.error : 'unknown'
    return {
        ok: false,
        error: code,
        message: STOP_TIMES_MESSAGES[code] ?? 'Failed to save the stop times.',
        ...(code === 'version_conflict' ? { currentVersion: num(envelope.current_version) } : {}),
    }
}

/** The detention terms on one client agreement; null when none are set. */
export async function getDetentionTerms(agreementId: string): Promise<DetentionTerms | null> {
    const { data, error } = await supabase
        .from('agency_client_agreements')
        .select('id,detention_free_hours,detention_rate_paise,detention_rate_unit')
        .eq('id', agreementId)
        .maybeSingle()
    if (error) throw new UserFacingError('Failed to load the detention terms.')
    const row = data as { detention_free_hours?: unknown; detention_rate_paise?: unknown; detention_rate_unit?: unknown } | null
    return row ? termsFrom(row.detention_free_hours, row.detention_rate_paise, row.detention_rate_unit) : null
}

/** Saves the client's detention terms; null clears them. Finance staff (and the owner) only. */
export async function setDetentionTerms(agreementId: string, terms: DetentionTerms | null): Promise<void> {
    const { error } = await client().rpc('agency_client_set_detention', {
        p_agreement_id: agreementId,
        p_free_hours: terms ? terms.freeHours : null,
        p_rate_paise: terms ? terms.ratePaise : null,
        p_rate_unit: terms ? terms.unit : null,
    })
    if (error) {
        const message = error.message
        if (typeof message === 'string' && TERMS_SERVER_MESSAGES.has(message)) throw new UserFacingError(message)
        throw new UserFacingError('Failed to save the detention terms.')
    }
}
