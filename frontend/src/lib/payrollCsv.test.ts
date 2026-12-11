import { describe, expect, it } from 'vitest'
import { buildPayrollCsv, csvCell, paiseToPlain, type PayrollCsvLine } from './payrollCsv'

describe('csvCell', () => {
  it('returns plain text unchanged', () => {
    expect(csvCell('Driver')).toBe('Driver')
  })

  it('quotes values containing commas, double quotes, newlines or carriage returns', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('a"b')).toBe('"a""b"')
    expect(csvCell('a\nb')).toBe('"a\nb"')
    expect(csvCell('a\rb')).toBe('"a\rb"')
  })

  it('prefixes formula-leading text with a single quote', () => {
    expect(csvCell('=2+2')).toBe("'=2+2")
    expect(csvCell('+2+2')).toBe("'+2+2")
    expect(csvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)")
    expect(csvCell('\t=2+2')).toBe("'\t=2+2")
  })

  it('quotes a guarded value that also contains a carriage return', () => {
    expect(csvCell('\r=2+2')).toBe("\"'\r=2+2\"")
  })

  it('writes numbers as plain digits', () => {
    expect(csvCell(42)).toBe('42')
    expect(csvCell(0)).toBe('0')
  })

  // Known open decision: negative amounts (e.g. csvCell('-5') or csvCell(paiseToPlain(-123450)))
  // currently get the formula-guard quote prefix, so a spreadsheet reads them as text.
  // Existing tests (AgencyPayrollPage.test.ts, csvExports.test.ts) pin that guard on purpose,
  // so this is left for the owner to decide rather than changed here.
  it.todo('negative payroll amounts export as spreadsheet numbers (owner decision pending)')
})

describe('paiseToPlain', () => {
  it('formats paise as rupees with two decimals', () => {
    expect(paiseToPlain(123450)).toBe('1234.50')
    expect(paiseToPlain(100)).toBe('1.00')
    expect(paiseToPlain(1)).toBe('0.01')
    expect(paiseToPlain(0)).toBe('0.00')
  })

  it('keeps a leading minus for negative paise', () => {
    expect(paiseToPlain(-123450)).toBe('-1234.50')
    expect(paiseToPlain(-1)).toBe('-0.01')
  })
})

describe('buildPayrollCsv', () => {
  const header =
    'Driver,Trips,Base (INR),Trip earnings (INR),Earnings (INR),Advances (INR),Deductions (INR),Carried in (INR),Net (INR),Shortfall (INR)'

  const line: PayrollCsvLine = {
    driverLabel: 'Ravi, Kumar',
    tripCount: 3,
    basePaise: 100000,
    tripsPaise: 25000,
    advancesPaise: 5000,
    deductionsPaise: 0,
    carriedInPaise: 0,
    netPaise: 120000,
    shortfallPaise: 0,
  }

  it('builds a CRLF document with a header row and a quoted driver label', () => {
    expect(buildPayrollCsv([line])).toBe(
      `${header}\r\n"Ravi, Kumar",3,1000.00,250.00,1250.00,50.00,0.00,0.00,1200.00,0.00\r\n`,
    )
  })

  it('guards a driver label that starts with a formula', () => {
    const csv = buildPayrollCsv([{ ...line, driverLabel: '=HYPERLINK("x")' }])
    expect(csv.split('\r\n')[1].startsWith('"\'=HYPERLINK(""x"")"')).toBe(true)
  })

  it('writes only the header when there are no lines', () => {
    expect(buildPayrollCsv([])).toBe(`${header}\r\n`)
  })
})
