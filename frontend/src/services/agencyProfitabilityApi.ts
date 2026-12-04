import { supabase } from '../lib/supabase'
import type { ProfitabilityReport, ProfitabilityTruck, TruckCostKey } from '../lib/reports/truckProfitability'
import { UserFacingError, portalDenialMessage } from '../utils/userFacingError'

/**
 * Truck profitability report (issue #71): one read over the SECURITY DEFINER function
 * agency_truck_profitability (20261208020000_truck_profitability.sql), finance scope. The database owns
 * every money figure; this module only calls the function and maps its snake_case JSON into the
 * camelCase shape the pure lib expects.
 *
 * Result contract (same family as agencyPayablesApi): a range the database refuses is a typed RESULT,
 * never an exception. A scope or approval refusal and any other failure throw a UserFacingError with an
 * approved message, so the page can tell a role problem from a network error.
 */

/** Largest range the database accepts, inclusive. Mirrors the SQL check (p_to - p_from <= 365). */
export const PROFITABILITY_MAX_DAYS = 366

export type ProfitabilityRefusal = { ok: false; error: 'invalid_range' | 'range_too_large' }
export type ProfitabilityResult = { ok: true; report: ProfitabilityReport } | ProfitabilityRefusal

const FALLBACK = 'Could not load the profitability report. Check your connection and try again.'

type RpcClient = {
  rpc: (name: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: unknown } | null }>
}

type Json = Record<string, unknown>

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const nullableNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)

const COST_FIELDS: Record<TruckCostKey, string> = {
  fuel: 'fuel_paise',
  toll: 'toll_paise',
  maintenance: 'maintenance_paise',
  driverAllowance: 'driver_allowance_paise',
  insurance: 'insurance_paise',
  permit: 'permit_paise',
  other: 'other_paise',
  tyre: 'tyre_paise',
  driverTripPay: 'driver_trip_pay_paise',
  hiredVendor: 'hired_vendor_paise',
}

function mapTruck(row: Json): ProfitabilityTruck {
  const costs = obj(row.costs)
  const mapped = {} as Record<TruckCostKey, number>
  for (const key of Object.keys(COST_FIELDS) as TruckCostKey[]) mapped[key] = num(costs[COST_FIELDS[key]])
  return {
    truckId: str(row.truck_id),
    rcNumber: str(row.rc_number, 'Truck'),
    vehicleType: str(row.vehicle_type),
    revenuePaise: num(row.revenue_paise),
    invoiceCount: num(row.invoice_count),
    directCostPaise: num(row.direct_cost_paise),
    marginPaise: num(row.margin_paise),
    costs: mapped,
    distanceKm: nullableNum(row.distance_km),
    tripJobCount: num(row.trip_job_count),
    fuelLogRows: num(row.fuel_log_rows),
    fuelOverlap: row.fuel_overlap === true,
  }
}

/** Maps the database envelope; throws when a successful envelope is missing its required shape. */
function mapReport(envelope: Json, from: string, to: string): ProfitabilityReport {
  if (!Array.isArray(envelope.trucks)) throw new UserFacingError(FALLBACK)
  const agency = obj(envelope.agency_level)
  const unattributed = obj(envelope.unattributed)
  const totals = obj(envelope.totals)
  const gaps = obj(envelope.gaps)
  const byCategory: Record<string, number> = {}
  for (const [k, v] of Object.entries(obj(agency.expense_by_category))) byCategory[k] = num(v)
  return {
    from: str(envelope.from, from),
    to: str(envelope.to, to),
    trucks: (envelope.trucks as unknown[]).map((t) => mapTruck(obj(t))),
    unattributed: { revenuePaise: num(unattributed.revenue_paise), invoiceCount: num(unattributed.invoice_count) },
    agencyLevel: {
      expenseByCategory: byCategory,
      expensesPaise: num(agency.expenses_paise),
      basePayPaise: num(agency.base_pay_paise),
      driverTripPayUnassignedPaise: num(agency.driver_trip_pay_unassigned_paise),
      hiredVendorUnassignedPaise: num(agency.hired_vendor_unassigned_paise),
      totalPaise: num(agency.total_paise),
    },
    totals: {
      truckRevenuePaise: num(totals.truck_revenue_paise),
      unattributedRevenuePaise: num(totals.unattributed_revenue_paise),
      revenuePaise: num(totals.revenue_paise),
      directCostPaise: num(totals.direct_cost_paise),
      truckMarginPaise: num(totals.truck_margin_paise),
      agencyLevelCostPaise: num(totals.agency_level_cost_paise),
      netMarginPaise: num(totals.net_margin_paise),
      distanceKm: num(totals.distance_km),
      cashCollectedPaise: num(totals.cash_collected_paise),
    },
    gaps: {
      invoicesUnattributed: num(gaps.invoices_unattributed),
      invoicesUnattributedPaise: num(gaps.invoices_unattributed_paise),
      expensesWithoutTruck: num(gaps.expenses_without_truck),
      vendorBillsWithoutJob: num(gaps.vendor_bills_without_job),
      vendorBillsJobWithoutTruck: num(gaps.vendor_bills_job_without_truck),
      openPayrollPeriods: num(gaps.open_payroll_periods),
      tyreCostNotRecorded: num(gaps.tyre_cost_not_recorded),
      fuelOverlapTrucks: num(gaps.fuel_overlap_trucks),
      invoicesUncollected: num(gaps.invoices_uncollected),
      uncollectedPaise: num(gaps.uncollected_paise),
    },
  }
}

export const agencyProfitabilityApi = {
  /** Profitability for [from, to] (ISO calendar days, inclusive). Refusals of the range are typed results. */
  async getReport(from: string, to: string): Promise<ProfitabilityResult> {
    // Call as a method: the client's rpc() relies on `this`; a detached call crashes.
    const client = supabase as unknown as RpcClient
    const { data, error } = await client.rpc('agency_truck_profitability', { p_from: from, p_to: to })
    if (error) throw new UserFacingError(portalDenialMessage(error) ?? FALLBACK)
    const envelope = (Array.isArray(data) ? data[0] : data) as Json | null | undefined
    if (!envelope || typeof envelope.ok !== 'boolean') throw new UserFacingError(FALLBACK)
    if (envelope.ok === false) {
      const refusal = envelope.error === 'range_too_large' ? 'range_too_large' : 'invalid_range'
      return { ok: false, error: refusal }
    }
    return { ok: true, report: mapReport(envelope, from, to) }
  },
}
