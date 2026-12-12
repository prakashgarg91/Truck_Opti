import { describe, expect, it } from 'vitest'
import { addMonths, describeServiceDue, latestOdometers, serviceDue, validateServiceForm } from './serviceSchedule'

describe('serviceSchedule (#137)', () => {
  it('adds months and keeps the day where the month has it', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2026-10-15', 6)).toBe('2027-04-15')
    expect(addMonths('2026-12-01', 12)).toBe('2027-12-01')
  })

  it('returns null when the truck has no schedule', () => {
    expect(serviceDue({}, 1000, '2026-12-12')).toBeNull()
    expect(serviceDue({ service_interval_km: 20000 }, 1000, '2026-12-12')).toBeNull()
  })

  it('works out km left from the latest odometer, and soon or overdue', () => {
    const t = { service_interval_km: 20000, last_service_km: 100000 }
    expect(serviceDue(t, 110000, '2026-12-12')).toMatchObject({ level: 'ok', kmLeft: 10000 })
    expect(serviceDue(t, 119500, '2026-12-12')).toMatchObject({ level: 'soon', kmLeft: 500 })
    expect(serviceDue(t, 121000, '2026-12-12')).toMatchObject({ level: 'overdue', kmLeft: -1000 })
    expect(serviceDue(t, null, '2026-12-12')).toMatchObject({ level: 'ok', kmLeft: null, odometerUnknown: true })
  })

  it('works out the months limit, and whichever limit comes first decides', () => {
    const t = { service_interval_months: 6, last_service_on: '2026-06-20', service_interval_km: 20000, last_service_km: 0 }
    expect(serviceDue(t, 5000, '2026-12-10')).toMatchObject({ level: 'soon', dueOn: '2026-12-20' })
    expect(serviceDue(t, 5000, '2026-12-21')).toMatchObject({ level: 'overdue' })
    expect(serviceDue(t, 5000, '2026-11-01')).toMatchObject({ level: 'ok' })
  })

  it('describes the due state in one line', () => {
    expect(describeServiceDue({ level: 'overdue', kmLeft: -1200, dueOn: null, odometerUnknown: false })).toBe('Service overdue: 1,200 km past the km limit')
    expect(describeServiceDue({ level: 'soon', kmLeft: 800, dueOn: '2027-01-05', odometerUnknown: false })).toBe('Service due soon: in 800 km or by 05 Jan 2027')
    expect(describeServiceDue({ level: 'ok', kmLeft: null, dueOn: null, odometerUnknown: true })).toContain('add a fuel fill with the odometer')
  })

  it('keeps the highest odometer per truck', () => {
    const m = latestOdometers([
      { truck_id: 'a', odometer_km: 100 },
      { truck_id: 'a', odometer_km: 300 },
      { truck_id: 'b', odometer_km: 50 },
      { truck_id: 'a', odometer_km: 200 },
    ])
    expect(m.get('a')).toBe(300)
    expect(m.get('b')).toBe(50)
  })

  it('checks the form with the same limits as the server', () => {
    const today = '2026-12-12'
    const ok = validateServiceForm({ intervalKm: '20,000', intervalMonths: '6', lastServiceOn: '2026-10-01', lastServiceKm: '150000' }, today)
    expect(ok).toEqual({ ok: true, value: { intervalKm: 20000, intervalMonths: 6, lastServiceOn: '2026-10-01', lastServiceKm: 150000 } })
    expect(validateServiceForm({ intervalKm: '', intervalMonths: '', lastServiceOn: '', lastServiceKm: '' }, today)).toMatchObject({ ok: true })
    expect(validateServiceForm({ intervalKm: '100', intervalMonths: '', lastServiceOn: '', lastServiceKm: '1' }, today)).toMatchObject({ ok: false })
    expect(validateServiceForm({ intervalKm: '', intervalMonths: '6', lastServiceOn: '2027-01-01', lastServiceKm: '' }, today)).toMatchObject({ ok: false, message: 'Last service date cannot be in the future.' })
    expect(validateServiceForm({ intervalKm: '20000', intervalMonths: '', lastServiceOn: '', lastServiceKm: '' }, today)).toMatchObject({ ok: false, message: 'Enter the odometer at the last service to use a km interval.' })
    expect(validateServiceForm({ intervalKm: '', intervalMonths: '6', lastServiceOn: '', lastServiceKm: '' }, today)).toMatchObject({ ok: false, message: 'Enter the last service date to use a months interval.' })
    expect(validateServiceForm({ intervalKm: '12.5', intervalMonths: '', lastServiceOn: '', lastServiceKm: '1' }, today)).toMatchObject({ ok: false })
  })
})
