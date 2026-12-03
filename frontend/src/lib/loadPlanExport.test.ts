import { describe, expect, it } from 'vitest'
import { DISPATCH_HEADER, dispatchCsv, dispatchFileStem, dispatchRows, type ExportLoad } from './loadPlanExport'

const load = (over: Partial<ExportLoad> = {}): ExportLoad => ({
  truck: '20 ft container · DL01AB1234',
  pickup: 'Okhla, Delhi',
  drop: 'Bhiwadi',
  totalKg: 5000,
  utilizationPct: 62.5,
  freightAmount: 18000,
  freightNote: null,
  lines: [
    { orderRef: 'SO-1', lineNo: 1, weightKg: 3000, volumeM3: 4.5 },
    { orderRef: 'SO-2', lineNo: 1, weightKg: 2000 },
  ],
  ...over,
})

describe('dispatchRows', () => {
  it('writes one row per line and puts load figures on its first line only', () => {
    const rows = dispatchRows([load()], [])
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual([1, '20 ft container · DL01AB1234', 'Okhla, Delhi', 'Bhiwadi', 'SO-1', 1, 3000, 4.5, 5000, 63, 18000, ''])
    expect(rows[1]).toEqual([1, '20 ft container · DL01AB1234', 'Okhla, Delhi', 'Bhiwadi', 'SO-2', 1, 2000, '', '', '', '', ''])
    for (const r of rows) expect(r).toHaveLength(DISPATCH_HEADER.length)
  })

  it('numbers loads in order and gives an unpriced load its note instead of a figure', () => {
    const rows = dispatchRows(
      [load(), load({ truck: 'T2', freightAmount: null, freightNote: 'No rate on the rate card', lines: [{ orderRef: 'SO-3', lineNo: 2, weightKg: 900 }] })],
      []
    )
    expect(rows[2][0]).toBe(2)
    expect(rows[2][10]).toBe('')
    expect(rows[2][11]).toBe('No rate on the rate card')
  })

  it('lists lines no truck took after the loads', () => {
    const rows = dispatchRows([load()], [{ orderRef: 'SO-9', lineNo: 3, reason: 'Too heavy or too big for every selected truck' }])
    expect(rows.at(-1)).toEqual(['', '', '', '', 'SO-9', 3, '', '', '', '', '', 'Not placed: Too heavy or too big for every selected truck'])
  })

  it('rounds weights, volumes and freight', () => {
    const [row] = dispatchRows([load({ totalKg: 1234.5678, freightAmount: 1000.005, lines: [{ orderRef: 'A', lineNo: 1, weightKg: 1.23456, volumeM3: 0.123456 }] })], [])
    expect(row[6]).toBe(1.23)
    expect(row[7]).toBe(0.123)
    expect(row[8]).toBe(1234.57)
  })
})

describe('dispatchCsv', () => {
  it('has the header and neutralises formula-like text', () => {
    const csv = dispatchCsv([load({ lines: [{ orderRef: '=HYPERLINK("x")', lineNo: 1, weightKg: 10 }] })], [])
    const [header, first] = csv.split('\r\n')
    expect(header).toContain('Load,Truck,Pickup,Drop,Order,Line')
    expect(first).not.toMatch(/,"?=HYPERLINK/)
    expect(first).toContain("'=HYPERLINK")
  })
})

describe('dispatchFileStem', () => {
  it('slugs the plan name and keeps the date', () => {
    expect(dispatchFileStem('Monday Okhla run!', '2026-12-03')).toBe('load-plan-monday-okhla-run-2026-12-03')
    expect(dispatchFileStem('   ', '2026-12-03')).toBe('load-plan-2026-12-03')
    expect(dispatchFileStem('../../etc', '2026-12-03')).toBe('load-plan-etc-2026-12-03')
  })
})
