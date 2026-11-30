import { describe, expect, it } from 'vitest'
import { buildTallyXml, tallyDate, xmlText } from './tallyXml'
import { AccountingExportError, type Voucher } from './voucherModel'

const payment: Voucher = {
  reference: 'expense-e1',
  type: 'Payment',
  date: '2026-11-03',
  narration: 'Fuel - Tom & Jerry <"40 L"> \'diesel\'',
  lines: [
    { ledger: 'Fuel expense', side: 'debit', amountPaise: 123450 },
    { ledger: 'Cash', side: 'credit', amountPaise: 123450 },
  ],
}

const journal: Voucher = {
  reference: 'payroll-x',
  type: 'Journal',
  date: '2026-10-31',
  narration: 'Driver pay',
  lines: [
    { ledger: 'Driver salary expense', side: 'debit', amountPaise: 1750050 },
    { ledger: 'Driver advances', side: 'credit', amountPaise: 200000 },
    { ledger: 'Driver payable', side: 'credit', amountPaise: 1550050 },
  ],
}

/** Sums every AMOUNT in one voucher block: a balanced voucher nets to zero. */
function netOfVoucher(xml: string): number {
  const amounts = [...xml.matchAll(/<AMOUNT>(-?[\d.]+)<\/AMOUNT>/g)].map((m) => Number(m[1]) * 100)
  return Math.round(amounts.reduce((a, b) => a + b, 0))
}

describe('buildTallyXml', () => {
  it('wraps vouchers in the Tally import envelope for the named company', () => {
    const xml = buildTallyXml([payment], { companyName: 'Sri Balaji Transport' })
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(xml).toContain('<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>')
    expect(xml).toContain('<REPORTNAME>Vouchers</REPORTNAME>')
    expect(xml).toContain('<SVCURRENTCOMPANY>Sri Balaji Transport</SVCURRENTCOMPANY>')
    expect(xml).toContain('<REQUESTDATA>\n<TALLYMESSAGE xmlns:UDF="TallyUDF">')
    expect(xml.trimEnd().endsWith('</ENVELOPE>')).toBe(true)
  })

  it('sets the voucher type, Tally date and voucher number', () => {
    const xml = buildTallyXml([payment], { companyName: 'Co' })
    expect(xml).toContain('<VOUCHER VCHTYPE="Payment" ACTION="Create"')
    expect(xml).toContain('<VOUCHERTYPENAME>Payment</VOUCHERTYPENAME>')
    expect(xml).toContain('<DATE>20261103</DATE>')
    expect(xml).toContain('<VOUCHERNUMBER>expense-e1</VOUCHERNUMBER>')
  })

  it('writes debits as negative deemed-positive entries and credits as positive', () => {
    const xml = buildTallyXml([payment], { companyName: 'Co' })
    expect(xml).toContain('<LEDGERNAME>Fuel expense</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>-1234.50</AMOUNT>')
    expect(xml).toContain('<LEDGERNAME>Cash</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>1234.50</AMOUNT>')
    expect(xml).toContain('<LEDGERENTRIES.LIST>')
  })

  it('makes every voucher balance: the signed AMOUNTs net to zero', () => {
    const xml = buildTallyXml([payment, journal], { companyName: 'Co' })
    const blocks = xml.split('<TALLYMESSAGE').slice(1)
    expect(blocks).toHaveLength(2)
    for (const block of blocks) expect(netOfVoucher(block)).toBe(0)
  })

  it('escapes the narration and strips characters XML cannot carry', () => {
    const xml = buildTallyXml([{ ...payment, narration: 'a\u0007b & <c> "d" \'e\'' }], { companyName: 'Co' })
    expect(xml).toContain('<NARRATION>ab &amp; &lt;c&gt; &quot;d&quot; &apos;e&apos;</NARRATION>')
    expect(xml).not.toContain('\u0007')
  })

  it('escapes the company name and trims it', () => {
    const xml = buildTallyXml([], { companyName: '  A & B Logistics  ' })
    expect(xml).toContain('<SVCURRENTCOMPANY>A &amp; B Logistics</SVCURRENTCOMPANY>')
  })

  it('gives a valid envelope with no vouchers for empty input', () => {
    const xml = buildTallyXml([], { companyName: 'Co' })
    expect(xml).toContain('<REQUESTDATA>')
    expect(xml).not.toContain('<TALLYMESSAGE')
    expect(xml).toContain('</REQUESTDATA>')
  })

  it('refuses a blank company name and an unbalanced voucher', () => {
    expect(() => buildTallyXml([payment], { companyName: '   ' })).toThrow(AccountingExportError)
    const unbalanced = { ...payment, lines: [payment.lines[0]] }
    expect(() => buildTallyXml([unbalanced], { companyName: 'Co' })).toThrow(AccountingExportError)
  })
})

describe('tallyDate and xmlText', () => {
  it('formats dates as YYYYMMDD', () => {
    expect(tallyDate('2026-11-30')).toBe('20261130')
  })
  it('escapes all five XML specials', () => {
    expect(xmlText('&<>"\'')).toBe('&amp;&lt;&gt;&quot;&apos;')
  })
})
