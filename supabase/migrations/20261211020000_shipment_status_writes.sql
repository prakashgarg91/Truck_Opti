-- Gap audit BOOK-7 (P1): a customer could mark a shipment delivered with no OTP or proof of delivery.
--
-- TrackingPage offered "Mark Delivered" and wrote shipments.status directly; the owner policy
-- shipments_update_own (20260307000000) allows any status write. That bypassed the OTP-verified delivery
-- (persist_driver_job_offer_progress), left the driver's offer live and let the trip and the shipment disagree.
--
-- Change (additive; no row is rewritten, no policy is changed): one BEFORE INSERT OR UPDATE OF status trigger
-- on shipments that restricts only direct client roles (current_user = authenticated / anon), the same pattern
-- as guard_transport_agency_rows (20261040000000). SECURITY DEFINER code (the trip propagation trigger,
-- cancel_shipment; current_user = the function owner) and service_role (admin edge functions) are not affected.
--   INSERT : a client-created shipment must start 'pending' (NULL takes the column default).
--   UPDATE : a client may change status only to 'cancelled'; the cancel trigger
--            (close_offers_on_shipment_cancel, 20261210041000) still refuses a trip that has started.
--            Every other status change (in_transit, delivered, back to pending) is refused with 42501.
-- Writes that leave status unchanged (goods description, e-way bill data, ...) are unaffected.

CREATE OR REPLACE FUNCTION public.guard_shipment_status_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS NOT NULL AND NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'A new shipment starts as pending; only the delivery flow moves it forward.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'Shipment status is set by the delivery flow (driver OTP), not by a direct update.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_shipment_status_writes() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_shipments_guard_status_writes ON public.shipments;
CREATE TRIGGER trg_shipments_guard_status_writes
  BEFORE INSERT OR UPDATE OF status ON public.shipments
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_shipment_status_writes();
