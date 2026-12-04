// Tally Prime and Busy voucher export for freight invoices (issue #71). Pure: no React, no network, no clock.
//
// One Sales voucher per invoice. Signs: the party is debited with the net receivable (total less TDS), the TDS
// receivable is debited with the TDS, freight income and the output GST ledgers are credited, and the round-off
// goes on whichever side its sign puts it (positive: credit, negative: debit). Under reverse charge no tax ledger is
// posted. The voucher number is the invoice number, the date the invoice issue date, and the narration
// 'Freight <consignment numbers>'.
//
// Every amount is an integer number of paise. Every voucher must balance before any file is built.
// Text is escaped here (xmlText for XML, csvCell for CSV). The export never creates ledger masters unless the
// mapping asks for it (createMissingMasters, default off).

import { paiseToPlain } from './payrollCsv'
import { csvDocument } from './accounting/csvSafe'
import { BUSY_HEADER } from './accounting/busyCsv'
import { tallyDate, xmlText } from './accounting/tallyXml'
import { isIsoDate } from './accounting/voucherModel'

export type PartyNameSource = 'legal' | 'trade'
export type TallyDateFormat = 'YYYYMMDD' | 'DD-MM-YYYY'

export const PARTY_NAME_SOURCES: readonly PartyNameSource[] = ['legal', 'trade']
export const DATE_FORMATS: readonly TallyDateFormat[] = ['YYYYMMDD', 'DD-MM-YYYY']

export interface TallyMapping {
  /** The Tally company name exactly as it appears in Tally. Required for the XML file only. */
  companyName: string
  /** The Tally voucher type the vouchers are imported as. */
  voucherTypeName: string
  incomeLedger: string
  igstLedger: string
  cgstLedger: string
  sgstLedger: string
  tdsLedger: string
  roundOffLedger: string
  /** Group the party ledgers sit under (used only when masters are created). */
  partyGroup: string
  partyNameSource: PartyNameSource
  /** Date format of the Busy CSV. The Tally XML always uses YYYYMMDD, the only form Tally imports. */
  dateFormat: TallyDateFormat
  includeNarration: boolean
  /** Off by default: the importer must not create missing masters unless the owner asks for it. */
  createMissingMasters: boolean
}

export const DEFAULT_TALLY_MAPPING: TallyMapping = {
  companyName: '',
  voucherTypeName: 'Sales',
  incomeLedger: 'Freight Income',
  igstLedger: 'Output IGST',
  cgstLedger: 'Output CGST',
  sgstLedger: 'Output SGST',
  tdsLedger: 'TDS Receivable',
  roundOffLedger: 'Round Off',
  partyGroup: 'Sundry Debtors',
  partyNameSource: 'legal',
  dateFormat: 'YYYYMMDD',
  includeNarration: true,
  createMissingMasters: false,
}

/** Tally's own group names for the ledgers that are created with masters. Fixed by Tally, not by the agency. */
const PARENT_GROUP = {
  income: 'Sales Accounts',
  tax: 'Duties & Taxes',
  tds: 'Current Assets',
  roundOff: 'Indirect Expenses',
} as const

export class TallyExportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TallyExportError'
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/
const MAX_LEDGER_NAME = 100

export interface PartyNameInput {
  clientName: string
  /** Per-client override: the exact Tally ledger name. Wins over both name sources. */
  partyLedgerName: string | null
  /** Per-client trade name, used when the source is 'trade'. */
  tradeName: string | null
}

/** The Tally party ledger name for one client, or null when the client has none. */
export function resolvePartyName(input: PartyNameInput, source: PartyNameSource): string | null {
  const override = input.partyLedgerName?.trim()
  if (override) return override
  const name = source === 'trade' ? input.tradeName?.trim() : input.clientName.trim()
  return name ? name : null
}

export type UnmappedReason = 'missing_name' | 'no_trade_name' | 'invalid_name'

export interface UnmappedClient {
  clientId: string
  clientName: string
  reason: UnmappedReason
}

export const UNMAPPED_REASON_TEXT: Record<UnmappedReason, string> = {
  missing_name: 'No party ledger name. Give the client a Tally ledger name below.',
  no_trade_name: 'No trade name recorded. Enter one below, or switch the party name to the legal name.',
  invalid_name: 'The name is longer than 100 characters or has control characters. Give it a Tally ledger name below.',
}

export interface ClientMappingInput extends PartyNameInput {
  clientId: string
}

/** Clients whose party ledger name cannot be resolved or is not importable. Listed before any file is built. */
export function unmappedClients(clients: ClientMappingInput[], source: PartyNameSource): UnmappedClient[] {
  const out: UnmappedClient[] = []
  for (const client of clients) {
    const resolved = resolvePartyName(client, source)
    if (resolved === null) {
      out.push({
        clientId: client.clientId,
        clientName: client.clientName,
        reason: source === 'trade' ? 'no_trade_name' : 'missing_name',
      })
    } else if (resolved.length > MAX_LEDGER_NAME || CONTROL_CHARACTERS.test(resolved)) {
      out.push({ clientId: client.clientId, clientName: client.clientName, reason: 'invalid_name' })
    }
  }
  return out
}

/** Every problem with the ledger and format settings. An empty list means the mapping can build vouchers. */
export function mappingProblems(m: TallyMapping): string[] {
  const problems: string[] = []
  const text = (value: string, label: string, max: number) => {
    const t = value.trim()
    if (t === '') problems.push(`${label} is required.`)
    else if (t.length > max || CONTROL_CHARACTERS.test(t)) problems.push(`${label} must be at most ${max} characters with no control characters.`)
  }
  text(m.voucherTypeName, 'The voucher type', MAX_LEDGER_NAME)
  text(m.incomeLedger, 'The freight income ledger', MAX_LEDGER_NAME)
  text(m.igstLedger, 'The IGST ledger', MAX_LEDGER_NAME)
  text(m.cgstLedger, 'The CGST ledger', MAX_LEDGER_NAME)
  text(m.sgstLedger, 'The SGST ledger', MAX_LEDGER_NAME)
  text(m.tdsLedger, 'The TDS receivable ledger', MAX_LEDGER_NAME)
  text(m.roundOffLedger, 'The round-off ledger', MAX_LEDGER_NAME)
  text(m.partyGroup, 'The party group', MAX_LEDGER_NAME)
  const roles = [m.incomeLedger, m.igstLedger, m.cgstLedger, m.sgstLedger, m.tdsLedger, m.roundOffLedger].map((n) => n.trim().toLowerCase())
  if (roles.every((n) => n !== '') && new Set(roles).size !== roles.length) {
    problems.push('Each ledger role needs its own ledger name. Two of them match.')
  }
  if (m.companyName.length > 200 || CONTROL_CHARACTERS.test(m.companyName)) {
    problems.push('The Tally company name must be at most 200 characters with no control characters.')
  }
  if (!PARTY_NAME_SOURCES.includes(m.partyNameSource)) problems.push('Choose the legal name or the trade name as the party name.')
  if (!DATE_FORMATS.includes(m.dateFormat)) problems.push('Choose a date format.')
  return problems
}

export interface TallyInvoice {
  id: string
  invoiceNumber: string
  /** Issue date, YYYY-MM-DD. */
  issuedOn: string
  /** The Tally party ledger name, resolved with resolvePartyName. */
  partyName: string
  partyGstin: string | null
  /** Consignment note numbers the invoice bills. Empty for a free-form invoice. */
  consignmentNumbers: string[]
  reverseCharge: boolean
  subtotalPaise: number
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
  /** Signed: the server rounds the total to the whole rupee. */
  roundOffPaise: number
  totalPaise: number
  /** TDS the client deducted from this invoice: the stored total when the invoice has one, else the export-page entry. */
  tdsPaise: number
}

export type TallyRole = 'party' | 'tds' | 'income' | 'igst' | 'cgst' | 'sgst' | 'roundOff'

export interface TallyLine {
  role: TallyRole
  ledger: string
  side: 'debit' | 'credit'
  amountPaise: number
}

export interface TallyVoucher {
  /** The invoice id: a stable key for the voucher. */
  reference: string
  invoiceNumber: string
  date: string
  voucherType: string
  partyName: string
  partyGstin: string | null
  narration: string
  lines: TallyLine[]
}

/** 'Freight 1234, 1235', or 'Freight' when no consignment is linked. */
export function voucherNarration(consignmentNumbers: string[]): string {
  const refs = consignmentNumbers.map((n) => n.trim()).filter((n) => n !== '')
  return refs.length > 0 ? `Freight ${refs.join(', ')}` : 'Freight'
}

function compareInvoices(a: TallyInvoice, b: TallyInvoice): number {
  if (a.issuedOn !== b.issuedOn) return a.issuedOn < b.issuedOn ? -1 : 1
  if (a.invoiceNumber !== b.invoiceNumber) return a.invoiceNumber < b.invoiceNumber ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

const isWholePaise = (value: number) => Number.isSafeInteger(value)

function planOne(inv: TallyInvoice, m: TallyMapping): TallyVoucher {
  const fail = (message: string) => new TallyExportError(`Invoice ${inv.invoiceNumber}: ${message}`)

  if (!isIsoDate(inv.issuedOn)) throw fail(`the issue date "${inv.issuedOn}" is not a valid date.`)
  const amounts: [string, number][] = [
    ['subtotal', inv.subtotalPaise],
    ['CGST', inv.cgstPaise],
    ['SGST', inv.sgstPaise],
    ['IGST', inv.igstPaise],
    ['round-off', inv.roundOffPaise],
    ['total', inv.totalPaise],
    ['TDS', inv.tdsPaise],
  ]
  for (const [label, value] of amounts) {
    if (!isWholePaise(value)) throw fail(`the ${label} is not a whole number of paise.`)
  }
  if (inv.subtotalPaise < 0 || inv.cgstPaise < 0 || inv.sgstPaise < 0 || inv.igstPaise < 0 || inv.tdsPaise < 0) {
    throw fail('an amount is negative.')
  }
  if (inv.totalPaise <= 0) throw fail('the invoice total must be more than zero.')
  if (inv.tdsPaise >= inv.totalPaise) throw fail('the TDS must be less than the invoice total.')
  if (inv.subtotalPaise + inv.cgstPaise + inv.sgstPaise + inv.igstPaise + inv.roundOffPaise !== inv.totalPaise) {
    throw fail('its parts do not add up to the total.')
  }
  if (inv.reverseCharge && inv.cgstPaise + inv.sgstPaise + inv.igstPaise !== 0) {
    throw fail('a reverse-charge invoice carries tax amounts.')
  }

  const partyName = inv.partyName.trim()
  if (partyName === '') throw fail('the client has no Tally party ledger name. Map the client before exporting.')
  const ledgerRoles = [m.incomeLedger, m.igstLedger, m.cgstLedger, m.sgstLedger, m.tdsLedger, m.roundOffLedger]
  if (ledgerRoles.some((n) => n.trim().toLowerCase() === partyName.toLowerCase())) {
    throw fail(`the party ledger "${partyName}" is also one of the ledgers in the mapping.`)
  }

  const candidates: TallyLine[] = [
    { role: 'party', ledger: partyName, side: 'debit', amountPaise: inv.totalPaise - inv.tdsPaise },
    { role: 'tds', ledger: m.tdsLedger.trim(), side: 'debit', amountPaise: inv.tdsPaise },
    { role: 'income', ledger: m.incomeLedger.trim(), side: 'credit', amountPaise: inv.subtotalPaise },
  ]
  if (!inv.reverseCharge) {
    candidates.push(
      { role: 'igst', ledger: m.igstLedger.trim(), side: 'credit', amountPaise: inv.igstPaise },
      { role: 'cgst', ledger: m.cgstLedger.trim(), side: 'credit', amountPaise: inv.cgstPaise },
      { role: 'sgst', ledger: m.sgstLedger.trim(), side: 'credit', amountPaise: inv.sgstPaise }
    )
  }
  if (inv.roundOffPaise > 0) {
    candidates.push({ role: 'roundOff', ledger: m.roundOffLedger.trim(), side: 'credit', amountPaise: inv.roundOffPaise })
  } else if (inv.roundOffPaise < 0) {
    candidates.push({ role: 'roundOff', ledger: m.roundOffLedger.trim(), side: 'debit', amountPaise: -inv.roundOffPaise })
  }
  const lines = candidates.filter((l) => l.amountPaise > 0)

  let debits = 0
  let credits = 0
  for (const l of lines) {
    if (l.side === 'debit') debits += l.amountPaise
    else credits += l.amountPaise
  }
  if (debits !== credits) throw fail(`debits ${debits} paise and credits ${credits} paise do not balance.`)

  return {
    reference: inv.id,
    invoiceNumber: inv.invoiceNumber.trim(),
    date: inv.issuedOn,
    voucherType: m.voucherTypeName.trim(),
    partyName,
    partyGstin: inv.partyGstin?.trim() || null,
    narration: voucherNarration(inv.consignmentNumbers),
    lines,
  }
}

/**
 * One balanced voucher per invoice, in issue-date then invoice-number order (deterministic). Throws
 * TallyExportError for the first invoice or setting that cannot be exported, so nothing is built half-way.
 */
export function planTallyVouchers(invoices: TallyInvoice[], mapping: TallyMapping): TallyVoucher[] {
  const [problem] = mappingProblems(mapping)
  if (problem) throw new TallyExportError(problem)
  return [...invoices].sort(compareInvoices).map((inv) => planOne(inv, mapping))
}

/** The date in the format the Busy CSV uses. The Tally XML always uses YYYYMMDD. */
export function exportDate(isoDate: string, format: TallyDateFormat): string {
  if (format === 'DD-MM-YYYY') {
    const [y, m, d] = isoDate.split('-')
    return `${d}-${m}-${y}`
  }
  return tallyDate(isoDate)
}

function ledgerEntryXml(line: TallyLine): string {
  const debit = line.side === 'debit'
  const amount = debit ? `-${paiseToPlain(line.amountPaise)}` : paiseToPlain(line.amountPaise)
  return [
    '<ALLLEDGERENTRIES.LIST>',
    `<LEDGERNAME>${xmlText(line.ledger)}</LEDGERNAME>`,
    `<ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>`,
    `<ISPARTYLEDGER>${line.role === 'party' ? 'Yes' : 'No'}</ISPARTYLEDGER>`,
    `<AMOUNT>${amount}</AMOUNT>`,
    '</ALLLEDGERENTRIES.LIST>',
  ].join('')
}

function voucherXml(v: TallyVoucher, m: TallyMapping): string {
  const parts = [
    '<TALLYMESSAGE xmlns:UDF="TallyUDF">',
    `<VOUCHER VCHTYPE="${xmlText(v.voucherType)}" ACTION="Create" OBJVIEW="Invoice Voucher View">`,
    `<DATE>${tallyDate(v.date)}</DATE>`,
    `<VOUCHERTYPENAME>${xmlText(v.voucherType)}</VOUCHERTYPENAME>`,
    `<VOUCHERNUMBER>${xmlText(v.invoiceNumber)}</VOUCHERNUMBER>`,
    `<PARTYLEDGERNAME>${xmlText(v.partyName)}</PARTYLEDGERNAME>`,
  ]
  if (v.partyGstin) parts.push(`<PARTYGSTIN>${xmlText(v.partyGstin)}</PARTYGSTIN>`)
  if (m.includeNarration) parts.push(`<NARRATION>${xmlText(v.narration)}</NARRATION>`)
  for (const line of v.lines) parts.push(ledgerEntryXml(line))
  parts.push('</VOUCHER>', '</TALLYMESSAGE>')
  return parts.join('')
}

/** The parent group Tally files a role's ledger under when the export creates it. */
function parentFor(role: TallyRole, m: TallyMapping): string {
  switch (role) {
    case 'party':
      return m.partyGroup.trim()
    case 'income':
      return PARENT_GROUP.income
    case 'igst':
    case 'cgst':
    case 'sgst':
      return PARENT_GROUP.tax
    case 'tds':
      return PARENT_GROUP.tds
    case 'roundOff':
      return PARENT_GROUP.roundOff
  }
}

/** One LEDGER master per distinct ledger, in first-use order. Only written when createMissingMasters is on. */
function ledgerMastersXml(vouchers: TallyVoucher[], m: TallyMapping): string[] {
  const seen = new Map<string, { name: string; parent: string; gstin: string | null }>()
  for (const v of vouchers) {
    for (const line of v.lines) {
      const key = line.ledger.toLowerCase()
      if (seen.has(key)) continue
      seen.set(key, {
        name: line.ledger,
        parent: parentFor(line.role, m),
        gstin: line.role === 'party' ? v.partyGstin : null,
      })
    }
  }
  return [...seen.values()].map((l) => {
    const gstin = l.gstin ? `<PARTYGSTIN>${xmlText(l.gstin)}</PARTYGSTIN>` : ''
    const billwise = l.parent === m.partyGroup.trim() ? '<ISBILLWISEON>Yes</ISBILLWISEON>' : ''
    return (
      '<TALLYMESSAGE xmlns:UDF="TallyUDF">' +
      `<LEDGER NAME="${xmlText(l.name)}" ACTION="Create">` +
      `<NAME.LIST><NAME>${xmlText(l.name)}</NAME></NAME.LIST>` +
      `<PARENT>${xmlText(l.parent)}</PARENT>` +
      billwise +
      gstin +
      '</LEDGER></TALLYMESSAGE>'
    )
  })
}

/**
 * Tally Prime import file (ENVELOPE / HEADER / BODY / IMPORTDATA). Throws TallyExportError when the company name is
 * blank or a voucher does not balance. An empty voucher list gives a valid envelope that imports nothing.
 */
export function buildTallyXml(vouchers: TallyVoucher[], mapping: TallyMapping): string {
  const company = mapping.companyName.trim()
  if (company === '') throw new TallyExportError('Enter the Tally company name exactly as it appears in Tally.')
  const [problem] = mappingProblems(mapping)
  if (problem) throw new TallyExportError(problem)
  for (const v of vouchers) {
    const debits = v.lines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amountPaise, 0)
    const credits = v.lines.filter((l) => l.side === 'credit').reduce((s, l) => s + l.amountPaise, 0)
    if (debits !== credits) throw new TallyExportError(`Voucher ${v.invoiceNumber} does not balance. Nothing was exported.`)
  }
  const masters = mapping.createMissingMasters ? ledgerMastersXml(vouchers, mapping) : []
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ENVELOPE>',
    '<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>',
    '<BODY><IMPORTDATA>',
    '<REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>',
    `<STATICVARIABLES><SVCURRENTCOMPANY>${xmlText(company)}</SVCURRENTCOMPANY></STATICVARIABLES>`,
    '</REQUESTDESC>',
    '<REQUESTDATA>',
    ...masters,
    ...vouchers.map((v) => voucherXml(v, mapping)),
    '</REQUESTDATA>',
    '</IMPORTDATA></BODY>',
    '</ENVELOPE>',
    '',
  ].join('\n')
}

/**
 * Busy voucher CSV, the fallback: one row per voucher line, the same columns as the accounting exports
 * (Date, Voucher Type, Voucher No, Ledger Name, Debit, Credit, Narration). Every cell goes through csvCell.
 */
export function buildBusyVoucherCsv(vouchers: TallyVoucher[], mapping: TallyMapping): string {
  const rows: (string | number)[][] = []
  for (const v of vouchers) {
    for (const line of v.lines) {
      const debit = line.side === 'debit'
      rows.push([
        exportDate(v.date, mapping.dateFormat),
        v.voucherType,
        v.invoiceNumber,
        line.ledger,
        debit ? paiseToPlain(line.amountPaise) : '',
        debit ? '' : paiseToPlain(line.amountPaise),
        mapping.includeNarration ? v.narration : '',
      ])
    }
  }
  return csvDocument(BUSY_HEADER, rows)
}
