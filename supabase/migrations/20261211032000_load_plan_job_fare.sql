-- OPS-7: a job made from an approved load plan carries the freight the plan already shows.
--
-- agency_load_plan_approve (20261203030000) creates one pending job per truck load but never sets its fare,
-- so the Jobs board, invoices and profitability saw these loads as unpriced. The planner screen already
-- prices each load from the client's rate card (frontend/src/lib/loadFreight.ts). This migration adds:
--
--   * agency_load_plan_load_freight(load, as_of): the same pricing on the server. It returns NULL whenever the
--     planner shows no amount: lines from more than one client agreement, more or fewer than one pickup or drop
--     site, no rate in force, or a per-km rate (the plan has no distance). Internal: service_role only.
--   * an AFTER INSERT trigger on agency_load_plan_jobs (the row approve writes right after each job) that puts
--     that freight on the job when the job has no fare yet.
--
-- Additive only: no rate, price or existing job row is changed. Older jobs keep their NULL fare.

CREATE OR REPLACE FUNCTION public.agency_load_plan_load_freight(p_load_id uuid, p_as_of date)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_total_kg numeric;
  v_vehicle text;
  v_agreements uuid[];
  v_pickups uuid[];
  v_drops uuid[];
  v_missing_site boolean;
  v_pickup public.agency_client_sites%ROWTYPE;
  v_drop public.agency_client_sites%ROWTYPE;
  v_rate public.agency_tariff_versions%ROWTYPE;
  v_vehicle_key text;
  v_origin text;
  v_destination text;
  v_found boolean := false;
BEGIN
  IF p_load_id IS NULL OR p_as_of IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT l.total_kg, t.vehicle_type
    INTO v_total_kg, v_vehicle
  FROM public.agency_load_plan_loads l
  JOIN public.agency_trucks t ON t.id = l.truck_id AND t.agency_id = l.agency_id
  WHERE l.id = p_load_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT array_agg(DISTINCT o.agreement_id),
         array_agg(DISTINCT ol.pickup_site_id) FILTER (WHERE ol.pickup_site_id IS NOT NULL),
         array_agg(DISTINCT ol.drop_site_id) FILTER (WHERE ol.drop_site_id IS NOT NULL),
         bool_or(ol.pickup_site_id IS NULL OR ol.drop_site_id IS NULL)
    INTO v_agreements, v_pickups, v_drops, v_missing_site
  FROM public.agency_load_plan_lines li
  JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
  JOIN public.agency_orders o ON o.id = ol.order_id AND o.agency_id = ol.agency_id
  WHERE li.load_id = p_load_id;

  -- One client, one pickup site and one drop site, as on the planner screen.
  IF coalesce(cardinality(v_agreements), 0) <> 1
     OR coalesce(v_missing_site, true)
     OR coalesce(cardinality(v_pickups), 0) <> 1
     OR coalesce(cardinality(v_drops), 0) <> 1 THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_pickup FROM public.agency_client_sites WHERE id = v_pickups[1];
  SELECT * INTO v_drop FROM public.agency_client_sites WHERE id = v_drops[1];
  IF v_pickup.id IS NULL OR v_drop.id IS NULL THEN
    RETURN NULL;
  END IF;

  -- The truck's own vehicle type first, then any vehicle ('*').
  FOREACH v_vehicle_key IN ARRAY (
    CASE WHEN v_vehicle IS NULL THEN ARRAY['*'] ELSE ARRAY[v_vehicle, '*'] END
  ) LOOP
    -- PIN match first, only when both sites and the rate carry both PIN codes.
    IF nullif(btrim(coalesce(v_pickup.pincode, '')), '') IS NOT NULL
       AND nullif(btrim(coalesce(v_drop.pincode, '')), '') IS NOT NULL THEN
      SELECT t.* INTO v_rate
      FROM public.agency_tariff_versions t
      WHERE t.agreement_id = v_agreements[1]
        AND t.vehicle_key = v_vehicle_key
        AND t.origin_pincode = btrim(v_pickup.pincode)
        AND t.destination_pincode = btrim(v_drop.pincode)
        AND t.effective_from <= p_as_of
      ORDER BY t.effective_from DESC
      LIMIT 1;
      IF FOUND AND (v_rate.effective_to IS NULL OR p_as_of < v_rate.effective_to) THEN
        v_found := true;
      END IF;
    END IF;

    -- Place-name match: the site's city first, then its label.
    IF NOT v_found THEN
      <<names>>
      FOR v_origin IN
        SELECT k FROM (VALUES (1, lower(btrim(coalesce(v_pickup.city, '')))), (2, lower(btrim(coalesce(v_pickup.label, ''))))) s(n, k)
        WHERE k <> '' ORDER BY n
      LOOP
        FOR v_destination IN
          SELECT k FROM (VALUES (1, lower(btrim(coalesce(v_drop.city, '')))), (2, lower(btrim(coalesce(v_drop.label, ''))))) s(n, k)
          WHERE k <> '' ORDER BY n
        LOOP
          SELECT r.* INTO v_rate
          FROM public.agency_tariff_rate_at(
            v_agreements[1], v_origin, v_destination,
            CASE WHEN v_vehicle_key = '*' THEN NULL ELSE v_vehicle_key END, p_as_of
          ) r
          LIMIT 1;
          IF FOUND THEN
            v_found := true;
            EXIT names;
          END IF;
        END LOOP;
      END LOOP;
    END IF;

    EXIT WHEN v_found;
  END LOOP;

  IF NOT v_found THEN
    RETURN NULL;
  END IF;

  IF v_rate.rate_basis = 'per_trip' THEN
    RETURN round(v_rate.rate_amount, 2);
  ELSIF v_rate.rate_basis = 'per_tonne' THEN
    RETURN round(v_rate.rate_amount * v_total_kg / 1000, 2);
  END IF;
  -- per_km: the plan has no distance, so no amount.
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_load_plan_load_freight(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_load_plan_load_freight(uuid, date) TO service_role;

CREATE OR REPLACE FUNCTION public.agency_load_plan_job_fill_fare()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fare numeric;
BEGIN
  v_fare := public.agency_load_plan_load_freight(NEW.load_id, (now() AT TIME ZONE 'Asia/Kolkata')::date);
  IF v_fare IS NOT NULL AND v_fare > 0 THEN
    UPDATE public.agency_jobs
       SET fare = v_fare
     WHERE id = NEW.agency_job_id
       AND agency_id = NEW.agency_id
       AND fare IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_load_plan_job_fill_fare() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_agency_load_plan_job_fill_fare ON public.agency_load_plan_jobs;
CREATE TRIGGER trg_agency_load_plan_job_fill_fare
  AFTER INSERT ON public.agency_load_plan_jobs
  FOR EACH ROW EXECUTE FUNCTION public.agency_load_plan_job_fill_fare();
