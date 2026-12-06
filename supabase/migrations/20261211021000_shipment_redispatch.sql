-- Gap audit BOOK-8 (P1): a booking with no driver ended in a dead end.
--
-- dispatch_job_to_drivers runs once, at booking. Its offers expire after an hour and nothing sends the load
-- again, so a shipment nobody accepted (or one booked when no driver of that truck type was online) stayed
-- pending forever with no way for the customer to try again.
--
-- Change (additive; no existing row is rewritten):
--   1. shipment_dispatch_attempts: one row per "Find drivers again" (shipment, who, how many drivers were
--      notified, when). RLS on with no policy and no client grant: only redispatch_shipment writes or reads it.
--   2. redispatch_shipment(p_shipment_id uuid) RETURNS jsonb. Caller-bound like dispatch_job_to_drivers (the
--      shipment's customer_id / created_by / customers.created_by must be auth.uid(); else 'Shipment not found
--      or access denied'). It locks the shipment, then:
--        {ok:false, error:'not_open'}       the shipment is not pending (cancelled, in transit, delivered)
--        {ok:false, error:'has_driver'}     a driver has already taken it
--        {ok:false, error:'too_soon', retry_after_seconds:n}
--                                           a dispatch (the booking's own, or an earlier retry) ran less than
--                                           10 minutes ago
--        {ok:false, error:'no_vehicle_type'} the booking has no truck type to match drivers on
--        {ok:true, notified:n}              this shipment's pending marketplace offers that are past expires_at
--                                           are marked 'expired' (they can no longer be accepted anyway), and
--                                           dispatch_job_to_drivers runs again with the shipment's own truck
--                                           type, so those drivers and any new ones are notified once more.
--                                           Drivers whose offer is still live are not sent a second one.
--      EXECUTE: authenticated, service_role.
-- A scheduled re-dispatch is not added here: the customer-triggered retry is the fix this release ships.

CREATE TABLE IF NOT EXISTS public.shipment_dispatch_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES public.shipments(id) ON DELETE CASCADE,
  requested_by uuid,
  notified integer NOT NULL DEFAULT 0 CHECK (notified >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS shipment_dispatch_attempts_shipment_idx
  ON public.shipment_dispatch_attempts (shipment_id, created_at DESC);

ALTER TABLE public.shipment_dispatch_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.shipment_dispatch_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.shipment_dispatch_attempts TO service_role;

CREATE OR REPLACE FUNCTION public.redispatch_shipment(p_shipment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_wait CONSTANT interval := interval '10 minutes';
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
  -- eligible again.
  UPDATE public.job_offers jo
  SET status = 'expired'
  WHERE jo.shipment_id = p_shipment_id
    AND jo.agency_job_id IS NULL
    AND jo.status = 'pending'
    AND jo.expires_at IS NOT NULL
    AND jo.expires_at <= now();

  v_notified := public.dispatch_job_to_drivers(p_shipment_id, v_vehicle_type);

  INSERT INTO public.shipment_dispatch_attempts (shipment_id, requested_by, notified)
  VALUES (p_shipment_id, v_uid, COALESCE(v_notified, 0));

  RETURN jsonb_build_object('ok', true, 'notified', COALESCE(v_notified, 0));
END;
$$;

REVOKE ALL ON FUNCTION public.redispatch_shipment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redispatch_shipment(uuid) TO authenticated, service_role;
