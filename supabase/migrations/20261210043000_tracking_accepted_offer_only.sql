-- Gap audit BOOK-6 (P0): the customer could be shown another driver's pickup OTP.
--
-- get_shipment_job_offer_tracking returned the newest offer among pending and taken ones
-- (ORDER BY offered_at DESC LIMIT 1). Broadcast offers share one offered_at, so the reply could be a
-- pending offer of a driver who never took the load: the customer then read out the wrong pickup OTP,
-- and the accepted driver's OTP check failed at pickup.
--
-- Change (same signature, return shape and grants as 20260730110000 / 20261004000000): only the taken
-- offer is returned (accepted, at pickup, on the road, at delivery or delivered). While every offer is
-- still pending the reply is empty, and the tracking page says the OTP appears once a driver accepts.
-- If legacy data holds more than one taken offer, the most advanced trip wins, then the first to accept.
-- The caller check is unchanged.

CREATE OR REPLACE FUNCTION public.get_shipment_job_offer_tracking(
  p_shipment_id UUID
)
RETURNS TABLE (
  id UUID,
  shipment_id UUID,
  status TEXT,
  pickup_otp TEXT,
  delivery_otp TEXT,
  photo_loading_url TEXT,
  photo_delivery_url TEXT,
  drivers JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.shipments s
    LEFT JOIN public.customers c ON c.id = s.customer_id
    WHERE s.id = p_shipment_id
      AND (
        s.customer_id = auth.uid()
        OR s.created_by = auth.uid()
        OR c.created_by = auth.uid()
        OR public.is_admin_user()
      )
  ) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  RETURN QUERY
  SELECT
    jo.id,
    jo.shipment_id,
    jo.status,
    jo.pickup_otp,
    jo.delivery_otp,
    jo.photo_loading_url,
    jo.photo_delivery_url,
    COALESCE(
      (
        SELECT to_jsonb(d)
        FROM (
          SELECT dr.full_name
          FROM public.drivers dr
          WHERE dr.id = jo.driver_id
        ) d
      ),
      'null'::jsonb
    ) AS drivers
  FROM public.job_offers jo
  WHERE jo.shipment_id = p_shipment_id
    AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
  ORDER BY
    array_position(
      ARRAY['accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered']::text[],
      jo.status
    ) DESC,
    jo.responded_at ASC NULLS LAST,
    jo.id
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.get_shipment_job_offer_tracking(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_shipment_job_offer_tracking(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_shipment_job_offer_tracking(UUID) TO authenticated;
