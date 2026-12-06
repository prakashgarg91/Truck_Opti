-- OPS-5 (agency-ops audit, P1): dispatcher staff could not create a job from an authorised shipment.
--
-- Problem: the Jobs page created the job with a direct INSERT after looking the agency up by
-- transport_agencies.user_id = the caller, so only the agency OWNER matched; an active dispatcher got
-- "Agency profile not found" although the agency_jobs INSERT policy already admits dispatchers.
--
-- Change (additive): agency_job_create(p_shipment_id, p_fare), a SECURITY DEFINER command that
--   * resolves the caller's agency with resolve_caller_agency_for_scopes(['dispatcher']): the owner, or an
--     ACTIVE dispatcher of an approved agency (viewer, finance and fleet-manager staff are refused);
--   * requires an operational agency, then re-checks what the INSERT policy checks: an active (unrevoked)
--     consent for this shipment and agency, and a shipment that still accepts agency jobs (pending);
--   * refuses a fare that is missing, not more than 0 or above Rs 1,00,00,000 ('invalid_fare');
--   * writes one 'pending' job; a repeat for the same (agency_id, shipment_id) is 'already_exists' and
--     writes nothing;
--   * takes the subscription lock and the 'dispatch' check before writing (SB003 when expired/cancelled).
-- The direct INSERT policy is left as it is (no client uses it after this change).

CREATE OR REPLACE FUNCTION public.agency_job_create(p_shipment_id uuid, p_fare numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_job public.agency_jobs%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF p_fare IS NULL OR p_fare = 'NaN'::numeric OR p_fare <= 0 OR p_fare > 10000000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_fare');
  END IF;

  IF p_shipment_id IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.shipment_agency_consents sac
    WHERE sac.shipment_id = p_shipment_id
      AND sac.agency_id = v_agency_id
      AND sac.revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authorized');
  END IF;

  -- A repeat for a shipment that already has this agency's job answers the same way whatever its state.
  IF EXISTS (SELECT 1 FROM public.agency_jobs j WHERE j.agency_id = v_agency_id AND j.shipment_id = p_shipment_id) THEN
    RETURN jsonb_build_object('ok', true, 'state', 'already_exists');
  END IF;

  -- TO-152 S2 subscription guard (dispatch), as agency_load_plan_approve and agency_job_assign_driver:
  -- lock first, then check. Expired or cancelled agencies are refused with SB003.
  PERFORM public.agency_subscription_lock(v_agency_id);
  PERFORM public.agency_subscription_assert(v_agency_id, 'dispatch', 1);

  IF NOT public.shipment_accepts_agency_jobs(p_shipment_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'shipment_closed');
  END IF;

  INSERT INTO public.agency_jobs (agency_id, shipment_id, fare, status)
  VALUES (v_agency_id, p_shipment_id, p_fare, 'pending')
  ON CONFLICT ON CONSTRAINT agency_jobs_agency_id_shipment_id_key DO NOTHING
  RETURNING * INTO v_job;

  IF v_job.id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'state', 'already_exists');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'state', 'created',
    'job', jsonb_build_object(
      'id', v_job.id, 'agency_id', v_job.agency_id, 'shipment_id', v_job.shipment_id,
      'fare', v_job.fare, 'status', v_job.status)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_job_create(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_job_create(uuid, numeric) TO authenticated, service_role;
