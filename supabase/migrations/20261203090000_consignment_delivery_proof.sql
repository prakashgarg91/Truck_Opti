-- #70 item 3 (part 1): proof of delivery for a consignment (GR/LR).
--
-- Until now "delivered" was a bare staff button. This adds a delivery record and a receiver's code:
--
-- * delivery_code: a random 4-digit code per consignment. Like qr_token and tracking_token it is not
--   selectable by clients (the column grant on agency_consignments lists columns explicitly and this
--   migration adds none) and it never changes (freeze trigger below). The receiver sees it on the
--   public tracking page (/t/<token>) while the goods are on the way, and gives it to the driver only
--   when the goods arrive. It is never shown after delivery.
-- * agency_consignment_record_delivery(...): dispatcher or fleet manager records who received the
--   goods, their condition (good / damaged / short) and, when the receiver gave it, the code. A wrong
--   code is refused and counted; 5 wrong codes lock the code for 15 minutes. A right code marks the
--   delivery "code confirmed". The status moves in_transit -> delivered with the same
--   'delivery_scanned' event as before, so the trail, public tracking and webhooks work unchanged.
-- * agency_consignment_delivery_proof(id): one consistent read of everything the proof-of-delivery
--   PDF prints, for every consignment reader of that agency (dispatcher, fleet manager, finance,
--   viewer, owner).
--
-- What this does NOT prove: staff who can open the tracking link can also read the code. The code
-- shows the receiver confirmed the delivery to whoever entered it; the PDF says plainly whether a
-- code was given. Linking the LR to the driver app (the driver enters the code) is a later slice.
--
-- Additive only: three columns on agency_consignments (existing rows each get a fresh random code),
-- one table, the freeze trigger function extended, public_track_consignment extended with one field,
-- and two new functions. No data is dropped or rewritten.

ALTER TABLE public.agency_consignments
  ADD COLUMN IF NOT EXISTS delivery_code TEXT NOT NULL
    DEFAULT lpad((((hashtextextended(gen_random_uuid()::text, 0) % 10000) + 10000) % 10000)::text, 4, '0'),
  ADD COLUMN IF NOT EXISTS delivery_code_failures INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_code_locked_until TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agency_consignments_delivery_code_format'
      AND conrelid = 'public.agency_consignments'::regclass
  ) THEN
    ALTER TABLE public.agency_consignments
      ADD CONSTRAINT agency_consignments_delivery_code_format CHECK (delivery_code ~ '^[0-9]{4}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agency_consignments_delivery_code_failures_range'
      AND conrelid = 'public.agency_consignments'::regclass
  ) THEN
    ALTER TABLE public.agency_consignments
      ADD CONSTRAINT agency_consignments_delivery_code_failures_range
        CHECK (delivery_code_failures BETWEEN 0 AND 5);
  END IF;
END;
$$;

-- Identity columns, now including delivery_code, never change after creation, for any role.
CREATE OR REPLACE FUNCTION public.agency_consignments_freeze_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.gr_number IS DISTINCT FROM OLD.gr_number
     OR NEW.qr_token IS DISTINCT FROM OLD.qr_token
     OR NEW.tracking_token IS DISTINCT FROM OLD.tracking_token
     OR NEW.delivery_code IS DISTINCT FROM OLD.delivery_code
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.agency_id IS DISTINCT FROM OLD.agency_id THEN
    RAISE EXCEPTION 'Consignment identity columns are immutable.' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignments_freeze_identity() FROM PUBLIC, anon, authenticated;

-- One delivery record per consignment. Written only by agency_consignment_record_delivery; read only
-- through agency_consignment_delivery_proof. No client role has any privilege on the table.
CREATE TABLE IF NOT EXISTS public.agency_consignment_deliveries (
  consignment_id UUID PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  received_by TEXT NOT NULL CHECK (btrim(received_by) <> '' AND char_length(received_by) <= 120),
  condition TEXT NOT NULL CHECK (condition IN ('good', 'damaged', 'short')),
  note TEXT CHECK (note IS NULL OR char_length(note) <= 500),
  code_confirmed BOOLEAN NOT NULL,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  recorded_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  CONSTRAINT agency_consignment_deliveries_consignment_fk
    FOREIGN KEY (consignment_id, agency_id)
    REFERENCES public.agency_consignments (id, agency_id) ON DELETE CASCADE,
  CONSTRAINT agency_consignment_deliveries_note_when_not_good
    CHECK (condition = 'good' OR (note IS NOT NULL AND btrim(note) <> ''))
);

ALTER TABLE public.agency_consignment_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agency_consignment_deliveries FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.agency_consignment_deliveries TO service_role;

-- A delivery record is written once and never changed.
CREATE OR REPLACE FUNCTION public.agency_consignment_deliveries_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'agency_consignment_deliveries is append-only.' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_deliveries_append_only() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS agency_consignment_deliveries_append_only ON public.agency_consignment_deliveries;
CREATE TRIGGER agency_consignment_deliveries_append_only
  BEFORE UPDATE OR DELETE ON public.agency_consignment_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.agency_consignment_deliveries_append_only();

-- Records the delivery of one consignment that is in transit.
CREATE OR REPLACE FUNCTION public.agency_consignment_record_delivery(
  p_consignment_id uuid,
  p_expected_version integer,
  p_idempotency_key text,
  p_received_by text,
  p_condition text,
  p_note text,
  p_delivery_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_c public.agency_consignments%ROWTYPE;
  v_prev public.agency_consignment_events%ROWTYPE;
  v_received_by text;
  v_condition text;
  v_note text;
  v_code text;
  v_confirmed boolean := false;
  v_failures integer;
  v_event_note text;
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

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RAISE EXCEPTION 'Idempotency key is required.';
  END IF;
  IF char_length(v_key) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'key_too_long');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(v_agency_id::text || ':' || v_key));

  SELECT * INTO v_c
  FROM public.agency_consignments
  WHERE id = p_consignment_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- Replay of the same request, answered before every other rule.
  SELECT * INTO v_prev
  FROM public.agency_consignment_events
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_prev.consignment_id = p_consignment_id AND v_prev.event = 'delivery_scanned' THEN
      RETURN jsonb_build_object(
        'ok', true, 'replay', true, 'status', v_prev.to_status, 'version', v_prev.version_after,
        'code_confirmed', coalesce(
          (SELECT d.code_confirmed FROM public.agency_consignment_deliveries d WHERE d.consignment_id = p_consignment_id),
          false)
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  v_received_by := nullif(btrim(coalesce(p_received_by, '')), '');
  IF v_received_by IS NULL OR char_length(v_received_by) > 120 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_receiver');
  END IF;

  v_condition := btrim(coalesce(p_condition, ''));
  IF v_condition NOT IN ('good', 'damaged', 'short') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_condition');
  END IF;

  v_note := nullif(btrim(coalesce(p_note, '')), '');
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'note_too_long');
  END IF;
  IF v_condition <> 'good' AND v_note IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'note_required');
  END IF;

  IF p_expected_version IS NULL OR v_c.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_c.version);
  END IF;

  IF v_c.status <> 'in_transit' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'illegal_transition');
  END IF;

  v_code := nullif(regexp_replace(coalesce(p_delivery_code, ''), '\s', '', 'g'), '');
  IF v_code IS NOT NULL THEN
    IF v_c.delivery_code_locked_until IS NOT NULL AND v_c.delivery_code_locked_until > now() THEN
      RETURN jsonb_build_object('ok', false, 'error', 'code_locked', 'locked_until', v_c.delivery_code_locked_until);
    END IF;

    IF v_code <> v_c.delivery_code THEN
      -- Counted and kept: this RETURN commits the failure. The fifth wrong code locks for 15 minutes.
      v_failures := v_c.delivery_code_failures + 1;
      IF v_failures >= 5 THEN
        UPDATE public.agency_consignments
        SET delivery_code_failures = 0, delivery_code_locked_until = now() + interval '15 minutes'
        WHERE id = v_c.id;
        RETURN jsonb_build_object('ok', false, 'error', 'code_locked', 'locked_until', now() + interval '15 minutes');
      END IF;
      UPDATE public.agency_consignments
      SET delivery_code_failures = v_failures, delivery_code_locked_until = NULL
      WHERE id = v_c.id;
      RETURN jsonb_build_object('ok', false, 'error', 'code_incorrect', 'attempts_remaining', 5 - v_failures);
    END IF;

    v_confirmed := true;
  END IF;

  v_event_note := left(
    'Received by ' || v_received_by
      || CASE v_condition WHEN 'damaged' THEN ', goods damaged' WHEN 'short' THEN ', goods short' ELSE '' END
      || CASE WHEN v_confirmed THEN '; delivery code confirmed' ELSE '; no delivery code' END
      || CASE WHEN v_note IS NOT NULL THEN '. ' || v_note ELSE '' END,
    500);

  UPDATE public.agency_consignments
  SET status = 'delivered', version = version + 1, updated_at = now(),
      delivery_code_failures = 0, delivery_code_locked_until = NULL
  WHERE id = v_c.id
  RETURNING * INTO v_c;

  INSERT INTO public.agency_consignment_events
    (consignment_id, agency_id, event, from_status, to_status, actor, note, version_after, idempotency_key)
  VALUES
    (v_c.id, v_agency_id, 'delivery_scanned', 'in_transit', 'delivered', auth.uid(), v_event_note, v_c.version, v_key);

  INSERT INTO public.agency_consignment_deliveries
    (consignment_id, agency_id, received_by, condition, note, code_confirmed, recorded_by)
  VALUES
    (v_c.id, v_agency_id, v_received_by, v_condition, v_note, v_confirmed, auth.uid());

  RETURN jsonb_build_object('ok', true, 'status', v_c.status, 'version', v_c.version, 'code_confirmed', v_confirmed);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_record_delivery(uuid, integer, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_record_delivery(uuid, integer, text, text, text, text, text)
  TO authenticated, service_role;

-- Everything the proof-of-delivery PDF prints, read in one snapshot. STABLE: it writes nothing.
-- Never returns delivery_code, qr_token or tracking_token.
CREATE OR REPLACE FUNCTION public.agency_consignment_delivery_proof(p_consignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_c public.agency_consignments%ROWTYPE;
  v_agency jsonb;
  v_order jsonb;
  v_pickups jsonb;
  v_drops jsonb;
  v_invoices jsonb;
  v_delivery jsonb;
  v_events jsonb;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  SELECT * INTO v_c
  FROM public.agency_consignments
  WHERE id = p_consignment_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT jsonb_build_object('company_name', ta.company_name, 'gstin', ta.gstin, 'city', ta.city)
  INTO v_agency
  FROM public.transport_agencies ta
  WHERE ta.id = v_agency_id;

  SELECT jsonb_build_object('client_order_ref', o.client_order_ref, 'client_name', a.client_name)
  INTO v_order
  FROM public.agency_orders o
  LEFT JOIN public.agency_client_agreements a ON a.id = o.agreement_id AND a.agency_id = o.agency_id
  WHERE o.id = v_c.order_id AND o.agency_id = v_agency_id;

  SELECT coalesce(jsonb_agg(site ORDER BY site ->> 'label'), '[]'::jsonb)
  INTO v_pickups
  FROM (
    SELECT DISTINCT jsonb_build_object('label', s.label, 'address', s.address_line, 'city', s.city,
                                       'state', s.state, 'pincode', s.pincode) AS site
    FROM public.agency_order_lines l
    JOIN public.agency_client_sites s ON s.id = l.pickup_site_id AND s.agency_id = l.agency_id
    WHERE l.order_id = v_c.order_id AND l.agency_id = v_agency_id
  ) p;

  SELECT coalesce(jsonb_agg(site ORDER BY site ->> 'label'), '[]'::jsonb)
  INTO v_drops
  FROM (
    SELECT DISTINCT jsonb_build_object('label', s.label, 'address', s.address_line, 'city', s.city,
                                       'state', s.state, 'pincode', s.pincode) AS site
    FROM public.agency_order_lines l
    JOIN public.agency_client_sites s ON s.id = l.drop_site_id AND s.agency_id = l.agency_id
    WHERE l.order_id = v_c.order_id AND l.agency_id = v_agency_id
  ) d;

  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'invoice_number', g.invoice_number, 'invoice_date', g.invoice_date, 'invoice_value', g.invoice_value,
             'eway_bill_number', g.eway_bill_number, 'packages', g.packages) ORDER BY g.position),
           '[]'::jsonb)
  INTO v_invoices
  FROM public.agency_consignment_goods_invoices g
  WHERE g.consignment_id = v_c.id AND g.agency_id = v_agency_id;

  SELECT jsonb_build_object('received_by', d.received_by, 'condition', d.condition, 'note', d.note,
                            'code_confirmed', d.code_confirmed, 'delivered_at', d.delivered_at)
  INTO v_delivery
  FROM public.agency_consignment_deliveries d
  WHERE d.consignment_id = v_c.id AND d.agency_id = v_agency_id;

  SELECT coalesce(
           jsonb_agg(jsonb_build_object('status', e.to_status, 'at', e.created_at) ORDER BY e.created_at, e.id),
           '[]'::jsonb)
  INTO v_events
  FROM public.agency_consignment_events e
  WHERE e.consignment_id = v_c.id AND e.agency_id = v_agency_id;

  RETURN jsonb_build_object(
    'ok', true,
    'gr_number', v_c.gr_number,
    'status', v_c.status,
    'created_at', v_c.created_at,
    'agency', v_agency,
    'order', v_order,
    'pickups', v_pickups,
    'drops', v_drops,
    'invoices', v_invoices,
    'delivery', v_delivery,
    'events', v_events
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_delivery_proof(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_delivery_proof(uuid) TO authenticated, service_role;

-- Public tracking now also shows the receiver's delivery code while the goods are on the way. It is
-- never returned once the consignment is delivered, receipt-confirmed or disputed.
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
    'events', v_events,
    'delivery_code', CASE WHEN v_c.status IN ('created', 'picked_up', 'in_transit') THEN v_c.delivery_code ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.public_track_consignment(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_track_consignment(text) TO anon, authenticated, service_role;
