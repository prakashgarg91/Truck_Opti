-- Optimistic guard for agency_job_assign_driver (stale-screen double assignment).
--
-- Problem: two dispatchers racing from a stale screen could both assign a driver to the same
-- accepted job; the second call silently replaced the first driver (the function treats any
-- re-assignment as allowed, which the normal Assign modal needs).
--
-- Change: the function gains an optional last parameter p_expect_unassigned boolean DEFAULT false.
--   - false (default, and every existing caller): behaviour is byte-identical to 20261027000000.
--   - true: when the job already has a driver, or its status is no longer the assignable
--     'accepted' state (but is still pending/accepted-family, see order below), the call returns
--     {ok:false, error:'job_already_assigned'} and does NOT change the job. A job still in
--     'pending' with no driver is also refused in this mode, because only 'accepted' counts as
--     the assignable state for an expected-unassigned assign.
-- Order of checks: agency scope gate, operational agency, subscription lock, job row lock,
-- job_not_assignable (terminal statuses), then the new expectation check, then the original
-- driver / reservation / subscription-guard / update steps, unchanged.
--
-- Why DROP + CREATE instead of CREATE OR REPLACE: CREATE OR REPLACE cannot add a parameter; it
-- would create a second overload next to the (uuid, uuid) one. Two overloads make a two-argument
-- call ambiguous, so the old signature is dropped and ONE function with the default is created.
-- Named/positional two-argument RPC calls keep resolving to it.
--
-- Security model (unchanged from 20261015000000 / 20261027000000):
--   - SECURITY DEFINER, search_path pinned to public
--   - agency from resolve_caller_agency_for_scopes(['dispatcher']), never from a client id
--   - EXECUTE: authenticated and service_role only; PUBLIC and anon revoked

DROP FUNCTION IF EXISTS public.agency_job_assign_driver(uuid, uuid);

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

  IF v_job.driver_id IS NOT DISTINCT FROM p_driver_id THEN
    RETURN jsonb_build_object('ok', true, 'state', 'unchanged', 'job', to_jsonb(v_job));
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.fleet_assignment_reservations r
    WHERE r.agency_job_id = p_job_id
      AND r.status = 'active'
      AND r.driver_id IS DISTINCT FROM p_driver_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_has_reservation');
  END IF;

  -- TO-152 S2 subscription guard (dispatch).
  PERFORM public.agency_subscription_assert(v_agency_id, 'dispatch', 1);

  UPDATE public.agency_jobs
  SET driver_id = p_driver_id,
      assigned_at = now(),
      updated_at = now()
  WHERE id = p_job_id
  RETURNING * INTO v_updated;

  RETURN jsonb_build_object('ok', true, 'state', 'assigned', 'job', to_jsonb(v_updated));
END;
$$;

REVOKE ALL ON FUNCTION public.agency_job_assign_driver(uuid, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.agency_job_assign_driver(uuid, uuid, boolean) FROM anon;
GRANT EXECUTE ON FUNCTION public.agency_job_assign_driver(uuid, uuid, boolean) TO authenticated, service_role;
