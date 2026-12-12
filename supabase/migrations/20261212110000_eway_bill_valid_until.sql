-- #138: e-way bill "valid until" on each goods invoice, for an expiry warning while the truck is on the road.
--
-- An expired e-way bill during transit means a penalty and the goods held at a check post. The LR already
-- stores each invoice's e-way bill number (20261203070000_consignment_goods_invoices.sql); this adds when that
-- e-way bill stops being valid, as typed from the printed bill. Truck Opti does not read or extend e-way bills
-- on the NIC portal.
--
-- Change (additive; no existing row is rewritten):
-- * agency_consignment_goods_invoices.eway_valid_until TIMESTAMPTZ, nullable, only allowed with an e-way bill
--   number. Existing rows keep NULL ("not recorded").
-- * agency_consignment_set_goods_invoices: same signature and checks, now also accepts the optional key
--   eway_valid_until (ISO date-time with offset) and echoes it back. Calls without the key behave as before.
-- * agency_consignment_goods_invoices_read: also returns eway_valid_until.
-- The GR print and delivery proof reads are unchanged: the printed LR does not show the validity.

ALTER TABLE public.agency_consignment_goods_invoices
  ADD COLUMN IF NOT EXISTS eway_valid_until TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agency_consignment_goods_invoices_valid_until_needs_ewb'
      AND conrelid = 'public.agency_consignment_goods_invoices'::regclass
  ) THEN
    ALTER TABLE public.agency_consignment_goods_invoices
      ADD CONSTRAINT agency_consignment_goods_invoices_valid_until_needs_ewb
      CHECK (eway_valid_until IS NULL OR eway_bill_number IS NOT NULL);
  END IF;
END;
$$;

-- Replaces the goods invoices of one consignment. p_invoices is a JSON array (0 to 50 items) of
-- {invoice_number, invoice_date, invoice_value, eway_bill_number, packages}. A refusal is a typed result.
CREATE OR REPLACE FUNCTION public.agency_consignment_set_goods_invoices(
  p_consignment_id uuid,
  p_invoices jsonb,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_c public.agency_consignments%ROWTYPE;
  v_item jsonb;
  v_idx integer := 0;
  v_number text;
  v_date_raw jsonb;
  v_date date;
  v_value_raw jsonb;
  v_value numeric;
  v_ewb_raw jsonb;
  v_ewb text;
  v_pk_raw jsonb;
  v_pk numeric;
  v_until_raw jsonb;
  v_until timestamptz;
  v_today date;
  v_numbers text[] := ARRAY[]::text[];
  v_ewbs text[] := ARRAY[]::text[];
  v_rows jsonb := '[]'::jsonb;
  v_saved jsonb;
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

  SELECT * INTO v_c
  FROM public.agency_consignments
  WHERE id = p_consignment_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF p_expected_revision IS NULL OR p_expected_revision <> v_c.goods_revision THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_revision', v_c.goods_revision);
  END IF;

  IF v_c.status IN ('delivered', 'receipt_confirmed', 'disputed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invoices_locked');
  END IF;

  IF p_invoices IS NULL OR jsonb_typeof(p_invoices) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', 0, 'field', 'list');
  END IF;

  IF jsonb_array_length(p_invoices) > 50 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_invoices');
  END IF;

  v_today := (now() AT TIME ZONE 'Asia/Kolkata')::date;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_invoices)
  LOOP
    v_idx := v_idx + 1;

    IF jsonb_typeof(v_item) <> 'object'
       OR EXISTS (
         SELECT 1 FROM jsonb_object_keys(v_item) k
         WHERE k NOT IN ('invoice_number', 'invoice_date', 'invoice_value', 'eway_bill_number', 'packages', 'eway_valid_until')
       ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'item');
    END IF;

    -- Invoice number: required text, trimmed, at most 40 characters.
    IF jsonb_typeof(v_item -> 'invoice_number') IS DISTINCT FROM 'string' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'invoice_number');
    END IF;
    v_number := btrim(v_item ->> 'invoice_number');
    IF v_number = '' OR char_length(v_number) > 40 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'invoice_number');
    END IF;
    IF lower(v_number) = ANY (v_numbers) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'duplicate_invoice', 'index', v_idx, 'field', 'invoice_number');
    END IF;
    v_numbers := v_numbers || lower(v_number);

    -- Invoice date: optional YYYY-MM-DD, not after today in India.
    v_date_raw := v_item -> 'invoice_date';
    v_date := NULL;
    IF v_date_raw IS NOT NULL AND jsonb_typeof(v_date_raw) <> 'null' THEN
      IF jsonb_typeof(v_date_raw) <> 'string' OR (v_date_raw #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'invoice_date');
      END IF;
      BEGIN
        v_date := (v_date_raw #>> '{}')::date;
      EXCEPTION WHEN others THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'invoice_date');
      END;
      IF v_date > v_today OR v_date < DATE '2000-01-01' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'invoice_date');
      END IF;
    END IF;

    -- Invoice value: required number in rupees, 0 to 99,99,99,99,999.99, at most 2 decimals.
    v_value_raw := v_item -> 'invoice_value';
    IF v_value_raw IS NULL OR jsonb_typeof(v_value_raw) <> 'number' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'invoice_value');
    END IF;
    v_value := (v_value_raw #>> '{}')::numeric;
    IF v_value < 0 OR v_value >= 1000000000000 OR v_value <> round(v_value, 2) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'invoice_value');
    END IF;

    -- E-way bill number: optional, 12 digits (spaces allowed in what was typed).
    v_ewb_raw := v_item -> 'eway_bill_number';
    v_ewb := NULL;
    IF v_ewb_raw IS NOT NULL AND jsonb_typeof(v_ewb_raw) <> 'null' THEN
      IF jsonb_typeof(v_ewb_raw) <> 'string' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'eway_bill_number');
      END IF;
      v_ewb := replace(v_ewb_raw #>> '{}', ' ', '');
      IF v_ewb = '' THEN
        v_ewb := NULL;
      ELSIF v_ewb !~ '^[0-9]{12}$' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'eway_bill_number');
      ELSIF v_ewb = ANY (v_ewbs) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'duplicate_eway_bill', 'index', v_idx, 'field', 'eway_bill_number');
      ELSE
        v_ewbs := v_ewbs || v_ewb;
      END IF;
    END IF;

    -- Packages: optional whole number, 1 to 99,999.
    v_pk_raw := v_item -> 'packages';
    v_pk := NULL;
    IF v_pk_raw IS NOT NULL AND jsonb_typeof(v_pk_raw) <> 'null' THEN
      IF jsonb_typeof(v_pk_raw) <> 'number' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'packages');
      END IF;
      v_pk := (v_pk_raw #>> '{}')::numeric;
      IF v_pk <> trunc(v_pk) OR v_pk < 1 OR v_pk > 99999 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'packages');
      END IF;
    END IF;

    -- #138 E-way bill valid until: optional ISO date-time with an offset, only with an e-way bill
    -- number, from 2000 up to 400 days ahead (the longest e-way bill validity is far shorter).
    v_until_raw := v_item -> 'eway_valid_until';
    v_until := NULL;
    IF v_until_raw IS NOT NULL AND jsonb_typeof(v_until_raw) <> 'null' THEN
      IF jsonb_typeof(v_until_raw) <> 'string'
         OR (v_until_raw #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'eway_valid_until');
      END IF;
      BEGIN
        v_until := (v_until_raw #>> '{}')::timestamptz;
      EXCEPTION WHEN others THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'eway_valid_until');
      END;
      IF v_ewb IS NULL OR v_until < TIMESTAMPTZ '2000-01-01 00:00+00' OR v_until > now() + INTERVAL '400 days' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_invoice', 'index', v_idx, 'field', 'eway_valid_until');
      END IF;
    END IF;

    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'position', v_idx,
      'invoice_number', v_number,
      'invoice_date', v_date,
      'invoice_value', v_value,
      'eway_bill_number', v_ewb,
      'packages', v_pk::integer,
      'eway_valid_until', v_until
    ));
  END LOOP;

  DELETE FROM public.agency_consignment_goods_invoices
  WHERE consignment_id = v_c.id AND agency_id = v_agency_id;

  INSERT INTO public.agency_consignment_goods_invoices
    (consignment_id, agency_id, position, invoice_number, invoice_date, invoice_value, eway_bill_number, packages, eway_valid_until)
  SELECT v_c.id, v_agency_id,
         (r ->> 'position')::smallint,
         r ->> 'invoice_number',
         (r ->> 'invoice_date')::date,
         (r ->> 'invoice_value')::numeric,
         r ->> 'eway_bill_number',
         (r ->> 'packages')::integer,
         (r ->> 'eway_valid_until')::timestamptz
  FROM jsonb_array_elements(v_rows) r;

  UPDATE public.agency_consignments
  SET goods_revision = goods_revision + 1
  WHERE id = v_c.id AND agency_id = v_agency_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'invoice_number', g.invoice_number,
           'invoice_date', g.invoice_date,
           'invoice_value', g.invoice_value,
           'eway_bill_number', g.eway_bill_number,
           'packages', g.packages,
           'eway_valid_until', g.eway_valid_until
         ) ORDER BY g.position), '[]'::jsonb)
  INTO v_saved
  FROM public.agency_consignment_goods_invoices g
  WHERE g.consignment_id = v_c.id AND g.agency_id = v_agency_id;

  RETURN jsonb_build_object('ok', true, 'revision', v_c.goods_revision + 1, 'invoices', v_saved);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_set_goods_invoices(uuid, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_set_goods_invoices(uuid, jsonb, integer) TO authenticated, service_role;

-- Reads one consignment's invoices and goods revision in a single statement, so the revision always
-- describes exactly the list returned. The editor opens from this read and saves against its revision.
CREATE OR REPLACE FUNCTION public.agency_consignment_goods_invoices_read(p_consignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_c public.agency_consignments%ROWTYPE;
  v_list jsonb;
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

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'invoice_number', g.invoice_number,
           'invoice_date', g.invoice_date,
           'invoice_value', g.invoice_value,
           'eway_bill_number', g.eway_bill_number,
           'packages', g.packages,
           'eway_valid_until', g.eway_valid_until
         ) ORDER BY g.position), '[]'::jsonb)
  INTO v_list
  FROM public.agency_consignment_goods_invoices g
  WHERE g.consignment_id = v_c.id AND g.agency_id = v_agency_id;

  RETURN jsonb_build_object('ok', true, 'revision', v_c.goods_revision, 'status', v_c.status, 'invoices', v_list);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_goods_invoices_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_goods_invoices_read(uuid) TO authenticated, service_role;
