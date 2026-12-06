-- Gap audit BOOK-4 (P0): cancelling a shipment did not stop its trip.
--
-- TrackingPage wrote shipments.status = 'cancelled' directly. Nothing closed the shipment's offers, so
-- drivers could still accept and run the trip, the accepted driver kept active_job_id, and on delivery
-- the propagation trigger turned the cancelled shipment into 'delivered'.
--
-- Change (additive; no existing row is rewritten):
--   1. close_offers_on_shipment_cancel (AFTER UPDATE OF status ON shipments, when the status becomes
--      'cancelled'): refuses with 'The trip has already started; this shipment can no longer be
--      cancelled.' while any offer is at pickup, on the road, at delivery or delivered, or a linked
--      agency job is in_transit or delivered; otherwise cancels every pending or accepted offer, clears
--      the accepted driver's active_job_id and cancels linked agency jobs still pending or accepted. It
--      runs for every writer, so the older direct status write (and any other surface) gets the same
--      rule as cancel_shipment.
--   2. cancel_shipment(p_shipment_id uuid) RETURNS jsonb, the command the customer tracking page now
--      calls. Caller-bound: the shipment's customer_id / created_by / customers.created_by must be
--      auth.uid(), or the caller is an admin; else 'Shipment not found or access denied'. Locks the
--      linked agency jobs, then the shipment (same order as respond_to_job_offer). Replies:
--        {ok:true, state:'cancelled', offers_cancelled:n}   pending/accepted offers and unstarted
--                                                           agency jobs on the shipment are cancelled
--        {ok:true, state:'unchanged'}                       already cancelled
--        {ok:false, error:'trip_started'}                   shipment in_transit, or a driver reached
--                                                           pickup, or the agency job is in_transit
--        {ok:false, error:'already_delivered'}
--      EXECUTE: authenticated, service_role.
--   3. persist_driver_job_offer_progress (same signature, return shape and grants as 20261004000000)
--      first locks the offer's agency job and shipment (lock order: agency job, shipment, offer,
--      driver). On a cancelled shipment (an offer left live by a cancel made before this release) it
--      closes the offer, clears the driver's active_job_id, commits and replies result_code
--      'SHIPMENT_CANCELLED' instead of raising, so the driver is never stuck. Every other rule
--      (ordering, OTP gates and attempt bounds, photo checks, exactly-once delivery effect) is copied
--      unchanged.
-- The delivered-propagation guard (a cancelled shipment never becomes 'delivered') is in
-- 20261210042000_trip_progress_to_shipment.sql.

-- ---------------------------------------------------------------------------
-- 1. Any cancel closes the shipment's live offers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.close_offers_on_shipment_cancel()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.job_offers jo
    WHERE jo.shipment_id = NEW.id
      AND jo.status IN ('pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
  ) OR EXISTS (
    SELECT 1
    FROM public.agency_jobs aj
    WHERE aj.shipment_id = NEW.id
      AND aj.status IN ('in_transit', 'delivered')
  ) THEN
    RAISE EXCEPTION 'The trip has already started; this shipment can no longer be cancelled.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- A linked agency job that has not started is cancelled with the shipment (cancel_shipment has
  -- already done this; a direct status write has not).
  UPDATE public.agency_jobs aj
  SET status = 'cancelled',
      updated_at = now()
  WHERE aj.shipment_id = NEW.id
    AND aj.status IN ('pending', 'accepted');

  WITH closed AS (
    UPDATE public.job_offers jo
    SET status = 'cancelled',
        responded_at = COALESCE(jo.responded_at, now())
    WHERE jo.shipment_id = NEW.id
      AND jo.status IN ('pending', 'accepted')
    RETURNING jo.id, jo.driver_id
  )
  UPDATE public.drivers d
  SET active_job_id = NULL
  FROM closed c
  WHERE d.id = c.driver_id
    AND d.active_job_id = c.id;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.close_offers_on_shipment_cancel() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_shipments_cancel_closes_offers ON public.shipments;
CREATE TRIGGER trg_shipments_cancel_closes_offers
  AFTER UPDATE OF status ON public.shipments
  FOR EACH ROW
  WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
  EXECUTE FUNCTION public.close_offers_on_shipment_cancel();

-- ---------------------------------------------------------------------------
-- 2. cancel_shipment command
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_shipment(p_shipment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_status text;
  v_offers integer;
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.shipments s
    LEFT JOIN public.customers c ON c.id = s.customer_id
    WHERE s.id = p_shipment_id
      AND (
        s.customer_id = v_uid
        OR s.created_by = v_uid
        OR c.created_by = v_uid
        OR public.is_admin_user(v_uid)
      )
  ) THEN
    RAISE EXCEPTION 'Shipment not found or access denied';
  END IF;

  -- Lock order: agency jobs, shipment, offers (respond_to_job_offer and
  -- persist_driver_job_offer_progress take the same order).
  PERFORM 1
  FROM public.agency_jobs aj
  WHERE aj.shipment_id = p_shipment_id
  ORDER BY aj.id
  FOR UPDATE;

  SELECT s.status INTO v_status
  FROM public.shipments s
  WHERE s.id = p_shipment_id
  FOR UPDATE;

  IF v_status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', true, 'state', 'unchanged', 'shipment_id', p_shipment_id);
  END IF;

  IF v_status = 'delivered' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_delivered');
  END IF;

  IF v_status = 'in_transit'
     OR EXISTS (
       SELECT 1
       FROM public.job_offers jo
       WHERE jo.shipment_id = p_shipment_id
         AND jo.status IN ('pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
     )
     OR EXISTS (
       SELECT 1
       FROM public.agency_jobs aj
       WHERE aj.shipment_id = p_shipment_id
         AND aj.status IN ('in_transit', 'delivered')
     ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'trip_started');
  END IF;

  SELECT count(*)::integer INTO v_offers
  FROM public.job_offers jo
  WHERE jo.shipment_id = p_shipment_id
    AND jo.status IN ('pending', 'accepted');

  UPDATE public.agency_jobs aj
  SET status = 'cancelled',
      updated_at = now()
  WHERE aj.shipment_id = p_shipment_id
    AND aj.status IN ('pending', 'accepted');

  -- The shipments trigger closes the offers and frees the accepted driver.
  UPDATE public.shipments s
  SET status = 'cancelled',
      updated_at = now()
  WHERE s.id = p_shipment_id;

  RETURN jsonb_build_object(
    'ok', true,
    'state', 'cancelled',
    'shipment_id', p_shipment_id,
    'offers_cancelled', v_offers
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_shipment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_shipment(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. persist_driver_job_offer_progress: shipment-first lock order, refuse cancelled shipments
--    (body otherwise copied verbatim from 20261004000000_trip_transition_integrity.sql)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.persist_driver_job_offer_progress(
  p_job_offer_id UUID,
  p_status TEXT DEFAULT NULL,
  p_extra JSONB DEFAULT '{}'::JSONB
)
RETURNS TABLE (
  job_offer_id UUID,
  status TEXT,
  pickup_arrived_at TIMESTAMPTZ,
  journey_started_at TIMESTAMPTZ,
  delivery_arrived_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  photo_loading_url TEXT,
  photo_delivery_url TEXT,
  total_trips INTEGER,
  result_code TEXT,
  otp_attempts_remaining INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  -- 4-digit codes have only 10,000 possibilities: bound the guesses.
  c_max_otp_attempts CONSTANT INTEGER := 5;
  c_otp_lock_interval CONSTANT INTERVAL := INTERVAL '15 minutes';
  c_progress_statuses CONSTANT TEXT[] := ARRAY[
    'accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered'
  ];

  v_is_admin BOOLEAN := public.is_admin_user(auth.uid());
  v_now TIMESTAMPTZ := NOW();

  v_driver_id UUID;
  v_driver_user_id UUID;
  v_current_status TEXT;
  v_current_rank INTEGER;
  v_requested_status TEXT := NULLIF(trim(p_status), '');
  v_requested_rank INTEGER;
  v_extra JSONB := COALESCE(p_extra, '{}'::JSONB);

  v_pickup_otp TEXT;
  v_delivery_otp TEXT;
  v_pickup_otp_attempts INTEGER := 0;
  v_delivery_otp_attempts INTEGER := 0;
  v_pickup_otp_locked_until TIMESTAMPTZ;
  v_delivery_otp_locked_until TIMESTAMPTZ;
  v_pickup_otp_input TEXT := NULLIF(trim(v_extra ->> 'pickup_otp'), '');
  v_delivery_otp_input TEXT := NULLIF(trim(v_extra ->> 'delivery_otp'), '');

  v_photo_loading TEXT;
  v_photo_delivery TEXT;

  v_job_offer_id UUID;
  v_status TEXT;
  v_pickup_arrived_at TIMESTAMPTZ;
  v_journey_started_at TIMESTAMPTZ;
  v_delivery_arrived_at TIMESTAMPTZ;
  v_delivered_at TIMESTAMPTZ;
  v_loading_url TEXT;
  v_delivery_url TEXT;
  v_total_trips INTEGER;

  v_result_code TEXT := 'OK';
  v_attempts_remaining INTEGER;
  v_attempts INTEGER;

  v_lock_agency_job_id UUID;
  v_lock_shipment_id UUID;
  v_shipment_status TEXT;
BEGIN
  -- BOOK-4 / BOOK-5 lock order: agency job, shipment, offer, driver -- the order respond_to_job_offer
  -- and cancel_shipment use. The delivery/in-transit propagation trigger writes the shipment and the
  -- agency job after the offer, so both are locked here first; otherwise a cancel or a dispatcher
  -- command racing a trip step could deadlock. The read is caller-bound like the offer lock below.
  SELECT jo.agency_job_id, jo.shipment_id
    INTO v_lock_agency_job_id, v_lock_shipment_id
  FROM public.job_offers jo
  JOIN public.drivers d ON d.id = jo.driver_id
  WHERE jo.id = p_job_offer_id
    AND (d.user_id = auth.uid() OR v_is_admin);

  IF v_lock_agency_job_id IS NOT NULL THEN
    PERFORM 1 FROM public.agency_jobs aj WHERE aj.id = v_lock_agency_job_id FOR UPDATE;
  END IF;

  IF v_lock_shipment_id IS NOT NULL THEN
    SELECT s.status INTO v_shipment_status
    FROM public.shipments s
    WHERE s.id = v_lock_shipment_id
    FOR UPDATE;
  END IF;

  -- Lock the offer row first (same lock order as respond_to_job_offer: offer,
  -- then driver) so duplicate/concurrent progress calls serialize.
  SELECT
    jo.driver_id,
    jo.status,
    jo.pickup_otp,
    jo.delivery_otp,
    jo.pickup_otp_attempts,
    jo.delivery_otp_attempts,
    jo.pickup_otp_locked_until,
    jo.delivery_otp_locked_until,
    jo.pickup_arrived_at,
    jo.journey_started_at,
    jo.delivery_arrived_at,
    jo.delivered_at,
    jo.photo_loading_url,
    jo.photo_delivery_url
  INTO
    v_driver_id,
    v_current_status,
    v_pickup_otp,
    v_delivery_otp,
    v_pickup_otp_attempts,
    v_delivery_otp_attempts,
    v_pickup_otp_locked_until,
    v_delivery_otp_locked_until,
    v_pickup_arrived_at,
    v_journey_started_at,
    v_delivery_arrived_at,
    v_delivered_at,
    v_loading_url,
    v_delivery_url
  FROM public.job_offers jo
  JOIN public.drivers d ON d.id = jo.driver_id
  WHERE jo.id = p_job_offer_id
    AND (d.user_id = auth.uid() OR v_is_admin)
  FOR UPDATE OF jo;

  IF v_driver_id IS NULL THEN
    RAISE EXCEPTION 'Job offer not found or access denied';
  END IF;

  -- Lock the driver row too (offer -> driver order); keeps total_trips and
  -- active_job_id updates serialized against respond_to_job_offer.
  SELECT d.user_id
    INTO v_driver_user_id
  FROM public.drivers d
  WHERE d.id = v_driver_id
  FOR UPDATE;

  -- BOOK-4: a cancelled shipment's trip cannot move. cancel_shipment closes its offers; an offer left
  -- live by a cancel made before this release is closed here, and the driver's active_job_id cleared,
  -- so the driver is not stuck. This commits (no raise) and replies result_code 'SHIPMENT_CANCELLED'
  -- with the closed row. A delivered offer is never rewritten.
  IF v_shipment_status = 'cancelled' THEN
    IF v_current_status IN ('pending', 'accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived') THEN
      UPDATE public.job_offers jo
      SET status = 'cancelled',
          responded_at = COALESCE(jo.responded_at, v_now)
      WHERE jo.id = p_job_offer_id;
      v_current_status := 'cancelled';
    END IF;

    UPDATE public.drivers d
    SET active_job_id = NULL
    WHERE d.id = v_driver_id
      AND d.active_job_id = p_job_offer_id;

    job_offer_id := p_job_offer_id;
    status := v_current_status;
    pickup_arrived_at := v_pickup_arrived_at;
    journey_started_at := v_journey_started_at;
    delivery_arrived_at := v_delivery_arrived_at;
    delivered_at := v_delivered_at;
    photo_loading_url := v_loading_url;
    photo_delivery_url := v_delivery_url;
    SELECT d.total_trips INTO v_total_trips FROM public.drivers d WHERE d.id = v_driver_id;
    total_trips := COALESCE(v_total_trips, 0);
    result_code := 'SHIPMENT_CANCELLED';
    otp_attempts_remaining := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_current_rank := array_position(c_progress_statuses, v_current_status);

  IF v_requested_status IS NOT NULL THEN
    v_requested_rank := array_position(c_progress_statuses, v_requested_status);

    IF v_requested_rank IS NULL OR v_requested_status = 'accepted' THEN
      RAISE EXCEPTION 'Invalid trip status';
    END IF;

    IF v_current_rank IS NULL THEN
      RAISE EXCEPTION 'Trip is not active';
    END IF;

    IF v_requested_rank < v_current_rank THEN
      RAISE EXCEPTION 'Trip status cannot move backwards';
    END IF;

    IF v_requested_rank = v_current_rank THEN
      -- Replay/no-op: return the authoritative row, write nothing. This is the
      -- exactly-once path for duplicate completion calls.
      job_offer_id := p_job_offer_id;
      status := v_current_status;
      pickup_arrived_at := v_pickup_arrived_at;
      journey_started_at := v_journey_started_at;
      delivery_arrived_at := v_delivery_arrived_at;
      delivered_at := v_delivered_at;
      photo_loading_url := v_loading_url;
      photo_delivery_url := v_delivery_url;
      SELECT d.total_trips INTO v_total_trips FROM public.drivers d WHERE d.id = v_driver_id;
      total_trips := COALESCE(v_total_trips, 0);
      result_code := 'OK';
      otp_attempts_remaining := NULL;
      RETURN NEXT;
      RETURN;
    END IF;

    IF v_requested_rank > v_current_rank + 1 THEN
      RAISE EXCEPTION 'Trip status must advance one step at a time';
    END IF;
  ELSE
    -- Photo-only updates are allowed only while the trip is still in progress;
    -- delivered rows are immutable for the driver (proof photos cannot be
    -- swapped after completion and payout).
    IF v_current_rank IS NULL THEN
      RAISE EXCEPTION 'Trip is not active';
    ELSIF v_current_rank >= 5 THEN
      RAISE EXCEPTION 'Trip is already completed';
    END IF;
  END IF;

  -- ---- OTP gates -----------------------------------------------------------
  -- Structural checks (what state the trip must already be in) run before any
  -- attempt is counted, so a skipped-pickup call never burns delivery guesses.
  IF v_requested_status = 'delivered' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.job_offers jo
      WHERE jo.id = p_job_offer_id AND jo.pickup_otp_verified_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Pickup OTP must be verified before delivery completion';
    END IF;
  END IF;

  IF v_requested_status = 'in_transit' THEN
    IF v_pickup_otp_input IS NULL THEN
      RAISE EXCEPTION 'Pickup OTP is required before starting the journey';
    END IF;

    IF v_pickup_otp_locked_until IS NOT NULL AND v_pickup_otp_locked_until > v_now THEN
      v_result_code := 'OTP_LOCKED';
      v_attempts_remaining := 0;
    ELSIF v_pickup_otp IS NULL OR v_pickup_otp_input <> v_pickup_otp THEN
      v_attempts := COALESCE(v_pickup_otp_attempts, 0) + 1;

      IF v_attempts >= c_max_otp_attempts THEN
        UPDATE public.job_offers jo
        SET pickup_otp_attempts = v_attempts,
            pickup_otp_locked_until = v_now + c_otp_lock_interval
        WHERE jo.id = p_job_offer_id;
        v_result_code := 'OTP_LOCKED';
        v_attempts_remaining := 0;
      ELSE
        UPDATE public.job_offers jo
        SET pickup_otp_attempts = v_attempts
        WHERE jo.id = p_job_offer_id;
        v_result_code := 'OTP_INCORRECT';
        v_attempts_remaining := c_max_otp_attempts - v_attempts;
      END IF;
    END IF;
  END IF;

  IF v_requested_status = 'delivered' AND v_result_code = 'OK' THEN
    IF v_delivery_otp_input IS NULL THEN
      RAISE EXCEPTION 'Delivery OTP is required before completing the trip';
    END IF;

    IF v_delivery_otp_locked_until IS NOT NULL AND v_delivery_otp_locked_until > v_now THEN
      v_result_code := 'OTP_LOCKED';
      v_attempts_remaining := 0;
    ELSIF v_delivery_otp IS NULL OR v_delivery_otp_input <> v_delivery_otp THEN
      v_attempts := COALESCE(v_delivery_otp_attempts, 0) + 1;

      IF v_attempts >= c_max_otp_attempts THEN
        UPDATE public.job_offers jo
        SET delivery_otp_attempts = v_attempts,
            delivery_otp_locked_until = v_now + c_otp_lock_interval
        WHERE jo.id = p_job_offer_id;
        v_result_code := 'OTP_LOCKED';
        v_attempts_remaining := 0;
      ELSE
        UPDATE public.job_offers jo
        SET delivery_otp_attempts = v_attempts
        WHERE jo.id = p_job_offer_id;
        v_result_code := 'OTP_INCORRECT';
        v_attempts_remaining := c_max_otp_attempts - v_attempts;
      END IF;
    END IF;
  END IF;

  -- An OTP failure commits its attempt state and returns the unchanged row.
  -- The caller must treat anything other than result_code 'OK' as a rejection.
  IF v_result_code <> 'OK' THEN
    job_offer_id := p_job_offer_id;
    status := v_current_status;
    pickup_arrived_at := v_pickup_arrived_at;
    journey_started_at := v_journey_started_at;
    delivery_arrived_at := v_delivery_arrived_at;
    delivered_at := v_delivered_at;
    photo_loading_url := v_loading_url;
    photo_delivery_url := v_delivery_url;
    SELECT d.total_trips INTO v_total_trips FROM public.drivers d WHERE d.id = v_driver_id;
    total_trips := COALESCE(v_total_trips, 0);
    result_code := v_result_code;
    otp_attempts_remaining := v_attempts_remaining;
    RETURN NEXT;
    RETURN;
  END IF;

  -- ---- Photo references (whitelisted keys only, job-scoped URLs only) ------
  IF v_extra ? 'photo_loading_url' THEN
    v_photo_loading := NULLIF(trim(v_extra ->> 'photo_loading_url'), '');
  END IF;
  IF v_extra ? 'photo_delivery_url' THEN
    v_photo_delivery := NULLIF(trim(v_extra ->> 'photo_delivery_url'), '');
  END IF;

  IF (v_photo_loading IS NOT NULL OR v_photo_delivery IS NOT NULL) AND NOT v_is_admin THEN
    IF (v_photo_loading IS NOT NULL
        AND NOT public.is_job_trip_photo_url(v_photo_loading, v_driver_user_id, p_job_offer_id))
       OR (v_photo_delivery IS NOT NULL
           AND NOT public.is_job_trip_photo_url(v_photo_delivery, v_driver_user_id, p_job_offer_id)) THEN
      RAISE EXCEPTION 'Invalid trip photo reference';
    END IF;
  END IF;

  -- ---- Transition write (server-authoritative timestamps) ------------------
  UPDATE public.job_offers jo
  SET status =
        COALESCE(v_requested_status, jo.status),
      pickup_arrived_at =
        CASE WHEN v_requested_rank = 2 THEN v_now ELSE jo.pickup_arrived_at END,
      journey_started_at =
        CASE WHEN v_requested_rank = 3 THEN v_now ELSE jo.journey_started_at END,
      delivery_arrived_at =
        CASE WHEN v_requested_rank = 4 THEN v_now ELSE jo.delivery_arrived_at END,
      delivered_at =
        CASE WHEN v_requested_rank = 5 THEN v_now ELSE jo.delivered_at END,
      pickup_otp_verified_at =
        CASE WHEN v_requested_rank = 3 THEN v_now ELSE jo.pickup_otp_verified_at END,
      delivery_otp_verified_at =
        CASE WHEN v_requested_rank = 5 THEN v_now ELSE jo.delivery_otp_verified_at END,
      pickup_otp_attempts =
        CASE WHEN v_requested_rank = 3 THEN 0 ELSE jo.pickup_otp_attempts END,
      delivery_otp_attempts =
        CASE WHEN v_requested_rank = 5 THEN 0 ELSE jo.delivery_otp_attempts END,
      pickup_otp_locked_until =
        CASE WHEN v_requested_rank = 3 THEN NULL ELSE jo.pickup_otp_locked_until END,
      delivery_otp_locked_until =
        CASE WHEN v_requested_rank = 5 THEN NULL ELSE jo.delivery_otp_locked_until END,
      photo_loading_url =
        COALESCE(v_photo_loading, jo.photo_loading_url),
      photo_delivery_url =
        COALESCE(v_photo_delivery, jo.photo_delivery_url)
  WHERE jo.id = p_job_offer_id
  RETURNING
    jo.id,
    jo.status,
    jo.pickup_arrived_at,
    jo.journey_started_at,
    jo.delivery_arrived_at,
    jo.delivered_at,
    jo.photo_loading_url,
    jo.photo_delivery_url
  INTO
    v_job_offer_id,
    v_status,
    v_pickup_arrived_at,
    v_journey_started_at,
    v_delivery_arrived_at,
    v_delivered_at,
    v_loading_url,
    v_delivery_url;

  -- ---- Delivery effect: exactly once --------------------------------------
  -- The status equality/replay and backward/forward checks above guarantee
  -- this branch only runs on the real delivery_arrived -> delivered step, so
  -- a replayed completion can never increment the counter again.
  IF v_status = 'delivered' THEN
    UPDATE public.drivers d
    SET active_job_id =
          CASE WHEN d.active_job_id = p_job_offer_id THEN NULL ELSE d.active_job_id END,
        total_trips = COALESCE(d.total_trips, 0) + 1
    WHERE d.id = v_driver_id
    RETURNING d.total_trips INTO v_total_trips;
  ELSE
    SELECT d.total_trips INTO v_total_trips FROM public.drivers d WHERE d.id = v_driver_id;
  END IF;

  job_offer_id := v_job_offer_id;
  status := v_status;
  pickup_arrived_at := v_pickup_arrived_at;
  journey_started_at := v_journey_started_at;
  delivery_arrived_at := v_delivery_arrived_at;
  delivered_at := v_delivered_at;
  photo_loading_url := v_loading_url;
  photo_delivery_url := v_delivery_url;
  total_trips := COALESCE(v_total_trips, 0);
  result_code := 'OK';
  otp_attempts_remaining :=
    CASE
      WHEN v_requested_rank = 3 THEN c_max_otp_attempts
      WHEN v_requested_rank = 5 THEN c_max_otp_attempts
      ELSE NULL
    END;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.persist_driver_job_offer_progress(UUID, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.persist_driver_job_offer_progress(UUID, TEXT, JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.persist_driver_job_offer_progress(UUID, TEXT, JSONB) TO authenticated;
