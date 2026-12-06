-- OPS-8: after a driver is assigned the dispatcher can see whether they accepted, change the driver and
-- cancel the job.
--
-- 1. agency_job_offer_states(): the latest driver offer of each job of the caller's agency (job, driver, status,
--    offered_at, expires_at, responded_at). Read-only; any active staff scope or the owner
--    (resolve_caller_agency_for_scopes with every scope). No trip code is returned. SECURITY DEFINER because
--    job_offers RLS lets only the driver and the shipment owner read offers.
-- 2. agency_job_assign_driver: CREATE OR REPLACE from 20261203040000 with one change. Changing the driver
--    was refused with job_has_reservation as soon as the truck had been held for the first driver, although
--    that driver had not answered. The hold belongs to that pending offer, and withdrawing the offer (done a
--    few lines later) releases it (release_fleet_reservations_on_offer_transition). Such a hold no longer
--    blocks. A hold for any other offer, an accepted or started trip, and every other check are unchanged.
--    Signature, grants and caller checks are unchanged.
-- Cancel job needs no change: agency_job_set_status already moves an accepted job to cancelled and withdraws
-- its offer.

CREATE OR REPLACE FUNCTION public.agency_job_offer_states()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_offers jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No agency profile found for this account.';
  END IF;

  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'job_id', x.agency_job_id,
           'offer_id', x.id,
           'driver_id', x.driver_id,
           'status', x.status,
           'offered_at', x.offered_at,
           'expires_at', x.expires_at,
           'responded_at', x.responded_at
         ) ORDER BY x.offered_at DESC NULLS LAST), '[]'::jsonb)
    INTO v_offers
  FROM (
    SELECT DISTINCT ON (o.agency_job_id)
           o.agency_job_id, o.id, o.driver_id, o.status, o.offered_at, o.expires_at, o.responded_at
    FROM public.job_offers o
    JOIN public.agency_jobs j ON j.id = o.agency_job_id
    WHERE j.agency_id = v_agency_id
    ORDER BY o.agency_job_id, o.offered_at DESC NULLS LAST, o.id DESC
  ) x;

  RETURN jsonb_build_object('ok', true, 'offers', v_offers);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_job_offer_states() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_job_offer_states() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.agency_job_assign_driver(
  p_job_id uuid,
  p_driver_id uuid,
  p_expect_unassigned boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_job public.agency_jobs%ROWTYPE;
  v_updated public.agency_jobs%ROWTYPE;
  v_live public.job_offers%ROWTYPE;
  v_offer_id uuid;
  v_now timestamptz := now();
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  -- Lock order: subscription lock first, then the job row (same as reserve_fleet_assignment).
  PERFORM public.agency_subscription_lock(v_agency_id);

  SELECT * INTO v_job
  FROM public.agency_jobs
  WHERE id = p_job_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found or access denied.';
  END IF;

  IF v_job.status NOT IN ('pending', 'accepted') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_assignable');
  END IF;

  -- Expected-unassigned guard (optimistic check from a stale screen). Refuses without touching the job.
  IF coalesce(p_expect_unassigned, false)
     AND (v_job.driver_id IS NOT NULL OR v_job.status <> 'accepted') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_already_assigned');
  END IF;

  IF NOT public.driver_is_approved_for_assignment(p_driver_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'driver_not_approved');
  END IF;

  IF NOT public.driver_is_assigned_to_agency(p_driver_id, v_agency_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'driver_not_employed');
  END IF;

  -- The live agency offer for this job, if any (locked so two dispatchers serialize here).
  SELECT * INTO v_live
  FROM public.job_offers
  WHERE agency_job_id = p_job_id
    AND status IN ('pending', 'accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
  FOR UPDATE;

  IF v_job.driver_id IS NOT DISTINCT FROM p_driver_id THEN
    -- Same driver: keep a live, unexpired offer; otherwise renew it below.
    IF v_live.id IS NOT NULL
       AND v_live.driver_id = p_driver_id
       AND (v_live.status <> 'pending' OR v_live.expires_at > v_now) THEN
      RETURN jsonb_build_object('ok', true, 'state', 'unchanged', 'job', to_jsonb(v_job), 'offer_id', v_live.id);
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1
      FROM public.fleet_assignment_reservations r
      WHERE r.agency_job_id = p_job_id
        AND r.status = 'active'
        AND r.driver_id IS DISTINCT FROM p_driver_id
        -- OPS-8: a hold made for the pending offer withdrawn below is released with it, so it does not block.
        AND NOT (v_live.id IS NOT NULL AND v_live.status = 'pending' AND r.job_offer_id IS NOT DISTINCT FROM v_live.id)
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'job_has_reservation');
    END IF;
  END IF;

  -- A previous driver who already accepted or started the trip keeps it until the job is sorted out.
  IF v_live.id IS NOT NULL AND v_live.driver_id IS DISTINCT FROM p_driver_id AND v_live.status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'trip_started');
  END IF;

  -- TO-152 S2 subscription guard (dispatch).
  PERFORM public.agency_subscription_assert(v_agency_id, 'dispatch', 1);

  -- Withdraw the other driver's pending offer, or close an expired one of the same driver.
  IF v_live.id IS NOT NULL THEN
    UPDATE public.job_offers
    SET status = CASE WHEN driver_id = p_driver_id THEN 'expired' ELSE 'cancelled' END,
        responded_at = coalesce(responded_at, v_now)
    WHERE id = v_live.id;

    -- Closing the offer releases any truck reservation made against it, and that trigger clears
    -- the job's driver and truck. Re-read the job so the driver is put back below.
    SELECT * INTO v_job FROM public.agency_jobs WHERE id = p_job_id;
  END IF;

  IF v_job.driver_id IS DISTINCT FROM p_driver_id THEN
    UPDATE public.agency_jobs
    SET driver_id = p_driver_id,
        assigned_at = v_now,
        updated_at = v_now
    WHERE id = p_job_id
    RETURNING * INTO v_updated;
  ELSE
    SELECT * INTO v_updated FROM public.agency_jobs WHERE id = p_job_id;
  END IF;

  INSERT INTO public.job_offers (shipment_id, driver_id, offered_at, expires_at, status, agency_job_id)
  VALUES (v_job.shipment_id, p_driver_id, v_now, v_now + interval '24 hours', 'pending', p_job_id)
  RETURNING id INTO v_offer_id;

  RETURN jsonb_build_object('ok', true, 'state', 'assigned', 'job', to_jsonb(v_updated), 'offer_id', v_offer_id);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_job_assign_driver(uuid, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.agency_job_assign_driver(uuid, uuid, boolean) FROM anon;
GRANT EXECUTE ON FUNCTION public.agency_job_assign_driver(uuid, uuid, boolean) TO authenticated, service_role;

