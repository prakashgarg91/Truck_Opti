import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { Download, RefreshCw, Save, ShieldAlert } from 'lucide-react'
import toast from 'react-hot-toast'
import { logger } from '../utils/logger'
import { toUserFacingErrorMessage } from '../utils/userFacingError'
import { agencyInvoicesApi, type ConsignmentNumber, type InvoiceClient, type InvoiceRow } from '../services/agencyInvoicesApi'
import { agencyTallyApi, type TallyOverride, type TallySettings } from '../services/agencyTallyApi'
import {
  DATE_FORMATS,
  DEFAULT_TALLY_MAPPING,
  PARTY_NAME_SOURCES,
  TallyExportError,
  UNMAPPED_REASON_TEXT,
  buildBusyVoucherCsv,
  buildTallyXml,
  mappingProblems,
  planTallyVouchers,
  resolvePartyName,
  unmappedClients,
  type TallyInvoice,
  type TallyMapping,
  type TallyVoucher,
} from '../lib/tallyExport'
import { formatInr, rupeesToPaise } from '../lib/invoiceMoney'
import { paiseToPlain } from '../lib/payrollCsv'
import { downloadAccountingFile } from '../components/accounting/AccountingExportMenu'
import { useAgencyAccess } from '../hooks/useAgencyAccess'
import { Gstr1ExportError, buildGstr1Sheets, planGstr1, type Gstr1Invoice, type Gstr1Plan } from '../lib/gstr1Export'
import { DEFAULT_SAC_CODE, invoiceRecipientGstin } from '../lib/gstFreight'
import { downloadWorkbook } from '../utils/dataExport'

// Tally and Busy export of freight invoices (issue #71). Owner and finance only. The export is built here, in the
// browser, from the invoices already on this page; nothing is written to the database except the saved settings.
// TDS: an invoice that has a TDS total stored (recorded with its payments) exports that total, read-only here.
// For an invoice with no stored TDS, the TDS is entered on this page for this export only.

const ROUTE = '/agency/tally-export'
const ISSUED_STATUSES: readonly string[] = ['issued', 'partly_paid', 'paid']

const FOCUS_RING =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900'
const INPUT = `mt-1 w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 ${FOCUS_RING}`
const PRIMARY_BTN = `min-h-[44px] rounded-xl bg-indigo-600 px-4 text-sm font-semibold text-white disabled:opacity-60 ${FOCUS_RING}`
const SECONDARY_BTN = `inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 ${FOCUS_RING}`
const CARD = 'rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900'

/** The Indian calendar date (YYYY-MM-DD) of an ISO timestamp. */
function istDate(iso: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
}

function todayIst(): string {
    return istDate(new Date().toISOString())
}

/**
 * TDS for one invoice's export: the TDS stored on the invoice when it has one, otherwise the per-export entry
 * (a blank entry is zero). Null when the entry is not rupees and paise.
 */
function exportTdsPaise(inv: InvoiceRow, entry: string): number | null {
    if (inv.tds_paise > 0) return inv.tds_paise
    const text = entry.trim()
    return text === '' ? 0 : rupeesToPaise(text)
}

function firstOfMonthIst(): string {
    return `${todayIst().slice(0, 7)}-01`
}

/** A stable text form of the settings, used to tell whether the draft differs from what is saved. */
function settingsKey(mapping: TallyMapping, overrides: TallyOverride[]): string {
    const trimmed = { ...mapping, companyName: mapping.companyName.trim() }
    const sorted = [...overrides]
        .map((o) => ({ clientId: o.clientId, partyLedgerName: o.partyLedgerName?.trim() || null, tradeName: o.tradeName?.trim() || null }))
        .sort((a, b) => (a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0))
    return JSON.stringify([trimmed, sorted])
}

interface OverrideDraft {
    party: string
    trade: string
}

interface Notice {
    tone: 'success' | 'error'
    text: string
}

const FIELD_ROWS: { key: Exclude<keyof TallyMapping, 'includeNarration' | 'createMissingMasters' | 'partyNameSource' | 'dateFormat' | 'companyName'>; label: string; hint?: string }[] = [
    { key: 'voucherTypeName', label: 'Voucher type', hint: 'The Tally voucher type the vouchers import as, for example Sales.' },
    { key: 'incomeLedger', label: 'Freight income ledger', hint: 'Sales Accounts group in Tally.' },
    { key: 'igstLedger', label: 'IGST output ledger', hint: 'Duties and Taxes group. Not used under reverse charge.' },
    { key: 'cgstLedger', label: 'CGST output ledger', hint: 'Duties and Taxes group. Not used under reverse charge.' },
    { key: 'sgstLedger', label: 'SGST output ledger', hint: 'Duties and Taxes group. Not used under reverse charge.' },
    { key: 'tdsLedger', label: 'TDS receivable ledger', hint: 'Current Assets group in Tally.' },
    { key: 'roundOffLedger', label: 'Round-off ledger', hint: 'Indirect Expenses group. Positive and negative round-offs share it.' },
    { key: 'partyGroup', label: 'Party group', hint: 'Group the client ledgers sit under. Sundry Debtors by default.' },
]

const PARTY_SOURCE_LABEL: Record<(typeof PARTY_NAME_SOURCES)[number], string> = {
    legal: 'Legal name (as printed on the invoice)',
    trade: 'Trade name (set per client below)',
}

export default function AgencyTallyExportPage() {
    const access = useAgencyAccess()
    const canUse = access.canRead(ROUTE)

    useEffect(() => {
        document.title = 'Tally and Busy export - TruckOpti'
    }, [])

    const [saved, setSaved] = useState<TallySettings>({ mapping: { ...DEFAULT_TALLY_MAPPING }, overrides: [] })
    const [draft, setDraft] = useState<TallyMapping>({ ...DEFAULT_TALLY_MAPPING })
    const [overrideDraft, setOverrideDraft] = useState<Record<string, OverrideDraft>>({})
    const [clients, setClients] = useState<InvoiceClient[]>([])
    const [invoices, setInvoices] = useState<InvoiceRow[]>([])
    const [consignments, setConsignments] = useState<ConsignmentNumber[]>([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)
    const [notice, setNotice] = useState<Notice | null>(null)
    const [from, setFrom] = useState(firstOfMonthIst())
    const [to, setTo] = useState(todayIst())
    const [tdsDraft, setTdsDraft] = useState<Record<string, string>>({})

    const applySettings = useCallback((settings: TallySettings) => {
        setSaved(settings)
        setDraft({ ...settings.mapping })
        setOverrideDraft(
            Object.fromEntries(settings.overrides.map((o) => [o.clientId, { party: o.partyLedgerName ?? '', trade: o.tradeName ?? '' }]))
        )
    }, [])

    const load = useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            const [settings, c, i, cn] = await Promise.all([
                agencyTallyApi.load(),
                agencyInvoicesApi.listClients(),
                agencyInvoicesApi.listInvoices(),
                agencyInvoicesApi.listConsignmentNumbers(),
            ])
            applySettings(settings)
            setClients(c)
            setInvoices(i)
            setConsignments(cn)
        } catch (e) {
            logger.error('[AgencyTallyExportPage] load failed:', e)
            setError(toUserFacingErrorMessage(e, 'Failed to load the export settings'))
        } finally {
            setLoading(false)
        }
    }, [applySettings])

    useEffect(() => {
        if (canUse) void load()
        else setLoading(false)
    }, [canUse, load])

    // ---- Derived: settings --------------------------------------------------
    const draftOverrides: TallyOverride[] = useMemo(
        () =>
            clients.flatMap((c) => {
                const d = overrideDraft[c.id]
                const party = d?.party.trim() ?? ''
                const trade = d?.trade.trim() ?? ''
                return party || trade ? [{ clientId: c.id, partyLedgerName: party || null, tradeName: trade || null }] : []
            }),
        [clients, overrideDraft]
    )
    const problems = useMemo(() => mappingProblems(draft), [draft])
    const isDirty = settingsKey(draft, draftOverrides) !== settingsKey(saved.mapping, saved.overrides)

    // ---- Derived: the saved settings drive the export ----------------------
    const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients])
    const savedOverrideByClient = useMemo(() => new Map(saved.overrides.map((o) => [o.clientId, o])), [saved.overrides])
    const consignmentNo = useMemo(() => new Map(consignments.map((c) => [c.consignmentId, c.grNumber])), [consignments])

    const partyNameOf = useCallback(
        (clientId: string): string | null => {
            const client = clientById.get(clientId)
            const o = savedOverrideByClient.get(clientId)
            return resolvePartyName(
                { clientName: client?.client_name ?? '', partyLedgerName: o?.partyLedgerName ?? null, tradeName: o?.tradeName ?? null },
                saved.mapping.partyNameSource
            )
        },
        [clientById, savedOverrideByClient, saved.mapping.partyNameSource]
    )

    // ---- Derived: the period ----------------------------------------------
    const inPeriod = useMemo(
        () => invoices.filter((inv) => {
            const day = istDate(inv.created_at)
            return day >= from && day <= to
        }),
        [invoices, from, to]
    )
    const exportable = useMemo(
        () => inPeriod.filter((inv) => ISSUED_STATUSES.includes(inv.status) && inv.total_paise > 0),
        [inPeriod]
    )
    const leftOut = inPeriod.length - exportable.length

    const unmapped = useMemo(() => {
        const clientIds = new Set(exportable.map((inv) => inv.client_id))
        const rows = clients
            .filter((c) => clientIds.has(c.id))
            .map((c) => {
                const o = savedOverrideByClient.get(c.id)
                return {
                    clientId: c.id,
                    clientName: c.client_name,
                    partyLedgerName: o?.partyLedgerName ?? null,
                    tradeName: o?.tradeName ?? null,
                }
            })
        return unmappedClients(rows, saved.mapping.partyNameSource)
    }, [clients, exportable, savedOverrideByClient, saved.mapping.partyNameSource])

    // ---- Derived: the vouchers, planned before any download ------------------
    const invalidTds = exportable.filter((inv) => exportTdsPaise(inv, tdsDraft[inv.id] ?? '') === null)

    const plan = useMemo((): { vouchers: TallyVoucher[] | null; error: string | null } => {
        if (exportable.length === 0 || unmapped.length > 0 || invalidTds.length > 0) return { vouchers: null, error: null }
        const rows: TallyInvoice[] = exportable.map((inv) => {
            const client = clientById.get(inv.client_id)
            const tds = exportTdsPaise(inv, tdsDraft[inv.id] ?? '') ?? 0
            return {
                id: inv.id,
                invoiceNumber: inv.invoice_number,
                issuedOn: istDate(inv.created_at),
                partyName: partyNameOf(inv.client_id) ?? '',
                partyGstin: invoiceRecipientGstin(inv, client),
                consignmentNumbers: inv.consignment_id ? [consignmentNo.get(inv.consignment_id) ?? ''].filter((n) => n !== '') : [],
                reverseCharge: inv.reverse_charge,
                subtotalPaise: inv.subtotal_paise,
                cgstPaise: inv.cgst_paise,
                sgstPaise: inv.sgst_paise,
                igstPaise: inv.igst_paise,
                roundOffPaise: inv.round_off_paise,
                totalPaise: inv.total_paise,
                tdsPaise: tds,
            }
        })
        try {
            return { vouchers: planTallyVouchers(rows, saved.mapping), error: null }
        } catch (e) {
            if (e instanceof TallyExportError) return { vouchers: null, error: e.message }
            logger.error('[AgencyTallyExportPage] plan failed:', e)
            return { vouchers: null, error: 'The vouchers could not be checked. Nothing was exported.' }
        }
    }, [exportable, unmapped.length, invalidTds.length, clientById, partyNameOf, tdsDraft, consignmentNo, saved.mapping])

    const blockReason = useMemo((): string | null => {
        if (loading) return 'Loading the invoices.'
        if (isDirty) return 'Save the settings first. The export uses the saved settings.'
        if (exportable.length === 0) return 'No issued invoices in this period.'
        if (unmapped.length > 0) return 'Map the clients listed below first.'
        if (invalidTds.length > 0) return 'Enter TDS as rupees and paise on every invoice that has one.'
        if (plan.error) return plan.error
        return null
    }, [loading, isDirty, exportable.length, unmapped.length, invalidTds.length, plan.error])

    const companyMissing = saved.mapping.companyName.trim() === ''

    // ---- Derived: GSTR-1 (issue #72). Every invoice of the period, cancelled ones included (they count in table 13).
    const gstr1 = useMemo((): { plan: Gstr1Plan | null; error: string | null } => {
        if (inPeriod.length === 0) return { plan: null, error: null }
        const rows: Gstr1Invoice[] = inPeriod.map((inv) => {
            const client = clientById.get(inv.client_id)
            return {
                invoiceNumber: inv.invoice_number,
                issuedOn: istDate(inv.created_at),
                status: inv.status,
                recipientGstin: invoiceRecipientGstin(inv, client),
                recipientName: client?.client_name ?? '',
                supplierStateCode: inv.supplier_state_code,
                placeOfSupplyStateCode: inv.place_of_supply_state_code,
                gstRatePct: inv.gst_rate_pct,
                reverseCharge: inv.reverse_charge,
                sacCode: inv.sac_code ?? DEFAULT_SAC_CODE,
                subtotalPaise: inv.subtotal_paise,
                cgstPaise: inv.cgst_paise,
                sgstPaise: inv.sgst_paise,
                igstPaise: inv.igst_paise,
                totalPaise: inv.total_paise,
            }
        })
        try {
            return { plan: planGstr1(rows), error: null }
        } catch (e) {
            if (e instanceof Gstr1ExportError) return { plan: null, error: e.message }
            logger.error('[AgencyTallyExportPage] GSTR-1 plan failed:', e)
            return { plan: null, error: 'The GSTR-1 file could not be prepared. Nothing was exported.' }
        }
    }, [inPeriod, clientById])

    // ---- Actions -----------------------------------------------------------
    const onSave = async (e: FormEvent) => {
        e.preventDefault()
        if (problems.length > 0) return
        setSaving(true)
        setNotice(null)
        try {
            const result = await agencyTallyApi.save(draft, draftOverrides)
            if (result.ok) {
                const settings = await agencyTallyApi.load()
                applySettings(settings)
                setNotice({ tone: 'success', text: `Saved. ${result.overrides} client ledger name${result.overrides === 1 ? '' : 's'} stored.` })
            } else {
                setNotice({ tone: 'error', text: result.message })
            }
        } catch (err) {
            logger.error('[AgencyTallyExportPage] save failed:', err)
            setNotice({ tone: 'error', text: toUserFacingErrorMessage(err, 'Failed to save the export settings') })
        } finally {
            setSaving(false)
        }
    }

    const download = (format: 'tally' | 'busy') => {
        if (!plan.vouchers || blockReason) return
        try {
            const file =
                format === 'tally'
                    ? {
                          filename: `tally-freight-vouchers-${from}-to-${to}.xml`,
                          mimeType: 'application/xml;charset=utf-8',
                          content: buildTallyXml(plan.vouchers, saved.mapping),
                      }
                    : {
                          filename: `busy-freight-vouchers-${from}-to-${to}.csv`,
                          mimeType: 'text/csv;charset=utf-8',
                          content: buildBusyVoucherCsv(plan.vouchers, saved.mapping),
                      }
            downloadAccountingFile(file)
            toast.success(`Downloaded ${file.filename}`)
        } catch (err) {
            logger.error('[AgencyTallyExportPage] export failed:', err)
            toast.error(err instanceof TallyExportError ? err.message : 'Could not create the export file.')
        }
    }

    const downloadGstr1 = async () => {
        if (!gstr1.plan) return
        const filename = `gstr1-freight-${from}-to-${to}.xlsx`
        try {
            await downloadWorkbook(buildGstr1Sheets(gstr1.plan), filename)
            toast.success(`Downloaded ${filename}`)
        } catch (err) {
            logger.error('[AgencyTallyExportPage] GSTR-1 export failed:', err)
            toast.error('Could not create the GSTR-1 file.')
        }
    }

    // ---- Render ------------------------------------------------------------
    if (!canUse) {
        return (
            <div className="p-4 md:p-8 max-w-2xl mx-auto" data-testid="tally-denied">
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center dark:border-amber-700 dark:bg-amber-950/40">
                    <ShieldAlert className="mx-auto text-amber-700 dark:text-amber-300" size={32} aria-hidden="true" />
                    <h1 className="mt-3 text-lg font-bold text-slate-900 dark:text-slate-100">You do not have access to the accounting export</h1>
                    <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">Ask the agency owner for finance access.</p>
                </div>
            </div>
        )
    }

    if (loading) {
        return (
            <div role="status" aria-busy="true" className="min-h-screen flex items-center justify-center" data-testid="tally-loading">
                <RefreshCw className="animate-spin text-indigo-600" size={32} aria-hidden="true" />
                <span className="sr-only">Loading the export settings and invoices…</span>
            </div>
        )
    }

    if (error) {
        return (
            <div className="p-4 md:p-8 max-w-2xl mx-auto space-y-4">
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-700 dark:bg-red-950/40 dark:text-red-200">
                    <span>{error}</span>
                    <button type="button" onClick={() => void load()} className={SECONDARY_BTN}>
                        <RefreshCw size={16} aria-hidden="true" /> Try again
                    </button>
                </div>
            </div>
        )
    }

    const nameProblemFor = (clientId: string) => unmapped.find((u) => u.clientId === clientId)

    return (
        <div className="p-4 md:p-8 space-y-6 max-w-2xl md:max-w-5xl mx-auto">
            <div>
                <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Tally and Busy export</h1>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    Export the freight invoices of a period as Tally Prime vouchers, or as a Busy CSV. Nothing is sent to Tally or Busy: you import the file yourself.
                </p>
            </div>

            {/* Mapping */}
            <form onSubmit={onSave} className={`${CARD} space-y-4`} aria-labelledby="tally-mapping-heading" data-testid="tally-mapping-form">
                <h2 id="tally-mapping-heading" className="text-base font-semibold text-slate-900 dark:text-slate-100">Mapping</h2>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                    Use the names exactly as they appear in your Tally or Busy company. Test the first import in a test company before you use a live one.
                </p>

                <div>
                    <label htmlFor="tally-company" className="block text-sm font-medium text-slate-900 dark:text-slate-100">
                        Tally company name
                    </label>
                    <input
                        id="tally-company"
                        className={INPUT}
                        value={draft.companyName}
                        onChange={(e) => setDraft({ ...draft, companyName: e.target.value })}
                        autoComplete="off"
                        aria-describedby="tally-company-hint"
                    />
                    <p id="tally-company-hint" className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                        Needed for the Tally XML file. Not used by the Busy CSV.
                    </p>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                    {FIELD_ROWS.map((row) => (
                        <div key={row.key}>
                            <label htmlFor={`tally-${row.key}`} className="block text-sm font-medium text-slate-900 dark:text-slate-100">
                                {row.label}
                            </label>
                            <input
                                id={`tally-${row.key}`}
                                className={INPUT}
                                value={draft[row.key]}
                                onChange={(e) => setDraft({ ...draft, [row.key]: e.target.value })}
                                autoComplete="off"
                                aria-describedby={`tally-${row.key}-hint`}
                            />
                            <p id={`tally-${row.key}-hint`} className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                                {row.hint}
                            </p>
                        </div>
                    ))}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                        <label htmlFor="tally-party-source" className="block text-sm font-medium text-slate-900 dark:text-slate-100">
                            Party name source
                        </label>
                        <select
                            id="tally-party-source"
                            className={INPUT}
                            value={draft.partyNameSource}
                            onChange={(e) => setDraft({ ...draft, partyNameSource: e.target.value as TallyMapping['partyNameSource'] })}
                        >
                            {PARTY_NAME_SOURCES.map((s) => (
                                <option key={s} value={s}>
                                    {PARTY_SOURCE_LABEL[s]}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label htmlFor="tally-date-format" className="block text-sm font-medium text-slate-900 dark:text-slate-100">
                            Date format (Busy CSV)
                        </label>
                        <select
                            id="tally-date-format"
                            className={INPUT}
                            value={draft.dateFormat}
                            onChange={(e) => setDraft({ ...draft, dateFormat: e.target.value as TallyMapping['dateFormat'] })}
                            aria-describedby="tally-date-hint"
                        >
                            {DATE_FORMATS.map((f) => (
                                <option key={f} value={f}>
                                    {f}
                                </option>
                            ))}
                        </select>
                        <p id="tally-date-hint" className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                            The Tally XML always uses YYYYMMDD, the only date form Tally imports.
                        </p>
                    </div>
                </div>

                <div className="space-y-3">
                    <label className="flex min-h-[44px] items-center gap-3 text-sm text-slate-900 dark:text-slate-100">
                        <input
                            type="checkbox"
                            className="h-5 w-5"
                            checked={draft.includeNarration}
                            onChange={(e) => setDraft({ ...draft, includeNarration: e.target.checked })}
                        />
                        Include the narration (Freight and the consignment numbers)
                    </label>
                    <label className="flex min-h-[44px] items-start gap-3 text-sm text-slate-900 dark:text-slate-100">
                        <input
                            type="checkbox"
                            className="mt-2 h-5 w-5"
                            checked={draft.createMissingMasters}
                            onChange={(e) => setDraft({ ...draft, createMissingMasters: e.target.checked })}
                            aria-describedby="tally-masters-hint"
                        />
                        <span>
                            Let the import create missing ledgers
                            <span id="tally-masters-hint" className="block text-xs text-slate-600 dark:text-slate-400">
                                Off by default: every ledger must already exist in Tally, and the import stops on a missing one. On: the file also creates the ledgers it uses.
                            </span>
                        </span>
                    </label>
                </div>

                {problems.length > 0 && (
                    <ul role="alert" className="list-disc space-y-1 pl-5 text-sm text-red-800 dark:text-red-200">
                        {problems.map((p) => (
                            <li key={p}>{p}</li>
                        ))}
                    </ul>
                )}

                {notice && (
                    <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`rounded-xl border p-3 text-sm ${notice.tone === 'error' ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-700 dark:bg-red-950/40 dark:text-red-200' : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200'}`}>
                        {notice.text}
                    </p>
                )}

                <div className="flex flex-wrap items-center gap-3">
                    <button type="submit" disabled={saving || problems.length > 0 || !isDirty} className={`flex items-center gap-2 ${PRIMARY_BTN}`}>
                        <Save size={16} aria-hidden="true" /> {saving ? 'Saving…' : 'Save settings'}
                    </button>
                    {isDirty ? (
                        <span className="text-sm text-amber-800 dark:text-amber-300">You have unsaved changes.</span>
                    ) : (
                        <span className="text-sm text-slate-600 dark:text-slate-400">The settings are saved.</span>
                    )}
                </div>
            </form>

            {/* Client ledger names */}
            <section className={`${CARD} space-y-4`} aria-labelledby="tally-clients-heading">
                <div>
                    <h2 id="tally-clients-heading" className="text-base font-semibold text-slate-900 dark:text-slate-100">Client ledger names</h2>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                        A client uses its legal name unless you give it a Tally ledger name or a trade name here. Save to apply.
                    </p>
                </div>
                {clients.length === 0 ? (
                    <p className="text-sm text-slate-700 dark:text-slate-300" data-testid="tally-no-clients">
                        No clients yet. Add a client first, then it can be exported.
                    </p>
                ) : (
                    <ul className="space-y-3">
                        {clients.map((c) => {
                            const d = draftClientDraft(overrideDraft, c.id)
                            const flagged = nameProblemFor(c.id)
                            return (
                                <li key={c.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700" data-testid="tally-client-row">
                                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{c.client_name}</p>
                                    <p className="text-xs text-slate-600 dark:text-slate-400">
                                        {c.client_gstin ? `GSTIN ${c.client_gstin}` : 'No GSTIN recorded'}
                                    </p>
                                    <div className="mt-2 grid gap-3 sm:grid-cols-2">
                                        <div>
                                            <label htmlFor={`tally-party-${c.id}`} className="block text-sm text-slate-900 dark:text-slate-100">
                                                Tally ledger name
                                            </label>
                                            <input
                                                id={`tally-party-${c.id}`}
                                                className={INPUT}
                                                value={d.party}
                                                onChange={(e) => setOverrideDraft({ ...overrideDraft, [c.id]: { ...d, party: e.target.value } })}
                                                autoComplete="off"
                                            />
                                        </div>
                                        <div>
                                            <label htmlFor={`tally-trade-${c.id}`} className="block text-sm text-slate-900 dark:text-slate-100">
                                                Trade name
                                            </label>
                                            <input
                                                id={`tally-trade-${c.id}`}
                                                className={INPUT}
                                                value={d.trade}
                                                onChange={(e) => setOverrideDraft({ ...overrideDraft, [c.id]: { ...d, trade: e.target.value } })}
                                                autoComplete="off"
                                            />
                                        </div>
                                    </div>
                                    {flagged && <p className="mt-2 text-xs text-red-700 dark:text-red-300">{UNMAPPED_REASON_TEXT[flagged.reason]}</p>}
                                </li>
                            )
                        })}
                    </ul>
                )}
            </section>

            {/* Export */}
            <section className={`${CARD} space-y-4`} aria-labelledby="tally-export-heading">
                <h2 id="tally-export-heading" className="text-base font-semibold text-slate-900 dark:text-slate-100">Export vouchers</h2>

                <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                        <label htmlFor="tally-from" className="block text-sm font-medium text-slate-900 dark:text-slate-100">
                            From
                        </label>
                        <input id="tally-from" type="date" className={INPUT} value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
                    </div>
                    <div>
                        <label htmlFor="tally-to" className="block text-sm font-medium text-slate-900 dark:text-slate-100">
                            To
                        </label>
                        <input id="tally-to" type="date" className={INPUT} value={to} min={from} max={todayIst()} onChange={(e) => setTo(e.target.value)} />
                    </div>
                </div>

                {from > to && (
                    <p role="alert" className="text-sm text-red-800 dark:text-red-200">The start date is after the end date.</p>
                )}

                {unmapped.length > 0 && (
                    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-700 dark:bg-red-950/40 dark:text-red-200" data-testid="tally-unmapped">
                        <p className="font-semibold">These clients have no usable Tally ledger name:</p>
                        <ul className="mt-1 list-disc pl-5">
                            {unmapped.map((u) => (
                                <li key={u.clientId}>
                                    {u.clientName || 'Unnamed client'}: {UNMAPPED_REASON_TEXT[u.reason]}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                {exportable.length === 0 ? (
                    <p className="rounded-xl border border-slate-200 p-4 text-sm text-slate-700 dark:border-slate-700 dark:text-slate-300" data-testid="tally-empty">
                        No issued invoices in this period. Change the dates to see others.
                    </p>
                ) : (
                    <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
                        <table className="w-full min-w-[640px] text-left text-sm">
                            <caption className="sr-only">Invoices in the chosen period, with the TDS to deduct for each</caption>
                            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                <tr>
                                    <th scope="col" className="px-3 py-2">Invoice</th>
                                    <th scope="col" className="px-3 py-2">Date</th>
                                    <th scope="col" className="px-3 py-2">Party ledger</th>
                                    <th scope="col" className="px-3 py-2 text-right">Total</th>
                                    <th scope="col" className="px-3 py-2">TDS (INR)</th>
                                    <th scope="col" className="px-3 py-2 text-right">Party debit</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                                {exportable.map((inv) => {
                                    const party = partyNameOf(inv.client_id)
                                    const stored = inv.tds_paise > 0
                                    const tdsText = stored ? paiseToPlain(inv.tds_paise) : (tdsDraft[inv.id] ?? '')
                                    const tds = exportTdsPaise(inv, tdsDraft[inv.id] ?? '')
                                    const bad = tds === null
                                    return (
                                        <tr key={inv.id} data-testid="tally-invoice-row">
                                            <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{inv.invoice_number}</td>
                                            <td className="px-3 py-2 text-slate-700 dark:text-slate-300">{istDate(inv.created_at)}</td>
                                            <td className="px-3 py-2 text-slate-900 dark:text-slate-100">
                                                {party ?? <span className="font-semibold text-red-700 dark:text-red-300">Unmapped</span>}
                                            </td>
                                            <td className="px-3 py-2 text-right text-slate-900 dark:text-slate-100">{formatInr(inv.total_paise)}</td>
                                            <td className="px-3 py-2">
                                                <input
                                                    aria-label={`TDS deducted on ${inv.invoice_number}, in rupees`}
                                                    className="w-28 min-h-[44px] rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                                                    inputMode="decimal"
                                                    value={tdsText}
                                                    placeholder="0.00"
                                                    readOnly={stored}
                                                    aria-invalid={bad || undefined}
                                                    onChange={(e) => setTdsDraft({ ...tdsDraft, [inv.id]: e.target.value })}
                                                />
                                                {stored && <span className="block text-xs text-slate-600 dark:text-slate-400">As recorded on payments</span>}
                                                {bad && <span className="block text-xs text-red-700 dark:text-red-300">Enter rupees and paise.</span>}
                                            </td>
                                            <td className="px-3 py-2 text-right text-slate-900 dark:text-slate-100">
                                                {tds === null ? '-' : formatInr(inv.total_paise - tds)}
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                )}

                <p className="text-xs text-slate-600 dark:text-slate-400">
                    {exportable.length} invoice{exportable.length === 1 ? '' : 's'} to export
                    {leftOut > 0 ? `. ${leftOut} cancelled or zero-value invoice${leftOut === 1 ? ' is' : 's are'} left out.` : '.'}
                    {' '}Each invoice becomes one Sales voucher; debits and credits are checked before any file is built.
                </p>

                {blockReason && (
                    <p role="status" className="text-sm text-amber-800 dark:text-amber-300" data-testid="tally-block-reason">
                        {blockReason}
                    </p>
                )}
                {companyMissing && !blockReason && (
                    <p className="text-sm text-slate-700 dark:text-slate-300">Enter the Tally company name above and save to enable the Tally XML.</p>
                )}

                <div className="flex flex-wrap gap-3">
                    <button
                        type="button"
                        onClick={() => download('tally')}
                        disabled={blockReason !== null || companyMissing || !plan.vouchers}
                        className={SECONDARY_BTN}
                        data-testid="tally-download-xml"
                    >
                        <Download size={16} aria-hidden="true" /> Download Tally XML
                    </button>
                    <button
                        type="button"
                        onClick={() => download('busy')}
                        disabled={blockReason !== null || !plan.vouchers}
                        className={SECONDARY_BTN}
                        data-testid="tally-download-csv"
                    >
                        <Download size={16} aria-hidden="true" /> Download Busy CSV
                    </button>
                </div>
            </section>

            {/* GSTR-1 (issue #72) */}
            <section className={`${CARD} space-y-4`} aria-labelledby="gstr1-heading">
                <h2 id="gstr1-heading" className="text-base font-semibold text-slate-900 dark:text-slate-100">GSTR-1 and GSTR-3B</h2>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    An Excel file in the layout of the GST offline tool (template v2.1) for the period above, with your accountant's check in mind.
                    Nothing is filed from TruckOpti. Cancelled invoices are counted in the documents table only.
                </p>
                {gstr1.error && (
                    <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-700 dark:bg-red-950/40 dark:text-red-200">
                        {gstr1.error}
                    </p>
                )}
                {gstr1.plan && (
                    <dl data-testid="gstr3b-summary" className="grid gap-2 text-sm sm:grid-cols-3">
                        <div>
                            <dt className="text-slate-600 dark:text-slate-400">3.1(a) Taxable value you pay tax on</dt>
                            <dd className="font-semibold text-slate-900 dark:text-slate-100">
                                {formatInr(Math.round(gstr1.plan.gstr3b.taxable.taxableValue * 100))}
                                <span className="block text-xs font-normal text-slate-600 dark:text-slate-400">
                                    IGST {formatInr(Math.round(gstr1.plan.gstr3b.taxable.igst * 100))}, CGST {formatInr(Math.round(gstr1.plan.gstr3b.taxable.cgst * 100))}, SGST {formatInr(Math.round(gstr1.plan.gstr3b.taxable.sgst * 100))}
                                </span>
                            </dd>
                        </div>
                        <div>
                            <dt className="text-slate-600 dark:text-slate-400">3.1(c) Nil rated and exempt</dt>
                            <dd className="font-semibold text-slate-900 dark:text-slate-100">{formatInr(Math.round(gstr1.plan.gstr3b.nilExempt * 100))}</dd>
                        </div>
                        <div>
                            <dt className="text-slate-600 dark:text-slate-400">Client pays under reverse charge</dt>
                            <dd className="font-semibold text-slate-900 dark:text-slate-100">
                                {formatInr(Math.round(gstr1.plan.gstr3b.reverseChargeOutwardTaxable * 100))}
                                <span className="block text-xs font-normal text-slate-600 dark:text-slate-400">No tax by you. Ask your accountant which 3B row to show it in.</span>
                            </dd>
                        </div>
                    </dl>
                )}
                <button
                    type="button"
                    data-testid="gstr1-download"
                    className={SECONDARY_BTN}
                    disabled={!gstr1.plan}
                    onClick={() => void downloadGstr1()}
                >
                    <Download size={16} aria-hidden="true" /> Download GSTR-1 Excel
                </button>
            </section>
        </div>
    )
}

/** The current draft of one client's two override fields, with empty defaults. */
function draftClientDraft(drafts: Record<string, OverrideDraft>, clientId: string): OverrideDraft {
    return drafts[clientId] ?? { party: '', trade: '' }
}
