// Tally Prime import XML (ENVELOPE / HEADER / BODY / IMPORTDATA). Pure.
// Sign convention used for AMOUNT: a debit is a negative amount with
// ISDEEMEDPOSITIVE=Yes, a credit is a positive amount with ISDEEMEDPOSITIVE=No.
// The voucher types Payment, Journal and Sales must already exist in the
// target Tally company under those exact names (Tally defaults).

import { paiseToPlain } from '../payrollCsv'
import { AccountingExportError, validateVouchers, type LedgerLine, type Voucher } from './voucherModel'

// Characters XML 1.0 forbids even when escaped (control characters other than tab, LF and CR).
// eslint-disable-next-line no-control-regex
const XML_FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g

/** Escapes text for an XML element and strips characters XML cannot carry. */
export function xmlText(value: string): string {
  return value
    .replace(XML_FORBIDDEN, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 2026-11-30 -> 20261130 (Tally date format). */
export function tallyDate(isoDate: string): string {
  return isoDate.replace(/-/g, '')
}

function ledgerEntryXml(line: LedgerLine): string {
  const debit = line.side === 'debit'
  const amount = debit ? `-${paiseToPlain(line.amountPaise)}` : paiseToPlain(line.amountPaise)
  return [
    '<LEDGERENTRIES.LIST>',
    `<LEDGERNAME>${xmlText(line.ledger.trim())}</LEDGERNAME>`,
    `<ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>`,
    '<ISPARTYLEDGER>No</ISPARTYLEDGER>',
    `<AMOUNT>${amount}</AMOUNT>`,
    '</LEDGERENTRIES.LIST>',
  ].join('')
}

function voucherXml(v: Voucher): string {
  return [
    '<TALLYMESSAGE xmlns:UDF="TallyUDF">',
    `<VOUCHER VCHTYPE="${v.type}" ACTION="Create" OBJVIEW="Accounting Voucher View">`,
    `<DATE>${tallyDate(v.date)}</DATE>`,
    `<VOUCHERTYPENAME>${v.type}</VOUCHERTYPENAME>`,
    `<VOUCHERNUMBER>${xmlText(v.reference)}</VOUCHERNUMBER>`,
    `<NARRATION>${xmlText(v.narration)}</NARRATION>`,
    ...v.lines.map(ledgerEntryXml),
    '</VOUCHER>',
    '</TALLYMESSAGE>',
  ].join('')
}

/**
 * Builds one Tally import file. Throws AccountingExportError when the company
 * name is blank or any voucher does not balance. An empty voucher list gives a
 * valid envelope with no TALLYMESSAGE, which Tally imports as nothing.
 */
export function buildTallyXml(vouchers: Voucher[], options: { companyName: string }): string {
  const company = options.companyName.trim()
  if (company === '') throw new AccountingExportError('Enter the Tally company name exactly as it appears in Tally.')
  validateVouchers(vouchers)
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ENVELOPE>',
    '<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>',
    '<BODY><IMPORTDATA>',
    '<REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>',
    `<STATICVARIABLES><SVCURRENTCOMPANY>${xmlText(company)}</SVCURRENTCOMPANY></STATICVARIABLES>`,
    '</REQUESTDESC>',
    '<REQUESTDATA>',
    ...vouchers.map(voucherXml),
    '</REQUESTDATA>',
    '</IMPORTDATA></BODY>',
    '</ENVELOPE>',
    '',
  ].join('\n')
}
