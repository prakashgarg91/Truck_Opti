-- #70 item 1: public tracking link for a consignment (GR/LR).
--
-- A consignee or client opens /t/<token> without signing in and sees where the consignment is.
--
-- * tracking_token: a new random 64-hex secret per consignment, used ONLY for this read. It is kept
--   separate from qr_token so a shared tracking link never doubles as the QR scan secret. Like
--   qr_token it is not selectable by clients (the column grant on agency_consignments lists columns
--   explicitly and this migration adds none) and it can never change (freeze trigger below).
-- * agency_consignment_tracking_link(id): dispatcher or fleet_manager of the consignment's agency
--   reads the token to share the link. Other scopes and other agencies get forbidden / not_found.
-- * public_track_consignment(token): anon and authenticated. Returns only what the person holding
--   the link needs: GR number, status, the agency's company name and the status trail with times.
--   It never returns the order, client, sites, addresses, notes, actors, amounts or any id.
--   A malformed, unknown or suspended-agency token all answer the same not_found.
--
-- Additive only: one column (backfilled with a fresh random token per existing row), one index and
-- three functions. No data is dropped or rewritten.

ALTER TABLE public.agency_consignments
  ADD COLUMN IF NOT EXISTS tracking_token TEXT NOT NULL
    DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agency_consignments_tracking_token_format'
      AND conrelid = 'public.agency_consignments'::regclass
  ) THEN
    ALTER TABLE public.agency_consignments
      ADD CONSTRAINT agency_consignments_tracking_token_format CHECK (tracking_token ~ '^[0-9a-f]{64}$');
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS agency_consignments_tracking_token_key
  ON public.agency_consignments (tracking_token);

-- Identity columns, now including tracking_token, never change after creation, for any role.
CREATE OR REPLACE FUNCTION public.agency_consignments_freeze_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.gr_number IS DISTINCT FROM OLD.gr_number
     OR NEW.qr_token IS DISTINCT FROM OLD.qr_token
     OR NEW.tracking_token IS DISTINCT FROM OLD.tracking_token
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.agency_id IS DISTINCT FROM OLD.agency_id THEN
    RAISE EXCEPTION 'Consignment identity columns are immutable.' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignments_freeze_identity() FROM PUBLIC, anon, authenticated;

-- Reads the tracking token of one consignment, to share the public link.
CREATE OR REPLACE FUNCTION public.agency_consignment_tracking_link(p_consignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_token text;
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

  SELECT tracking_token INTO v_token
  FROM public.agency_consignments
  WHERE id = p_consignment_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  RETURN jsonb_build_object('ok', true, 'tracking_token', v_token);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_tracking_link(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_tracking_link(uuid) TO authenticated, service_role;

-- Public read behind the link. STABLE: it writes nothing.
CREATE OR REPLACE FUNCTION public.public_track_consignment(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_token text;
  v_c public.agency_consignments%ROWTYPE;
  v_agency_name text;
  v_events jsonb;
BEGIN
  v_token := lower(btrim(coalesce(p_token, '')));
  IF v_token !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT * INTO v_c
  FROM public.agency_consignments
  WHERE tracking_token = v_token;

  IF NOT FOUND OR NOT public.agency_is_operational(v_c.agency_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT ta.company_name INTO v_agency_name
  FROM public.transport_agencies ta
  WHERE ta.id = v_c.agency_id;

  SELECT coalesce(
           jsonb_agg(jsonb_build_object('status', e.to_status, 'at', e.created_at) ORDER BY e.created_at, e.id),
           '[]'::jsonb)
  INTO v_events
  FROM public.agency_consignment_events e
  WHERE e.consignment_id = v_c.id AND e.agency_id = v_c.agency_id;

  RETURN jsonb_build_object(
    'ok', true,
    'gr_number', v_c.gr_number,
    'status', v_c.status,
    'agency_name', v_agency_name,
    'updated_at', v_c.updated_at,
    'events', v_events
  );
END;
$$;

REVOKE ALL ON FUNCTION public.public_track_consignment(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_track_consignment(text) TO anon, authenticated, service_role;
