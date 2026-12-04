import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../lib/supabase', () => ({
  supabase: { rpc: h.rpc },
  isSupabaseConfigured: true,
}))

import { agencyProfitabilityApi } from './agencyProfitabilityApi'
import { UserFacingError } from '../utils/userFacingError'

const ENVELOPE = {
  ok: true,
  from: '2026-11-01',
  to: '2026-11-30',
  basis: 'accrual_ist',
  currency: 'INR',
  trucks: [
    {
      truck_id: 't-1',
      rc_number: 'TN-01',
      vehicle_type: 'Tipper',
      revenue_paise: 666667,
      invoice_count: 1,
      direct_cost_paise: 201000,
      margin_paise: 465667,
      costs: {
        fuel_paise: 50000,
        toll_paise: 10000,
        maintenance_paise: 0,
        driver_allowance_paise: 0,
        insurance_paise: 0,
        permit_paise: 0,
        other_paise: 0,
        tyre_paise: 0,
        driver_trip_pay_paise: 101000,
        hired_vendor_paise: 40000,
      },
      distance_km: 100,
      trip_job_count: 1,
      fuel_log_rows: 1,
      fuel_overlap: true,
    },
    {
      truck_id: 't-2',
      rc_number: 'TN-02',
      vehicle_type: 'Trailer',
      revenue_paise: 0,
      invoice_count: 0,
      direct_cost_paise: 0,
      margin_paise: 0,
      costs: {
        fuel_paise: 0,
        toll_paise: 0,
        maintenance_paise: 0,
        driver_allowance_paise: 0,
        insurance_paise: 0,
        permit_paise: 0,
        other_paise: 0,
        tyre_paise: 0,
        driver_trip_pay_paise: 0,
        hired_vendor_paise: 0,
      },
      distance_km: null,
      trip_job_count: 0,
      fuel_log_rows: 0,
      fuel_overlap: false,
    },
  ],
  unattributed: { revenue_paise: 200000, invoice_count: 1 },
  agency_level: {
    expense_by_category: { insurance: 99000 },
    expenses_paise: 99000,
    base_pay_paise: 300000,
    driver_trip_pay_unassigned_paise: 0,
    hired_vendor_unassigned_paise: 25000,
    total_paise: 424000,
  },
  totals: {
    truck_revenue_paise: 666667,
    unattributed_revenue_paise: 200000,
    revenue_paise: 866667,
    direct_cost_paise: 201000,
    truck_margin_paise: 465667,
    agency_level_cost_paise: 424000,
    net_margin_paise: 241667,
    distance_km: 100,
    cash_collected_paise: 300000,
  },
  gaps: {
    invoices_unattributed: 1,
    invoices_unattributed_paise: 200000,
    expenses_without_truck: 1,
    vendor_bills_without_job: 1,
    vendor_bills_job_without_truck: 0,
    open_payroll_periods: 1,
    tyre_cost_not_recorded: 0,
    fuel_overlap_trucks: 1,
    invoices_uncollected: 2,
    uncollected_paise: 900000,
  },
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('agencyProfitabilityApi.getReport', () => {
  it('calls the finance-scoped function with the range and maps the envelope to the camelCase report', async () => {
    h.rpc.mockResolvedValue({ data: ENVELOPE, error: null })
    const result = await agencyProfitabilityApi.getReport('2026-11-01', '2026-11-30')
    expect(h.rpc).toHaveBeenCalledWith('agency_truck_profitability', { p_from: '2026-11-01', p_to: '2026-11-30' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const r = result.report
    expect(r.from).toBe('2026-11-01')
    expect(r.trucks).toHaveLength(2)
    expect(r.trucks[0]).toMatchObject({
      truckId: 't-1',
      rcNumber: 'TN-01',
      revenuePaise: 666667,
      directCostPaise: 201000,
      marginPaise: 465667,
      distanceKm: 100,
      tripJobCount: 1,
      fuelLogRows: 1,
      fuelOverlap: true,
    })
    expect(r.trucks[0].costs).toEqual({
      fuel: 50000,
      toll: 10000,
      maintenance: 0,
      driverAllowance: 0,
      insurance: 0,
      permit: 0,
      other: 0,
      tyre: 0,
      driverTripPay: 101000,
      hiredVendor: 40000,
    })
    expect(r.trucks[1].distanceKm).toBeNull()
    expect(r.unattributed).toEqual({ revenuePaise: 200000, invoiceCount: 1 })
    expect(r.agencyLevel.expenseByCategory).toEqual({ insurance: 99000 })
    expect(r.agencyLevel.totalPaise).toBe(424000)
    expect(r.totals.netMarginPaise).toBe(241667)
    expect(r.totals.cashCollectedPaise).toBe(300000)
    expect(r.gaps).toMatchObject({
      invoicesUnattributed: 1,
      invoicesUnattributedPaise: 200000,
      expensesWithoutTruck: 1,
      vendorBillsWithoutJob: 1,
      openPayrollPeriods: 1,
      fuelOverlapTrucks: 1,
      invoicesUncollected: 2,
      uncollectedPaise: 900000,
    })
  })

  it('returns a range refusal as a typed result, not an exception', async () => {
    h.rpc.mockResolvedValue({ data: { ok: false, error: 'range_too_large', max_days: 366 }, error: null })
    await expect(agencyProfitabilityApi.getReport('2024-01-01', '2026-01-01')).resolves.toEqual({ ok: false, error: 'range_too_large' })
    h.rpc.mockResolvedValue({ data: { ok: false, error: 'invalid_range' }, error: null })
    await expect(agencyProfitabilityApi.getReport('2026-11-30', '2026-11-01')).resolves.toEqual({ ok: false, error: 'invalid_range' })
  })

  it('throws the approved scope message for a dispatcher or viewer, so the page can show the denial', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: 'Your access scope does not allow this action.' } })
    const err = await agencyProfitabilityApi.getReport('2026-11-01', '2026-11-30').catch((e) => e)
    expect(err).toBeInstanceOf(UserFacingError)
    expect(err.message).toBe('Your access scope does not allow this action.')
  })

  it('collapses any other database error to the fallback message', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: 'connection reset by peer' } })
    const err = await agencyProfitabilityApi.getReport('2026-11-01', '2026-11-30').catch((e) => e)
    expect(err).toBeInstanceOf(UserFacingError)
    expect(err.message).toBe('Could not load the profitability report. Check your connection and try again.')
  })

  it('treats a successful response with no envelope or no trucks list as a failure, never an empty report', async () => {
    h.rpc.mockResolvedValue({ data: null, error: null })
    await expect(agencyProfitabilityApi.getReport('2026-11-01', '2026-11-30')).rejects.toBeInstanceOf(UserFacingError)
    h.rpc.mockResolvedValue({ data: { ok: true, from: '2026-11-01', to: '2026-11-30' }, error: null })
    await expect(agencyProfitabilityApi.getReport('2026-11-01', '2026-11-30')).rejects.toBeInstanceOf(UserFacingError)
  })
})
