-- #75: assigning an agency's own driver puts the trip in that driver's app.
--
-- Problem: agency_job_assign_driver only wrote agency_jobs.driver_id. The driver app's trip list
-- reads job_offers only, and the only code that created offers was dispatch_job_to_drivers (the
-- customer booking path, for marketplace drivers). So an agency's own driver never saw the trip,
-- could not run the OTP / POD steps, and reserve_fleet_assignment (which needs a live offer) was
-- unreachable from the agency flow. This held for every agency job, including the ones an
-- approved load plan creates (#66).
--
-- Change (additive; no existing row is rewritten):
--   1. job_offers.agency_job_id (nullable) marks an offer that came from an agency assignment.
--      A partial unique index keeps at most one live agency offer per agency job.
--   2. agency_job_assign_driver (same signature as 20261130040000) keeps every check in the same
--      order, then makes sure the assigned driver has one live offer for the job's shipment:
--        - a pending offer from this job for another driver is cancelled first;
--        - an offer the previous driver already accepted or started refuses the re-assign with
--          {ok:false, error:'trip_started'} and changes nothing;
--        - the new offer is pending for 24 hours, so the driver accepts it in the app with
--          respond_to_job_offer, exactly like a marketplace offer (OTP codes come from the
--          existing 4-digit trigger);
--        - re-assigning the same driver renews an expired or declined offer instead of
--          returning 'unchanged' with nothing for the driver to accept.
--      The reply carries offer_id.
--   3. agency_job_set_status: moving a job to 'cancelled' also cancels its live agency offer and
--      clears the driver's active trip pointer when it points at that offer. A job whose driver
--      is already at pickup, on the road or at delivery is refused with 'trip_started'.
--   4. When a driver declines an agency offer, the job's driver is cleared (only while it is
--      still that driver), so the Jobs page shows it needs a driver again.
--
-- Security model is unchanged: both commands stay SECURITY DEFINER with search_path pinned, the
-- agency comes from resolve_caller_agency_for_scopes(['dispatcher']), and EXECUTE stays
-- authenticated + service_role only.

-- ---------------------------------------------------------------------------
-- 1. Mark agency offers
-- ---------------------------------------------------------------------------
ALTER TABLE public.job_offers
  ADD COLUMN IF NOT EXISTS agency_job_id uuid REFERENCES public.agency_jobs (id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS job_offers_one_live_agency_offer
  ON public.job_offers (agency_job_id)
  WHERE agency_job_id IS NOT NULL
    AND status IN ('pending', 'accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived');

-- Only the agency commands below may set agency_job_id, and it must name the offer's own shipment.
-- (authenticated keeps its older INSERT grant on job_offers for agency owners; without this guard an
-- owner could point an offer at another agency's job and take that job's one live-offer slot.)
CREATE OR REPLACE FUNCTION public.guard_job_offer_agency_job()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF NEW.agency_job_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.agency_job_id IS NOT DISTINCT FROM OLD.agency_job_id THEN
    RETURN NEW;
  END IF;
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'agency_job_id is set by the agency commands only.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.agency_jobs aj
    WHERE aj.id = NEW.agency_job_id AND aj.shipment_id IS NOT DISTINCT FROM NEW.shipment_id
  ) THEN
    RAISE EXCEPTION 'agency_job_id must name a job on the same shipment.';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_job_offer_agency_job() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_job_offers_agency_job_guard ON public.job_offers;
CREATE TRIGGER trg_job_offers_agency_job_guard
  BEFORE INSERT OR UPDATE OF agency_job_id ON public.job_offers
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_job_offer_agency_job();

-- ---------------------------------------------------------------------------
-- 2. Assign driver creates the driver's offer
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 3. Cancelling a job withdraws its driver's offer
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_job_set_status(p_job_id uuid, p_status text)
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
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('pending', 'accepted', 'in_transit', 'delivered', 'cancelled') THEN
    RAISE EXCEPTION 'Unknown job status.';
  END IF;

  SELECT * INTO v_job
  FROM public.agency_jobs
  WHERE id = p_job_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found or access denied.';
  END IF;

  IF v_job.status = p_status THEN
    RETURN jsonb_build_object('ok', true, 'state', 'unchanged', 'job', to_jsonb(v_job));
  END IF;

  IF NOT (
    (v_job.status = 'pending' AND p_status IN ('accepted', 'cancelled'))
    OR (v_job.status = 'accepted' AND p_status IN ('cancelled', 'delivered'))
    OR (v_job.status = 'in_transit' AND p_status = 'delivered')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_transition', 'from', v_job.status, 'to', p_status);
  END IF;

  IF p_status = 'cancelled' THEN
    SELECT * INTO v_live
    FROM public.job_offers
    WHERE agency_job_id = p_job_id
      AND status IN ('pending', 'accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
    FOR UPDATE;

    IF v_live.id IS NOT NULL THEN
      IF v_live.status IN ('pickup_arrived', 'in_transit', 'delivery_arrived') THEN
        RETURN jsonb_build_object('ok', false, 'error', 'trip_started');
      END IF;

      UPDATE public.job_offers
      SET status = 'cancelled',
          responded_at = coalesce(responded_at, now())
      WHERE id = v_live.id;

      UPDATE public.drivers
      SET active_job_id = NULL
      WHERE id = v_live.driver_id
        AND active_job_id = v_live.id;
    END IF;
  END IF;

  UPDATE public.agency_jobs
  SET status = p_status,
      updated_at = now()
  WHERE id = p_job_id
  RETURNING * INTO v_updated;

  RETURN jsonb_build_object('ok', true, 'state', 'updated', 'job', to_jsonb(v_updated));
END;
$$;

REVOKE ALL ON FUNCTION public.agency_job_set_status(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_job_set_status(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. A declined agency offer frees the job for another driver
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clear_agency_job_driver_on_decline()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.agency_job_id IS NOT NULL AND NEW.status = 'declined' AND OLD.status IS DISTINCT FROM 'declined' THEN
    UPDATE public.agency_jobs
    SET driver_id = NULL,
        updated_at = now()
    WHERE id = NEW.agency_job_id
      AND driver_id IS NOT DISTINCT FROM NEW.driver_id;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_agency_job_driver_on_decline() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_job_offers_agency_decline ON public.job_offers;
CREATE TRIGGER trg_job_offers_agency_decline
  AFTER UPDATE OF status ON public.job_offers
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.clear_agency_job_driver_on_decline();
