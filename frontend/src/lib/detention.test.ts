import { describe, expect, it } from 'vitest'
import { checkStopTimes, checkTermsDraft, describeTerms, formatDuration, stopCharge, termsFrom } from './detention'

const hourly = { freeHours: 4, ratePaise: 50000, unit: 'hour' as const }

describe('detention (#136)', () => {
  it('reads terms only when all three columns are set', () => {
    expect(termsFrom('4.0', '50000', 'hour')).toEqual(hourly)
    expect(termsFrom(null, 50000, 'hour')).toBeNull()
    expect(termsFrom(4, 50000, 'week')).toBeNull()
  })

  it('charges whole hours beyond the free time, rounded up', () => {
    const c = stopCharge({ arrivedAt: '2026-12-12T08:00:00+05:30', releasedAt: '2026-12-12T13:10:00+05:30' }, hourly)
    expect(c).toEqual({ waitedMinutes: 310, chargeableMinutes: 70, units: 2, amountPaise: 100000 })
  })

  it('charges nothing inside the free time, without terms, or before release', () => {
    expect(stopCharge({ arrivedAt: '2026-12-12T08:00:00Z', releasedAt: '2026-12-12T11:00:00Z' }, hourly).amountPaise).toBe(0)
    expect(stopCharge({ arrivedAt: '2026-12-12T08:00:00Z', releasedAt: '2026-12-12T20:00:00Z' }, null).amountPaise).toBe(0)
    expect(stopCharge({ arrivedAt: '2026-12-12T08:00:00Z', releasedAt: null }, hourly).waitedMinutes).toBeNull()
  })

  it('charges per started day', () => {
    const daily = { freeHours: 24, ratePaise: 200000, unit: 'day' as const }
    const c = stopCharge({ arrivedAt: '2026-12-10T08:00:00Z', releasedAt: '2026-12-11T09:00:00Z' }, daily)
    expect(c.units).toBe(1)
    expect(c.amountPaise).toBe(200000)
  })

  it('describes terms and durations in plain words', () => {
    expect(describeTerms(hourly)).toBe('4 free hours, then Rs 500 per hour')
    expect(formatDuration(310)).toBe('5 h 10 min')
    expect(formatDuration(1500)).toBe('1 day 1 h')
    expect(formatDuration(0)).toBe('0 min')
  })

  it('checks the terms form', () => {
    expect(checkTermsDraft({ freeHours: '', rate: '', unit: 'hour' })).toEqual({ ok: true, clear: true })
    expect(checkTermsDraft({ freeHours: '4', rate: '500', unit: 'hour' })).toEqual({ ok: true, clear: false, terms: hourly })
    expect(checkTermsDraft({ freeHours: '80', rate: '500', unit: 'hour' })).toMatchObject({ ok: false, field: 'freeHours' })
    expect(checkTermsDraft({ freeHours: '4', rate: '0', unit: 'hour' })).toMatchObject({ ok: false, field: 'rate' })
    expect(checkTermsDraft({ freeHours: '4', rate: '500', unit: '' })).toMatchObject({ ok: false, field: 'unit' })
  })

  it('checks stop times like the server', () => {
    const now = Date.parse('2026-12-12T12:00:00Z')
    expect(checkStopTimes({ arrivedAt: null, releasedAt: '2026-12-12T10:00:00Z' }, now)).toMatch(/arrival time before/)
    expect(checkStopTimes({ arrivedAt: '2026-12-12T13:00:00Z', releasedAt: null }, now)).toMatch(/future/)
    expect(checkStopTimes({ arrivedAt: '2026-12-12T10:00:00Z', releasedAt: '2026-12-12T09:00:00Z' }, now)).toMatch(/after the arrival/)
    expect(checkStopTimes({ arrivedAt: '2026-12-12T08:00:00Z', releasedAt: '2026-12-12T10:00:00Z' }, now)).toBeNull()
  })
})
