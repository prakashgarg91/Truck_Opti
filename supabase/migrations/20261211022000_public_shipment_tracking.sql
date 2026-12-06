-- Gap audit BOOK-12 (P1): the shared tracking link opened a login-only page.
--
-- TrackingPage's Share built /tracking?shipment=<uuid>. That route needs sign-in and the shipment is
-- owner-only under RLS, so the consignee (or anyone the customer sent it to) hit a login wall and, even signed
-- in, saw nothing. The public /t/<token> page covers agency consignments only.
--
-- Change (additive), mirroring the consignment link of 20261203060000_public_consignment_tracking.sql:
--   * shipment_tracking_links: one random 64-hex token per marketplace shipment, minted on first share. RLS on,
--     no policy, no client grant: the token is read only through the two functions below.
--   * shipment_tracking_link(p_shipment_id): the shipment's owner (customer_id / created_by /
--     customers.created_by = auth.uid()) gets the token, created once and then stable. Anyone else gets
--     {ok:false, error:'not_found'}. EXECUTE: authenticated, service_role.
--   * public_track_shipment(p_token): anon and authenticated. Answers only what the person holding the link
--     needs: the booking reference, origin and destination as booked, the pickup date, the status, whether a
--     driver is assigned, and a step trail (booked, driver_assigned, in_transit, delivered or cancelled) with
--     times. It never returns ids, the customer, the driver's name or phone, the vehicle number, OTPs, weight,
--     goods, values or freight. A malformed or unknown token answers not_found. STABLE: it writes nothing.

CREATE TABLE IF NOT EXISTS public.shipment_tracking_links (
  shipment_id uuid PRIMARY KEY REFERENCES public.shipments(id) ON DELETE CASCADE,
  token text NOT NULL DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shipment_tracking_links_token_format CHECK (token ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS shipment_tracking_links_token_key
  ON public.shipment_tracking_links (token);

ALTER TABLE public.shipment_tracking_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.shipment_tracking_links FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.shipment_tracking_links TO service_role;

CREATE OR REPLACE FUNCTION public.shipment_tracking_link(p_shipment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_token text;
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
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  INSERT INTO public.shipment_tracking_links (shipment_id, created_by)
  VALUES (p_shipment_id, v_uid)
  ON CONFLICT (shipment_id) DO NOTHING;

  SELECT l.token INTO v_token
  FROM public.shipment_tracking_links l
  WHERE l.shipment_id = p_shipment_id;

  RETURN jsonb_build_object('ok', true, 'tracking_token', v_token);
END;
$$;

REVOKE ALL ON FUNCTION public.shipment_tracking_link(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shipment_tracking_link(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.public_track_shipment(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_token text;
  v_s public.shipments%ROWTYPE;
  v_offer record;
  v_events jsonb := '[]'::jsonb;
BEGIN
  v_token := lower(btrim(coalesce(p_token, '')));
  IF v_token !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT s.* INTO v_s
  FROM public.shipment_tracking_links l
  JOIN public.shipments s ON s.id = l.shipment_id
  WHERE l.token = v_token;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- The offer a driver took (one per shipment, 20261210040000), if any.
  SELECT jo.responded_at, jo.journey_started_at, jo.delivered_at
    INTO v_offer
  FROM public.job_offers jo
  WHERE jo.shipment_id = v_s.id
    AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
  ORDER BY jo.responded_at DESC NULLS LAST
  LIMIT 1;

  v_events := v_events || jsonb_build_array(jsonb_build_object('status', 'booked', 'at', coalesce(v_s.created_at, v_s.updated_at)));

  IF v_offer.responded_at IS NOT NULL THEN
    v_events := v_events || jsonb_build_array(jsonb_build_object('status', 'driver_assigned', 'at', v_offer.responded_at));
  END IF;

  IF v_offer.journey_started_at IS NOT NULL THEN
    v_events := v_events || jsonb_build_array(jsonb_build_object('status', 'in_transit', 'at', v_offer.journey_started_at));
  ELSIF v_s.status = 'in_transit' THEN
    v_events := v_events || jsonb_build_array(jsonb_build_object('status', 'in_transit', 'at', v_s.updated_at));
  END IF;

  IF v_s.status = 'delivered' THEN
    v_events := v_events || jsonb_build_array(jsonb_build_object('status', 'delivered', 'at', coalesce(v_offer.delivered_at, v_s.updated_at)));
  ELSIF v_s.status = 'cancelled' THEN
    v_events := v_events || jsonb_build_array(jsonb_build_object('status', 'cancelled', 'at', v_s.updated_at));
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'reference', v_s.shipment_id,
    'origin', v_s.origin,
    'destination', v_s.destination,
    'pickup_date', v_s.pickup_date,
    'status', v_s.status,
    'driver_assigned', (v_offer.responded_at IS NOT NULL OR nullif(trim(coalesce(v_s.driver_name, '')), '') IS NOT NULL),
    'updated_at', coalesce(v_s.updated_at, v_s.created_at),
    'events', v_events
  );
END;
$$;

REVOKE ALL ON FUNCTION public.public_track_shipment(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_track_shipment(text) TO anon, authenticated, service_role;
