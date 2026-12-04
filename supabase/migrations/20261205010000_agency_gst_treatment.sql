-- Issue #71: GTA (goods transport agency) GST treatment, confirmed once per agency before any invoice is finalised.
--
-- Owner decision (delegate, Opus): three treatments for GTA freight, the default pre-selected is 'rcm_5':
--   rcm_5               5% payable by the recipient under reverse charge (Notification 13/2017-CT(R)). No GST line.
--   forward_5_no_itc   5% charged by the agency, input tax credit not claimed by the agency (GST 5% scheme).
--   forward_18_itc      18% charged by the agency, input tax credit available (regular scheme).
-- SAC 9965 is the default service code. An agency must confirm its treatment once (stamped with the user and the
-- time) before agency_invoice_issue will finalise an invoice. Drafts are not stored by the server: the form is
-- prepared on the client and nothing is written until the issue command runs, so a draft needs no confirmation.
--
-- Contents:
--   1. transport_agencies: gst_treatment, sac_code, gst_treatment_confirmed_at, gst_treatment_confirmed_by.
--   2. agency_gst_treatment_guard (the row guard of 20261040000000, copied whole) also protects the four new
--      columns from direct client writes. Only the SECURITY DEFINER command below writes them.
--   3. agency_gst_treatment_confirm(p_treatment, p_sac_code): owner and finance scope only; typed refusals.
--   4. agency_gst_treatment_read(): owner and finance scope; the GSTIN and treatment shown on the invoices page.
--   5. agency_invoices: supplier_gstin, sac_code, gst_treatment, stamped at issue, so a printed invoice shows the
--      treatment that applied when it was issued (nullable: invoices issued before this migration have none).
--   6. agency_invoice_issue: the 20261042000000_invoice_consignment_link.sql definition copied whole, plus ONE gate
--      right after the subscription write guard: an unconfirmed agency is refused with gst_treatment_not_confirmed
--      before any other rule, before the idempotency replay and before any number is consumed.
--
-- Additive except item 6, which is CREATE OR REPLACE with the same 9-argument signature and grants.

-- ---------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.transport_agencies
  ADD COLUMN IF NOT EXISTS gst_treatment TEXT NOT NULL DEFAULT 'rcm_5',
  ADD COLUMN IF NOT EXISTS sac_code TEXT NOT NULL DEFAULT '9965',
  ADD COLUMN IF NOT EXISTS gst_treatment_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS gst_treatment_confirmed_by UUID REFERENCES auth.users (id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.transport_agencies'::regclass AND conname = 'transport_agencies_gst_treatment_chk'
  ) THEN
    ALTER TABLE public.transport_agencies
      ADD CONSTRAINT transport_agencies_gst_treatment_chk
      CHECK (gst_treatment IN ('rcm_5', 'forward_5_no_itc', 'forward_18_itc'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.transport_agencies'::regclass AND conname = 'transport_agencies_sac_code_chk'
  ) THEN
    ALTER TABLE public.transport_agencies
      ADD CONSTRAINT transport_agencies_sac_code_chk
      CHECK (sac_code ~ '^[0-9]{4,8}$');
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Row guard: the 20261040000000 guard, copied whole, plus the four GST columns
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_transport_agency_rows()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR public.is_admin_user() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    NEW.rejection_reason := NULL;
    NEW.rating := 0;
    NEW.total_jobs := 0;
    -- GST treatment is confirmed only through agency_gst_treatment_confirm (issue #71).
    NEW.gst_treatment := 'rcm_5';
    NEW.sac_code := '9965';
    NEW.gst_treatment_confirmed_at := NULL;
    NEW.gst_treatment_confirmed_by := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An agency cannot be deleted directly' USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason
     OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.total_jobs IS DISTINCT FROM OLD.total_jobs
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Agency approval and statistics fields are managed by the platform' USING ERRCODE = '42501';
  END IF;

  IF NEW.gst_treatment IS DISTINCT FROM OLD.gst_treatment
     OR NEW.sac_code IS DISTINCT FROM OLD.sac_code
     OR NEW.gst_treatment_confirmed_at IS DISTINCT FROM OLD.gst_treatment_confirmed_at
     OR NEW.gst_treatment_confirmed_by IS DISTINCT FROM OLD.gst_treatment_confirmed_by THEN
    RAISE EXCEPTION 'The GST treatment is confirmed through the GST treatment command' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_transport_agency_rows() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_transport_agencies_row_guard ON public.transport_agencies;
CREATE TRIGGER trg_transport_agencies_row_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.transport_agencies
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_transport_agency_rows();

-- ---------------------------------------------------------------------------
-- 3. Confirm (owner and finance scope). Re-confirming with another treatment re-stamps the acknowledgement.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_gst_treatment_confirm(
  p_treatment text,
  p_sac_code text DEFAULT '9965'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_treatment text := btrim(coalesce(p_treatment, ''));
  v_sac text := btrim(coalesce(p_sac_code, ''));
  v_confirmed_at timestamptz;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_treatment NOT IN ('rcm_5', 'forward_5_no_itc', 'forward_18_itc') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_treatment');
  END IF;

  IF v_sac !~ '^[0-9]{4,8}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_sac_code');
  END IF;

  PERFORM 1 FROM public.transport_agencies WHERE id = v_agency_id FOR UPDATE;

  UPDATE public.transport_agencies
  SET gst_treatment = v_treatment,
      sac_code = v_sac,
      gst_treatment_confirmed_at = now(),
      gst_treatment_confirmed_by = auth.uid()
  WHERE id = v_agency_id
  RETURNING gst_treatment_confirmed_at INTO v_confirmed_at;

  RETURN jsonb_build_object(
    'ok', true,
    'gst_treatment', v_treatment,
    'sac_code', v_sac,
    'confirmed_at', v_confirmed_at
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Read (owner and finance scope)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_gst_treatment_read()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_row public.transport_agencies%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  SELECT * INTO v_row FROM public.transport_agencies WHERE id = v_agency_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'legal_name', v_row.company_name,
    'gstin', v_row.gstin,
    'state', v_row.state,
    'gst_treatment', v_row.gst_treatment,
    'sac_code', v_row.sac_code,
    'confirmed', v_row.gst_treatment_confirmed_at IS NOT NULL,
    'confirmed_at', v_row.gst_treatment_confirmed_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_gst_treatment_confirm(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_gst_treatment_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_gst_treatment_confirm(text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_gst_treatment_read() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Stamp the treatment on each invoice at issue
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_invoices
  ADD COLUMN IF NOT EXISTS supplier_gstin TEXT,
  ADD COLUMN IF NOT EXISTS sac_code TEXT,
  ADD COLUMN IF NOT EXISTS gst_treatment TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'public.agency_invoices'::regclass AND conname = 'agency_invoices_gst_treatment_chk'
  ) THEN
    ALTER TABLE public.agency_invoices
      ADD CONSTRAINT agency_invoices_gst_treatment_chk
      CHECK (gst_treatment IS NULL OR gst_treatment IN ('rcm_5', 'forward_5_no_itc', 'forward_18_itc'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'public.agency_invoices'::regclass AND conname = 'agency_invoices_sac_code_chk'
  ) THEN
    ALTER TABLE public.agency_invoices
      ADD CONSTRAINT agency_invoices_sac_code_chk
      CHECK (sac_code IS NULL OR sac_code ~ '^[0-9]{4,8}$');
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. agency_invoice_issue: 20261042000000_invoice_consignment_link.sql copied whole, plus the GST gate and stamping
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_invoice_issue(
  p_client_id uuid,
  p_lines jsonb,
  p_supplier_state text,
  p_place_of_supply_state text,
  p_gst_rate_pct integer,
  p_reverse_charge boolean,
  p_round_off boolean,
  p_idempotency_key text,
  p_consignment_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_max_lines CONSTANT integer := 100;
  c_max_qty CONSTANT numeric := 1000000000;
  c_max_rate CONSTANT bigint := 1000000000000;
  c_max_amount CONSTANT numeric := 10000000000000;
  v_agency_id uuid;
  v_key text;
  v_hash text;
  v_existing public.agency_invoices%ROWTYPE;
  v_billed public.agency_invoices%ROWTYPE;
  v_count integer;
  v_problems jsonb := '[]'::jsonb;
  v_supplier text;
  v_place text;
  v_rc boolean;
  v_ro boolean;
  v_descs text[] := ARRAY[]::text[];
  v_qtys numeric[] := ARRAY[]::numeric[];
  v_rates bigint[] := ARRAY[]::bigint[];
  v_amts bigint[] := ARRAY[]::bigint[];
  v_desc text;
  v_qty numeric;
  v_rate bigint;
  v_amt numeric;
  v_bad boolean;
  v_subtotal bigint := 0;
  v_cgst bigint := 0;
  v_sgst bigint := 0;
  v_igst bigint := 0;
  v_pre_total bigint;
  v_total bigint;
  v_round bigint := 0;
  v_fy text;
  v_seq integer;
  v_number text;
  v_invoice uuid;
  v_ist_today date;
  v_start_year integer;
  v_gst_confirmed_at timestamptz;
  v_supplier_gstin text;
  v_sac_code text;
  v_gst_treatment text;
  i integer;
  l jsonb;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  -- Subscription write guard (rulings B 1): after scope resolution, before any other check or write.
  PERFORM public.agency_subscription_assert(v_agency_id, 'settle', 0);

  -- GST treatment gate (issue #71): an invoice is finalised only after the agency has confirmed its GST
  -- treatment. Refused before the replay answer and before any number is consumed. Drafts never reach here.
  SELECT a.gst_treatment_confirmed_at, a.gstin, a.sac_code, a.gst_treatment
    INTO v_gst_confirmed_at, v_supplier_gstin, v_sac_code, v_gst_treatment
  FROM public.transport_agencies a
  WHERE a.id = v_agency_id;

  IF v_gst_confirmed_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'gst_treatment_not_confirmed');
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_supplier := btrim(coalesce(p_supplier_state, ''));
  v_place := btrim(coalesce(p_place_of_supply_state, ''));
  v_rc := coalesce(p_reverse_charge, false);
  v_ro := coalesce(p_round_off, false);

  -- Serialise issuing per agency: the number sequence and the replay check cannot race.
  PERFORM pg_advisory_xact_lock(hashtextextended('agency_invoice_issue:' || v_agency_id::text, 0));

  -- The consignment joins the request hash only when one is given, so the hash of a consignment-less request
  -- is byte-identical to the pre-link formula and old replays keep matching.
  v_hash := md5((jsonb_build_object(
    'client', p_client_id, 'lines', p_lines, 'supplier', v_supplier, 'place', v_place,
    'rate', p_gst_rate_pct, 'rc', v_rc, 'ro', v_ro
  ) || CASE WHEN p_consignment_id IS NULL THEN '{}'::jsonb
            ELSE jsonb_build_object('consignment', p_consignment_id) END)::text);

  -- Replay of the same request, answered before any other rule.
  SELECT * INTO v_existing
  FROM public.agency_invoices
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.request_hash IS NOT NULL AND v_existing.request_hash = v_hash THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'invoice_id', v_existing.id,
                                'invoice_number', v_existing.invoice_number);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_lines');
  END IF;
  v_count := jsonb_array_length(p_lines);
  IF v_count > c_max_lines THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_lines');
  END IF;

  IF p_gst_rate_pct IS NULL OR p_gst_rate_pct NOT IN (0, 5, 12, 18) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_gst_rate');
  END IF;

  IF v_supplier !~ '^(0[1-9]|[12][0-9]|3[0-8])$' OR v_place !~ '^(0[1-9]|[12][0-9]|3[0-8])$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_state_code');
  END IF;

  IF p_client_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.agency_client_agreements c WHERE c.id = p_client_id AND c.agency_id = v_agency_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'client_not_found');
  END IF;

  -- Optional link to the consignment (GR) this invoice bills. A foreign and a random id answer identically.
  IF p_consignment_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.agency_consignments g WHERE g.id = p_consignment_id AND g.agency_id = v_agency_id
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'consignment_not_found');
    END IF;
    SELECT * INTO v_billed
    FROM public.agency_invoices i
    WHERE i.agency_id = v_agency_id AND i.consignment_id = p_consignment_id AND i.status <> 'cancelled'
    ORDER BY i.created_at, i.id
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'consignment_already_invoiced',
                                'invoice_id', v_billed.id, 'invoice_number', v_billed.invoice_number);
    END IF;
  END IF;

  -- Validate and price every line; the caller's own amounts are never read.
  FOR i IN 0 .. v_count - 1 LOOP
    l := p_lines -> i;
    v_bad := false;
    v_desc := NULL;
    v_qty := NULL;
    v_rate := NULL;

    IF jsonb_typeof(l) <> 'object' THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Line is not an object.');
      CONTINUE;
    END IF;

    IF jsonb_typeof(l -> 'description') = 'string' THEN
      v_desc := btrim(l ->> 'description');
    END IF;
    IF v_desc IS NULL OR v_desc = '' OR char_length(v_desc) > 500 THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Description is required (max 500 characters).');
      v_bad := true;
    END IF;

    IF jsonb_typeof(l -> 'quantity') = 'number' THEN
      v_qty := (l ->> 'quantity')::numeric;
    END IF;
    IF v_qty IS NULL OR v_qty <= 0 OR v_qty > c_max_qty THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Quantity must be greater than zero.');
      v_bad := true;
    END IF;

    IF jsonb_typeof(l -> 'rate_paise') = 'number' AND (l ->> 'rate_paise') ~ '^-?[0-9]{1,18}$' THEN
      v_rate := (l ->> 'rate_paise')::bigint;
    END IF;
    IF v_rate IS NULL OR v_rate < 0 OR v_rate > c_max_rate THEN
      v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Rate must be whole paise, zero or more.');
      v_bad := true;
    END IF;

    IF NOT v_bad THEN
      -- numeric round() rounds half away from zero; both factors are positive, so this is half-up.
      v_amt := round(v_qty * v_rate::numeric, 0);
      IF v_amt > c_max_amount THEN
        v_problems := v_problems || jsonb_build_object('index', i, 'message', 'Line amount is too large.');
      ELSE
        v_descs := v_descs || v_desc;
        v_qtys := v_qtys || v_qty;
        v_rates := v_rates || v_rate;
        v_amts := v_amts || v_amt::bigint;
        v_subtotal := v_subtotal + v_amt::bigint;
      END IF;
    END IF;
  END LOOP;

  IF jsonb_array_length(v_problems) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_line', 'problems', v_problems);
  END IF;

  IF v_subtotal <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_total');
  END IF;

  -- GST in whole paise, half-up. Intra-state: CGST = SGST = half the rate, each rounded half-up
  -- (the round-off absorbs any difference); inter-state: IGST at the full rate. Reverse charge: no tax.
  IF NOT v_rc AND p_gst_rate_pct > 0 THEN
    IF v_supplier = v_place THEN
      v_cgst := (v_subtotal * p_gst_rate_pct + 100) / 200;
      v_sgst := v_cgst;
    ELSE
      v_igst := (v_subtotal * p_gst_rate_pct + 50) / 100;
    END IF;
  END IF;

  v_pre_total := v_subtotal + v_cgst + v_sgst + v_igst;
  IF v_ro THEN
    v_total := ((v_pre_total + 50) / 100) * 100;
    v_round := v_total - v_pre_total;
  ELSE
    v_total := v_pre_total;
  END IF;

  -- Indian financial year (April to March) on the Indian calendar date.
  v_ist_today := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_start_year := CASE WHEN extract(month FROM v_ist_today) >= 4
                       THEN extract(year FROM v_ist_today)::integer
                       ELSE extract(year FROM v_ist_today)::integer - 1 END;
  v_fy := v_start_year::text || '-' || lpad(((v_start_year + 1) % 100)::text, 2, '0');

  -- Reached only after every refusal above, so a refused issue never consumes a number.
  INSERT INTO public.agency_invoice_sequences AS s (agency_id, fy, last_seq)
  VALUES (v_agency_id, v_fy, 1)
  ON CONFLICT (agency_id, fy) DO UPDATE SET last_seq = s.last_seq + 1
  RETURNING s.last_seq INTO v_seq;

  v_number := 'INV/' || v_fy || '/' || lpad(v_seq::text, 6, '0');

  INSERT INTO public.agency_invoices (
    agency_id, client_id, invoice_number, status, supplier_state_code, place_of_supply_state_code,
    gst_rate_pct, reverse_charge, subtotal_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise,
    total_paise, paid_paise, version, idempotency_key, request_hash, created_by, consignment_id,
    supplier_gstin, sac_code, gst_treatment
  )
  VALUES (
    v_agency_id, p_client_id, v_number, 'issued', v_supplier, v_place,
    p_gst_rate_pct, v_rc, v_subtotal, v_cgst, v_sgst, v_igst, v_round,
    v_total, 0, 1, v_key, v_hash, auth.uid(), p_consignment_id,
    v_supplier_gstin, v_sac_code, v_gst_treatment
  )
  RETURNING id INTO v_invoice;

  FOR i IN 1 .. array_length(v_descs, 1) LOOP
    INSERT INTO public.agency_invoice_lines (invoice_id, line_no, description, quantity, rate_paise, amount_paise)
    VALUES (v_invoice, i, v_descs[i], v_qtys[i], v_rates[i], v_amts[i]);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'invoice_id', v_invoice, 'invoice_number', v_number);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_invoice_issue(uuid, jsonb, text, text, integer, boolean, boolean, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_invoice_issue(uuid, jsonb, text, text, integer, boolean, boolean, text, uuid) TO authenticated, service_role;
