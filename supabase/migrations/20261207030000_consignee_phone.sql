-- #70 follow-up: consignee name and WhatsApp phone for consignments.
--
-- A consignee (the receiving party named on the LR) is the person the agency's staff message with a
-- click-to-send WhatsApp update. The phone is needed for that and nothing else.
--
-- * agency_consignments.consignee_name / consignee_phone: nullable. The phone is stored E.164 only and the
--   CHECK refuses any value the normaliser would change (agency_messaging_phone_e164, 20261206030000).
-- * agency_order_lines.consignee_name / consignee_phone: the import source. Consignment create copies the
--   consignee from the order lines when the caller passes none, but only when the order's lines name one phone.
-- * Clients never read the consignee phone directly. agency_consignments keeps its explicit column grant (the
--   new columns are not in it), and agency_order_lines loses its table-wide SELECT and gets an explicit column
--   list without consignee_phone. The phone is read only through agency_consignment_consignee_read, which
--   refuses the viewer scope (same rule as messaging consents: viewers never see phone numbers).
-- * agency_consignment_create(uuid, text) keeps its identity, grants and every guard and replay rule. Its body is
--   the 20261035 body plus the consignee taken from the order lines. The form path creates the consignment and
--   then saves the consignee with agency_consignment_set_consignee at version 1 (two calls, each idempotent or
--   refused on its own; the consignee panel shows the state).
-- * agency_consignment_set_consignee: the new edit command. It takes the consignment version (optimistic lock,
--   bumped on success) and is refused with consignee_locked once the consignment is delivered, receipt-confirmed
--   or disputed. Only dispatcher and fleet_manager may edit.
-- * agency_order_import: same signature. Each line may carry consignee_name and consignee_phone. An invalid phone,
--   a name over 120 characters, or two different phones for one order is refused and nothing is written.
--
-- The public tracking function (public_track_consignment) is not changed: its output is a fixed object that never
-- reads these columns, and the PGlite battery asserts the phone is absent from it.
--
-- Forward-only and additive. No data is read or rewritten.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_consignments
  ADD COLUMN IF NOT EXISTS consignee_name TEXT
    CHECK (consignee_name IS NULL OR char_length(btrim(consignee_name)) BETWEEN 1 AND 120),
  ADD COLUMN IF NOT EXISTS consignee_phone TEXT
    CHECK (consignee_phone IS NULL OR public.agency_messaging_phone_e164(consignee_phone) IS NOT DISTINCT FROM consignee_phone);

ALTER TABLE public.agency_order_lines
  ADD COLUMN IF NOT EXISTS consignee_name TEXT
    CHECK (consignee_name IS NULL OR char_length(btrim(consignee_name)) BETWEEN 1 AND 120),
  ADD COLUMN IF NOT EXISTS consignee_phone TEXT
    CHECK (consignee_phone IS NULL OR public.agency_messaging_phone_e164(consignee_phone) IS NOT DISTINCT FROM consignee_phone);

-- ---------------------------------------------------------------------------
-- 2. Column privileges: the consignee phone on order lines is not readable by any client role.
--    (agency_consignments already grants SELECT by explicit column list, which excludes the new columns.)
-- ---------------------------------------------------------------------------
REVOKE SELECT ON public.agency_order_lines FROM authenticated;
GRANT SELECT (
  id, agency_id, order_id, line_no, sku, description, quantity, unit, weight_per_unit_kg,
  length_m, width_m, height_m, pickup_site_id, drop_site_id, pickup_from, pickup_to,
  delivery_from, delivery_to, stackable, fragile
) ON public.agency_order_lines TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. agency_consignment_create: same identity and grants. The body is copied verbatim from
--    20261035000000_subscription_write_guards.sql. Two additions: the consignee is taken from the order's lines
--    when they name exactly one phone, and that consignee is stored on the new consignment. A consignee given
--    on the form is saved by agency_consignment_set_consignee right after the create (see section 4).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_consignment_create(p_order_id uuid, p_idempotency_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_order public.agency_orders%ROWTYPE;
  v_existing public.agency_consignments%ROWTYPE;
  v_fy text;
  v_start integer;
  v_today date;
  v_seq integer;
  v_gr text;
  v_new public.agency_consignments%ROWTYPE;
  v_name text;
  v_phone text;
BEGIN
  -- Any active scope resolves the agency (raises for revoked, unknown or unapproved callers).
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (v_agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher']::text[]))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  -- Subscription write guard (rulings B 1): after scope resolution, before any other check or write.
  PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0);

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RAISE EXCEPTION 'Idempotency key is required.';
  END IF;
  IF char_length(v_key) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'key_too_long');
  END IF;

  -- Serialise GR numbering and creation per agency.
  PERFORM pg_advisory_xact_lock(hashtextextended('agency_consignment:' || v_agency_id::text, 0));

  SELECT * INTO v_order
  FROM public.agency_orders
  WHERE id = p_order_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'order_not_found');
  END IF;

  -- Replay of the same request, answered before any state rule.
  SELECT * INTO v_existing
  FROM public.agency_consignments
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.order_id = p_order_id THEN
      RETURN jsonb_build_object(
        'ok', true, 'replay', true,
        'consignment_id', v_existing.id, 'gr_number', v_existing.gr_number,
        'status', v_existing.status, 'version', v_existing.version
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF v_order.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'order_cancelled');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.agency_consignments
    WHERE agency_id = v_agency_id AND order_id = p_order_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'consignment_exists');
  END IF;

  -- The consignee comes from the order's lines, but only when they name exactly one phone.
  SELECT
    CASE WHEN count(DISTINCT l.consignee_phone) = 1 THEN min(l.consignee_name) END,
    CASE WHEN count(DISTINCT l.consignee_phone) = 1 THEN min(l.consignee_phone) END
  INTO v_name, v_phone
  FROM public.agency_order_lines l
  WHERE l.order_id = p_order_id AND l.agency_id = v_agency_id AND l.consignee_phone IS NOT NULL;

  -- Financial year runs April to March: 'YYYY-YY'.
  -- Evaluated in India time, not UTC, so the year flips at local midnight on 1 April.
  v_today := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_start := CASE WHEN extract(month FROM v_today)::int >= 4
                  THEN extract(year FROM v_today)::int
                  ELSE extract(year FROM v_today)::int - 1 END;
  v_fy := v_start::text || '-' || lpad(((v_start + 1) % 100)::text, 2, '0');

  INSERT INTO public.agency_gr_sequences AS s (agency_id, fy, last_seq)
  VALUES (v_agency_id, v_fy, 1)
  ON CONFLICT (agency_id, fy) DO UPDATE SET last_seq = s.last_seq + 1
  RETURNING s.last_seq INTO v_seq;

  v_gr := 'AGY/' || v_fy || '/' || lpad(v_seq::text, 6, '0');

  INSERT INTO public.agency_consignments (
    agency_id, order_id, gr_number, status, qr_token, version, idempotency_key, consignee_name, consignee_phone
  )
  VALUES (
    v_agency_id, p_order_id, v_gr, 'created',
    replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
    1, v_key, v_name, v_phone
  )
  RETURNING * INTO v_new;

  INSERT INTO public.agency_consignment_events (consignment_id, agency_id, event, from_status, to_status, actor, version_after)
  VALUES (v_new.id, v_agency_id, 'created', NULL, 'created', auth.uid(), 1);

  RETURN jsonb_build_object(
    'ok', true, 'consignment_id', v_new.id, 'gr_number', v_new.gr_number,
    'status', v_new.status, 'version', v_new.version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_create(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_create(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. agency_consignment_set_consignee: edit the consignee of one consignment.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_consignment_set_consignee(
  p_consignment_id uuid,
  p_consignee_name text,
  p_consignee_phone text,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_c public.agency_consignments%ROWTYPE;
  v_name text;
  v_phone text;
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

  v_name := nullif(btrim(coalesce(p_consignee_name, '')), '');
  IF v_name IS NOT NULL AND char_length(v_name) > 120 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'consignee_name_too_long');
  END IF;

  v_phone := public.agency_messaging_phone_e164(p_consignee_phone);
  IF nullif(btrim(coalesce(p_consignee_phone, '')), '') IS NOT NULL AND v_phone IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_phone');
  END IF;

  SELECT * INTO v_c
  FROM public.agency_consignments
  WHERE id = p_consignment_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF p_expected_version IS NULL OR v_c.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_c.version);
  END IF;

  -- Locked once the goods are delivered, receipt-confirmed or disputed (the trail is closed).
  IF v_c.status NOT IN ('created', 'picked_up', 'in_transit') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'consignee_locked');
  END IF;

  UPDATE public.agency_consignments
  SET consignee_name = v_name, consignee_phone = v_phone, version = version + 1, updated_at = now()
  WHERE id = v_c.id
  RETURNING * INTO v_c;

  RETURN jsonb_build_object('ok', true, 'version', v_c.version);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_set_consignee(uuid, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_set_consignee(uuid, text, text, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. agency_consignment_consignee_read: the consignee of one consignment for the staff who may message.
--    Dispatcher, fleet_manager and finance only. The viewer scope is refused.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_consignment_consignee_read(p_consignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_name text;
  v_phone text;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (v_agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[]))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  SELECT c.consignee_name, c.consignee_phone INTO v_name, v_phone
  FROM public.agency_consignments c
  WHERE c.id = p_consignment_id AND c.agency_id = v_agency_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  RETURN jsonb_build_object('ok', true, 'consignee_name', v_name, 'consignee_phone', v_phone);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_consignee_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_consignee_read(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. agency_order_import: same signature; body copied verbatim from 20261027000000_subscription_limits.sql,
--    plus optional per-line consignee_name and consignee_phone.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_order_import(
  p_agreement_id uuid,
  p_file_hash text,
  p_idempotency_key text,
  p_lines jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_lines CONSTANT integer := 2000;
  v_agency_id uuid;
  v_key text;
  v_hash text;
  v_agreement public.agency_client_agreements%ROWTYPE;
  v_existing public.agency_order_batches%ROWTYPE;
  v_count integer;
  v_problems jsonb := '[]'::jsonb;
  v_clash text[];
  v_batch uuid;
  v_orders integer := 0;
  v_lines integer := 0;
  i integer;
  l jsonb;
  v_ref text;
  v_unit text;
  v_pickup_site uuid;
  v_drop_site uuid;
  v_ts timestamptz;
  v_pf timestamptz;
  v_dt timestamptz;
  v_order uuid;
  r record;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RAISE EXCEPTION 'Idempotency key is required.';
  END IF;

  v_hash := btrim(coalesce(p_file_hash, ''));
  IF v_hash = '' THEN
    RAISE EXCEPTION 'File hash is required.';
  END IF;

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'No order lines to import.';
  END IF;
  v_count := jsonb_array_length(p_lines);
  IF v_count > c_max_lines THEN
    RAISE EXCEPTION 'Too many lines in one import (maximum 2000).';
  END IF;

  SELECT * INTO v_agreement
  FROM public.agency_client_agreements
  WHERE id = p_agreement_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client agreement not found or access denied.';
  END IF;

  -- Serialise imports of the same agreement so duplicate detection cannot race.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':' || p_agreement_id::text, 0));

  -- Replay of the same request, answered before any state rule.
  SELECT * INTO v_existing
  FROM public.agency_order_batches
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.agreement_id = p_agreement_id AND v_existing.file_hash = v_hash THEN
      RETURN jsonb_build_object('ok', true, 'state', 'idempotent_replay', 'batch_id', v_existing.id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF v_agreement.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'agreement_not_active');
  END IF;

  SELECT * INTO v_existing
  FROM public.agency_order_batches
  WHERE agency_id = v_agency_id AND agreement_id = p_agreement_id AND file_hash = v_hash;

  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'state', 'duplicate_batch', 'batch_id', v_existing.id);
  END IF;

  -- Validate every line again, collecting all problems.
  FOR i IN 0 .. v_count - 1 LOOP
    l := p_lines -> i;
    v_pickup_site := NULL;
    v_drop_site := NULL;

    IF jsonb_typeof(l) <> 'object' THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Line is not an object.');
      CONTINUE;
    END IF;

    v_unit := lower(btrim(coalesce(l ->> 'unit', '')));
    IF v_unit NOT IN ('kg', 'tonne', 'piece', 'carton') THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Unsupported unit.');
    END IF;

    IF coalesce(l ->> 'quantity', '') !~ '^[0-9]+(\.[0-9]+)?$' OR (l ->> 'quantity')::numeric <= 0 THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Quantity must be greater than zero.');
    END IF;

    IF coalesce(l ->> 'line_no', '') !~ '^[0-9]+$' OR (l ->> 'line_no')::numeric < 1 THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Line number must be at least 1.');
    END IF;

    IF btrim(coalesce(l ->> 'client_order_ref', '')) = '' THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Order reference is missing.');
    END IF;
    IF btrim(coalesce(l ->> 'sku', '')) = '' THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'SKU is missing.');
    END IF;

    SELECT s.id INTO v_pickup_site
    FROM public.agency_client_sites s
    WHERE s.agency_id = v_agency_id AND s.agreement_id = p_agreement_id AND s.status = 'active'
      AND lower(btrim(s.label)) = lower(btrim(coalesce(l ->> 'pickup_site', '')))
    ORDER BY (s.site_kind = 'ship_to'), s.id
    LIMIT 1;
    IF v_pickup_site IS NULL THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Pickup site not found.');
    END IF;

    SELECT s.id INTO v_drop_site
    FROM public.agency_client_sites s
    WHERE s.agency_id = v_agency_id AND s.agreement_id = p_agreement_id AND s.status = 'active'
      AND s.site_kind = 'ship_to'
      AND lower(btrim(s.label)) = lower(btrim(coalesce(l ->> 'drop_site', '')))
    ORDER BY s.id
    LIMIT 1;
    IF v_drop_site IS NULL THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Drop site not found.');
    END IF;

    -- Consignee (optional): a phone must normalise to E.164; a name must stay within 120 characters.
    IF nullif(btrim(coalesce(l ->> 'consignee_phone', '')), '') IS NOT NULL
       AND public.agency_messaging_phone_e164(l ->> 'consignee_phone') IS NULL THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Consignee phone is not valid.');
    END IF;
    IF char_length(btrim(coalesce(l ->> 'consignee_name', ''))) > 120 THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Consignee name is longer than 120 characters.');
    END IF;

    -- Windows: only the pickup_from / delivery_to pair is compared (the same rule as the parser).
    v_pf := NULL;
    v_dt := NULL;
    BEGIN
      IF nullif(btrim(coalesce(l ->> 'pickup_from', '')), '') IS NOT NULL THEN
        v_pf := (l ->> 'pickup_from')::timestamptz;
      END IF;
      IF nullif(btrim(coalesce(l ->> 'delivery_to', '')), '') IS NOT NULL THEN
        v_dt := (l ->> 'delivery_to')::timestamptz;
      END IF;
      IF nullif(btrim(coalesce(l ->> 'pickup_to', '')), '') IS NOT NULL THEN
        v_ts := (l ->> 'pickup_to')::timestamptz;
      END IF;
      IF nullif(btrim(coalesce(l ->> 'delivery_from', '')), '') IS NOT NULL THEN
        v_ts := (l ->> 'delivery_from')::timestamptz;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'A date is not valid.');
      v_pf := NULL;
      v_dt := NULL;
    END;
    IF v_pf IS NOT NULL AND v_dt IS NOT NULL AND v_dt < v_pf THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Delivery window ends before pickup window.');
    END IF;
  END LOOP;

  -- (ref, line_no) must be unique inside the payload.
  FOR r IN
    SELECT min(ord) AS first_index, ref, ln
    FROM (
      SELECT (ordinality - 1)::integer AS ord,
             btrim(coalesce(e ->> 'client_order_ref', '')) AS ref,
             e ->> 'line_no' AS ln
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(e, ordinality)
    ) q
    GROUP BY ref, ln
    HAVING count(*) > 1 AND ref <> ''
  LOOP
    v_problems := v_problems || jsonb_build_object('index', r.first_index, 'message', 'Duplicate line in this import.');
  END LOOP;

  -- Lines of one order must name one consignee phone (a consignment takes one).
  FOR r IN
    SELECT min(ord) AS first_index, ref
    FROM (
      SELECT (ordinality - 1)::integer AS ord,
             btrim(coalesce(e ->> 'client_order_ref', '')) AS ref,
             public.agency_messaging_phone_e164(e ->> 'consignee_phone') AS ph
      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(e, ordinality)
    ) q
    WHERE ph IS NOT NULL AND ref <> ''
    GROUP BY ref
    HAVING count(DISTINCT ph) > 1
  LOOP
    v_problems := v_problems || jsonb_build_object('index', r.first_index, 'message', 'Lines of one order name different consignee phones.');
  END LOOP;

  IF jsonb_array_length(v_problems) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_lines', 'problems', v_problems);
  END IF;

  SELECT array_agg(DISTINCT o.client_order_ref ORDER BY o.client_order_ref)
    INTO v_clash
  FROM public.agency_orders o
  WHERE o.agency_id = v_agency_id
    AND o.agreement_id = p_agreement_id
    AND o.client_order_ref IN (
      SELECT btrim(e ->> 'client_order_ref') FROM jsonb_array_elements(p_lines) e
    );

  IF v_clash IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'order_exists', 'refs', to_jsonb(v_clash));
  END IF;

  -- TO-152 S2 subscription guard: this month's orders plus the distinct new orders in this file.
  PERFORM public.agency_subscription_assert(
    v_agency_id,
    'order_import',
    (SELECT count(DISTINCT btrim(e ->> 'client_order_ref'))::integer FROM jsonb_array_elements(p_lines) e)
  );

  INSERT INTO public.agency_order_batches (agency_id, agreement_id, file_hash, row_count, created_by, idempotency_key)
  VALUES (v_agency_id, p_agreement_id, v_hash, v_count, auth.uid(), v_key)
  RETURNING id INTO v_batch;

  FOR r IN
    SELECT DISTINCT btrim(e ->> 'client_order_ref') AS ref
    FROM jsonb_array_elements(p_lines) e
    ORDER BY 1
  LOOP
    INSERT INTO public.agency_orders (agency_id, agreement_id, batch_id, client_order_ref)
    VALUES (v_agency_id, p_agreement_id, v_batch, r.ref);
    v_orders := v_orders + 1;
  END LOOP;

  FOR i IN 0 .. v_count - 1 LOOP
    l := p_lines -> i;
    v_ref := btrim(l ->> 'client_order_ref');
    SELECT id INTO v_order
    FROM public.agency_orders
    WHERE agency_id = v_agency_id AND agreement_id = p_agreement_id AND client_order_ref = v_ref;

    INSERT INTO public.agency_order_lines (
      agency_id, order_id, line_no, sku, description, quantity, unit, weight_per_unit_kg,
      length_m, width_m, height_m, pickup_site_id, drop_site_id,
      pickup_from, pickup_to, delivery_from, delivery_to, stackable, fragile,
      consignee_name, consignee_phone
    )
    SELECT
      v_agency_id, v_order, (l ->> 'line_no')::integer, btrim(l ->> 'sku'),
      nullif(btrim(coalesce(l ->> 'description', '')), ''),
      (l ->> 'quantity')::numeric, lower(btrim(l ->> 'unit')),
      nullif(l ->> 'weight_per_unit_kg', '')::numeric,
      nullif(l ->> 'length_m', '')::numeric, nullif(l ->> 'width_m', '')::numeric, nullif(l ->> 'height_m', '')::numeric,
      (SELECT s.id FROM public.agency_client_sites s
        WHERE s.agency_id = v_agency_id AND s.agreement_id = p_agreement_id AND s.status = 'active'
          AND lower(btrim(s.label)) = lower(btrim(l ->> 'pickup_site'))
        ORDER BY (s.site_kind = 'ship_to'), s.id LIMIT 1),
      (SELECT s.id FROM public.agency_client_sites s
        WHERE s.agency_id = v_agency_id AND s.agreement_id = p_agreement_id AND s.status = 'active'
          AND s.site_kind = 'ship_to' AND lower(btrim(s.label)) = lower(btrim(l ->> 'drop_site'))
        ORDER BY s.id LIMIT 1),
      nullif(l ->> 'pickup_from', '')::timestamptz, nullif(l ->> 'pickup_to', '')::timestamptz,
      nullif(l ->> 'delivery_from', '')::timestamptz, nullif(l ->> 'delivery_to', '')::timestamptz,
      coalesce((l ->> 'stackable')::boolean, TRUE), coalesce((l ->> 'fragile')::boolean, FALSE),
      nullif(btrim(coalesce(l ->> 'consignee_name', '')), ''),
      public.agency_messaging_phone_e164(l ->> 'consignee_phone');
    v_lines := v_lines + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'state', 'created', 'batch_id', v_batch, 'orders_created', v_orders, 'lines_created', v_lines);
END;
$$;
