import { describe, expect, it } from 'vitest'
import {
  ageBucket,
  dueDateFor,
  invoiceDateIst,
  outstandingReport,
  outstandingReportCsv,
  OUTSTANDING_HEADERS,
  daysBetween,
  addDays,
} from './outstandingReport'
import type { InvoiceClient, InvoiceRow } from '../../services/agencyInvoicesApi'

const AS_OF = '2026-12-04'

const client = (id: string, name: string, terms: number | null = 30): InvoiceClient => ({
  id,
  client_name: name,
  status: 'active',
  payment_terms_days: terms,
  client_gstin: null,
})

const invoice = (over: Partial<InvoiceRow> & Pick<InvoiceRow, 'id' | 'client_id'>): InvoiceRow => ({
  gst_treatment: null,
  gst_client_override: null,
  sac_code: null,
  supplier_gstin: null,
  recipient_gstin: null,
  recipient_gstin_recorded: false,
  invoice_number: 'INV/1',
  status: 'issued',
  supplier_state_code: '27',
  place_of_supply_state_code: '27',
  gst_rate_pct: 18,
  reverse_charge: false,
  subtotal_paise: 100000,
  cgst_paise: 0,
  sgst_paise: 0,
  igst_paise: 0,
  round_off_paise: 0,
  total_paise: 100000,
  paid_paise: 0,
  tds_paise: 0,
  version: 1,
  cancelled_reason: null,
  consignment_id: null,
  created_at: '2026-01-01T06:00:00+05:30',
  ...over,
})

// Invoice dated `days` before AS_OF with 0 terms, so the due date is the invoice day and
// days past due equals the age in days. Built from the IST day to keep the boundaries exact.
const dayIst = (daysBeforeAsOf: number) => `${addDays(AS_OF, -daysBeforeAsOf)}T10:00:00+05:30`

describe('daysBetween and addDays', () => {
  it('counts whole days across month and year boundaries', () => {
    expect(daysBetween('2026-11-30', '2026-12-01')).toBe(1)
    expect(daysBetween('2026-12-31', '2026-01-01')).toBe(-364)
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
  })

  it('returns null for malformed days instead of throwing', () => {
    expect(daysBetween('nope', AS_OF)).toBeNull()
    expect(addDays('2026-13-01', 1)).toBeNull()
  })
})

describe('ageBucket boundaries', () => {
  it('places day 30 in 0-30 and day 31 in 31-60', () => {
    expect(ageBucket(0)).toBe('days0to30')
    expect(ageBucket(30)).toBe('days0to30')
    expect(ageBucket(31)).toBe('days31to60')
  })

  it('places day 60 in 31-60 and day 61 in 61-90', () => {
    expect(ageBucket(60)).toBe('days31to60')
    expect(ageBucket(61)).toBe('days61to90')
  })

  it('places day 90 in 61-90 and day 91 in 90+', () => {
    expect(ageBucket(90)).toBe('days61to90')
    expect(ageBucket(91)).toBe('days90plus')
  })

  it('treats negative days past due as not yet due', () => {
    expect(ageBucket(-1)).toBe('notDue')
  })
})

describe('due dates and invoice days', () => {
  it('reads the invoice day in IST, not UTC', () => {
    // 2026-12-03 20:00 UTC is 2026-12-04 01:30 in India.
    expect(invoiceDateIst('2026-12-03T20:00:00Z')).toBe('2026-12-04')
    expect(invoiceDateIst('not a date')).toBeNull()
    expect(invoiceDateIst(undefined)).toBeNull()
  })

  it('adds payment terms and treats missing terms as zero', () => {
    expect(dueDateFor('2026-11-01', 30)).toBe('2026-12-01')
    expect(dueDateFor('2026-11-01', null)).toBe('2026-11-01')
  })
})

describe('outstandingReport', () => {
  it('returns an empty report when there are no invoices', () => {
    const report = outstandingReport({ asOf: AS_OF, invoices: [], clients: [client('c-1', 'Acme')] })
    expect(report.rows).toEqual([])
    expect(report.totals.outstandingPaise).toBe(0)
    expect(report.totals.openInvoices).toBe(0)
    expect(report.skippedInvoices).toBe(0)
    expect(report.clientsWithoutTerms).toBe(0)
  })

  it('never throws on null or malformed input', () => {
    expect(outstandingReport(null).rows).toEqual([])
    expect(outstandingReport({ asOf: AS_OF, invoices: null, clients: null }).rows).toEqual([])
    expect(outstandingReport({ asOf: '', invoices: [invoice({ id: 'i', client_id: 'c' })] }).skippedInvoices).toBe(1)
  })

  it('excludes paid and cancelled invoices and counts only the open ones', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', 'Acme', 0)],
      invoices: [
        invoice({ id: 'paid', client_id: 'c-1', status: 'paid', paid_paise: 100000, created_at: dayIst(100) }),
        invoice({ id: 'void', client_id: 'c-1', status: 'cancelled', created_at: dayIst(100) }),
        invoice({ id: 'open', client_id: 'c-1', status: 'issued', total_paise: 5000, created_at: dayIst(10) }),
      ],
    })
    expect(report.totals.openInvoices).toBe(1)
    expect(report.totals.outstandingPaise).toBe(5000)
    expect(report.rows[0].openInvoices).toBe(1)
  })

  it('subtracts partial payments and buckets the remaining balance only', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', 'Acme', 0)],
      invoices: [
        invoice({
          id: 'part',
          client_id: 'c-1',
          status: 'partly_paid',
          total_paise: 100000,
          paid_paise: 30000,
          created_at: dayIst(45),
        }),
      ],
    })
    const row = report.rows[0]
    expect(row.outstandingPaise).toBe(70000)
    expect(row.buckets.days31to60).toBe(70000)
    expect(row.buckets.days0to30).toBe(0)
  })

  it('counts TDS as settled: cash plus TDS reduce the balance, and a TDS-settled invoice drops out', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', 'Acme', 0)],
      invoices: [
        // 1,00,000 total: 40,000 cash and 30,000 TDS received, so 30,000 is still open.
        invoice({ id: 'tds-part', client_id: 'c-1', status: 'partly_paid', total_paise: 100000, paid_paise: 70000, tds_paise: 30000, created_at: dayIst(45) }),
        // Fully settled by cash plus TDS: status paid, so it is excluded.
        invoice({ id: 'tds-full', client_id: 'c-1', status: 'paid', total_paise: 50000, paid_paise: 50000, tds_paise: 5000, created_at: dayIst(45) }),
      ],
    })
    expect(report.totals.openInvoices).toBe(1)
    expect(report.totals.outstandingPaise).toBe(30000)
    expect(report.rows[0].buckets.days31to60).toBe(30000)
  })

  it('splits one client across buckets and keeps buckets equal to the outstanding total', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', 'Acme', 0), client('c-2', 'Beta', 0)],
      invoices: [
        invoice({ id: 'a', client_id: 'c-1', total_paise: 1000, created_at: dayIst(30) }), // 0-30
        invoice({ id: 'b', client_id: 'c-1', total_paise: 2000, created_at: dayIst(31) }), // 31-60
        invoice({ id: 'c', client_id: 'c-1', total_paise: 4000, created_at: dayIst(61) }), // 61-90
        invoice({ id: 'd', client_id: 'c-1', total_paise: 8000, created_at: dayIst(91) }), // 90+
        invoice({ id: 'e', client_id: 'c-2', total_paise: 500, created_at: dayIst(-5) }), // not due
      ],
    })
    const acme = report.rows.find((r) => r.clientId === 'c-1')!
    expect(acme.buckets).toEqual({ notDue: 0, days0to30: 1000, days31to60: 2000, days61to90: 4000, days90plus: 8000 })
    const sum = Object.values(acme.buckets).reduce((s, v) => s + v, 0)
    expect(sum).toBe(acme.outstandingPaise)
    expect(report.rows.find((r) => r.clientId === 'c-2')!.buckets.notDue).toBe(500)
    expect(report.totals.outstandingPaise).toBe(15500)
    expect(report.totals.buckets.days90plus).toBe(8000)
  })

  it('sorts clients by outstanding total, largest first', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', 'Small', 0), client('c-2', 'Big', 0)],
      invoices: [
        invoice({ id: 'a', client_id: 'c-1', total_paise: 100, created_at: dayIst(1) }),
        invoice({ id: 'b', client_id: 'c-2', total_paise: 900, created_at: dayIst(1) }),
      ],
    })
    expect(report.rows.map((r) => r.clientName)).toEqual(['Big', 'Small'])
  })

  it('ages a client without terms from the invoice date and flags it', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', 'NoTerms', null)],
      invoices: [invoice({ id: 'a', client_id: 'c-1', total_paise: 700, created_at: dayIst(40) })],
    })
    expect(report.rows[0].termsMissing).toBe(true)
    expect(report.rows[0].buckets.days31to60).toBe(700)
    expect(report.clientsWithoutTerms).toBe(1)
  })

  it('uses payment terms to push the due date later', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', 'Net30', 30)],
      invoices: [invoice({ id: 'a', client_id: 'c-1', total_paise: 700, created_at: dayIst(40) })],
    })
    // Issued 40 days ago with Net 30: due 10 days ago, so 10 days past due.
    expect(report.rows[0].buckets.days0to30).toBe(700)
    expect(report.rows[0].termsMissing).toBe(false)
  })

  it('names an invoice whose client is missing as an unknown client', () => {
    const report = outstandingReport({ asOf: AS_OF, clients: [], invoices: [invoice({ id: 'a', client_id: 'gone', created_at: dayIst(5) })] })
    expect(report.rows[0].clientName).toBe('Unknown client')
    expect(report.rows[0].termsMissing).toBe(true)
  })

  it('skips and counts an open invoice whose date cannot be read, without breaking totals', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', 'Acme', 0)],
      invoices: [
        invoice({ id: 'bad', client_id: 'c-1', created_at: 'garbage' }),
        invoice({ id: 'ok', client_id: 'c-1', total_paise: 300, created_at: dayIst(3) }),
      ],
    })
    expect(report.skippedInvoices).toBe(1)
    expect(report.totals.outstandingPaise).toBe(300)
  })
})

describe('outstandingReportCsv', () => {
  it('uses the same headers as the on-screen table and writes paise as plain rupees', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', 'Acme, Ltd', 0)],
      invoices: [invoice({ id: 'a', client_id: 'c-1', total_paise: 123450, created_at: dayIst(10) })],
    })
    const lines = outstandingReportCsv(report).trimEnd().split('\r\n')
    expect(lines[0]).toBe(OUTSTANDING_HEADERS.join(','))
    expect(lines[1]).toBe('"Acme, Ltd",1,1234.50,0.00,1234.50,0.00,0.00,0.00')
    expect(lines[2]).toBe('TOTAL,1,1234.50,0.00,1234.50,0.00,0.00,0.00')
  })

  it('neutralises a client name that starts with a formula character', () => {
    const report = outstandingReport({
      asOf: AS_OF,
      clients: [client('c-1', '=HYPERLINK("x")', 0)],
      invoices: [invoice({ id: 'a', client_id: 'c-1', total_paise: 100, created_at: dayIst(1) })],
    })
    const body = outstandingReportCsv(report)
    expect(body).toContain(`"'=HYPERLINK(""x"")"`)
  })
})
