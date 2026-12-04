-- Driver location sharing is OPT-IN PER TRIP (GitHub issue #53, owner decision).
--
-- Before this migration a driver's position was written automatically once the device had said yes
-- once. Now sharing for a trip needs an explicit Allow tapped when the driver starts that trip.
--
-- Tables and columns:
--   driver_trip_location_consents(job_id, driver_id, granted_at, ended_at)
--     job_id = job_offers.id (the trip the driver page holds). One ACTIVE row (ended_at IS NULL) per job.
--     A new grant after a stop inserts a new row, so history is kept.
--   driver_locations.consent_job_id = the job_offers.id a position was sent for.
--
-- Helper driver_trip_location_consent_active(job_id, driver_id) is the single gate. It is true only when:
--   an open consent row exists for that job and driver, the job is still assigned to that driver, and the
--   job is in a sharing status (accepted, pickup_arrived, in_transit, delivery_arrived). So sharing stops
--   on its own when the job reaches a terminal state, even if the device never sends "ended".
--
-- Write paths refused without an active consent for the job:
--   - driver_locations (direct upsert): WITH CHECK requires consent_job_id with an active consent.
--   - tracking_ping_record (agency pings, SECURITY DEFINER): refused with location_consent_required.
-- Read paths: the customer / agency stakeholder read of driver_locations also requires that same job's
-- active consent, so a position is visible only while that trip is being shared.
--
-- The driver may insert and end its own consent rows (RLS, own jobs only). Agency staff read consents for
-- their agency's jobs. Consent rows hold only ids and timestamps.

-- ---------------------------------------------------------------------------
-- 1. Consent table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_trip_location_consents (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  job_id UUID NOT NULL REFERENCES public.job_offers (id) ON DELETE CASCADE,
  driver_id UUID NOT NULL REFERENCES public.drivers (id) ON DELETE CASCADE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS driver_trip_location_consents_one_active
  ON public.driver_trip_location_consents (job_id) WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS driver_trip_location_consents_by_driver
  ON public.driver_trip_location_consents (driver_id);

ALTER TABLE public.driver_trip_location_consents ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 2. Gate helper (the one place that defines "consent is active for this job")
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_trip_location_consent_active(p_job_id uuid, p_driver_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_job_id IS NOT NULL
    AND p_driver_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.driver_trip_location_consents c
      JOIN public.job_offers jo ON jo.id = c.job_id
      WHERE c.job_id = p_job_id
        AND c.driver_id = p_driver_id
        AND c.ended_at IS NULL
        AND jo.driver_id = p_driver_id
        AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
    );
$$;

REVOKE ALL ON FUNCTION public.driver_trip_location_consent_active(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_trip_location_consent_active(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. RLS on the consent table
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS driver_trip_location_consents_driver_select ON public.driver_trip_location_consents;
CREATE POLICY driver_trip_location_consents_driver_select ON public.driver_trip_location_consents
  FOR SELECT TO authenticated
  USING (driver_id IN (SELECT public.tracking_caller_driver_ids()));

-- The driver can grant consent only for a job offer that is theirs and in a sharing status.
DROP POLICY IF EXISTS driver_trip_location_consents_driver_insert ON public.driver_trip_location_consents;
CREATE POLICY driver_trip_location_consents_driver_insert ON public.driver_trip_location_consents
  FOR INSERT TO authenticated
  WITH CHECK (
    driver_trip_location_consents.driver_id IN (SELECT public.tracking_caller_driver_ids())
    AND driver_trip_location_consents.ended_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.job_offers jo
      WHERE jo.id = driver_trip_location_consents.job_id
        AND jo.driver_id = driver_trip_location_consents.driver_id
        AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
    )
  );

-- The driver can only END its own consent (set ended_at). It cannot be reopened or moved to another driver.
DROP POLICY IF EXISTS driver_trip_location_consents_driver_end ON public.driver_trip_location_consents;
CREATE POLICY driver_trip_location_consents_driver_end ON public.driver_trip_location_consents
  FOR UPDATE TO authenticated
  USING (
    driver_trip_location_consents.driver_id IN (SELECT public.tracking_caller_driver_ids())
    AND driver_trip_location_consents.ended_at IS NULL
  )
  WITH CHECK (
    driver_trip_location_consents.driver_id IN (SELECT public.tracking_caller_driver_ids())
    AND driver_trip_location_consents.ended_at IS NOT NULL
  );

-- Agency staff of the job's agency read the consents for their jobs. The join runs in a SECURITY DEFINER
-- helper because job_offers and agency_jobs are themselves RLS-filtered for the caller.
CREATE OR REPLACE FUNCTION public.driver_trip_location_agency_visible(p_job_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_job_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.job_offers jo
      JOIN public.agency_jobs aj ON aj.shipment_id = jo.shipment_id AND aj.driver_id = jo.driver_id
      WHERE jo.id = p_job_id
        AND aj.agency_id IN (
          SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[])
        )
    );
$$;

REVOKE ALL ON FUNCTION public.driver_trip_location_agency_visible(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_trip_location_agency_visible(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS driver_trip_location_consents_agency_select ON public.driver_trip_location_consents;
CREATE POLICY driver_trip_location_consents_agency_select ON public.driver_trip_location_consents
  FOR SELECT TO authenticated
  USING (public.driver_trip_location_agency_visible(driver_trip_location_consents.job_id));

REVOKE ALL ON public.driver_trip_location_consents FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.driver_trip_location_consents TO authenticated;
GRANT ALL ON public.driver_trip_location_consents TO service_role;

-- ---------------------------------------------------------------------------
-- 4. driver_locations: each position is tied to the trip it was sent for
-- ---------------------------------------------------------------------------
ALTER TABLE public.driver_locations
  ADD COLUMN IF NOT EXISTS consent_job_id UUID REFERENCES public.job_offers (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS driver_locations_by_consent_job ON public.driver_locations (consent_job_id);

-- Writes: a position is stored only while the consent for that job is active (driver or admin).
-- Replaces the 20260418003000 "driver manages own" policy: same USING, WITH CHECK adds the consent gate.
DROP POLICY IF EXISTS "Driver locations: driver manages own" ON public.driver_locations;
CREATE POLICY "Driver locations: driver manages own" ON public.driver_locations
  FOR ALL USING (
    EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = driver_id AND d.user_id = auth.uid())
    OR (auth.jwt() ->> 'role' = 'admin')
    OR ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin')
  )
  WITH CHECK (
    public.driver_trip_location_consent_active(driver_locations.consent_job_id, driver_locations.driver_id)
    AND (
      EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = driver_locations.driver_id AND d.user_id = auth.uid())
      OR (auth.jwt() ->> 'role' = 'admin')
      OR ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin')
    )
  );

-- Reads: customer, agency account and admin see a position only while that job's consent is active.
-- Replaces the 20260418003000 "shipment stakeholders read" policy; the consent gate applies to every reader.
DROP POLICY IF EXISTS "Driver locations: shipment stakeholders read" ON public.driver_locations;
CREATE POLICY "Driver locations: shipment stakeholders read" ON public.driver_locations
  FOR SELECT USING (
    public.driver_trip_location_consent_active(driver_locations.consent_job_id, driver_locations.driver_id)
    AND EXISTS (
      SELECT 1
      FROM public.job_offers jo
      JOIN public.shipments s ON s.id = jo.shipment_id
      LEFT JOIN public.agency_jobs aj ON aj.shipment_id = jo.shipment_id
      LEFT JOIN public.transport_agencies ta ON ta.id = aj.agency_id
      WHERE jo.id = driver_locations.consent_job_id
        AND jo.driver_id = driver_locations.driver_id
        AND (
          s.customer_id = auth.uid()
          OR ta.user_id = auth.uid()
          OR (auth.jwt() ->> 'role' = 'admin')
          OR ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin')
        )
    )
  );

-- ---------------------------------------------------------------------------
-- 5. tracking_ping_record: agency pings also need the trip's consent.
--    Body is the 20261020000000_agency_tracking.sql definition plus one guard before the write.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tracking_ping_record(
  p_job_id uuid,
  p_lat numeric,
  p_lng numeric,
  p_speed_kmph numeric,
  p_recorded_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_rate_limit CONSTANT integer := 120;   -- pings accepted per job per hour, counted on server created_at
  c_total_cap CONSTANT integer := 20000;  -- hard lifetime cap of pings per job
  v_driver_id uuid;
  v_job public.agency_jobs%ROWTYPE;
  v_recent integer;
  v_total integer;
  v_id uuid;
  v_lat numeric;
  v_lng numeric;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_assigned');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.tracking_caller_driver_ids()) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_assigned');
  END IF;

  -- Share-lock the job so a concurrent reassignment or status change cannot slip past the checks below.
  SELECT * INTO v_job FROM public.agency_jobs WHERE id = p_job_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- The job must belong to an agency that currently employs one of the caller's driver rows.
  IF NOT EXISTS (
    SELECT 1 FROM public.agency_driver_employment e
    WHERE e.agency_id = v_job.agency_id
      AND e.status = 'active'
      AND e.driver_id IN (SELECT public.tracking_caller_driver_ids())
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF NOT public.agency_is_operational(v_job.agency_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'agency_not_operational');
  END IF;

  -- The job's assigned driver must be one of the caller's own driver rows.
  IF v_job.driver_id IS NULL OR v_job.driver_id NOT IN (SELECT public.tracking_caller_driver_ids()) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_assigned');
  END IF;
  v_driver_id := v_job.driver_id;

  -- The assigned driver row itself must be actively employed by the job's agency.
  IF NOT EXISTS (
    SELECT 1 FROM public.agency_driver_employment e
    WHERE e.agency_id = v_job.agency_id AND e.driver_id = v_driver_id AND e.status = 'active'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_job.status NOT IN ('pending', 'accepted', 'in_transit') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_not_active');
  END IF;

  IF p_lat IS NULL OR p_lng IS NULL OR p_lat < -90 OR p_lat > 90 OR p_lng < -180 OR p_lng > 180 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_coordinates');
  END IF;

  IF p_speed_kmph IS NULL OR p_speed_kmph < 0 OR p_speed_kmph > 250 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_speed');
  END IF;

  IF p_recorded_at IS NULL OR p_recorded_at > now() + interval '5 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_timestamp');
  END IF;

  IF p_recorded_at < now() - interval '24 hours' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_old');
  END IF;

  -- Opt-in per trip (issue #53): an active consent for the driver's offer on this shipment is required.
  IF NOT EXISTS (
    SELECT 1
    FROM public.job_offers jo
    WHERE jo.shipment_id = v_job.shipment_id
      AND jo.driver_id = v_driver_id
      AND public.driver_trip_location_consent_active(jo.id, v_driver_id)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'location_consent_required');
  END IF;

  -- Serialise pings of one job so the guards and the duplicate check cannot race.
  PERFORM pg_advisory_xact_lock(hashtextextended('tracking_ping:' || p_job_id::text, 0));

  v_lat := round(p_lat, 6);
  v_lng := round(p_lng, 6);

  SELECT p.id INTO v_id FROM public.agency_tracking_pings p WHERE p.job_id = p_job_id AND p.recorded_at = p_recorded_at;
  IF FOUND THEN
    -- Same instant: an exact resend is a replay; a different position is a conflict, never a silent replay.
    IF EXISTS (SELECT 1 FROM public.agency_tracking_pings p WHERE p.id = v_id AND p.lat = v_lat AND p.lng = v_lng) THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'ping_id', v_id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'ping_conflict');
  END IF;

  -- Hard lifetime cap per job (count stops at the cap).
  SELECT count(*)::int INTO v_total FROM (
    SELECT 1 FROM public.agency_tracking_pings p WHERE p.job_id = p_job_id LIMIT c_total_cap
  ) t;
  IF v_total >= c_total_cap THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ping_cap_reached');
  END IF;

  -- Burst guard on SERVER time only: recorded_at is client supplied and must not widen or dodge the window.
  SELECT count(*)::int INTO v_recent
  FROM public.agency_tracking_pings p
  WHERE p.job_id = p_job_id
    AND p.created_at > now() - interval '1 hour';
  IF v_recent >= c_rate_limit THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  -- Minimum spacing (2 seconds) between distinct recorded_at values of one job.
  IF EXISTS (
    SELECT 1 FROM public.agency_tracking_pings p
    WHERE p.job_id = p_job_id
      AND p.recorded_at > p_recorded_at - interval '2 seconds'
      AND p.recorded_at < p_recorded_at + interval '2 seconds'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_frequent');
  END IF;

  INSERT INTO public.agency_tracking_pings (agency_id, job_id, driver_id, recorded_at, lat, lng, speed_kmph)
  VALUES (v_job.agency_id, p_job_id, v_driver_id, p_recorded_at, v_lat, v_lng, p_speed_kmph)
  ON CONFLICT (job_id, recorded_at) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'replay', true);
  END IF;

  RETURN jsonb_build_object('ok', true, 'replay', false, 'ping_id', v_id);
END;
$$;
