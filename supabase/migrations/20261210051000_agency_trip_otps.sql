-- OPS-2 (agency-ops audit, P0): an agency's own-load trips cannot be started or finished in the driver app.
--
-- Problem: update_trip_status (20261004000000_trip_transition_integrity.sql) needs the offer's pickup_otp to
-- move a trip to in_transit and its delivery_otp to mark it delivered. Only the customer tracking page shows
-- those codes, and a trip from an approved load plan has no customer (its shipment's created_by is NULL,
-- 20261203030000_load_plan_creates_jobs.sql), so nobody can give the driver the codes. The consignee's
-- tracking-link delivery code (agency_consignments.delivery_code) is a different code and is refused there.
--
-- Change (additive; no table or row is touched):
--   agency_job_trip_otps(p_job_id) returns the pickup and delivery OTPs of the job's live driver offer
--   (job_offers.agency_job_id = the job, status pending .. delivery_arrived) so the dispatcher can hand them
--   to the driver at pickup and at delivery.
--   * The agency comes from resolve_caller_agency_for_scopes(['dispatcher']): the agency owner or an ACTIVE
--     dispatcher of an approved agency. Viewers, finance staff, fleet managers, drivers and anyone else are
--     refused before any row is read. A job of another agency reads exactly like an unknown job.
--   * The trip's own driver is refused even if they also hold a dispatcher membership: the codes exist so the
--     driver proves they met the sender and the receiver.
--   * A customer-booked job (the shipment's created_by is a user outside this agency) is refused with
--     {ok:false, error:'customer_holds_codes'}: the customer gives those codes from their tracking page, so
--     the agency must not be able to bypass them.
--   * No live driver offer: {ok:true, state:'no_driver_offer'} with NULL codes.
--   * Read-only (STABLE), SECURITY DEFINER with search_path pinned; EXECUTE authenticated + service_role only.

CREATE OR REPLACE FUNCTION public.agency_job_trip_otps(p_job_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_job public.agency_jobs%ROWTYPE;
  v_created_by uuid;
  v_offer public.job_offers%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Job not found or access denied.';
  END IF;

  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  SELECT * INTO v_job
  FROM public.agency_jobs
  WHERE id = p_job_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found or access denied.';
  END IF;

  -- A customer-booked shipment: the customer holds the codes. Own loads have no personal owner, or one who is
  -- the agency's own owner or staff.
  SELECT s.created_by INTO v_created_by FROM public.shipments s WHERE s.id = v_job.shipment_id;
  IF v_created_by IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.transport_agencies ta WHERE ta.id = v_agency_id AND ta.user_id = v_created_by)
     AND NOT EXISTS (
       SELECT 1 FROM public.agency_memberships m
       WHERE m.agency_id = v_agency_id AND m.user_id = v_created_by AND m.status = 'active'
     ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'customer_holds_codes');
  END IF;

  SELECT * INTO v_offer
  FROM public.job_offers o
  WHERE o.agency_job_id = v_job.id
    AND o.status IN ('pending', 'accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
  ORDER BY o.offered_at DESC NULLS LAST, o.id
  LIMIT 1;

  IF v_offer.id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'state', 'no_driver_offer', 'pickup_otp', NULL, 'delivery_otp', NULL);
  END IF;

  IF EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = v_offer.driver_id AND d.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Trip codes are not shown to the driver of the trip.';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'state', 'ready',
    'offer_id', v_offer.id,
    'offer_status', v_offer.status,
    'pickup_otp', v_offer.pickup_otp,
    'delivery_otp', v_offer.delivery_otp,
    'pickup_verified', v_offer.pickup_otp_verified_at IS NOT NULL,
    'pickup_locked_until', v_offer.pickup_otp_locked_until,
    'delivery_locked_until', v_offer.delivery_otp_locked_until
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_job_trip_otps(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_job_trip_otps(uuid) TO authenticated, service_role;
