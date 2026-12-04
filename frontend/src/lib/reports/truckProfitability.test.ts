import { describe, expect, it } from 'vitest'
import {
  formatKm,
  formatMoney,
  formatPercent,
  formatPerKm,
  marginPercent,
  marginPerKmPaise,
  profitabilityWarnings,
  sortTrucks,
  truckProfitabilityCsv,
  type ProfitabilityGaps,
  type ProfitabilityReport,
  type ProfitabilityTruck,
} from './truckProfitability'

const ZERO_COSTS = {
  fuel: 0,
  toll: 0,
  maintenance: 0,
  driverAllowance: 0,
  insurance: 0,
  permit: 0,
  other: 0,
  tyre: 0,
  driverTripPay: 0,
  hiredVendor: 0,
}

function truck(over: Partial<ProfitabilityTruck> & { rcNumber: string }): ProfitabilityTruck {
  return {
    truckId: `id-${over.rcNumber}`,
    vehicleType: 'Tipper',
    revenuePaise: 0,
    invoiceCount: 0,
    directCostPaise: 0,
    marginPaise: 0,
    costs: { ...ZERO_COSTS },
    distanceKm: null,
    tripJobCount: 0,
    fuelLogRows: 0,
    fuelOverlap: false,
    ...over,
  }
}

const NO_GAPS: ProfitabilityGaps = {
  invoicesUnattributed: 0,
  invoicesUnattributedPaise: 0,
  expensesWithoutTruck: 0,
  vendorBillsWithoutJob: 0,
  vendorBillsJobWithoutTruck: 0,
  openPayrollPeriods: 0,
  tyreCostNotRecorded: 0,
  fuelOverlapTrucks: 0,
  invoicesUncollected: 0,
  uncollectedPaise: 0,
}

function report(trucks: ProfitabilityTruck[], over: Partial<ProfitabilityReport> = {}): ProfitabilityReport {
  return {
    from: '2026-11-01',
    to: '2026-11-30',
    trucks,
    unattributed: { revenuePaise: 0, invoiceCount: 0 },
    agencyLevel: {
      expenseByCategory: {},
      expensesPaise: 0,
      basePayPaise: 0,
      driverTripPayUnassignedPaise: 0,
      hiredVendorUnassignedPaise: 0,
      totalPaise: 0,
    },
    totals: {
      truckRevenuePaise: 0,
      unattributedRevenuePaise: 0,
      revenuePaise: 0,
      directCostPaise: 0,
      truckMarginPaise: 0,
      agencyLevelCostPaise: 0,
      netMarginPaise: 0,
      distanceKm: 0,
      cashCollectedPaise: 0,
    },
    gaps: NO_GAPS,
    ...over,
  }
}

describe('marginPercent', () => {
  it('is margin over revenue, one decimal place, and undefined without revenue', () => {
    expect(marginPercent(465667, 666667)).toBe(69.9)
    expect(marginPercent(-196667, 333333)).toBe(-59)
    expect(marginPercent(0, 0)).toBeNull()
    expect(marginPercent(-5000, 0)).toBeNull()
  })

  it('refuses non-finite input rather than inventing a percentage', () => {
    expect(marginPercent(Number.NaN, 100)).toBeNull()
    expect(marginPercent(100, Number.POSITIVE_INFINITY)).toBeNull()
  })
})

describe('marginPerKmPaise', () => {
  it('divides margin by distance and rounds to paise; null without distance', () => {
    expect(marginPerKmPaise(100000, 250)).toBe(400)
    expect(marginPerKmPaise(-1000, 3)).toBe(-333)
    expect(marginPerKmPaise(100000, null)).toBeNull()
    expect(marginPerKmPaise(100000, 0)).toBeNull()
  })
})

describe('display formatting', () => {
  it('shows an em dash for undefined values and never a bare zero percent', () => {
    expect(formatPercent(null)).toBe('—')
    expect(formatPercent(12.34)).toBe('12.3%')
    expect(formatKm(null)).toBe('—')
    expect(formatKm(1234.5)).toBe('1,234.5 km')
    expect(formatPerKm(null)).toBe('—')
    expect(formatPerKm(400)).toBe('₹4.00 / km')
    expect(formatMoney(null)).toBe('—')
    expect(formatMoney(-196667)).toBe('-₹1,966.67')
  })
})

describe('sortTrucks', () => {
  const a = truck({ rcNumber: 'TN-A', revenuePaise: 100, marginPaise: 50, directCostPaise: 50, distanceKm: 10 })
  const b = truck({ rcNumber: 'TN-B', revenuePaise: 300, marginPaise: -20, directCostPaise: 320, distanceKm: 100 })
  const idle = truck({ rcNumber: 'TN-C' })

  it('sorts by margin, revenue and direct cost in both directions', () => {
    expect(sortTrucks([a, b, idle], 'margin', 'desc').map((t) => t.rcNumber)).toEqual(['TN-A', 'TN-C', 'TN-B'])
    expect(sortTrucks([a, b, idle], 'margin', 'asc').map((t) => t.rcNumber)).toEqual(['TN-B', 'TN-C', 'TN-A'])
    expect(sortTrucks([a, b, idle], 'revenue', 'desc').map((t) => t.rcNumber)).toEqual(['TN-B', 'TN-A', 'TN-C'])
    expect(sortTrucks([a, b, idle], 'directCost', 'desc').map((t) => t.rcNumber)).toEqual(['TN-B', 'TN-A', 'TN-C'])
  })

  it('puts rows without a value last for percent and per km, whichever direction', () => {
    expect(sortTrucks([idle, a, b], 'marginPct', 'desc').map((t) => t.rcNumber)).toEqual(['TN-A', 'TN-B', 'TN-C'])
    expect(sortTrucks([idle, a, b], 'marginPct', 'asc').map((t) => t.rcNumber)).toEqual(['TN-B', 'TN-A', 'TN-C'])
    expect(sortTrucks([idle, a, b], 'perKm', 'asc').at(-1)?.rcNumber).toBe('TN-C')
  })

  it('sorts by RC number as text and does not mutate the input', () => {
    const input = [b, a]
    expect(sortTrucks(input, 'rc', 'asc').map((t) => t.rcNumber)).toEqual(['TN-A', 'TN-B'])
    expect(input.map((t) => t.rcNumber)).toEqual(['TN-B', 'TN-A'])
  })
})

describe('profitabilityWarnings', () => {
  it('returns nothing when every gap is zero', () => {
    expect(profitabilityWarnings(NO_GAPS)).toEqual([])
  })

  it('returns one warning per non-zero gap with the database count, in page order', () => {
    const out = profitabilityWarnings({
      ...NO_GAPS,
      invoicesUnattributed: 1,
      expensesWithoutTruck: 2,
      vendorBillsWithoutJob: 1,
      openPayrollPeriods: 1,
      tyreCostNotRecorded: 3,
      invoicesUncollected: 2,
      uncollectedPaise: 90000,
    })
    expect(out.map((w) => w.key)).toEqual([
      'invoicesUnattributed',
      'expensesWithoutTruck',
      'vendorBillsWithoutJob',
      'openPayrollPeriods',
      'tyreCostNotRecorded',
      'invoicesUncollected',
    ])
    expect(out.find((w) => w.key === 'expensesWithoutTruck')?.count).toBe(2)
    expect(out.find((w) => w.key === 'tyreCostNotRecorded')?.message).toBe('Tyre cost not recorded for 3 tyres.')
    expect(out.find((w) => w.key === 'invoicesUncollected')?.message).toContain('₹900.00')
  })

  it('uses singular wording for one item', () => {
    const [w] = profitabilityWarnings({ ...NO_GAPS, tyreCostNotRecorded: 1 })
    expect(w.message).toBe('Tyre cost not recorded for 1 tyre.')
  })
})

describe('truckProfitabilityCsv', () => {
  const t1 = truck({
    rcNumber: 'TN-01',
    revenuePaise: 666667,
    directCostPaise: 201000,
    marginPaise: 465667,
    distanceKm: 100,
    costs: { ...ZERO_COSTS, fuel: 50000, toll: 10000, tyre: 0, driverTripPay: 101000, hiredVendor: 40000 },
  })
  // Negative margin, a comma in the vehicle type and a formula-like vehicle type.
  const t2 = truck({
    rcNumber: 'TN-02',
    vehicleType: 'Trailer, 20ft',
    revenuePaise: 333333,
    directCostPaise: 530000,
    marginPaise: -196667,
    distanceKm: null,
    costs: { ...ZERO_COSTS, maintenance: 30000, tyre: 450000, driverTripPay: 50000 },
  })
  const rep = report([t2, t1], {
    unattributed: { revenuePaise: 200000, invoiceCount: 1 },
    agencyLevel: { expenseByCategory: { insurance: 99000 }, expensesPaise: 99000, basePayPaise: 300000, driverTripPayUnassignedPaise: 0, hiredVendorUnassignedPaise: 25000, totalPaise: 424000 },
    totals: {
      truckRevenuePaise: 1000000,
      unattributedRevenuePaise: 200000,
      revenuePaise: 1200000,
      directCostPaise: 731000,
      truckMarginPaise: 269000,
      agencyLevelCostPaise: 424000,
      netMarginPaise: 45000,
      distanceKm: 100,
      cashCollectedPaise: 300000,
    },
  })

  it('writes CRLF lines, a header, one row per truck sorted by RC, then the unattributed, agency and total rows', () => {
    const csv = truckProfitabilityCsv(rep)
    expect(csv.endsWith('\r\n')).toBe(true)
    const lines = csv.trimEnd().split('\r\n')
    expect(lines[0].startsWith('Truck,Vehicle type,Revenue (INR)')).toBe(true)
    expect(lines[1].startsWith('TN-01,Tipper,6666.67')).toBe(true)
    expect(lines[2].startsWith('TN-02,"Trailer, 20ft",3333.33')).toBe(true)
    expect(lines[3].startsWith('Unattributed')).toBe(true)
    expect(lines[4].startsWith('Agency level costs')).toBe(true)
    expect(lines[5].startsWith('TOTAL trucks')).toBe(true)
    expect(lines[6].startsWith('NET MARGIN')).toBe(true)
  })

  it('writes money as plain numbers, so negative margins keep their minus sign without a quote prefix', () => {
    const csv = truckProfitabilityCsv(rep)
    expect(csv).toContain(',-1966.67,')
    expect(csv).not.toContain("'-")
    expect(csv).toContain(',-4240.00,')
    expect(csv).toContain(',4500.00,')
  })

  it('leaves empty cells for undefined percent, km and per km', () => {
    const line = truckProfitabilityCsv(rep).split('\r\n')[2]
    // TN-02 has no distance: km and margin per km are empty, margin % is present (negative).
    expect(line.endsWith(',-59.0,,')).toBe(true)
  })

  it('guards text cells against spreadsheet formulas', () => {
    const evil = report([truck({ rcNumber: '=HYPERLINK("x")', vehicleType: '+SUM(A1)' })])
    const body = truckProfitabilityCsv(evil).split('\r\n')[1]
    // Text cells get a single quote before a leading = + - @, and a quoted cell doubles its inner quotes.
    // Columns: truck, vehicle type, 13 money cells (revenue, ten cost categories, direct cost, margin), then empty percent, km, per km.
    const expected = [`"'=HYPERLINK(""x"")"`, "'+SUM(A1)", ...Array(13).fill('0.00'), '', '', ''].join(',')
    expect(body).toBe(expected)
  })
})
