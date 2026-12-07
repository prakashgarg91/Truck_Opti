-- MONEY-3: an agency with no GSTIN cannot charge GST.
--
-- A person not registered for GST may not collect tax (s.32 CGST Act), and its clients cannot claim input tax credit
-- on such an invoice. agency_gst_treatment_confirm checked only the treatment and the SAC, so an agency with no GSTIN
-- could confirm forward charge (5% or 18%) and agency_invoice_issue then charged that tax with supplier_gstin NULL.
--
-- Contents:
--   1. agency_gst_treatment_confirm: the 20261205010000_agency_gst_treatment.sql definition copied whole. One new
--      refusal, gstin_required_for_forward_charge, for forward_5_no_itc / forward_18_itc when the agency GSTIN is
--      empty (NULL or blank), read under the agency row lock. Reverse charge (rcm_5) is unchanged.
--   2. agency_invoice_issue: the 20261210030000_invoice_number_16_chars.sql definition copied whole. One new refusal,
--      gstin_required_for_forward_charge, when the agency's treatment is forward charge and its GSTIN is empty
--      (a forward treatment confirmed before this migration, or a GSTIN removed after confirming). It comes after
--      the replay answer and before any line check or number, so a refused issue writes nothing and uses no number.
-- Same signatures, SECURITY DEFINER, search_path, caller checks, grants and every other refusal and answer.
-- Additive only: two CREATE OR REPLACE; no table, column or data change.

-- ---------------------------------------------------------------------------
-- 1. agency_gst_treatment_confirm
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

  -- MONEY-3: only a GST-registered agency may charge GST on its own invoice (forward charge). Read under the row lock.
  IF v_treatment IN ('forward_5_no_itc', 'forward_18_itc') AND NOT EXISTS (
    SELECT 1 FROM public.transport_agencies a
    WHERE a.id = v_agency_id AND nullif(btrim(coalesce(a.gstin, '')), '') IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'gstin_required_for_forward_charge');
  END IF;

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

REVOKE ALL ON FUNCTION public.agency_gst_treatment_confirm(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_gst_treatment_confirm(text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. agency_invoice_issue: 20261210030000_invoice_number_16_chars.sql copied whole, plus the MONEY-3 refusal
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
  v_client_gstin text;
  v_rate_pct integer;
  v_reverse boolean;
  v_override jsonb := NULL;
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

  -- MONEY-3: an agency with no GSTIN may not collect GST (s.32 CGST Act), so a forward-charge treatment cannot reach
  -- an invoice. Refused after the replay answer (an invoice issued earlier still replays) and before any number is
  -- consumed. Reverse charge stays open: the client pays that tax.
  IF v_gst_treatment IN ('forward_5_no_itc', 'forward_18_itc') AND nullif(btrim(coalesce(v_supplier_gstin, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'gstin_required_for_forward_charge');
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

  -- GST derivation (issue #71 follow-up). The rate and reverse-charge flag come from the agency's confirmed
  -- treatment and the client's GSTIN, never from the caller. A caller value that differs is overridden and kept
  -- on the invoice in gst_client_override, so the stored invoice shows what was charged and what was asked for.
  -- The same client GSTIN is stored on the invoice as recipient_gstin (issue #92), with recipient_gstin_recorded =
  -- true even when it is NULL, so later edits to the client record do not change how this invoice is reported.
  SELECT nullif(btrim(coalesce(c.client_gstin, '')), '') INTO v_client_gstin
  FROM public.agency_client_agreements c
  WHERE c.id = p_client_id AND c.agency_id = v_agency_id;

  IF v_client_gstin IS NULL THEN
    -- Unregistered consignee: no GST on the line, whatever the treatment.
    v_rate_pct := 0;
    v_reverse := false;
  ELSIF v_gst_treatment = 'rcm_5' THEN
    v_rate_pct := 5;
    v_reverse := true;
  ELSIF v_gst_treatment = 'forward_5_no_itc' THEN
    v_rate_pct := 5;
    v_reverse := false;
  ELSIF v_gst_treatment = 'forward_18_itc' THEN
    v_rate_pct := 18;
    v_reverse := false;
  ELSE
    RAISE EXCEPTION 'Unknown GST treatment on the agency: %', v_gst_treatment USING ERRCODE = '22023';
  END IF;

  IF p_gst_rate_pct <> v_rate_pct OR v_rc <> v_reverse THEN
    v_override := jsonb_build_object('rate_pct', p_gst_rate_pct, 'reverse_charge', v_rc);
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
  -- The rate is the derived one (v_rate_pct), never the caller's.
  IF NOT v_reverse AND v_rate_pct > 0 THEN
    IF v_supplier = v_place THEN
      v_cgst := (v_subtotal * v_rate_pct + 100) / 200;
      v_sgst := v_cgst;
    ELSE
      v_igst := (v_subtotal * v_rate_pct + 50) / 100;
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

  -- MONEY-1 (CGST Rule 46(b)): at most 16 characters, letters, digits, '-' and '/' only. The sequence stays keyed
  -- by the long FY above, so the series continues from numbers issued before 20261210030000; only the printed
  -- FY is short ('26-27'). lpad truncates longer input, so a 7-digit sequence is refused, never cut.
  IF v_seq > 999999 THEN
    RAISE EXCEPTION 'invoice_number_exhausted: all 999999 freight invoice numbers of FY % are used for this agency', v_fy
      USING ERRCODE = 'P0001',
            HINT = 'A GST invoice number may have at most 16 characters (CGST Rule 46(b)); a new invoice series is needed.';
  END IF;

  v_number := 'INV/' || lpad((v_start_year % 100)::text, 2, '0') || '-' || lpad(((v_start_year + 1) % 100)::text, 2, '0')
              || '/' || lpad(v_seq::text, 6, '0');

  IF v_number !~ '^[A-Za-z0-9/-]{1,16}$' THEN
    RAISE EXCEPTION 'invoice_number_invalid: % breaks CGST Rule 46(b) (at most 16 characters: letters, digits, - and /)', v_number
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.agency_invoices (
    agency_id, client_id, invoice_number, status, supplier_state_code, place_of_supply_state_code,
    gst_rate_pct, reverse_charge, subtotal_paise, cgst_paise, sgst_paise, igst_paise, round_off_paise,
    total_paise, paid_paise, version, idempotency_key, request_hash, created_by, consignment_id,
    supplier_gstin, sac_code, gst_treatment, gst_client_override, recipient_gstin, recipient_gstin_recorded
  )
  VALUES (
    v_agency_id, p_client_id, v_number, 'issued', v_supplier, v_place,
    v_rate_pct, v_reverse, v_subtotal, v_cgst, v_sgst, v_igst, v_round,
    v_total, 0, 1, v_key, v_hash, auth.uid(), p_consignment_id,
    v_supplier_gstin, v_sac_code, v_gst_treatment, v_override, v_client_gstin, true
  )
  RETURNING id INTO v_invoice;

  FOR i IN 1 .. array_length(v_descs, 1) LOOP
    INSERT INTO public.agency_invoice_lines (invoice_id, line_no, description, quantity, rate_paise, amount_paise)
    VALUES (v_invoice, i, v_descs[i], v_qtys[i], v_rates[i], v_amts[i]);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'invoice_id', v_invoice, 'invoice_number', v_number,
                            'gst_rate_pct', v_rate_pct, 'reverse_charge', v_reverse,
                            'gst_overridden', v_override IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_invoice_issue(uuid, jsonb, text, text, integer, boolean, boolean, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_invoice_issue(uuid, jsonb, text, text, integer, boolean, boolean, text, uuid) TO authenticated, service_role;
