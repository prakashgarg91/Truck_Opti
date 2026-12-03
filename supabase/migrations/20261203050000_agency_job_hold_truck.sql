-- #66 item 2: hold the truck when a driver is assigned to an agency job.
--
-- Problem: fleet_assignment_reservations (20261010000000) stops two trips taking the same truck or
-- driver at the same time, but no screen made a reservation. reserve_fleet_assignment needs the
-- job's live offer, the driver's employment, the vehicle version, a window and an idempotency key,
-- which the Jobs page does not have. Since #75 (20261203040000) assigning a driver creates that live
-- offer, so the reservation can now be made straight after the assignment.
--
-- Change (additive; no existing function or row is rewritten):
--   agency_job_hold_truck(p_job_id uuid, p_vehicle_id uuid) jsonb, dispatcher scope (owner always).
--     - The truck is, in order: the job's own truck; else the truck of the load-plan load that
--       created the job (agency_load_plan_jobs -> agency_load_plan_loads), because a declined or
--       expired offer releases the hold and clears agency_jobs.truck_id, and the next driver must
--       still take the planned truck; else p_vehicle_id (the truck paired with the driver picked on
--       the Jobs page). None: no_truck.
--     - The driver is the job's assigned driver, with their live agency offer for this job and
--       their active employment with this agency. Missing: no_driver / no_live_offer / no_employment.
--     - Already held for that offer and truck: {ok:true, state:'unchanged'}.
--     - Otherwise it calls reserve_fleet_assignment unchanged, for the window now to now + 24 hours
--       (DEFAULT_TRIP_HOURS in frontend/src/lib/truckSelection/scoreTrucks.ts, the window the truck
--       suggestions already score against), and returns its reply. Every check of that command
--       still applies: eligibility at both window edges, overlap with other holds, subscription
--       guard, and the job projection.
--     - The hold ends the way every reservation does: a declined, expired or cancelled offer or a
--       cancelled job releases it, delivery consumes it.
--   Lock order: this function takes no row lock itself; reserve_fleet_assignment takes the
--   subscription lock, then the job, the same order as agency_job_assign_driver.
--   EXECUTE: authenticated + service_role only.

CREATE OR REPLACE FUNCTION public.agency_job_hold_truck(p_job_id uuid, p_vehicle_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_now timestamptz := now();
  v_job public.agency_jobs%ROWTYPE;
  v_offer_id uuid;
  v_employment_id uuid;
  v_vehicle_id uuid;
  v_vehicle_version integer;
  v_held public.fleet_assignment_reservations%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  SELECT * INTO v_job
  FROM public.agency_jobs
  WHERE id = p_job_id
    AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Agency job not found or access denied.';
  END IF;

  IF v_job.status NOT IN ('pending', 'accepted') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'agency_job_not_open');
  END IF;

  IF v_job.driver_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_driver');
  END IF;

  v_vehicle_id := v_job.truck_id;
  IF v_vehicle_id IS NULL THEN
    SELECT l.truck_id INTO v_vehicle_id
    FROM public.agency_load_plan_jobs pj
    JOIN public.agency_load_plan_loads l ON l.id = pj.load_id AND l.agency_id = pj.agency_id
    WHERE pj.agency_job_id = p_job_id
      AND pj.agency_id = v_agency_id;
  END IF;
  v_vehicle_id := coalesce(v_vehicle_id, p_vehicle_id);
  IF v_vehicle_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_truck');
  END IF;

  SELECT jo.id INTO v_offer_id
  FROM public.job_offers jo
  WHERE jo.agency_job_id = p_job_id
    AND jo.driver_id = v_job.driver_id
    AND (jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
         OR (jo.status = 'pending' AND jo.expires_at > v_now));

  IF v_offer_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_live_offer');
  END IF;

  SELECT * INTO v_held
  FROM public.fleet_assignment_reservations r
  WHERE r.agency_job_id = p_job_id
    AND r.status = 'active';

  IF FOUND THEN
    IF v_held.job_offer_id = v_offer_id AND v_held.vehicle_id = v_vehicle_id THEN
      RETURN jsonb_build_object('ok', true, 'state', 'unchanged', 'reservation', to_jsonb(v_held), 'version', v_held.version);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'agency_job_already_assigned');
  END IF;

  SELECT e.id INTO v_employment_id
  FROM public.agency_driver_employment e
  WHERE e.agency_id = v_agency_id
    AND e.driver_id = v_job.driver_id
    AND e.status = 'active';

  IF v_employment_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_employment');
  END IF;

  SELECT t.version INTO v_vehicle_version
  FROM public.agency_trucks t
  WHERE t.id = v_vehicle_id
    AND t.agency_id = v_agency_id;

  IF v_vehicle_version IS NULL THEN
    RAISE EXCEPTION 'Vehicle not found or access denied.';
  END IF;

  RETURN public.reserve_fleet_assignment(
    p_job_id,
    v_offer_id,
    v_vehicle_id,
    v_employment_id,
    v_now,
    v_now + interval '24 hours',
    v_vehicle_version,
    'hold:' || v_offer_id::text || ':' || gen_random_uuid()::text
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_job_hold_truck(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_job_hold_truck(uuid, uuid) TO authenticated, service_role;
