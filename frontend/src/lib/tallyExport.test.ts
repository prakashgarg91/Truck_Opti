import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TALLY_MAPPING,
  TallyExportError,
  buildBusyVoucherCsv,
  buildTallyXml,
  mappingProblems,
  planTallyVouchers,
  resolvePartyName,
  unmappedClients,
  voucherNarration,
  type TallyInvoice,
  type TallyMapping,
} from './tallyExport'

const MAP: TallyMapping = { ...DEFAULT_TALLY_MAPPING, companyName: 'Test Transport Co' }

/** A registered client invoice (intra-state CGST+SGST at 18 percent unless overridden). */
function invoice(over: Partial<TallyInvoice> = {}): TallyInvoice {
  return {
    id: 'inv-1',
    invoiceNumber: 'INV/2026-27/000001',
    issuedOn: '2026-11-30',
    partyName: 'Acme Logistics',
    partyGstin: '27ABCDE1234F1Z5',
    consignmentNumbers: ['GR-1001'],
    reverseCharge: false,
    subtotalPaise: 100000,
    cgstPaise: 9000,
    sgstPaise: 9000,
    igstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 118000,
    tdsPaise: 0,
    ...over,
  }
}

/** The TALLYMESSAGE blocks of a file, in order. */
function messages(xml: string): string[] {
  return xml.match(/<TALLYMESSAGE[\s\S]*?<\/TALLYMESSAGE>/g) ?? []
}

/** Ledger name and signed amount of each line of a voucher, as Tally reads them. */
function lineSummary(voucherXml: string): string[] {
  return (voucherXml.match(/<ALLLEDGERENTRIES\.LIST>[\s\S]*?<\/ALLLEDGERENTRIES\.LIST>/g) ?? []).map((block) => {
    const ledger = /<LEDGERNAME>([\s\S]*?)<\/LEDGERNAME>/.exec(block)?.[1] ?? ''
    const amount = /<AMOUNT>([\s\S]*?)<\/AMOUNT>/.exec(block)?.[1] ?? ''
    return `${ledger} ${amount}`
  })
}

describe('planTallyVouchers: signs and ledgers', () => {
  it('reverse charge: party debited with the total, income credited, no tax ledger', () => {
    const [v] = planTallyVouchers(
      [invoice({ reverseCharge: true, cgstPaise: 0, sgstPaise: 0, totalPaise: 100000 })],
      MAP
    )
    expect(v.lines.map((l) => `${l.role} ${l.side} ${l.amountPaise}`)).toEqual(['party debit 100000', 'income credit 100000'])
  })

  it('intra-state forward: party debit total, income credit, CGST and SGST credit', () => {
    const [v] = planTallyVouchers([invoice()], MAP)
    expect(v.lines.map((l) => `${l.ledger} ${l.side} ${l.amountPaise}`)).toEqual([
      'Acme Logistics debit 118000',
      'Freight Income credit 100000',
      'Output CGST credit 9000',
      'Output SGST credit 9000',
    ])
  })

  it('inter-state forward: IGST credit, no CGST or SGST', () => {
    const [v] = planTallyVouchers(
      [invoice({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000 })],
      MAP
    )
    expect(v.lines.map((l) => `${l.ledger} ${l.side} ${l.amountPaise}`)).toEqual([
      'Acme Logistics debit 118000',
      'Freight Income credit 100000',
      'Output IGST credit 18000',
    ])
  })

  it('TDS: party debit reduced by the TDS, TDS receivable debited with it', () => {
    const [v] = planTallyVouchers([invoice({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000, tdsPaise: 2360 })], MAP)
    expect(v.lines.map((l) => `${l.ledger} ${l.side} ${l.amountPaise}`)).toEqual([
      'Acme Logistics debit 115640',
      'TDS Receivable debit 2360',
      'Freight Income credit 100000',
      'Output IGST credit 18000',
    ])
  })

  it('positive round-off is credited to round off', () => {
    const [v] = planTallyVouchers(
      [invoice({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000, roundOffPaise: 50, totalPaise: 118050 })],
      MAP
    )
    expect(v.lines.find((l) => l.role === 'roundOff')).toEqual({ role: 'roundOff', ledger: 'Round Off', side: 'credit', amountPaise: 50 })
  })

  it('negative round-off is debited to the same round-off ledger', () => {
    const [v] = planTallyVouchers(
      [invoice({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000, roundOffPaise: -40, totalPaise: 117960 })],
      MAP
    )
    expect(v.lines.find((l) => l.role === 'roundOff')).toEqual({ role: 'roundOff', ledger: 'Round Off', side: 'debit', amountPaise: 40 })
  })

  it('the voucher number is the invoice number, dated the issue date, narrated Freight with the GR numbers', () => {
    const [v] = planTallyVouchers([invoice({ consignmentNumbers: ['GR-1001', 'GR-1002'] })], MAP)
    expect(v.invoiceNumber).toBe('INV/2026-27/000001')
    expect(v.date).toBe('2026-11-30')
    expect(v.narration).toBe('Freight GR-1001, GR-1002')
    expect(voucherNarration([])).toBe('Freight')
  })

  it('uses the mapping names for every ledger, not the defaults', () => {
    const custom: TallyMapping = {
      ...MAP,
      voucherTypeName: 'Freight Sales',
      incomeLedger: 'GTA Income',
      igstLedger: 'IGST Out',
      cgstLedger: 'CGST Out',
      sgstLedger: 'SGST Out',
      tdsLedger: 'TDS Recv',
      roundOffLedger: 'Rounding',
    }
    const [v] = planTallyVouchers([invoice({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000 })], custom)
    expect(v.voucherType).toBe('Freight Sales')
    expect(v.lines.map((l) => l.ledger)).toEqual(['Acme Logistics', 'GTA Income', 'IGST Out'])
  })

  it('orders vouchers by issue date then invoice number, whatever order they arrive in', () => {
    const vouchers = planTallyVouchers(
      [invoice({ id: 'b', invoiceNumber: 'INV/2', issuedOn: '2026-12-01' }), invoice({ id: 'a', invoiceNumber: 'INV/1', issuedOn: '2026-11-30' })],
      MAP
    )
    expect(vouchers.map((v) => v.invoiceNumber)).toEqual(['INV/1', 'INV/2'])
  })

  it('refuses an invoice whose parts do not add up, naming the invoice, and builds nothing', () => {
    expect(() => planTallyVouchers([invoice({ totalPaise: 118001 })], MAP)).toThrow(TallyExportError)
    expect(() => planTallyVouchers([invoice({ totalPaise: 118001 })], MAP)).toThrow(/INV\/2026-27\/000001/)
  })

  it('refuses TDS equal to or above the total, a zero total, and a reverse-charge invoice with tax', () => {
    expect(() => planTallyVouchers([invoice({ tdsPaise: 118000 })], MAP)).toThrow(/TDS must be less than/)
    expect(() => planTallyVouchers([invoice({ totalPaise: 0, subtotalPaise: 0, cgstPaise: 0, sgstPaise: 0 })], MAP)).toThrow(/more than zero/)
    expect(() => planTallyVouchers([invoice({ reverseCharge: true })], MAP)).toThrow(/reverse-charge invoice carries tax/)
  })

  it('refuses a party ledger that is also a ledger in the mapping', () => {
    expect(() => planTallyVouchers([invoice({ partyName: 'freight income' })], MAP)).toThrow(/also one of the ledgers/)
  })

  it('refuses an invoice with no party ledger name', () => {
    expect(() => planTallyVouchers([invoice({ partyName: '  ' })], MAP)).toThrow(/Map the client before exporting/)
  })
})

describe('Tally XML (snapshot-style)', () => {
  it('reverse-charge voucher: exact text', () => {
    const xml = buildTallyXml(planTallyVouchers([invoice({ reverseCharge: true, cgstPaise: 0, sgstPaise: 0, totalPaise: 100000 })], MAP), MAP)
    expect(messages(xml)).toEqual([
      '<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="Sales" ACTION="Create" OBJVIEW="Invoice Voucher View">' +
        '<DATE>20261130</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>INV/2026-27/000001</VOUCHERNUMBER>' +
        '<PARTYLEDGERNAME>Acme Logistics</PARTYLEDGERNAME><PARTYGSTIN>27ABCDE1234F1Z5</PARTYGSTIN>' +
        '<NARRATION>Freight GR-1001</NARRATION>' +
        '<ALLLEDGERENTRIES.LIST><LEDGERNAME>Acme Logistics</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>' +
        '<ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>-1000.00</AMOUNT></ALLLEDGERENTRIES.LIST>' +
        '<ALLLEDGERENTRIES.LIST><LEDGERNAME>Freight Income</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>' +
        '<ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>1000.00</AMOUNT></ALLLEDGERENTRIES.LIST>' +
        '</VOUCHER></TALLYMESSAGE>',
    ])
  })

  it('wraps the vouchers in the Tally envelope for the named company', () => {
    const xml = buildTallyXml(planTallyVouchers([invoice()], MAP), MAP)
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE>\n<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>\n')).toBe(true)
    expect(xml).toContain('<SVCURRENTCOMPANY>Test Transport Co</SVCURRENTCOMPANY>')
    expect(xml.endsWith('</ENVELOPE>\n')).toBe(true)
  })

  it('forward intra-state: CGST and SGST credited, the total debited to the party', () => {
    const xml = buildTallyXml(planTallyVouchers([invoice()], MAP), MAP)
    expect(lineSummary(xml)).toEqual([
      'Acme Logistics -1180.00',
      'Freight Income 1000.00',
      'Output CGST 90.00',
      'Output SGST 90.00',
    ])
  })

  it('forward inter-state: IGST only', () => {
    const xml = buildTallyXml(planTallyVouchers([invoice({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000 })], MAP), MAP)
    expect(lineSummary(xml)).toEqual(['Acme Logistics -1180.00', 'Freight Income 1000.00', 'Output IGST 180.00'])
  })

  it('TDS: the party line is reduced and the TDS receivable is debited', () => {
    const xml = buildTallyXml(planTallyVouchers([invoice({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000, tdsPaise: 2360 })], MAP), MAP)
    expect(lineSummary(xml)).toEqual(['Acme Logistics -1156.40', 'TDS Receivable -23.60', 'Freight Income 1000.00', 'Output IGST 180.00'])
  })

  it('round-off: positive is a credit, negative is a debit on the same ledger', () => {
    const up = buildTallyXml(
      planTallyVouchers([invoice({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000, roundOffPaise: 50, totalPaise: 118050 })], MAP),
      MAP
    )
    expect(lineSummary(up)).toContain('Round Off 0.50')
    const down = buildTallyXml(
      planTallyVouchers([invoice({ cgstPaise: 0, sgstPaise: 0, igstPaise: 18000, roundOffPaise: -40, totalPaise: 117960 })], MAP),
      MAP
    )
    expect(lineSummary(down)).toContain('Round Off -0.40')
  })

  it('escapes every text value: company, party, narration and voucher number', () => {
    const special = invoice({
      partyName: 'A & B <Traders> "Ltd" \'x\'',
      consignmentNumbers: ['GR&1'],
      invoiceNumber: 'INV<1>',
    })
    const company: TallyMapping = { ...MAP, companyName: 'Test & Co <Pvt>' }
    const xml = buildTallyXml(planTallyVouchers([special], company), company)
    expect(xml).toContain('<SVCURRENTCOMPANY>Test &amp; Co &lt;Pvt&gt;</SVCURRENTCOMPANY>')
    expect(xml).toContain('<PARTYLEDGERNAME>A &amp; B &lt;Traders&gt; &quot;Ltd&quot; &apos;x&apos;</PARTYLEDGERNAME>')
    expect(xml).toContain('<NARRATION>Freight GR&amp;1</NARRATION>')
    expect(xml).toContain('<VOUCHERNUMBER>INV&lt;1&gt;</VOUCHERNUMBER>')
    expect(xml).not.toMatch(/<(?:Traders|Pvt|1)>/)
  })

  it('omits the narration when narration is switched off', () => {
    const off = { ...MAP, includeNarration: false }
    const xml = buildTallyXml(planTallyVouchers([invoice()], off), off)
    expect(xml).not.toContain('<NARRATION>')
  })

  it('creates no ledger masters by default', () => {
    const xml = buildTallyXml(planTallyVouchers([invoice()], MAP), MAP)
    expect(xml).not.toContain('<LEDGER ')
  })

  it('creates ledger masters under Tally groups only when asked', () => {
    const on = { ...MAP, createMissingMasters: true }
    const xml = buildTallyXml(planTallyVouchers([invoice()], on), on)
    const masters = messages(xml).filter((m) => m.includes('<LEDGER '))
    expect(masters).toHaveLength(4)
    expect(masters[0]).toContain('<LEDGER NAME="Acme Logistics" ACTION="Create">')
    expect(masters[0]).toContain('<PARENT>Sundry Debtors</PARENT>')
    expect(masters[0]).toContain('<PARTYGSTIN>27ABCDE1234F1Z5</PARTYGSTIN>')
    expect(masters[1]).toContain('<PARENT>Sales Accounts</PARENT>')
    expect(masters[2]).toContain('<PARENT>Duties &amp; Taxes</PARENT>')
  })

  it('refuses a blank company name, and builds nothing', () => {
    const blank = { ...MAP, companyName: '   ' }
    expect(() => buildTallyXml(planTallyVouchers([invoice()], blank), blank)).toThrow(/company name/)
  })

  it('an empty voucher list gives a valid envelope with no messages', () => {
    const xml = buildTallyXml([], MAP)
    expect(messages(xml)).toEqual([])
    expect(xml).toContain('<REQUESTDATA>\n</REQUESTDATA>')
  })

  it('is deterministic: the same input gives the same bytes', () => {
    const input = [invoice(), invoice({ id: 'inv-2', invoiceNumber: 'INV/2026-27/000002', issuedOn: '2026-12-01' })]
    expect(buildTallyXml(planTallyVouchers(input, MAP), MAP)).toBe(buildTallyXml(planTallyVouchers([...input].reverse(), MAP), MAP))
  })
})

describe('Busy CSV fallback', () => {
  it('one row per voucher line, DD-MM-YYYY dates, the agreed header', () => {
    const busy = { ...MAP, dateFormat: 'DD-MM-YYYY' as const }
    const csv = buildBusyVoucherCsv(planTallyVouchers([invoice()], busy), busy)
    expect(csv).toBe(
      [
        'Date,Voucher Type,Voucher No,Ledger Name,Debit,Credit,Narration',
        '30-11-2026,Sales,INV/2026-27/000001,Acme Logistics,1180.00,,Freight GR-1001',
        '30-11-2026,Sales,INV/2026-27/000001,Freight Income,,1000.00,Freight GR-1001',
        '30-11-2026,Sales,INV/2026-27/000001,Output CGST,,90.00,Freight GR-1001',
        '30-11-2026,Sales,INV/2026-27/000001,Output SGST,,90.00,Freight GR-1001',
        '',
      ].join('\r\n')
    )
  })

  it('a party name that starts with a formula character is neutralised', () => {
    const csv = buildBusyVoucherCsv(planTallyVouchers([invoice({ partyName: '=HYPERLINK("x")' })], MAP), MAP)
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
  })

  it('leaves the narration blank when narration is off', () => {
    const off = { ...MAP, includeNarration: false }
    const csv = buildBusyVoucherCsv(planTallyVouchers([invoice()], off), off)
    expect(csv.split('\r\n')[1].endsWith(',')).toBe(true)
  })
})

describe('party names and unmapped clients', () => {
  it('a per-client ledger override wins over both name sources', () => {
    const client = { clientName: 'Acme Pvt Ltd', partyLedgerName: 'Acme (Tally)', tradeName: 'Acme' }
    expect(resolvePartyName(client, 'legal')).toBe('Acme (Tally)')
    expect(resolvePartyName(client, 'trade')).toBe('Acme (Tally)')
  })

  it('the legal name is the default party name; the trade name is used only when asked', () => {
    const client = { clientName: 'Acme Pvt Ltd', partyLedgerName: null, tradeName: 'Acme' }
    expect(resolvePartyName(client, 'legal')).toBe('Acme Pvt Ltd')
    expect(resolvePartyName(client, 'trade')).toBe('Acme')
  })

  it('lists the clients that cannot be named, with the reason, and leaves mapped clients out', () => {
    const clients = [
      { clientId: 'c1', clientName: 'Mapped Legal', partyLedgerName: null, tradeName: 'Mapped Trade' },
      { clientId: 'c2', clientName: '   ', partyLedgerName: null, tradeName: null },
      { clientId: 'c3', clientName: 'x'.repeat(101), partyLedgerName: null, tradeName: null },
      { clientId: 'c4', clientName: 'Bad\u0007Name', partyLedgerName: null, tradeName: null },
    ]
    // Legal source: c1 is named; c2 has no name; c3 and c4 cannot be imported as they are.
    expect(unmappedClients(clients, 'legal')).toEqual([
      { clientId: 'c2', clientName: '   ', reason: 'missing_name' },
      { clientId: 'c3', clientName: 'x'.repeat(101), reason: 'invalid_name' },
      { clientId: 'c4', clientName: 'Bad\u0007Name', reason: 'invalid_name' },
    ])
    // Trade source: only c1 has a trade name, so c2, c3 and c4 are listed as having none.
    expect(unmappedClients(clients, 'trade').map((r) => [r.clientId, r.reason])).toEqual([
      ['c2', 'no_trade_name'],
      ['c3', 'no_trade_name'],
      ['c4', 'no_trade_name'],
    ])
  })

  it('a per-client override clears a client from the unmapped list', () => {
    const clients = [{ clientId: 'c2', clientName: '   ', partyLedgerName: 'Beta Tally Ledger', tradeName: null }]
    expect(unmappedClients(clients, 'legal')).toEqual([])
  })

  it('refuses to plan vouchers for an invoice whose client has no party name', () => {
    expect(() => planTallyVouchers([invoice({ partyName: '' })], MAP)).toThrow(TallyExportError)
  })
})

describe('mapping problems', () => {
  it('the default mapping is complete', () => {
    expect(mappingProblems(DEFAULT_TALLY_MAPPING)).toEqual([])
  })

  it('two ledger roles sharing a name is a problem (Tally ledger names are case-insensitive)', () => {
    const bad = { ...MAP, roundOffLedger: 'freight income' }
    expect(mappingProblems(bad).join(' ')).toMatch(/own ledger name/)
  })

  it('a blank ledger, a blank voucher type and a bad date format are each reported', () => {
    const bad = { ...MAP, igstLedger: '  ', voucherTypeName: '', dateFormat: 'MM/DD' as unknown as 'YYYYMMDD' }
    const problems = mappingProblems(bad)
    expect(problems.some((p) => p.includes('The IGST ledger is required'))).toBe(true)
    expect(problems.some((p) => p.includes('The voucher type is required'))).toBe(true)
    expect(problems.some((p) => p.includes('Choose a date format'))).toBe(true)
  })
})
