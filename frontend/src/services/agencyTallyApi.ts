import { supabase } from '../lib/supabase'
import { UserFacingError } from '../utils/userFacingError'
import { DEFAULT_TALLY_MAPPING, type PartyNameSource, type TallyDateFormat, type TallyMapping } from '../lib/tallyExport'

/**
 * Tally / Busy export settings (issue #71): the mapping and the per-client overrides of 20261206020000_agency_tally_mappings.sql.
 * Reads go through RLS (owner and finance scope). The only write is agency_tally_mapping_save, which validates
 * everything before it writes. Like agencyInvoicesApi, a refusal is a typed RESULT and anything else throws a
 * UserFacingError with a plain message.
 */

export interface TallyOverride {
    clientId: string
    partyLedgerName: string | null
    tradeName: string | null
}

export interface TallySettings {
    mapping: TallyMapping
    overrides: TallyOverride[]
}

export type TallySaveResult = { ok: true; overrides: number } | { ok: false; message: string }

interface MappingRow {
    tally_company_name: string
    voucher_type_name: string
    income_ledger: string
    igst_ledger: string
    cgst_ledger: string
    sgst_ledger: string
    tds_ledger: string
    round_off_ledger: string
    party_group: string
    party_name_source: string
    date_format: string
    include_narration: boolean
    create_missing_masters: boolean
}

interface OverrideRow {
    client_id: string
    party_ledger_name: string | null
    trade_name: string | null
}

const MAPPING_COLUMNS =
    'tally_company_name,voucher_type_name,income_ledger,igst_ledger,cgst_ledger,sgst_ledger,tds_ledger,round_off_ledger,party_group,party_name_source,date_format,include_narration,create_missing_masters'
const OVERRIDE_COLUMNS = 'client_id,party_ledger_name,trade_name'

const CONTROLLED_EXCEPTIONS: ReadonlySet<string> = new Set([
    'Agency approval is required.',
    'Your access scope does not allow this action.',
    'Sign-in is required.',
])

const FIELD_LABELS: Readonly<Record<string, string>> = {
    tally_company_name: 'Tally company name',
    voucher_type_name: 'voucher type',
    income_ledger: 'freight income ledger',
    igst_ledger: 'IGST ledger',
    cgst_ledger: 'CGST ledger',
    sgst_ledger: 'SGST ledger',
    tds_ledger: 'TDS receivable ledger',
    round_off_ledger: 'round-off ledger',
    party_group: 'party group',
    party_name_source: 'party name source',
    date_format: 'date format',
    include_narration: 'narration setting',
    create_missing_masters: 'create-masters setting',
}

const PARTY_SOURCES: readonly PartyNameSource[] = ['legal', 'trade']
const DATE_FORMATS: readonly TallyDateFormat[] = ['YYYYMMDD', 'DD-MM-YYYY']

/** Maps a mapping row (or none, which means the defaults) to the export mapping. The company name is kept as typed. */
export function mappingFromRow(row: MappingRow | null): TallyMapping {
    if (!row) return { ...DEFAULT_TALLY_MAPPING }
    return {
        companyName: row.tally_company_name,
        voucherTypeName: row.voucher_type_name,
        incomeLedger: row.income_ledger,
        igstLedger: row.igst_ledger,
        cgstLedger: row.cgst_ledger,
        sgstLedger: row.sgst_ledger,
        tdsLedger: row.tds_ledger,
        roundOffLedger: row.round_off_ledger,
        partyGroup: row.party_group,
        partyNameSource: PARTY_SOURCES.includes(row.party_name_source as PartyNameSource) ? (row.party_name_source as PartyNameSource) : 'legal',
        dateFormat: DATE_FORMATS.includes(row.date_format as TallyDateFormat) ? (row.date_format as TallyDateFormat) : 'YYYYMMDD',
        includeNarration: row.include_narration,
        createMissingMasters: row.create_missing_masters,
    }
}

/** The RPC's p_mapping argument: snake_case keys, the company name trimmed. */
export function mappingToRpc(m: TallyMapping): Record<string, string | boolean> {
    return {
        tally_company_name: m.companyName.trim(),
        voucher_type_name: m.voucherTypeName.trim(),
        income_ledger: m.incomeLedger.trim(),
        igst_ledger: m.igstLedger.trim(),
        cgst_ledger: m.cgstLedger.trim(),
        sgst_ledger: m.sgstLedger.trim(),
        tds_ledger: m.tdsLedger.trim(),
        round_off_ledger: m.roundOffLedger.trim(),
        party_group: m.partyGroup.trim(),
        party_name_source: m.partyNameSource,
        date_format: m.dateFormat,
        include_narration: m.includeNarration,
        create_missing_masters: m.createMissingMasters,
    }
}

/** A refusal from agency_tally_mapping_save, as a sentence the owner can act on. Nothing is saved on any refusal. */
export function saveRefusalMessage(envelope: { error?: unknown; field?: unknown; index?: unknown } | null): string {
    const error = typeof envelope?.error === 'string' ? envelope.error : ''
    const field = typeof envelope?.field === 'string' ? envelope.field : ''
    const row = typeof envelope?.index === 'number' ? envelope.index + 1 : null
    switch (error) {
        case 'invalid_mapping':
            return `Check the ${FIELD_LABELS[field] ?? 'export settings'}. Nothing was saved.`
        case 'duplicate_ledger':
            return 'Each ledger role needs its own ledger name. Nothing was saved.'
        case 'invalid_override':
            return row ? `Client override row ${row} is not valid. Nothing was saved.` : 'A client override is not valid. Nothing was saved.'
        case 'client_not_found':
            return 'A client in the overrides could not be found. Reload the page. Nothing was saved.'
        case 'duplicate_client':
            return 'A client appears twice in the overrides. Nothing was saved.'
        case 'too_many_overrides':
            return 'There are too many client overrides. Nothing was saved.'
        default:
            return 'The export settings could not be saved. Nothing was saved.'
    }
}

export const agencyTallyApi = {
    /** The mapping (defaults when none is saved yet) and the per-client overrides. Owner or finance scope only. */
    async load(): Promise<TallySettings> {
        const [mapping, overrides] = await Promise.all([
            supabase.from('agency_tally_mappings').select(MAPPING_COLUMNS).maybeSingle(),
            supabase.from('agency_tally_client_overrides').select(OVERRIDE_COLUMNS),
        ])
        if (mapping.error || overrides.error) throw new UserFacingError('Failed to load the export settings')
        return {
            mapping: mappingFromRow(mapping.data as MappingRow | null),
            overrides: ((overrides.data ?? []) as OverrideRow[]).map((o) => ({
                clientId: o.client_id,
                partyLedgerName: o.party_ledger_name,
                tradeName: o.trade_name,
            })),
        }
    },

    /** Replaces the mapping and the override set in one call. Refusals come back as a typed result. */
    async save(mapping: TallyMapping, overrides: TallyOverride[]): Promise<TallySaveResult> {
        const fallback = 'Failed to save the export settings'
        const { data, error } = await supabase.rpc('agency_tally_mapping_save', {
            p_mapping: mappingToRpc(mapping),
            p_overrides: overrides.map((o) => ({
                client_id: o.clientId,
                party_ledger_name: o.partyLedgerName,
                trade_name: o.tradeName,
            })),
        })
        if (error) {
            const message = typeof error.message === 'string' ? error.message : ''
            throw new UserFacingError(CONTROLLED_EXCEPTIONS.has(message) ? message : fallback)
        }
        const envelope = (Array.isArray(data) ? data[0] : data) as { ok?: unknown; overrides?: unknown; error?: unknown; field?: unknown; index?: unknown } | null
        if (envelope && envelope.ok === true) {
            return { ok: true, overrides: typeof envelope.overrides === 'number' ? envelope.overrides : overrides.length }
        }
        if (!envelope || typeof envelope.ok !== 'boolean') throw new UserFacingError(fallback)
        return { ok: false, message: saveRefusalMessage(envelope) }
    },
}
