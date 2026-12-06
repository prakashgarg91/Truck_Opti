-- Gap audit BOOK-5 (P0) and OPS-3 (P1): a booked shipment never reached "in transit", and the
-- customer never saw the driver. BOOK-4 (P0), last part: a delivered trip turned a cancelled
-- shipment into 'delivered'.
--
-- Nothing on the server wrote shipments.status = 'in_transit' or driver_name / driver_phone /
-- vehicle_number, so the customer tracking page showed "Pending / Searching..." with no driver, map or
-- phone until the trip was delivered. Agency jobs likewise never reached 'in_transit', so Track Live and
-- Confirm Delivery never appeared.
--
-- Change: propagate_trip_delivery_status (the existing AFTER UPDATE OF status trigger function on
-- job_offers, trigger trg_job_offers_delivery_propagation, same name and grants) now mirrors every
-- step of the taken offer:
--   accepted          shipment (pending or in_transit) gets driver_name, driver_phone and
--                     vehicle_number of the accepted driver; the status stays 'pending' (the
--                     shipments status check has no 'accepted').
--   pickup_arrived    the offer's own agency job (job_offers.agency_job_id, pending/accepted) moves to
--                     'in_transit' (OPS-3). Another agency job on the same shipment is never moved: a
--                     marketplace driver's trip does not start a job the agency never ran.
--   in_transit        shipment 'pending' -> 'in_transit' with the driver fields again; linked agency job
--                     to 'in_transit'. This is the step persist_driver_job_offer_progress takes when the
--                     pickup OTP is verified. The agency job is matched by the offer's agency_job_id only.
--   delivered         shipment and agency job -> 'delivered' exactly once, as before, but never from
--                     'cancelled'.
-- vehicle_number is the truck reserved for the offer, else the agency job's truck, else the agency
-- truck the driver is on, else the driver's own RC number, else what the shipment already had.
-- A cancelled or delivered shipment is never rewritten.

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
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.propagate_trip_delivery_status() FROM PUBLIC, anon, authenticated;
