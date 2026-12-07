-- Gap audit BOOK-8 review fixes: "Find drivers again" could be bypassed and kept asking the same drivers.
--
-- 1. redispatch_shipment (20261211021000) waits 10 minutes between rounds, but dispatch_job_to_drivers (latest
--    definition 20261210040000) was still callable by the shipment owner at any time and with any truck type,
--    so the wait, and the truck type match, could be skipped by calling it directly.
-- 2. A driver who declined the load, or whose offer was cancelled, got it again on every round, and rounds
--    had no limit.
--
-- Change (additive; no existing row is rewritten):
--   a. shipment_dispatch_attempts gains is_redispatch (default true: every row written so far came from
--      redispatch_shipment). dispatch_job_to_drivers now writes one attempt row per call it accepts, the
--      booking's first dispatch with is_redispatch = false. redispatch_shipment no longer writes its own row.
--   b. dispatch_job_to_drivers (same signature, caller check and grants as 20261210040000):
--        - matches drivers on the shipment's own vehicle_type; p_vehicle_type is kept for callers but ignored.
--          A shipment with no truck type notifies nobody.
--        - a call is a re-dispatch when the shipment already has marketplace offers or attempt rows. A
--          re-dispatch is refused with 'Drivers were just contacted. Try again in a few minutes.' within 10
--          minutes of the last offer or attempt, and with 'We searched for drivers 5 times for this shipment.
--          Cancel it and book again if you still need a truck.' after 5 re-dispatch rounds.
--        - a driver who already has any offer on this shipment other than an expired one (pending, taken,
--          declined, cancelled) is not offered it again. Expired offers (closed by redispatch_shipment) are
--          the only ones whose driver is asked again.
--   c. redispatch_shipment (same signature, caller check and grants as 20261211021000) answers
--      {ok:false, error:'too_many_rounds'} after 5 rounds, before the wait check.

ALTER TABLE public.shipment_dispatch_attempts
  ADD COLUMN IF NOT EXISTS is_redispatch boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.dispatch_job_to_drivers(
  p_shipment_id uuid,
  p_vehicle_type text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_wait CONSTANT interval := interval '10 minutes';
  c_max_rounds CONSTANT integer := 5;
  v_notified integer := 0;
  v_is_owner boolean;
  v_status text;
  v_vehicle_type text;
  v_is_redispatch boolean;
  v_rounds integer;
  v_last timestamptz;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.shipments s
    LEFT JOIN public.customers c ON c.id = s.customer_id
    WHERE s.id = p_shipment_id
      AND (
        s.customer_id = auth.uid()
        OR s.created_by = auth.uid()
        OR c.created_by = auth.uid()
      )
  ) INTO v_is_owner;

  IF NOT v_is_owner THEN
    RAISE EXCEPTION 'Shipment not found or access denied';
  END IF;

  -- Serialise against respond_to_job_offer, cancel_shipment and redispatch_shipment on the same shipment.
  SELECT s.status, NULLIF(trim(s.vehicle_type), '')
    INTO v_status, v_vehicle_type
  FROM public.shipments s
  WHERE s.id = p_shipment_id
  FOR UPDATE;

  IF v_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Shipment is not open for dispatch.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.job_offers jo
    WHERE jo.shipment_id = p_shipment_id
      AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
  ) THEN
    RAISE EXCEPTION 'Shipment already has a driver.';
  END IF;

  v_is_redispatch := EXISTS (
      SELECT 1 FROM public.job_offers jo
      WHERE jo.shipment_id = p_shipment_id AND jo.agency_job_id IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM public.shipment_dispatch_attempts a WHERE a.shipment_id = p_shipment_id
    );

  IF v_is_redispatch THEN
    SELECT count(*)::integer INTO v_rounds
    FROM public.shipment_dispatch_attempts a
    WHERE a.shipment_id = p_shipment_id
      AND a.is_redispatch;

    IF v_rounds >= c_max_rounds THEN
      RAISE EXCEPTION 'We searched for drivers 5 times for this shipment. Cancel it and book again if you still need a truck.';
    END IF;

    SELECT GREATEST(
             (SELECT max(a.created_at) FROM public.shipment_dispatch_attempts a WHERE a.shipment_id = p_shipment_id),
             (SELECT max(jo.offered_at) FROM public.job_offers jo
              WHERE jo.shipment_id = p_shipment_id AND jo.agency_job_id IS NULL)
           )
      INTO v_last;

    IF v_last IS NOT NULL AND v_last > now() - c_wait THEN
      RAISE EXCEPTION 'Drivers were just contacted. Try again in a few minutes.';
    END IF;
  END IF;

  IF v_vehicle_type IS NOT NULL THEN
    WITH eligible AS (
      SELECT d.id
      FROM public.drivers d
      WHERE d.status = 'approved'
        AND d.vehicle_type = v_vehicle_type
        -- A driver is asked again only when every earlier offer of theirs on this shipment expired.
        AND NOT EXISTS (
          SELECT 1
          FROM public.job_offers jo
          WHERE jo.shipment_id = p_shipment_id
            AND jo.driver_id = d.id
            AND jo.status <> 'expired'
        )
    ),
    inserted AS (
      INSERT INTO public.job_offers (shipment_id, driver_id, offered_at, expires_at, status)
      SELECT p_shipment_id, e.id, NOW(), NOW() + INTERVAL '1 hour', 'pending'
      FROM eligible e
      RETURNING 1
    )
    SELECT count(*)::integer INTO v_notified FROM inserted;
  END IF;

  INSERT INTO public.shipment_dispatch_attempts (shipment_id, requested_by, notified, is_redispatch)
  VALUES (p_shipment_id, auth.uid(), v_notified, v_is_redispatch);

  RETURN v_notified;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.dispatch_job_to_drivers(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_job_to_drivers(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.redispatch_shipment(p_shipment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_wait CONSTANT interval := interval '10 minutes';
  c_max_rounds CONSTANT integer := 5;
  v_uid uuid := auth.uid();
  v_status text;
  v_vehicle_type text;
  v_last timestamptz;
  v_notified integer;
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
      )
  ) THEN
    RAISE EXCEPTION 'Shipment not found or access denied';
  END IF;

  -- Same lock as dispatch_job_to_drivers, respond_to_job_offer and cancel_shipment.
  SELECT s.status, NULLIF(trim(s.vehicle_type), '')
    INTO v_status, v_vehicle_type
  FROM public.shipments s
  WHERE s.id = p_shipment_id
  FOR UPDATE;

  IF v_status IS DISTINCT FROM 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_open');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.job_offers jo
    WHERE jo.shipment_id = p_shipment_id
      AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'has_driver');
  END IF;

  IF (
    SELECT count(*)
    FROM public.shipment_dispatch_attempts a
    WHERE a.shipment_id = p_shipment_id
      AND a.is_redispatch
  ) >= c_max_rounds THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_rounds');
  END IF;

  SELECT GREATEST(
           (SELECT max(a.created_at) FROM public.shipment_dispatch_attempts a WHERE a.shipment_id = p_shipment_id),
           (SELECT max(jo.offered_at) FROM public.job_offers jo
            WHERE jo.shipment_id = p_shipment_id AND jo.agency_job_id IS NULL)
         )
    INTO v_last;

  IF v_last IS NOT NULL AND v_last > now() - c_wait THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'too_soon',
      'retry_after_seconds', GREATEST(1, ceil(extract(epoch FROM (v_last + c_wait - now())))::integer)
    );
  END IF;

  IF v_vehicle_type IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_vehicle_type');
  END IF;

  -- An expired offer can no longer be accepted (respond_to_job_offer refuses it); close it so its driver is
  -- eligible again. Declined and cancelled offers stay as they are, so those drivers are not asked again.
  UPDATE public.job_offers jo
  SET status = 'expired'
  WHERE jo.shipment_id = p_shipment_id
    AND jo.agency_job_id IS NULL
    AND jo.status = 'pending'
    AND jo.expires_at IS NOT NULL
    AND jo.expires_at <= now();

  -- dispatch_job_to_drivers writes the attempt row (20261211024000).
  v_notified := public.dispatch_job_to_drivers(p_shipment_id, v_vehicle_type);

  RETURN jsonb_build_object('ok', true, 'notified', COALESCE(v_notified, 0));
END;
$$;

REVOKE ALL ON FUNCTION public.redispatch_shipment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redispatch_shipment(uuid) TO authenticated, service_role;
