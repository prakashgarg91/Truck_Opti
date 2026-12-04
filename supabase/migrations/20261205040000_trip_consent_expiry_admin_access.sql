-- Follow-ups to per-trip driver location consent (GitHub issue #53), decided by the owner's delegate.
--
--  (a) Consent expiry. An open consent counts only while it is younger than 24 hours. The trip-close rule
--      (job_offers.status must still be a sharing status) is unchanged, so a consent also ends when the trip
--      closes. Expiry and trip-close endings are written to an append-only audit table.
--  (b) Platform admins no longer see driver positions by default. An admin reads a position only through a
--      time-boxed, reason-logged support grant for that job (60 minutes maximum). Each admin read that the
--      policy admits is written to admin_location_reads. Admin authority comes from is_admin_user(auth.uid())
--      only, never from user_metadata.
--
-- The consent gate (driver_trip_location_consent_active) still guards every write and every read.
-- Fixes in this file: the old "driver manages own" policy was FOR ALL, and its USING clause let platform admins
-- SELECT every driver_locations row with no consent and no grant. SELECT is now split out of that policy.

-- ---------------------------------------------------------------------------
-- 1. Consent gate: 24 hour expiry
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
        AND c.granted_at > now() - interval '24 hours'
        AND jo.driver_id = p_driver_id
        AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
    );
$$;

REVOKE ALL ON FUNCTION public.driver_trip_location_consent_active(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_trip_location_consent_active(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Consent audit log: grant, end, 24 h expiry, trip-closed. Append-only, written by trigger only.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_trip_location_consent_audit (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  consent_id UUID NOT NULL,
  job_id UUID NOT NULL,
  driver_id UUID NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('granted', 'ended', 'expired', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS driver_trip_location_consent_audit_by_job
  ON public.driver_trip_location_consent_audit (job_id, created_at);

ALTER TABLE public.driver_trip_location_consent_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.driver_trip_location_consent_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.driver_trip_location_consent_audit TO service_role;

CREATE OR REPLACE FUNCTION public.driver_trip_location_consent_audit_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reason text := nullif(current_setting('trip_location.consent_end_reason', true), '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.driver_trip_location_consent_audit (consent_id, job_id, driver_id, event)
    VALUES (NEW.id, NEW.job_id, NEW.driver_id, 'granted');
  ELSIF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL THEN
    INSERT INTO public.driver_trip_location_consent_audit (consent_id, job_id, driver_id, event)
    VALUES (
      NEW.id, NEW.job_id, NEW.driver_id,
      CASE WHEN v_reason IN ('expired', 'closed') THEN v_reason ELSE 'ended' END
    );
  END IF;
  RETURN NULL;
END;
$$;

-- A trigger function is never called directly; nobody but the owner needs EXECUTE on it.
REVOKE ALL ON FUNCTION public.driver_trip_location_consent_audit_fn() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS driver_trip_location_consent_audit_trg ON public.driver_trip_location_consents;
CREATE TRIGGER driver_trip_location_consent_audit_trg
  AFTER INSERT OR UPDATE ON public.driver_trip_location_consents
  FOR EACH ROW EXECUTE FUNCTION public.driver_trip_location_consent_audit_fn();

-- ---------------------------------------------------------------------------
-- 3. Expiry sweep. The driver app calls it on every trip load. It closes the CALLER'S OWN open consents that are
--    older than 24 hours, or whose trip is no longer in a sharing status, and returns what it closed.
--    The trigger above writes the audit row with event 'expired' or 'closed'.
--    No server-side scheduler runs it yet (see the migration report): the gate refuses expired consents either way.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_trip_location_consent_expire()
RETURNS TABLE (expired_job_id uuid, end_reason text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tracking_caller_driver_ids()) THEN
    RETURN;
  END IF;

  PERFORM set_config('trip_location.consent_end_reason', 'expired', true);
  RETURN QUERY
    WITH closed AS (
      UPDATE public.driver_trip_location_consents AS c
         SET ended_at = now()
       WHERE c.ended_at IS NULL
         AND c.granted_at <= now() - interval '24 hours'
         AND c.driver_id IN (SELECT public.tracking_caller_driver_ids())
      RETURNING c.job_id AS j_id, 'expired'::text AS why
    )
    SELECT closed.j_id, closed.why FROM closed;

  PERFORM set_config('trip_location.consent_end_reason', 'closed', true);
  RETURN QUERY
    WITH closed AS (
      UPDATE public.driver_trip_location_consents AS c
         SET ended_at = now()
       WHERE c.ended_at IS NULL
         AND c.driver_id IN (SELECT public.tracking_caller_driver_ids())
         AND NOT EXISTS (
           SELECT 1 FROM public.job_offers jo
           WHERE jo.id = c.job_id
             AND jo.driver_id = c.driver_id
             AND jo.status IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
         )
      RETURNING c.job_id AS j_id, 'closed'::text AS why
    )
    SELECT closed.j_id, closed.why FROM closed;

  PERFORM set_config('trip_location.consent_end_reason', '', true);
END;
$$;

REVOKE ALL ON FUNCTION public.driver_trip_location_consent_expire() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_trip_location_consent_expire() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Admin support access grants: time-boxed, reason-logged, one job each
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_location_access_grants (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  admin_id UUID NOT NULL REFERENCES public.users (id),
  job_id UUID NOT NULL REFERENCES public.job_offers (id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + interval '60 minutes'),
  CONSTRAINT admin_location_access_grants_reason_len CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  CONSTRAINT admin_location_access_grants_window CHECK (
    expires_at > granted_at AND expires_at <= granted_at + interval '60 minutes'
  )
);

CREATE INDEX IF NOT EXISTS admin_location_access_grants_by_admin_job
  ON public.admin_location_access_grants (admin_id, job_id, expires_at);

ALTER TABLE public.admin_location_access_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_location_access_grants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.admin_location_access_grants TO authenticated;
GRANT ALL ON public.admin_location_access_grants TO service_role;

DROP POLICY IF EXISTS admin_location_access_grants_admin_select ON public.admin_location_access_grants;
CREATE POLICY admin_location_access_grants_admin_select ON public.admin_location_access_grants
  FOR SELECT TO authenticated
  USING (admin_id = auth.uid() AND public.is_admin_user(auth.uid()));

-- The only write path is this RPC. It checks the admin role from public.users, requires a reason and a job.
CREATE OR REPLACE FUNCTION public.admin_location_access_grant(p_job_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_id uuid;
  v_expires timestamptz;
BEGIN
  IF v_admin IS NULL OR NOT public.is_admin_user(v_admin) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;
  IF char_length(v_reason) < 1 OR char_length(v_reason) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  IF p_job_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_offers jo WHERE jo.id = p_job_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  INSERT INTO public.admin_location_access_grants (admin_id, job_id, reason)
  VALUES (v_admin, p_job_id, v_reason)
  RETURNING id, expires_at INTO v_id, v_expires;

  RETURN jsonb_build_object('ok', true, 'grant_id', v_id, 'expires_at', v_expires);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_location_access_grant(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_location_access_grant(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Admin read audit (append-only) and the admin read check used by the driver_locations policy
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_location_reads (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  admin_id UUID NOT NULL,
  grant_id UUID NOT NULL,
  job_id UUID NOT NULL,
  driver_id UUID NOT NULL,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS admin_location_reads_by_job ON public.admin_location_reads (job_id, read_at);

ALTER TABLE public.admin_location_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_location_reads FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.admin_location_reads TO service_role;

-- Returns true only for an admin with an unexpired grant for this job, and writes one read-log row each time it
-- returns true. It never logs a refusal. Volatile because it writes. Used inside the SELECT policy below, so every
-- position an admin is shown has a matching admin_location_reads row.
CREATE OR REPLACE FUNCTION public.admin_location_read_allowed(p_job_id uuid, p_driver_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_grant uuid;
BEGIN
  IF v_admin IS NULL OR p_job_id IS NULL OR NOT public.is_admin_user(v_admin) THEN
    RETURN false;
  END IF;

  SELECT g.id INTO v_grant
  FROM public.admin_location_access_grants g
  WHERE g.admin_id = v_admin
    AND g.job_id = p_job_id
    AND g.granted_at <= now()
    AND g.expires_at > now()
  ORDER BY g.expires_at DESC
  LIMIT 1;

  IF v_grant IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO public.admin_location_reads (admin_id, grant_id, job_id, driver_id)
  VALUES (v_admin, v_grant, p_job_id, p_driver_id);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_location_read_allowed(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_location_read_allowed(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. driver_locations policies
--    Writes (insert / update / delete) keep the consent gate and the owner-or-admin rule.
--    SELECT is split into separate policies so the admin branch cannot read rows by default.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Driver locations: driver manages own" ON public.driver_locations;
DROP POLICY IF EXISTS "Driver locations: shipment stakeholders read" ON public.driver_locations;
DROP POLICY IF EXISTS "Driver locations: driver reads own" ON public.driver_locations;
DROP POLICY IF EXISTS "Driver locations: driver inserts own" ON public.driver_locations;
DROP POLICY IF EXISTS "Driver locations: driver updates own" ON public.driver_locations;
DROP POLICY IF EXISTS "Driver locations: driver deletes own" ON public.driver_locations;

-- The driver reads its own row (needed for the upsert RETURNING). Admins are not listed here.
CREATE POLICY "Driver locations: driver reads own" ON public.driver_locations
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = driver_locations.driver_id AND d.user_id = auth.uid())
  );

CREATE POLICY "Driver locations: driver inserts own" ON public.driver_locations
  FOR INSERT WITH CHECK (
    public.driver_trip_location_consent_active(driver_locations.consent_job_id, driver_locations.driver_id)
    AND (
      EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = driver_locations.driver_id AND d.user_id = auth.uid())
      OR public.is_admin_user(auth.uid())
    )
  );

CREATE POLICY "Driver locations: driver updates own" ON public.driver_locations
  FOR UPDATE USING (
    EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = driver_locations.driver_id AND d.user_id = auth.uid())
    OR public.is_admin_user(auth.uid())
  )
  WITH CHECK (
    public.driver_trip_location_consent_active(driver_locations.consent_job_id, driver_locations.driver_id)
    AND (
      EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = driver_locations.driver_id AND d.user_id = auth.uid())
      OR public.is_admin_user(auth.uid())
    )
  );

CREATE POLICY "Driver locations: driver deletes own" ON public.driver_locations
  FOR DELETE USING (
    EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = driver_locations.driver_id AND d.user_id = auth.uid())
    OR public.is_admin_user(auth.uid())
  );

-- Customer and agency account: a position only while that trip's consent is active.
-- Platform admin: only with an unexpired support grant for that job (each admitted read is logged).
CREATE POLICY "Driver locations: shipment stakeholders read" ON public.driver_locations
  FOR SELECT USING (
    public.driver_trip_location_consent_active(driver_locations.consent_job_id, driver_locations.driver_id)
    AND (
      EXISTS (
        SELECT 1
        FROM public.job_offers jo
        JOIN public.shipments s ON s.id = jo.shipment_id
        LEFT JOIN public.agency_jobs aj ON aj.shipment_id = jo.shipment_id
        LEFT JOIN public.transport_agencies ta ON ta.id = aj.agency_id
        WHERE jo.id = driver_locations.consent_job_id
          AND jo.driver_id = driver_locations.driver_id
          AND (s.customer_id = auth.uid() OR ta.user_id = auth.uid())
      )
      OR public.admin_location_read_allowed(driver_locations.consent_job_id, driver_locations.driver_id)
    )
  );
