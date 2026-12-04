-- #70 item 2, step 1: messaging consent for click-to-send WhatsApp status updates.
--
-- The agency's staff open a WhatsApp chat with a driver or client by tapping a wa.me link. Nothing is sent
-- by the system: the person tapping send is the agency's staff member. Before the button is enabled for a
-- phone number, the agency must hold an ACTIVE consent row for that number and purpose.
--
-- * agency_messaging_consents: one row per consent event. Never deleted. Revoking sets revoked_at (and
--   revoked_by). A new consent after a revoke is a NEW row, so the audit trail keeps every event.
-- * Unique active consent per (agency, phone, purpose): a partial unique index where revoked_at IS NULL.
-- * phone_e164: stored normalised, E.164 only ('+' then country code and number). India is the default
--   country: 10 digits starting 6 to 9, '0' + 10 digits, or '91' + 10 digits all become +91XXXXXXXXXX.
--   The normaliser lives in SQL so the RPC never trusts the client's formatting.
-- * Writes only through the SECURITY DEFINER RPCs below (dispatcher, fleet_manager or owner). Readers are the
--   dispatcher, fleet_manager and finance scopes. Viewers cannot read phone numbers (same as drivers).
-- * The guard trigger refuses DELETE and refuses any UPDATE except setting revoked_at / revoked_by once.
--
-- Message text never carries PAN, bank, licence or Aadhaar data: the message is built in the browser from
-- the consignment or job facts only (see frontend/src/lib/whatsappLink.ts). Nothing here stores message text.
--
-- Forward-only. Additive: one table, two RPCs, one normaliser, one guard function. No data is read or changed.

-- ---------------------------------------------------------------------------
-- 1. Phone normaliser (pure). Returns NULL when the input is not a valid Indian or E.164 number.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_messaging_phone_e164(p_phone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  WITH cleaned AS (
    SELECT regexp_replace(coalesce(p_phone, ''), '[\s\-\(\)\.]', '', 'g') AS v
  ),
  shaped AS (
    SELECT CASE
      WHEN v ~ '^\+91' THEN CASE WHEN v ~ '^\+91[6-9][0-9]{9}$' THEN v ELSE NULL END
      WHEN v ~ '^\+[1-9][0-9]{7,14}$' THEN v
      WHEN v ~ '^[6-9][0-9]{9}$' THEN '+91' || v
      WHEN v ~ '^0[6-9][0-9]{9}$' THEN '+91' || substr(v, 2)
      WHEN v ~ '^91[6-9][0-9]{9}$' THEN '+' || v
      ELSE NULL
    END AS e164
    FROM cleaned
  )
  SELECT e164 FROM shaped WHERE e164 ~ '^\+[1-9][0-9]{7,14}$'
$$;

REVOKE ALL ON FUNCTION public.agency_messaging_phone_e164(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_messaging_phone_e164(text) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_messaging_consents (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  subject_type TEXT NOT NULL CHECK (subject_type IN ('driver', 'client')),
  purpose TEXT NOT NULL CHECK (purpose IN ('trip', 'payment')),
  consent_source TEXT NOT NULL CHECK (consent_source IN ('in_app_checkbox', 'signed_form', 'verbal_logged')),
  consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  recorded_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_messaging_consents_revoke_pair CHECK (revoked_at IS NOT NULL OR revoked_by IS NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS agency_messaging_consents_one_active
  ON public.agency_messaging_consents (agency_id, phone_e164, purpose)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS agency_messaging_consents_by_agency
  ON public.agency_messaging_consents (agency_id, created_at);

ALTER TABLE public.agency_messaging_consents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_messaging_consents_select ON public.agency_messaging_consents;
CREATE POLICY agency_messaging_consents_select ON public.agency_messaging_consents
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[])));

REVOKE ALL ON public.agency_messaging_consents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_messaging_consents TO authenticated;
GRANT ALL ON public.agency_messaging_consents TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Guard: no DELETE; UPDATE may only set revoked_at / revoked_by once (from NULL).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_messaging_consents_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Messaging consent records are append-only and cannot be deleted.'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.agency_id IS DISTINCT FROM OLD.agency_id
     OR NEW.phone_e164 IS DISTINCT FROM OLD.phone_e164
     OR NEW.subject_type IS DISTINCT FROM OLD.subject_type
     OR NEW.purpose IS DISTINCT FROM OLD.purpose
     OR NEW.consent_source IS DISTINCT FROM OLD.consent_source
     OR NEW.consented_at IS DISTINCT FROM OLD.consented_at
     OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Messaging consent facts are immutable; only a revoke is recorded.'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'A messaging consent can be revoked only once.'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_messaging_consents_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS agency_messaging_consents_guard_trg ON public.agency_messaging_consents;
CREATE TRIGGER agency_messaging_consents_guard_trg
  BEFORE UPDATE OR DELETE ON public.agency_messaging_consents
  FOR EACH ROW EXECUTE FUNCTION public.agency_messaging_consents_guard();

-- ---------------------------------------------------------------------------
-- 4. Record consent (idempotent: an active consent for the same number and purpose is returned, not duplicated)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_messaging_consent_record(
  p_phone text,
  p_subject_type text,
  p_purpose text,
  p_source text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_phone text;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (v_agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager']::text[]))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  v_phone := public.agency_messaging_phone_e164(p_phone);
  IF v_phone IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_phone');
  END IF;

  IF p_subject_type NOT IN ('driver', 'client') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_subject_type');
  END IF;

  IF p_purpose NOT IN ('trip', 'payment') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_purpose');
  END IF;

  IF p_source NOT IN ('in_app_checkbox', 'signed_form', 'verbal_logged') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_source');
  END IF;

  SELECT id INTO v_id
  FROM public.agency_messaging_consents
  WHERE agency_id = v_agency_id AND phone_e164 = v_phone AND purpose = p_purpose AND revoked_at IS NULL;

  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'id', v_id, 'already_active', true, 'phone_e164', v_phone);
  END IF;

  INSERT INTO public.agency_messaging_consents (agency_id, phone_e164, subject_type, purpose, consent_source, recorded_by)
  VALUES (v_agency_id, v_phone, p_subject_type, p_purpose, p_source, auth.uid())
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'already_active', false, 'phone_e164', v_phone);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_messaging_consent_record(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_messaging_consent_record(text, text, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Revoke (opt-out). Records revoked_at and revoked_by; the row stays for the audit trail.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_messaging_consent_revoke(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_row public.agency_messaging_consents%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (v_agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager']::text[]))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  SELECT * INTO v_row
  FROM public.agency_messaging_consents
  WHERE id = p_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'already_revoked', true);
  END IF;

  UPDATE public.agency_messaging_consents
  SET revoked_at = NOW(), revoked_by = auth.uid()
  WHERE id = v_row.id;

  RETURN jsonb_build_object('ok', true, 'id', v_row.id, 'already_revoked', false);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_messaging_consent_revoke(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_messaging_consent_revoke(uuid) TO authenticated, service_role;
