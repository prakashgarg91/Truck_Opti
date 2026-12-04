-- Admin sensitive-field reveal path (P1-5, owner decision 2026-12-04).
--
-- Admins see bank account, PAN, IFSC, UPI and licence numbers MASKED by default
-- (the admin edge functions return the last 4 characters). A full value is only
-- returned by admin_reveal_sensitive_field(), which:
--   1. requires is_admin_user(auth.uid()),
--   2. allow-lists table + field pairs (no dynamic column names from the client),
--   3. requires a short reason,
--   4. writes one row to the append-only admin_sensitive_reveals audit table,
--   5. then returns the value.
--
-- Deliberately NOT in this migration: column-level REVOKE SELECT on the sensitive
-- columns. Owner screens still read their own rows. That is a later migration
-- (see evidence/launch/p1-5-sensitive-fields-plan.md, M2).
--
-- Forward-only and idempotent where practical. Nothing here reads or changes data.

-- ---------------------------------------------------------------------------
-- 1. Append-only audit table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_sensitive_reveals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id      uuid NOT NULL REFERENCES auth.users(id),
  subject_table text NOT NULL,
  subject_id    uuid NOT NULL,
  field         text NOT NULL,
  revealed_at   timestamptz NOT NULL DEFAULT now(),
  reason        text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500)
);

CREATE INDEX IF NOT EXISTS idx_admin_sensitive_reveals_admin_time
  ON public.admin_sensitive_reveals (admin_id, revealed_at DESC);

ALTER TABLE public.admin_sensitive_reveals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin sensitive reveals: admins read" ON public.admin_sensitive_reveals;
CREATE POLICY "Admin sensitive reveals: admins read"
  ON public.admin_sensitive_reveals
  FOR SELECT
  TO authenticated
  USING (public.is_admin_user(auth.uid()));

-- No INSERT/UPDATE/DELETE policy exists for clients. Rows are written only by the
-- SECURITY DEFINER function below.
REVOKE ALL ON public.admin_sensitive_reveals FROM PUBLIC;
REVOKE ALL ON public.admin_sensitive_reveals FROM anon, authenticated;
GRANT SELECT ON public.admin_sensitive_reveals TO authenticated;

-- Append-only: block UPDATE and DELETE even for privileged roles.
CREATE OR REPLACE FUNCTION public.admin_sensitive_reveals_block_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'admin_sensitive_reveals is append-only';
END;
$$;

-- Trigger functions are not callable by any API role (same as the sibling guards).
REVOKE ALL ON FUNCTION public.admin_sensitive_reveals_block_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_admin_sensitive_reveals_append_only ON public.admin_sensitive_reveals;
CREATE TRIGGER trg_admin_sensitive_reveals_append_only
  BEFORE UPDATE OR DELETE ON public.admin_sensitive_reveals
  FOR EACH ROW EXECUTE FUNCTION public.admin_sensitive_reveals_block_mutation();

-- ---------------------------------------------------------------------------
-- 2. Reveal RPC
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_reveal_sensitive_field(
  p_table text,
  p_id uuid,
  p_field text,
  p_reason text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_column text;
  v_value text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_found boolean;
BEGIN
  IF v_admin IS NULL OR NOT public.is_admin_user(v_admin) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;

  -- Allow-list of table + field pairs. The column name used in dynamic SQL is
  -- taken from this CASE, never from the caller.
  v_column := CASE
    WHEN p_table = 'drivers' AND p_field = 'bank_account' THEN 'bank_account'
    WHEN p_table = 'drivers' AND p_field = 'ifsc_code' THEN 'ifsc_code'
    WHEN p_table = 'drivers' AND p_field = 'upi_id' THEN 'upi_id'
    WHEN p_table = 'drivers' AND p_field = 'pan_number' THEN 'pan_number'
    WHEN p_table = 'drivers' AND p_field = 'license_number' THEN 'license_number'
    WHEN p_table = 'transport_agencies' AND p_field = 'bank_account' THEN 'bank_account'
    WHEN p_table = 'transport_agencies' AND p_field = 'ifsc_code' THEN 'ifsc_code'
    WHEN p_table = 'transport_agencies' AND p_field = 'pan_number' THEN 'pan_number'
    WHEN p_table = 'customers' AND p_field = 'pan_number' THEN 'pan_number'
    ELSE NULL
  END;

  IF v_column IS NULL THEN
    RAISE EXCEPTION 'Field is not revealable' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_reason) < 1 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A reason of 1 to 500 characters is required' USING ERRCODE = '22023';
  END IF;

  EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE id = $1)', p_table)
    INTO v_found
    USING p_id;

  IF NOT v_found THEN
    RAISE EXCEPTION 'Record not found' USING ERRCODE = 'P0002';
  END IF;

  -- Audit first. If the insert fails, the value is not returned.
  INSERT INTO public.admin_sensitive_reveals (admin_id, subject_table, subject_id, field, reason)
  VALUES (v_admin, p_table, p_id, p_field, v_reason);

  EXECUTE format('SELECT %I::text FROM public.%I WHERE id = $1', v_column, p_table)
    INTO v_value
    USING p_id;

  RETURN v_value;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reveal_sensitive_field(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_reveal_sensitive_field(text, uuid, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_reveal_sensitive_field(text, uuid, text, text) TO authenticated;
