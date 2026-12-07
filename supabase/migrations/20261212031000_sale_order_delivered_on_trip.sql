-- PR #110 review follow-up (BOOK-7): a sale order linked to a booking stayed 'processing' after OTP delivery.
--
-- Before: TrackingPage's manual "Mark Delivered" also moved shipments.sale_order_id's sale order on. BOOK-7 removed
-- that button (only the driver's delivery OTP may deliver), so nothing moved the sale order any more. The old
-- client write also used 'completed', which the sale_orders status CHECK does not allow, so it never stuck.
--
-- After: propagate_trip_delivery_status (the AFTER UPDATE OF status trigger function on job_offers, same name,
-- SECURITY DEFINER, search_path and grants; body copied from 20261210042000) also sets the linked sale order to
-- 'delivered' when the trip is delivered and the shipment really became 'delivered'. A cancelled shipment or a
-- cancelled / already delivered sale order is not changed. No existing row is rewritten by this migration.

CREATE OR REPLACE FUNCTION public.propagate_trip_delivery_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_driver_name text;
  v_driver_phone text;
  v_vehicle text;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;

  IF NEW.status IN ('accepted', 'in_transit') AND NEW.shipment_id IS NOT NULL THEN
    SELECT d.full_name, d.phone,
           COALESCE(
             (SELECT t.rc_number
              FROM public.fleet_assignment_reservations r
              JOIN public.agency_trucks t ON t.id = r.vehicle_id
              WHERE r.job_offer_id = NEW.id
                AND r.status IN ('active', 'consumed')
              ORDER BY r.created_at DESC
              LIMIT 1),
             (SELECT t.rc_number
              FROM public.agency_jobs j
              JOIN public.agency_trucks t ON t.id = j.truck_id
              WHERE j.id = NEW.agency_job_id),
             (SELECT t.rc_number
              FROM public.agency_trucks t
              WHERE t.driver_id = NEW.driver_id
              ORDER BY t.updated_at DESC NULLS LAST
              LIMIT 1),
             NULLIF(trim(d.rc_number), '')
           )
      INTO v_driver_name, v_driver_phone, v_vehicle
    FROM public.drivers d
    WHERE d.id = NEW.driver_id;

    UPDATE public.shipments s
    SET status = CASE WHEN NEW.status = 'in_transit' THEN 'in_transit' ELSE s.status END,
        driver_name = COALESCE(v_driver_name, s.driver_name),
        driver_phone = COALESCE(v_driver_phone, s.driver_phone),
        vehicle_number = COALESCE(v_vehicle, s.vehicle_number),
        updated_at = NOW()
    WHERE s.id = NEW.shipment_id
      AND s.status IN ('pending', 'in_transit');
  END IF;

  IF NEW.status IN ('pickup_arrived', 'in_transit', 'delivery_arrived') THEN
    UPDATE public.agency_jobs aj
    SET status = 'in_transit',
        updated_at = NOW()
    WHERE aj.id = NEW.agency_job_id
      AND aj.status IN ('pending', 'accepted');
  END IF;

  IF NEW.status = 'delivered' AND OLD.status IS DISTINCT FROM 'delivered' THEN
    UPDATE public.shipments
    SET status = 'delivered',
        updated_at = NOW()
    WHERE id = NEW.shipment_id
      AND status NOT IN ('delivered', 'cancelled');

    UPDATE public.agency_jobs
    SET status = 'delivered',
        updated_at = NOW()
    WHERE shipment_id = NEW.shipment_id
      AND status NOT IN ('delivered', 'cancelled');

    -- The sale order the shipment was packed from is delivered with it (never a cancelled shipment or order).
    UPDATE public.sale_orders so
    SET status = 'delivered',
        updated_at = NOW()
    FROM public.shipments s
    WHERE s.id = NEW.shipment_id
      AND s.status = 'delivered'
      AND so.id = s.sale_order_id
      AND so.status NOT IN ('delivered', 'cancelled');
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.propagate_trip_delivery_status() FROM PUBLIC, anon, authenticated;
