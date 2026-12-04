-- Agency driver licence masking (owner decision via delegate, 2026-12-05).
--
-- agency_driver_employment.licence_number is an agency-entered licence number. It is MASKED for
-- general agency staff (last 4 characters, e.g. 'XXXXXXXX1234') and shown in FULL only to the
-- agency owner and the finance scope, through a SECURITY DEFINER reveal RPC that writes one
-- append-only audit row before it returns the value. The driver keeps seeing their own licence in
-- full through drivers.license_number (driver_own_sensitive_profile, 20261204040000).
--
-- What this migration does:
--   1. agency_licence_mask(text): pure masking helper (last 4 characters, the rest X).
--   2. agency_driver_employment_create / _update / _end: redefined with the same bodies as their latest
--      versions; the employment payload is the row minus licence_number plus licence_masked, so no staff
--      response carries the full value.
--   3. agency_driver_employment_list(): RLS-equivalent scope read (dispatcher, fleet_manager, finance,
--      viewer, owner; admin as the RLS policy allows) that returns every column except licence_number,
--      plus licence_masked. The client never selects the locked column.
--   4. agency_licence_reveals: append-only audit table (UPDATE, DELETE and TRUNCATE blocked), readable
--      by the agency's owner and finance scope.
--   5. agency_employment_licence_reveal(employment_id, reason): allowed only for the owner and the
--      finance scope of the employment's agency. Writes the audit row first, then returns the value.
--   6. Column lockdown: SELECT on agency_driver_employment.licence_number revoked for anon and
--      authenticated. Every other column keeps its authenticated SELECT. Writes are unchanged.
--
-- Pattern sources: 20261204020000_admin_sensitive_reveal.sql (audit table, block-mutation trigger,
-- reason check, audit-before-return order) and 20261204040000_sensitive_columns_lockdown.sql
-- (computed column list, table-level REVOKE then column GRANT).
--
-- Not changed here, flagged in the report:
--   - agency_driver_invitation_accept (20261027) still returns the driver's own employment row in full
--     (the driver is the licence holder; the value is their own). Left as is on purpose.
--   - Realtime: agency_driver_employment is in the supabase_realtime publication. Verify on staging
--     that realtime change payloads honour column grants. Not testable in PGlite.
--
-- Forward-only. Nothing here reads or changes data.

-- ---------------------------------------------------------------------------
-- 1. Masking helper (pure)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_licence_mask(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN p_value IS NULL OR p_value = '' THEN NULL
    WHEN char_length(p_value) <= 4 THEN repeat('X', char_length(p_value))
    ELSE repeat('X', char_length(p_value) - 4) || right(p_value, 4)
  END
$$;

-- Called only from the SECURITY DEFINER functions below (owner rights), so no API role needs EXECUTE.
REVOKE ALL ON FUNCTION public.agency_licence_mask(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_licence_mask(text) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Audit table (append-only), same shape as admin_sensitive_reveals
-- ---------------------------------------------------------------------------
-- No foreign keys: an audit row must survive the deletion of the agency or the employment it names.
CREATE TABLE IF NOT EXISTS public.agency_licence_reveals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id     uuid NOT NULL,
  employment_id uuid NOT NULL,
  revealed_by   uuid NOT NULL,
  reason        text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  revealed_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agency_licence_reveals_agency_time
  ON public.agency_licence_reveals (agency_id, revealed_at DESC);

ALTER TABLE public.agency_licence_reveals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Agency licence reveals: owner and finance read" ON public.agency_licence_reveals;
CREATE POLICY "Agency licence reveals: owner and finance read"
  ON public.agency_licence_reveals
  FOR SELECT
  TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])));

-- No INSERT/UPDATE/DELETE policy for clients. Rows are written only by the SECURITY DEFINER reveal RPC.
REVOKE ALL ON public.agency_licence_reveals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_licence_reveals TO authenticated;

CREATE OR REPLACE FUNCTION public.agency_licence_reveals_block_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'agency_licence_reveals is append-only';
END;
$$;

-- Trigger functions are not callable by any API role (same as the sibling guards).
REVOKE ALL ON FUNCTION public.agency_licence_reveals_block_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_agency_licence_reveals_append_only ON public.agency_licence_reveals;
CREATE TRIGGER trg_agency_licence_reveals_append_only
  BEFORE UPDATE OR DELETE ON public.agency_licence_reveals
  FOR EACH ROW EXECUTE FUNCTION public.agency_licence_reveals_block_mutation();

DROP TRIGGER IF EXISTS trg_agency_licence_reveals_no_truncate ON public.agency_licence_reveals;
CREATE TRIGGER trg_agency_licence_reveals_no_truncate
  BEFORE TRUNCATE ON public.agency_licence_reveals
  FOR EACH STATEMENT EXECUTE FUNCTION public.agency_licence_reveals_block_mutation();

-- ---------------------------------------------------------------------------
-- 3. Masked list read (replaces the client's select('*') on the table)
-- ---------------------------------------------------------------------------
-- Same visibility as the agency_employment_select policy: the caller's agency for the four staff scopes
-- (the owner always passes), plus admins as the policy allows. Returns no licence_number at all.
CREATE OR REPLACE FUNCTION public.agency_driver_employment_list()
RETURNS TABLE (
  id            uuid,
  agency_id     uuid,
  driver_id     uuid,
  licence_masked text,
  licence_class text,
  licence_expiry date,
  contact_phone text,
  status        text,
  version       integer,
  created_at    timestamptz,
  updated_at    timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    e.id,
    e.agency_id,
    e.driver_id,
    public.agency_licence_mask(e.licence_number),
    e.licence_class,
    e.licence_expiry,
    e.contact_phone,
    e.status,
    e.version,
    e.created_at,
    e.updated_at
  FROM public.agency_driver_employment e
  WHERE e.agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]))
     OR public.is_admin_user()
  ORDER BY e.created_at DESC NULLS LAST, e.id
$$;

REVOKE ALL ON FUNCTION public.agency_driver_employment_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_driver_employment_list() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Reveal RPC: owner and finance scope only, audit first, then return the value
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_employment_licence_reveal(
  p_employment_id uuid,
  p_reason text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_agency_id uuid;
  v_value text;
  v_reason text := btrim(coalesce(p_reason, ''));
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_reason) < 1 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A reason of 1 to 500 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT e.agency_id, e.licence_number
    INTO v_agency_id, v_value
    FROM public.agency_driver_employment e
   WHERE e.id = p_employment_id;

  -- Missing record and foreign agency get the same answer, so an id guess reveals nothing.
  IF v_agency_id IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM public.agency_caller_agencies(ARRAY['finance']::text[]) a
       WHERE a = v_agency_id
     )
  THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  -- Audit first. If the insert fails, the value is not returned.
  INSERT INTO public.agency_licence_reveals (agency_id, employment_id, revealed_by, reason)
  VALUES (v_agency_id, p_employment_id, v_caller, v_reason);

  RETURN v_value;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_employment_licence_reveal(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_employment_licence_reveal(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Command RPCs: same bodies as their latest definitions, employment payload masked
--    (latest: create 20261027_subscription_limits, update 20261012_staff_scope_enforcement,
--     end 20261013_driver_model_authority). CREATE OR REPLACE keeps existing grants.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_driver_employment_create(
  p_driver_id uuid,
  p_licence_number text DEFAULT NULL,
  p_licence_class text DEFAULT NULL,
  p_licence_expiry date DEFAULT NULL,
  p_contact_phone text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_inserted public.agency_driver_employment%ROWTYPE;
  v_existing public.agency_driver_employment%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['fleet_manager']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT public.driver_is_approved_for_assignment(p_driver_id) THEN
    RAISE EXCEPTION 'Driver is not approved for assignment.';
  END IF;

  -- TO-152 S2 subscription guard. An active employment in this agency is a replay and adds no driver.
  IF NOT EXISTS (
    SELECT 1 FROM public.agency_driver_employment e
    WHERE e.driver_id = p_driver_id AND e.status = 'active' AND e.agency_id = v_agency_id
  ) THEN
    PERFORM public.agency_subscription_assert(v_agency_id, 'driver_add', 1);
  END IF;

  INSERT INTO public.agency_driver_employment (
    agency_id, driver_id, licence_number, licence_class, licence_expiry, contact_phone
  ) VALUES (
    v_agency_id, p_driver_id, p_licence_number, p_licence_class, p_licence_expiry, p_contact_phone
  )
  ON CONFLICT (driver_id) WHERE status = 'active' DO NOTHING
  RETURNING * INTO v_inserted;

  IF v_inserted.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'state', 'created',
      'employment', (to_jsonb(v_inserted) - 'licence_number') || jsonb_build_object('licence_masked', public.agency_licence_mask(v_inserted.licence_number)),
      'version', v_inserted.version
    );
  END IF;

  -- Active employment already exists: replay for the SAME agency, denial for
  -- a foreign one (mirrors the one-truck cross-agency posture).
  SELECT * INTO v_existing
  FROM public.agency_driver_employment
  WHERE driver_id = p_driver_id AND status = 'active';

  IF v_existing.agency_id = v_agency_id THEN
    RETURN jsonb_build_object(
      'ok', true,
      'state', 'idempotent_replay',
      'employment', (to_jsonb(v_existing) - 'licence_number') || jsonb_build_object('licence_masked', public.agency_licence_mask(v_existing.licence_number)),
      'version', v_existing.version
    );
  END IF;

  RAISE EXCEPTION 'Driver already has an active employment record.';
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_driver_employment_update(
  p_employment_id uuid,
  p_expected_version integer,
  p_patch jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_owned boolean;
  v_updated public.agency_driver_employment%ROWTYPE;
  v_current_version integer;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['fleet_manager']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.agency_driver_employment
    WHERE id = p_employment_id AND agency_id = v_agency_id
  ) INTO v_owned;
  IF NOT v_owned THEN
    RAISE EXCEPTION 'Employment record not found or access denied.';
  END IF;

  UPDATE public.agency_driver_employment e SET
    licence_number = CASE WHEN p_patch ? 'licence_number' THEN p_patch->>'licence_number' ELSE e.licence_number END,
    licence_class = CASE WHEN p_patch ? 'licence_class' THEN p_patch->>'licence_class' ELSE e.licence_class END,
    licence_expiry = CASE WHEN p_patch ? 'licence_expiry' THEN (p_patch->>'licence_expiry')::date ELSE e.licence_expiry END,
    contact_phone = CASE WHEN p_patch ? 'contact_phone' THEN p_patch->>'contact_phone' ELSE e.contact_phone END
  WHERE e.id = p_employment_id
    AND e.agency_id = v_agency_id
    AND e.version = p_expected_version
  RETURNING * INTO v_updated;

  IF v_updated.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'state', 'updated',
      'employment', (to_jsonb(v_updated) - 'licence_number') || jsonb_build_object('licence_masked', public.agency_licence_mask(v_updated.licence_number)),
      'version', v_updated.version
    );
  END IF;

  SELECT version INTO v_current_version
  FROM public.agency_driver_employment
  WHERE id = p_employment_id;

  RETURN jsonb_build_object(
    'ok', false,
    'error', 'version_conflict',
    'current_version', v_current_version
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_driver_employment_end(
  p_employment_id uuid,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_owned boolean;
  v_current public.agency_driver_employment%ROWTYPE;
  v_updated public.agency_driver_employment%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['fleet_manager']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.agency_driver_employment
    WHERE id = p_employment_id AND agency_id = v_agency_id
  ) INTO v_owned;
  IF NOT v_owned THEN
    RAISE EXCEPTION 'Employment record not found or access denied.';
  END IF;

  -- Exactly-once end: an already-ended row with the matching expected version
  -- replays as already_ended WITHOUT a second write (version stays put).
  SELECT * INTO v_current
  FROM public.agency_driver_employment
  WHERE id = p_employment_id;

  IF v_current.status = 'ended' THEN
    IF v_current.version = p_expected_version THEN
      RETURN jsonb_build_object(
        'ok', true,
        'state', 'already_ended',
        'employment', (to_jsonb(v_current) - 'licence_number') || jsonb_build_object('licence_masked', public.agency_licence_mask(v_current.licence_number)),
        'version', v_current.version
      );
    END IF;
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'version_conflict',
      'current_version', v_current.version
    );
  END IF;

  -- Serialise with reserve_fleet_assignment (which takes FOR SHARE on this row).
  PERFORM 1 FROM public.agency_driver_employment e0 WHERE e0.id = p_employment_id FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.fleet_assignment_reservations r
    WHERE r.driver_employment_id = p_employment_id
      AND r.agency_id = v_agency_id
      AND r.status = 'active'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'driver_has_active_assignment');
  END IF;

  UPDATE public.agency_driver_employment e SET
    status = 'ended'
  WHERE e.id = p_employment_id
    AND e.agency_id = v_agency_id
    AND e.version = p_expected_version
  RETURNING * INTO v_updated;

  IF v_updated.id IS NOT NULL THEN
    -- The truck pairing is derived from employment: ending clears it.
    UPDATE public.agency_trucks t
    SET driver_id = NULL
    WHERE t.agency_id = v_agency_id
      AND t.driver_id = v_updated.driver_id;

    RETURN jsonb_build_object(
      'ok', true,
      'state', 'ended',
      'employment', (to_jsonb(v_updated) - 'licence_number') || jsonb_build_object('licence_masked', public.agency_licence_mask(v_updated.licence_number)),
      'version', v_updated.version
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', false,
    'error', 'version_conflict',
    'current_version', v_current.version
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Column lockdown: licence_number is no longer selectable by anon or authenticated
-- ---------------------------------------------------------------------------
-- Same pattern as 20261204040000: the table-level SELECT is revoked (a column-level REVOKE does nothing
-- while a table-level grant exists) and SELECT is re-granted on every other column, computed from
-- information_schema. Fails loudly if the column is missing. service_role, postgres (owner of the
-- SECURITY DEFINER functions above) and the RLS helpers keep their access.
DO $$
DECLARE
  v_found integer;
  v_public_cols text;
BEGIN
  SELECT count(*)
    INTO v_found
    FROM information_schema.columns c
   WHERE c.table_schema = 'public'
     AND c.table_name = 'agency_driver_employment'
     AND c.column_name = 'licence_number';

  IF v_found <> 1 THEN
    RAISE EXCEPTION 'licence masking: public.agency_driver_employment has % licence_number columns (expected 1)', v_found;
  END IF;

  SELECT string_agg(quote_ident(c.column_name), ', ' ORDER BY c.ordinal_position)
    INTO v_public_cols
    FROM information_schema.columns c
   WHERE c.table_schema = 'public'
     AND c.table_name = 'agency_driver_employment'
     AND c.column_name <> 'licence_number';

  REVOKE SELECT ON public.agency_driver_employment FROM anon, authenticated;
  EXECUTE format('GRANT SELECT (%s) ON public.agency_driver_employment TO authenticated', v_public_cols);
END;
$$;
