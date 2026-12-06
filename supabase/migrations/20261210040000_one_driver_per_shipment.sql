-- Gap audit BOOK-3 (P0): several drivers could accept the same customer shipment.
--
-- dispatch_job_to_drivers broadcasts one pending offer per eligible driver. respond_to_job_offer only
-- checked the offer's own status and the driver's active trip, and never closed the other offers, so
-- every notified driver could accept and two or more trucks could be sent for one load.
--
-- Change (additive; no existing row is rewritten):
--   1. A partial unique index keeps at most one taken offer (accepted, at pickup, on the road, at
--      delivery or delivered) per shipment. It is created only when existing data already satisfies it;
--      otherwise a NOTICE names the count and the row lock below still guards every new accept.
--   2. respond_to_job_offer (same signature, grants and replies as 20261203040000) locks the shipment row
--      after the agency job and before the offer (lock order everywhere: agency job, shipment, offer,
--      driver). On accept it refuses with 'This shipment has already been accepted by another driver.'
--      when another offer on the shipment is taken, refuses a cancelled or delivered shipment, and in
--      the same transaction cancels every other pending offer for the shipment.
--   3. dispatch_job_to_drivers (same signature and grants as 20261006130000) locks the shipment row and
--      refuses with 'Shipment already has a driver.' once an offer has been taken, so a re-dispatch
--      cannot open new offers on a shipment that is already won.
--
-- Security model unchanged: both functions stay SECURITY DEFINER with search_path pinned, bind the caller
-- through auth.uid(), and EXECUTE stays authenticated (+ service_role for respond_to_job_offer).

-- ---------------------------------------------------------------------------
-- 1. One taken offer per shipment
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_dupes integer;
BEGIN
  SELECT count(*)::integer INTO v_dupes
  FROM (
    SELECT shipment_id
    FROM public.job_offers
    WHERE shipment_id IS NOT NULL
      AND status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
    GROUP BY shipment_id
    HAVING count(*) > 1
  ) d;

  IF v_dupes = 0 THEN
    CREATE UNIQUE INDEX IF NOT EXISTS job_offers_one_taken_offer_per_shipment
      ON public.job_offers (shipment_id)
      WHERE shipment_id IS NOT NULL
        AND status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered');
  ELSE
    RAISE NOTICE 'job_offers_one_taken_offer_per_shipment not created: % shipment(s) already hold more than one taken offer. respond_to_job_offer still refuses new duplicates.', v_dupes;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. respond_to_job_offer: one winner per shipment
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.respond_to_job_offer(
  p_job_offer_id UUID,
  p_accept BOOLEAN,
  p_decline_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  offer_id UUID,
  offer_status TEXT,
  responded_at TIMESTAMPTZ,
  active_job_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_driver_id UUID;
  v_driver_status TEXT;
  v_offer_driver_id UUID;
  v_offer_status TEXT;
  v_offer_expires_at TIMESTAMPTZ;
  v_offer_responded_at TIMESTAMPTZ;
  v_active_job_id UUID;
  v_new_status TEXT;
  v_now TIMESTAMPTZ := NOW();
  v_agency_job_id UUID;
  v_shipment_id UUID;
  v_shipment_status TEXT;
BEGIN
  IF p_accept IS NULL THEN
    RAISE EXCEPTION 'A response decision is required';
  END IF;

  -- Resolve the signed-in driver. Ownership comes from the session, never
  -- from client-supplied ids.
  SELECT d.id, d.status
    INTO v_driver_id, v_driver_status
  FROM public.drivers d
  WHERE d.user_id = auth.uid();

  IF v_driver_id IS NULL THEN
    RAISE EXCEPTION 'Driver profile not found for the signed-in user';
  END IF;

  SELECT jo.agency_job_id, jo.shipment_id
    INTO v_agency_job_id, v_shipment_id
  FROM public.job_offers jo
  WHERE jo.id = p_job_offer_id
    AND jo.driver_id = v_driver_id;

  -- Lock order: agency job, shipment, offer, driver (the dispatcher commands lock job then offer;
  -- cancel_shipment and persist_driver_job_offer_progress use the same order).
  IF v_agency_job_id IS NOT NULL THEN
    PERFORM 1
    FROM public.agency_jobs aj
    WHERE aj.id = v_agency_job_id
    FOR UPDATE;
  END IF;

  -- BOOK-3: the shipment row is the one place concurrent accepts for the same load queue up, so the
  -- second accept sees the first one's committed result.
  IF v_shipment_id IS NOT NULL THEN
    SELECT s.status
      INTO v_shipment_status
    FROM public.shipments s
    WHERE s.id = v_shipment_id
    FOR UPDATE;
  END IF;

  SELECT jo.driver_id, jo.status, jo.expires_at, jo.responded_at
    INTO v_offer_driver_id, v_offer_status, v_offer_expires_at, v_offer_responded_at
  FROM public.job_offers jo
  WHERE jo.id = p_job_offer_id
  FOR UPDATE;

  IF v_offer_driver_id IS NULL OR v_offer_driver_id <> v_driver_id THEN
    RAISE EXCEPTION 'Job offer not found or access denied';
  END IF;

  -- Lock the driver row and re-read the authoritative approval status and
  -- active trip after any concurrent response has committed.
  SELECT d.status, d.active_job_id
    INTO v_driver_status, v_active_job_id
  FROM public.drivers d
  WHERE d.id = v_driver_id
  FOR UPDATE;

  IF v_driver_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Driver account is not approved to respond to offers';
  END IF;

  IF p_accept THEN
    -- Idempotent replay: already accepted by this driver and still their
    -- active job, so return the authoritative state without writing again.
    IF v_offer_status = 'accepted' THEN
      IF v_active_job_id = p_job_offer_id THEN
        offer_status := v_offer_status;
        responded_at := v_offer_responded_at;
        active_job_id := v_active_job_id;
        offer_id := p_job_offer_id;
        RETURN NEXT;
        RETURN;
      END IF;

      RAISE EXCEPTION 'Job offer has already been accepted';
    END IF;

    IF v_shipment_id IS NOT NULL AND EXISTS (
      SELECT 1
      FROM public.job_offers jo
      WHERE jo.shipment_id = v_shipment_id
        AND jo.id <> p_job_offer_id
        AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived', 'delivered')
    ) THEN
      RAISE EXCEPTION 'This shipment has already been accepted by another driver.';
    END IF;

    IF v_offer_status = 'pending'
       AND v_offer_expires_at IS NOT NULL
       AND v_offer_expires_at <= v_now THEN
      RAISE EXCEPTION 'Job offer has expired';
    END IF;

    IF v_offer_status <> 'pending' THEN
      IF v_offer_status = 'declined' THEN
        RAISE EXCEPTION 'Job offer has already been declined';
      END IF;
      RAISE EXCEPTION 'Job offer is no longer available';
    END IF;

    IF v_shipment_status IN ('cancelled', 'delivered') THEN
      RAISE EXCEPTION 'Job offer is no longer available';
    END IF;

    IF v_active_job_id IS NOT NULL THEN
      RAISE EXCEPTION 'Driver already has an active trip';
    END IF;

    v_new_status := 'accepted';

    UPDATE public.job_offers jo
    SET status = v_new_status,
        responded_at = COALESCE(jo.responded_at, v_now)
    WHERE jo.id = p_job_offer_id
    RETURNING jo.responded_at INTO v_offer_responded_at;

    UPDATE public.drivers d
    SET active_job_id = p_job_offer_id
    WHERE d.id = v_driver_id
    RETURNING d.active_job_id INTO v_active_job_id;

    -- BOOK-3: every other driver's pending offer for this shipment closes in the same transaction.
    IF v_shipment_id IS NOT NULL THEN
      UPDATE public.job_offers jo
      SET status = 'cancelled',
          responded_at = COALESCE(jo.responded_at, v_now)
      WHERE jo.shipment_id = v_shipment_id
        AND jo.id <> p_job_offer_id
        AND jo.status = 'pending';
    END IF;
  ELSE
    IF v_offer_status = 'pending'
       AND v_offer_expires_at IS NOT NULL
       AND v_offer_expires_at <= v_now THEN
      RAISE EXCEPTION 'Job offer has expired';
    END IF;

    -- Idempotent replay: already declined, so return the authoritative state
    -- without writing again.
    IF v_offer_status = 'declined' THEN
      offer_status := v_offer_status;
      responded_at := v_offer_responded_at;
      active_job_id := v_active_job_id;
      offer_id := p_job_offer_id;
      RETURN NEXT;
      RETURN;
    END IF;

    IF v_offer_status <> 'pending' THEN
      IF v_offer_status = 'accepted' THEN
        RAISE EXCEPTION 'Job offer has already been accepted';
      END IF;
      RAISE EXCEPTION 'Job offer is no longer available';
    END IF;

    v_new_status := 'declined';

    UPDATE public.job_offers jo
    SET status = v_new_status,
        responded_at = COALESCE(jo.responded_at, v_now),
        decline_reason = COALESCE(NULLIF(trim(p_decline_reason), ''), jo.decline_reason)
    WHERE jo.id = p_job_offer_id
    RETURNING jo.responded_at INTO v_offer_responded_at;
  END IF;

  offer_id := p_job_offer_id;
  offer_status := v_new_status;
  responded_at := v_offer_responded_at;
  active_job_id := v_active_job_id;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.respond_to_job_offer(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_job_offer(uuid, boolean, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. dispatch_job_to_drivers: no new offers once a driver has the shipment
-- ---------------------------------------------------------------------------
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
  v_notified integer := 0;
  v_is_owner boolean;
  v_status text;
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

  -- Serialise against respond_to_job_offer and cancel_shipment on the same shipment.
  SELECT s.status INTO v_status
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

  WITH eligible AS (
    SELECT d.id
    FROM public.drivers d
    WHERE d.status = 'approved'
      AND d.vehicle_type = p_vehicle_type
      AND NOT EXISTS (
        SELECT 1
        FROM public.job_offers jo
        WHERE jo.shipment_id = p_shipment_id
          AND jo.driver_id = d.id
          AND jo.status IN ('pending', 'accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
      )
  ),
  inserted AS (
    INSERT INTO public.job_offers (shipment_id, driver_id, offered_at, expires_at, status)
    SELECT p_shipment_id, e.id, NOW(), NOW() + INTERVAL '1 hour', 'pending'
    FROM eligible e
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_notified FROM inserted;

  RETURN v_notified;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.dispatch_job_to_drivers(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_job_to_drivers(uuid, text) TO authenticated;
