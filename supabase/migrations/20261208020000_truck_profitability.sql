-- Truck profitability report (issue #71): one read-only SECURITY DEFINER function for the finance scope.
--
-- agency_truck_profitability(p_from, p_to) returns jsonb:
--   trucks       one row per truck of the agency (all trucks, zero rows included)
--   unattributed revenue of invoices that cannot be traced to a truck
--   agency_level expenses without a truck, closed-period base pay and driver trip pay / hired vendor bills
--                that cannot be traced to a truck
--   totals       rollups, margin = revenue - direct truck costs
--   gaps         counts behind the page warnings
--
-- Basis: accrual, Asia/Kolkata calendar dates, inclusive range [p_from, p_to], at most 366 days.
-- Money: integer paise everywhere (tyre cost is converted from rupees numeric(12,2) with round(x * 100)).
--
-- Formula (owned here, the page only formats and sorts):
--   Revenue       subtotal_paise (ex-GST) of agency_invoices that are not cancelled, by invoice date
--                 (created_at on the IST calendar, the issue moment of the invoice). TDS is not a cost.
--   Attribution   invoice -> agency_consignments (agency_invoices.consignment_id, 20261042)
--                 -> agency_order_lines of the consignment's order -> agency_load_plan_lines
--                 -> agency_load_plan_loads -> agency_load_plans (status approved)
--                 -> agency_load_plan_jobs -> agency_jobs.truck_id.
--                 An invoice whose order spans several trucks is split pro rata by the number of
--                 load-plan lines per truck (floor per truck; the rounding remainder goes to the truck with
--                 the most lines, ties by truck id, so the split always sums to the invoice subtotal).
--                 No invoice-line-to-consignment link exists in the schema, so line COUNT is the weight.
--                 Any invoice without a truck-bearing job is reported under 'unattributed'.
--   Direct costs  agency_expenses with truck_id on spent_on, all categories (fuel, toll, maintenance,
--                 driver_allowance, insurance, permit, other). FUEL comes from agency_expenses only;
--                 agency_fuel_logs rows are counted and flagged when a truck has both.
--                 Tyres: purchase cost (agency_tyres.cost) on the FIRST 'fit' event of the tyre, counted
--                 for the truck of that event when the event date is in range. A fitted tyre with cost 0
--                 is reported as 'tyre cost not recorded'.
--                 Driver trip pay: closed payroll periods only, per job by completed_at (IST), recomputed
--                 with the same formula as the payroll close (round(km * per_km) + tonnes * per_tonne with
--                 tonnes = floor((kg + 500) / 1000)) from the line rates. Gross, not net.
--                 Hired vendor: agency_vendor_bills not cancelled by bill_date, attributed through job_id to
--                 the job's truck. Vendor payments, driver advances and open periods are excluded.
--   Agency level  expenses without truck; base_paise of closed periods whose period_end is in range (base
--                 has no truck link); trip pay and vendor bills whose job has no truck.
--   Distance      sum of agency_jobs.distance_km for delivered jobs of the truck completed in range.
--   Cash          agency_invoice_payments received in range: information only, never a margin input.
--
-- Scope: finance (resolve_caller_agency_for_scopes; owners always pass). Dispatchers, viewers and
-- anonymous callers are refused by the resolver. Read-only: no table is written.

CREATE OR REPLACE FUNCTION public.agency_truck_profitability(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency uuid;
  v_result jsonb;
BEGIN
  v_agency := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  IF NOT public.agency_is_operational(v_agency) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_range');
  END IF;
  IF p_to - p_from > 365 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'range_too_large', 'max_days', 366);
  END IF;

  WITH
  trucks AS (
    SELECT t.id, t.rc_number, t.vehicle_type
    FROM public.agency_trucks t
    WHERE t.agency_id = v_agency
  ),
  -- Invoices in range (ex-GST subtotal is the revenue base).
  inv AS (
    SELECT i.id, i.subtotal_paise, i.total_paise, i.paid_paise, i.consignment_id
    FROM public.agency_invoices i
    WHERE i.agency_id = v_agency
      AND i.status <> 'cancelled'
      AND (i.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
  ),
  -- Trucks each invoice reaches, weighted by the number of load-plan lines per truck.
  inv_w AS (
    SELECT x.invoice_id, x.truck_id, count(*)::bigint AS w
    FROM (
      SELECT i.id AS invoice_id, j.truck_id
      FROM inv i
      JOIN public.agency_consignments c ON c.id = i.consignment_id AND c.agency_id = v_agency
      JOIN public.agency_order_lines ol ON ol.order_id = c.order_id AND ol.agency_id = v_agency
      JOIN public.agency_load_plan_lines pl ON pl.order_line_id = ol.id AND pl.agency_id = v_agency
      JOIN public.agency_load_plan_loads ld ON ld.id = pl.load_id AND ld.agency_id = v_agency
      JOIN public.agency_load_plans lp ON lp.id = ld.plan_id AND lp.agency_id = v_agency AND lp.status = 'approved'
      JOIN public.agency_load_plan_jobs lj ON lj.load_id = ld.id AND lj.agency_id = v_agency
      JOIN public.agency_jobs j ON j.id = lj.agency_job_id AND j.agency_id = v_agency
      WHERE j.truck_id IS NOT NULL
    ) x
    GROUP BY x.invoice_id, x.truck_id
  ),
  inv_alloc AS (
    SELECT w.invoice_id, w.truck_id, w.w,
           i.subtotal_paise,
           floor(i.subtotal_paise::numeric * w.w / sum(w.w) OVER (PARTITION BY w.invoice_id))::bigint AS base_paise,
           row_number() OVER (PARTITION BY w.invoice_id ORDER BY w.w DESC, w.truck_id) AS rn
    FROM inv_w w
    JOIN inv i ON i.id = w.invoice_id
  ),
  inv_alloc2 AS (
    SELECT a.invoice_id, a.truck_id, a.rn,
           a.base_paise + CASE WHEN a.rn = 1
                               THEN a.subtotal_paise - sum(a.base_paise) OVER (PARTITION BY a.invoice_id)
                               ELSE 0 END AS amount_paise
    FROM inv_alloc a
  ),
  rev_by_truck AS (
    SELECT a.truck_id,
           sum(a.amount_paise)::bigint AS revenue_paise,
           count(DISTINCT a.invoice_id)::int AS invoice_count
    FROM inv_alloc2 a
    GROUP BY a.truck_id
  ),
  unlinked AS (
    SELECT i.id, i.subtotal_paise
    FROM inv i
    WHERE NOT EXISTS (SELECT 1 FROM inv_w w WHERE w.invoice_id = i.id)
  ),
  -- Direct truck expenses by category (truck_id set).
  exp_truck AS (
    SELECT e.truck_id,
           coalesce(sum(e.amount_paise) FILTER (WHERE e.category = 'fuel'), 0)::bigint AS fuel_paise,
           coalesce(sum(e.amount_paise) FILTER (WHERE e.category = 'toll'), 0)::bigint AS toll_paise,
           coalesce(sum(e.amount_paise) FILTER (WHERE e.category = 'maintenance'), 0)::bigint AS maintenance_paise,
           coalesce(sum(e.amount_paise) FILTER (WHERE e.category = 'driver_allowance'), 0)::bigint AS driver_allowance_paise,
           coalesce(sum(e.amount_paise) FILTER (WHERE e.category = 'insurance'), 0)::bigint AS insurance_paise,
           coalesce(sum(e.amount_paise) FILTER (WHERE e.category = 'permit'), 0)::bigint AS permit_paise,
           coalesce(sum(e.amount_paise) FILTER (WHERE e.category = 'other'), 0)::bigint AS other_paise
    FROM public.agency_expenses e
    WHERE e.agency_id = v_agency
      AND e.truck_id IS NOT NULL
      AND e.spent_on BETWEEN p_from AND p_to
    GROUP BY e.truck_id
  ),
  -- Agency-level expenses (no truck), by category.
  exp_agency_cat AS (
    SELECT e.category, sum(e.amount_paise)::bigint AS amt
    FROM public.agency_expenses e
    WHERE e.agency_id = v_agency
      AND e.truck_id IS NULL
      AND e.spent_on BETWEEN p_from AND p_to
    GROUP BY e.category
  ),
  fuel_logs AS (
    SELECT f.truck_id, count(*)::int AS n
    FROM public.agency_fuel_logs f
    WHERE f.agency_id = v_agency
      AND f.filled_on BETWEEN p_from AND p_to
    GROUP BY f.truck_id
  ),
  -- Tyre purchase cost on the first fit event of each tyre (fit date and truck of that event).
  fit1 AS (
    SELECT DISTINCT ON (ev.tyre_id) ev.tyre_id, ev.truck_id, ev.event_on
    FROM public.agency_tyre_events ev
    WHERE ev.agency_id = v_agency
      AND ev.event = 'fit'
      AND ev.truck_id IS NOT NULL
    ORDER BY ev.tyre_id, ev.event_on, ev.created_at, ev.id
  ),
  tyre_cost AS (
    SELECT f.truck_id,
           round(t.cost * 100)::bigint AS paise,
           (t.cost = 0) AS missing
    FROM fit1 f
    JOIN public.agency_tyres t ON t.id = f.tyre_id AND t.agency_id = v_agency
    WHERE f.event_on BETWEEN p_from AND p_to
  ),
  tyre_truck AS (
    SELECT tc.truck_id, sum(tc.paise)::bigint AS paise
    FROM tyre_cost tc
    GROUP BY tc.truck_id
  ),
  -- Driver trip pay of closed periods, per job, recomputed with the payroll close formula.
  trip_jobs AS (
    SELECT j.truck_id,
           (round(greatest(coalesce(lj.distance_km, 0), 0) * pl.per_km_paise)
             + floor((greatest(coalesce(lj.weight_kg, 0), 0) + 500) / 1000) * pl.per_tonne_paise)::bigint AS pay_paise
    FROM public.agency_payroll_line_jobs lj
    JOIN public.agency_payroll_lines pl ON pl.id = lj.line_id AND pl.agency_id = v_agency
    JOIN public.agency_payroll_periods pp ON pp.id = lj.period_id AND pp.agency_id = v_agency AND pp.status = 'closed'
    JOIN public.agency_jobs j ON j.id = lj.job_id AND j.agency_id = v_agency
    WHERE lj.agency_id = v_agency
      AND lj.completed_at IS NOT NULL
      AND (lj.completed_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
  ),
  trip_truck AS (
    SELECT tj.truck_id, sum(tj.pay_paise)::bigint AS paise
    FROM trip_jobs tj
    WHERE tj.truck_id IS NOT NULL
    GROUP BY tj.truck_id
  ),
  -- Hired vendor bills (not cancelled, by bill date), attributed through the job.
  bills AS (
    SELECT b.id, b.job_id, b.amount_paise
    FROM public.agency_vendor_bills b
    WHERE b.agency_id = v_agency
      AND b.status <> 'cancelled'
      AND b.bill_date BETWEEN p_from AND p_to
  ),
  bill_truck AS (
    SELECT j.truck_id, sum(b.amount_paise)::bigint AS paise
    FROM bills b
    JOIN public.agency_jobs j ON j.id = b.job_id AND j.agency_id = v_agency
    WHERE j.truck_id IS NOT NULL
    GROUP BY j.truck_id
  ),
  km_truck AS (
    SELECT j.truck_id, coalesce(sum(j.distance_km), 0) AS km
    FROM public.agency_jobs j
    WHERE j.agency_id = v_agency
      AND j.truck_id IS NOT NULL
      AND j.status = 'delivered'
      AND j.completed_at IS NOT NULL
      AND (j.completed_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
    GROUP BY j.truck_id
  ),
  truck_calc AS (
    SELECT t.id AS truck_id, t.rc_number, t.vehicle_type,
           coalesce(r.revenue_paise, 0)::bigint AS revenue_paise,
           coalesce(r.invoice_count, 0)::int AS invoice_count,
           coalesce(x.fuel_paise, 0)::bigint AS fuel_paise,
           coalesce(x.toll_paise, 0)::bigint AS toll_paise,
           coalesce(x.maintenance_paise, 0)::bigint AS maintenance_paise,
           coalesce(x.driver_allowance_paise, 0)::bigint AS driver_allowance_paise,
           coalesce(x.insurance_paise, 0)::bigint AS insurance_paise,
           coalesce(x.permit_paise, 0)::bigint AS permit_paise,
           coalesce(x.other_paise, 0)::bigint AS other_paise,
           coalesce(ty.paise, 0)::bigint AS tyre_paise,
           coalesce(tt.paise, 0)::bigint AS driver_trip_pay_paise,
           coalesce(bt.paise, 0)::bigint AS hired_vendor_paise,
           coalesce(kt.km, 0) AS distance_km,
           coalesce(kt.km, 0) > 0 AS has_distance,
           coalesce(fl.n, 0)::int AS fuel_log_rows,
           coalesce(ttr.n, 0)::int AS trip_jobs
    FROM trucks t
    LEFT JOIN rev_by_truck r ON r.truck_id = t.id
    LEFT JOIN exp_truck x ON x.truck_id = t.id
    LEFT JOIN tyre_truck ty ON ty.truck_id = t.id
    LEFT JOIN trip_truck tt ON tt.truck_id = t.id
    LEFT JOIN bill_truck bt ON bt.truck_id = t.id
    LEFT JOIN km_truck kt ON kt.truck_id = t.id
    LEFT JOIN fuel_logs fl ON fl.truck_id = t.id
    LEFT JOIN (SELECT truck_id, count(*)::int AS n FROM trip_jobs WHERE truck_id IS NOT NULL GROUP BY truck_id) ttr
           ON ttr.truck_id = t.id
  ),
  truck_rows AS (
    SELECT c.*,
           (c.fuel_paise + c.toll_paise + c.maintenance_paise + c.driver_allowance_paise + c.insurance_paise
            + c.permit_paise + c.other_paise + c.tyre_paise + c.driver_trip_pay_paise + c.hired_vendor_paise)::bigint AS direct_cost_paise
    FROM truck_calc c
  ),
  truck_rows2 AS (
    SELECT c.*, (c.revenue_paise - c.direct_cost_paise)::bigint AS margin_paise
    FROM truck_rows c
  ),
  tyre_missing AS (
    SELECT count(*) FILTER (WHERE missing)::int AS n FROM tyre_cost
  ),
  truck_totals AS (
    SELECT coalesce(sum(revenue_paise), 0)::bigint AS revenue_paise,
           coalesce(sum(direct_cost_paise), 0)::bigint AS direct_cost_paise,
           coalesce(sum(margin_paise), 0)::bigint AS margin_paise,
           coalesce(sum(distance_km), 0) AS distance_km
    FROM truck_rows2
  ),
  summary AS (
    SELECT
      (SELECT coalesce(sum(u.subtotal_paise), 0)::bigint FROM unlinked u) AS unattributed_paise,
      (SELECT count(*)::int FROM unlinked) AS unattributed_count,
      (SELECT coalesce(jsonb_object_agg(e.category, e.amt), '{}'::jsonb) FROM exp_agency_cat e) AS exp_cat,
      (SELECT coalesce(sum(e.amt), 0)::bigint FROM exp_agency_cat e) AS exp_paise,
      (SELECT coalesce(sum(pl.base_paise), 0)::bigint
         FROM public.agency_payroll_lines pl
         JOIN public.agency_payroll_periods pp ON pp.id = pl.period_id AND pp.agency_id = v_agency
        WHERE pl.agency_id = v_agency AND pp.status = 'closed'
          AND pp.period_end BETWEEN p_from AND p_to) AS base_paise,
      (SELECT coalesce(sum(tj.pay_paise), 0)::bigint FROM trip_jobs tj WHERE tj.truck_id IS NULL) AS trip_unassigned_paise,
      (SELECT coalesce(sum(b.amount_paise), 0)::bigint
         FROM bills b
         LEFT JOIN public.agency_jobs j ON j.id = b.job_id AND j.agency_id = v_agency
        WHERE b.job_id IS NULL OR j.truck_id IS NULL) AS bill_unassigned_paise,
      (SELECT coalesce(sum(p.amount_paise), 0)::bigint
         FROM public.agency_invoice_payments p
        WHERE p.agency_id = v_agency AND p.received_on BETWEEN p_from AND p_to) AS cash_paise,
      (SELECT count(*)::int FROM public.agency_expenses e
        WHERE e.agency_id = v_agency AND e.truck_id IS NULL AND e.spent_on BETWEEN p_from AND p_to) AS gap_expenses_no_truck,
      (SELECT count(*)::int FROM bills b WHERE b.job_id IS NULL) AS gap_bills_no_job,
      (SELECT count(*)::int FROM bills b
         JOIN public.agency_jobs j ON j.id = b.job_id AND j.agency_id = v_agency
        WHERE j.truck_id IS NULL) AS gap_bills_job_no_truck,
      (SELECT count(*)::int FROM public.agency_payroll_periods pp
        WHERE pp.agency_id = v_agency AND pp.status = 'open'
          AND pp.period_start <= p_to AND pp.period_end >= p_from) AS gap_open_periods,
      (SELECT n FROM tyre_missing) AS gap_tyre_cost_missing,
      (SELECT count(*)::int FROM truck_rows2 c WHERE c.fuel_log_rows > 0 AND c.fuel_paise > 0) AS gap_fuel_overlap,
      (SELECT count(*)::int FROM inv i WHERE i.total_paise > i.paid_paise) AS gap_uncollected_count,
      (SELECT coalesce(sum(i.total_paise - i.paid_paise), 0)::bigint FROM inv i WHERE i.total_paise > i.paid_paise) AS gap_uncollected_paise
  )
  SELECT jsonb_build_object(
    'ok', true,
    'from', p_from,
    'to', p_to,
    'basis', 'accrual_ist',
    'currency', 'INR',
    'trucks', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'truck_id', c.truck_id,
        'rc_number', c.rc_number,
        'vehicle_type', c.vehicle_type,
        'revenue_paise', c.revenue_paise,
        'invoice_count', c.invoice_count,
        'direct_cost_paise', c.direct_cost_paise,
        'margin_paise', c.margin_paise,
        'costs', jsonb_build_object(
          'fuel_paise', c.fuel_paise,
          'toll_paise', c.toll_paise,
          'maintenance_paise', c.maintenance_paise,
          'driver_allowance_paise', c.driver_allowance_paise,
          'insurance_paise', c.insurance_paise,
          'permit_paise', c.permit_paise,
          'other_paise', c.other_paise,
          'tyre_paise', c.tyre_paise,
          'driver_trip_pay_paise', c.driver_trip_pay_paise,
          'hired_vendor_paise', c.hired_vendor_paise
        ),
        'distance_km', CASE WHEN c.has_distance THEN c.distance_km ELSE NULL END,
        'trip_job_count', c.trip_jobs,
        'fuel_log_rows', c.fuel_log_rows,
        'fuel_overlap', (c.fuel_log_rows > 0 AND c.fuel_paise > 0)
      ) ORDER BY c.rc_number, c.truck_id), '[]'::jsonb)
      FROM truck_rows2 c
    ),
    'unattributed', jsonb_build_object(
      'revenue_paise', s.unattributed_paise,
      'invoice_count', s.unattributed_count
    ),
    'agency_level', jsonb_build_object(
      'expense_by_category', s.exp_cat,
      'expenses_paise', s.exp_paise,
      'base_pay_paise', s.base_paise,
      'driver_trip_pay_unassigned_paise', s.trip_unassigned_paise,
      'hired_vendor_unassigned_paise', s.bill_unassigned_paise,
      'total_paise', (s.exp_paise + s.base_paise + s.trip_unassigned_paise + s.bill_unassigned_paise)::bigint
    ),
    'totals', jsonb_build_object(
      'truck_revenue_paise', tt.revenue_paise,
      'unattributed_revenue_paise', s.unattributed_paise,
      'revenue_paise', (tt.revenue_paise + s.unattributed_paise)::bigint,
      'direct_cost_paise', tt.direct_cost_paise,
      'truck_margin_paise', tt.margin_paise,
      'agency_level_cost_paise', (s.exp_paise + s.base_paise + s.trip_unassigned_paise + s.bill_unassigned_paise)::bigint,
      'net_margin_paise', (tt.margin_paise + s.unattributed_paise
                           - (s.exp_paise + s.base_paise + s.trip_unassigned_paise + s.bill_unassigned_paise))::bigint,
      'distance_km', tt.distance_km,
      'cash_collected_paise', s.cash_paise
    ),
    'gaps', jsonb_build_object(
      'invoices_unattributed', s.unattributed_count,
      'invoices_unattributed_paise', s.unattributed_paise,
      'expenses_without_truck', s.gap_expenses_no_truck,
      'vendor_bills_without_job', s.gap_bills_no_job,
      'vendor_bills_job_without_truck', s.gap_bills_job_no_truck,
      'open_payroll_periods', s.gap_open_periods,
      'tyre_cost_not_recorded', s.gap_tyre_cost_missing,
      'fuel_overlap_trucks', s.gap_fuel_overlap,
      'invoices_uncollected', s.gap_uncollected_count,
      'uncollected_paise', s.gap_uncollected_paise
    )
  )
  INTO v_result
  FROM summary s, truck_totals tt;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_truck_profitability(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_truck_profitability(date, date) TO authenticated, service_role;
