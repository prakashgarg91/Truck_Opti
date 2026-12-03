-- #70 item 5 (part 1): goods invoices and e-way bill numbers on a consignment (GR/LR).
--
-- A consignment can carry several of the consignor's goods invoices, each with its own value, date,
-- package count and e-way bill number (12 digits, as issued by the NIC e-way bill portal). They print
-- on the LR and travel with the truck. Truck Opti only records the numbers here: it does not create,
-- extend or cancel e-way bills on the NIC portal.
--
-- * agency_consignment_goods_invoices: one row per invoice, read over RLS by the same scopes that read
--   consignments. No client role can write it directly.
-- * agency_consignments.goods_revision: a counter that moves on every save, so two people editing the
--   same LR cannot silently overwrite each other (the save names the revision it started from).
-- * agency_consignment_set_goods_invoices(id, invoices, expected_revision): dispatcher or fleet manager
--   (and the owner) replaces the whole list in one step while the consignment is booked, picked up or
--   in transit. Once delivered, receipt-confirmed or disputed the list is locked.
-- * agency_consignment_goods_invoices_read(id): any consignment reader gets one LR's list and its revision
--   from one snapshot; the editor opens from it, so a save never pairs an old list with a newer revision.
-- * The public tracking link does not show invoices: they stay inside the agency.
--
-- Additive only: one table, one column with a default, two functions. Nothing is dropped or rewritten.

ALTER TABLE public.agency_consignments
  ADD COLUMN IF NOT EXISTS goods_revision INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agency_consignments_goods_revision_nonneg'
      AND conrelid = 'public.agency_consignments'::regclass
  ) THEN
    ALTER TABLE public.agency_consignments
      ADD CONSTRAINT agency_consignments_goods_revision_nonneg CHECK (goods_revision >= 0);
  END IF;
END;
$$;

GRANT SELECT (goods_revision) ON public.agency_consignments TO authenticated;

CREATE TABLE IF NOT EXISTS public.agency_consignment_goods_invoices (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  consignment_id UUID NOT NULL,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 50),
  invoice_number TEXT NOT NULL CHECK (btrim(invoice_number) <> '' AND char_length(invoice_number) <= 40),
  invoice_date DATE,
  invoice_value NUMERIC(14, 2) NOT NULL CHECK (invoice_value >= 0),
  eway_bill_number TEXT CHECK (eway_bill_number IS NULL OR eway_bill_number ~ '^[0-9]{12}$'),
  packages INTEGER CHECK (packages IS NULL OR packages BETWEEN 1 AND 99999),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_consignment_goods_invoices_consignment_fk
    FOREIGN KEY (consignment_id, agency_id)
    REFERENCES public.agency_consignments (id, agency_id) ON DELETE CASCADE,
  CONSTRAINT agency_consignment_goods_invoices_position_key UNIQUE (consignment_id, position)
);

CREATE UNIQUE INDEX IF NOT EXISTS agency_consignment_goods_invoices_number_key
  ON public.agency_consignment_goods_invoices (consignment_id, lower(invoice_number));
CREATE UNIQUE INDEX IF NOT EXISTS agency_consignment_goods_invoices_ewb_key
  ON public.agency_consignment_goods_invoices (consignment_id, eway_bill_number)
  WHERE eway_bill_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS agency_consignment_goods_invoices_by_agency
  ON public.agency_consignment_goods_invoices (agency_id);

ALTER TABLE public.agency_consignment_goods_invoices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_consignment_goods_invoices_select ON public.agency_consignment_goods_invoices;
CREATE POLICY agency_consignment_goods_invoices_select ON public.agency_consignment_goods_invoices
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[])));

REVOKE ALL ON public.agency_consignment_goods_invoices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_consignment_goods_invoices TO authenticated;
GRANT ALL ON public.agency_consignment_goods_invoices TO service_role;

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
         WHERE k NOT IN ('invoice_number', 'invoice_date', 'invoice_value', 'eway_bill_number', 'packages')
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

    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'position', v_idx,
      'invoice_number', v_number,
      'invoice_date', v_date,
      'invoice_value', v_value,
      'eway_bill_number', v_ewb,
      'packages', v_pk::integer
    ));
  END LOOP;

  DELETE FROM public.agency_consignment_goods_invoices
  WHERE consignment_id = v_c.id AND agency_id = v_agency_id;

  INSERT INTO public.agency_consignment_goods_invoices
    (consignment_id, agency_id, position, invoice_number, invoice_date, invoice_value, eway_bill_number, packages)
  SELECT v_c.id, v_agency_id,
         (r ->> 'position')::smallint,
         r ->> 'invoice_number',
         (r ->> 'invoice_date')::date,
         (r ->> 'invoice_value')::numeric,
         r ->> 'eway_bill_number',
         (r ->> 'packages')::integer
  FROM jsonb_array_elements(v_rows) r;

  UPDATE public.agency_consignments
  SET goods_revision = goods_revision + 1
  WHERE id = v_c.id AND agency_id = v_agency_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'invoice_number', g.invoice_number,
           'invoice_date', g.invoice_date,
           'invoice_value', g.invoice_value,
           'eway_bill_number', g.eway_bill_number,
           'packages', g.packages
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
           'packages', g.packages
         ) ORDER BY g.position), '[]'::jsonb)
  INTO v_list
  FROM public.agency_consignment_goods_invoices g
  WHERE g.consignment_id = v_c.id AND g.agency_id = v_agency_id;

  RETURN jsonb_build_object('ok', true, 'revision', v_c.goods_revision, 'status', v_c.status, 'invoices', v_list);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_goods_invoices_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_goods_invoices_read(uuid) TO authenticated, service_role;
