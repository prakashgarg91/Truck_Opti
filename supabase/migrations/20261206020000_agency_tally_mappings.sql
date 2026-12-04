-- Tally / Busy voucher export (issue #71): per-agency export mapping and per-client party ledger overrides.
--
-- Owner decision (delegate, Opus): the export maps every invoice to one Sales voucher. The mapping holds the names
-- of the Tally company and the ledgers the vouchers post to, all editable. The defaults are Tally's usual names.
--   - voucher type is a per-agency setting (default 'Sales');
--   - the voucher number is the invoice number, the date is the invoice issue date, the narration is 'Freight <GR nos>';
--   - the party ledger is the client's legal name exactly as printed on the invoice, under the party group
--     (default 'Sundry Debtors'); a per-client override can name a different Tally ledger or give a trade name;
--   - the importer never creates masters unless create_missing_masters is on (default off).
-- Writes happen ONLY through agency_tally_mapping_save (SECURITY DEFINER, scope 'finance'; owner always allowed).
-- Clients have no direct write grant; the tables are read through RLS for the finance scope.
--
-- Text is stored as typed (trimmed, length-checked, no control characters). XML escaping happens at export time in
-- frontend/src/lib/tallyExport.ts, never in SQL.
--
-- Contents:
--   1. agency_tally_mappings: one row per agency (defaults for every field).
--   2. agency_tally_client_overrides: optional Tally ledger name and trade name per client.
--   3. RLS (finance scope read) and grants.
--   4. agency_tally_mapping_save(p_mapping, p_overrides): validates everything before any write, then replaces the
--      mapping and the override set in one transaction.

-- ---------------------------------------------------------------------------
-- 1. Mapping
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_tally_mappings (
  agency_id UUID PRIMARY KEY REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  tally_company_name TEXT NOT NULL DEFAULT ''
    CHECK (char_length(tally_company_name) <= 200 AND tally_company_name !~ '[[:cntrl:]]'),
  voucher_type_name TEXT NOT NULL DEFAULT 'Sales'
    CHECK (btrim(voucher_type_name) <> '' AND char_length(voucher_type_name) <= 100 AND voucher_type_name !~ '[[:cntrl:]]'),
  income_ledger TEXT NOT NULL DEFAULT 'Freight Income'
    CHECK (btrim(income_ledger) <> '' AND char_length(income_ledger) <= 100 AND income_ledger !~ '[[:cntrl:]]'),
  igst_ledger TEXT NOT NULL DEFAULT 'Output IGST'
    CHECK (btrim(igst_ledger) <> '' AND char_length(igst_ledger) <= 100 AND igst_ledger !~ '[[:cntrl:]]'),
  cgst_ledger TEXT NOT NULL DEFAULT 'Output CGST'
    CHECK (btrim(cgst_ledger) <> '' AND char_length(cgst_ledger) <= 100 AND cgst_ledger !~ '[[:cntrl:]]'),
  sgst_ledger TEXT NOT NULL DEFAULT 'Output SGST'
    CHECK (btrim(sgst_ledger) <> '' AND char_length(sgst_ledger) <= 100 AND sgst_ledger !~ '[[:cntrl:]]'),
  tds_ledger TEXT NOT NULL DEFAULT 'TDS Receivable'
    CHECK (btrim(tds_ledger) <> '' AND char_length(tds_ledger) <= 100 AND tds_ledger !~ '[[:cntrl:]]'),
  round_off_ledger TEXT NOT NULL DEFAULT 'Round Off'
    CHECK (btrim(round_off_ledger) <> '' AND char_length(round_off_ledger) <= 100 AND round_off_ledger !~ '[[:cntrl:]]'),
  party_group TEXT NOT NULL DEFAULT 'Sundry Debtors'
    CHECK (btrim(party_group) <> '' AND char_length(party_group) <= 100 AND party_group !~ '[[:cntrl:]]'),
  party_name_source TEXT NOT NULL DEFAULT 'legal' CHECK (party_name_source IN ('legal', 'trade')),
  date_format TEXT NOT NULL DEFAULT 'YYYYMMDD' CHECK (date_format IN ('YYYYMMDD', 'DD-MM-YYYY')),
  include_narration BOOLEAN NOT NULL DEFAULT TRUE,
  create_missing_masters BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 2. Per-client overrides (the client must belong to the same agency)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_tally_client_overrides (
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  client_id UUID NOT NULL,
  party_ledger_name TEXT
    CHECK (party_ledger_name IS NULL OR (btrim(party_ledger_name) <> '' AND char_length(party_ledger_name) <= 100 AND party_ledger_name !~ '[[:cntrl:]]')),
  trade_name TEXT
    CHECK (trade_name IS NULL OR (btrim(trade_name) <> '' AND char_length(trade_name) <= 100 AND trade_name !~ '[[:cntrl:]]')),
  updated_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (agency_id, client_id),
  CONSTRAINT agency_tally_client_overrides_client_fk
    FOREIGN KEY (client_id, agency_id)
    REFERENCES public.agency_client_agreements (id, agency_id) ON DELETE CASCADE,
  CONSTRAINT agency_tally_client_overrides_some_name
    CHECK (party_ledger_name IS NOT NULL OR trade_name IS NOT NULL)
);

-- ---------------------------------------------------------------------------
-- 3. RLS and grants: finance scope (and the owner, through the helper) reads; writes only through the RPC
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_tally_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_tally_client_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_tally_mappings_select ON public.agency_tally_mappings;
CREATE POLICY agency_tally_mappings_select ON public.agency_tally_mappings
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])));

DROP POLICY IF EXISTS agency_tally_client_overrides_select ON public.agency_tally_client_overrides;
CREATE POLICY agency_tally_client_overrides_select ON public.agency_tally_client_overrides
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])));

REVOKE ALL ON public.agency_tally_mappings, public.agency_tally_client_overrides FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_tally_mappings, public.agency_tally_client_overrides TO authenticated;
GRANT ALL ON public.agency_tally_mappings, public.agency_tally_client_overrides TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Save (owner and finance scope). Every refusal is returned before the first write.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_tally_mapping_save(
  p_mapping jsonb,
  p_overrides jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_max_overrides CONSTANT integer := 1000;
  v_agency_id uuid;
  v_field text;
  v_val text;
  v_max integer;
  v_clean jsonb := '{}'::jsonb;
  v_source text;
  v_date text;
  v_count integer;
  v_i integer;
  r jsonb;
  v_cid_text text;
  v_cid uuid;
  v_party text;
  v_trade text;
  v_ids uuid[] := ARRAY[]::uuid[];
  v_parties text[] := ARRAY[]::text[];
  v_trades text[] := ARRAY[]::text[];
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF p_mapping IS NULL OR jsonb_typeof(p_mapping) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mapping', 'field', 'mapping');
  END IF;

  -- Text fields. The company name may be blank until it is set; every ledger name is required.
  FOREACH v_field IN ARRAY ARRAY['tally_company_name', 'voucher_type_name', 'income_ledger', 'igst_ledger', 'cgst_ledger',
                                 'sgst_ledger', 'tds_ledger', 'round_off_ledger', 'party_group'] LOOP
    v_val := btrim(coalesce(p_mapping ->> v_field, ''));
    v_max := CASE WHEN v_field = 'tally_company_name' THEN 200
                  WHEN v_field = 'voucher_type_name' THEN 100 ELSE 100 END;
    IF char_length(v_val) > v_max OR v_val ~ '[[:cntrl:]]'
       OR (v_val = '' AND v_field <> 'tally_company_name') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_mapping', 'field', v_field);
    END IF;
    v_clean := v_clean || jsonb_build_object(v_field, v_val);
  END LOOP;

  -- Six ledger roles must name six different ledgers (Tally ledger names are case-insensitive).
  IF (SELECT count(DISTINCT lower(x))
        FROM unnest(ARRAY[v_clean ->> 'income_ledger', v_clean ->> 'igst_ledger', v_clean ->> 'cgst_ledger',
                          v_clean ->> 'sgst_ledger', v_clean ->> 'tds_ledger', v_clean ->> 'round_off_ledger']) AS x) <> 6 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_ledger');
  END IF;

  v_source := lower(btrim(coalesce(p_mapping ->> 'party_name_source', '')));
  IF v_source NOT IN ('legal', 'trade') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mapping', 'field', 'party_name_source');
  END IF;

  v_date := btrim(coalesce(p_mapping ->> 'date_format', ''));
  IF v_date NOT IN ('YYYYMMDD', 'DD-MM-YYYY') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mapping', 'field', 'date_format');
  END IF;

  IF jsonb_typeof(p_mapping -> 'include_narration') IS DISTINCT FROM 'boolean' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mapping', 'field', 'include_narration');
  END IF;
  IF jsonb_typeof(p_mapping -> 'create_missing_masters') IS DISTINCT FROM 'boolean' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mapping', 'field', 'create_missing_masters');
  END IF;

  -- Overrides: an array of { client_id, party_ledger_name?, trade_name? }. Empty rows are skipped.
  IF p_overrides IS NULL OR jsonb_typeof(p_overrides) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_override');
  END IF;
  v_count := jsonb_array_length(p_overrides);
  IF v_count > c_max_overrides THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_overrides');
  END IF;

  FOR v_i IN 0 .. v_count - 1 LOOP
    r := p_overrides -> v_i;
    IF jsonb_typeof(r) <> 'object' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_override', 'index', v_i);
    END IF;

    v_party := nullif(btrim(coalesce(r ->> 'party_ledger_name', '')), '');
    v_trade := nullif(btrim(coalesce(r ->> 'trade_name', '')), '');
    IF v_party IS NULL AND v_trade IS NULL THEN
      CONTINUE;
    END IF;

    v_cid_text := lower(btrim(coalesce(r ->> 'client_id', '')));
    IF v_cid_text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_override', 'index', v_i);
    END IF;
    v_cid := v_cid_text::uuid;

    IF (v_party IS NOT NULL AND (char_length(v_party) > 100 OR v_party ~ '[[:cntrl:]]'))
       OR (v_trade IS NOT NULL AND (char_length(v_trade) > 100 OR v_trade ~ '[[:cntrl:]]')) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_override', 'index', v_i);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.agency_client_agreements c WHERE c.id = v_cid AND c.agency_id = v_agency_id
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'client_not_found', 'index', v_i);
    END IF;

    IF v_cid = ANY (v_ids) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'duplicate_client', 'index', v_i);
    END IF;

    v_ids := v_ids || v_cid;
    v_parties := v_parties || v_party;
    v_trades := v_trades || v_trade;
  END LOOP;

  -- Every refusal is above this line. The writes below run in this one transaction.
  INSERT INTO public.agency_tally_mappings AS m (
    agency_id, tally_company_name, voucher_type_name, income_ledger, igst_ledger, cgst_ledger, sgst_ledger,
    tds_ledger, round_off_ledger, party_group, party_name_source, date_format, include_narration,
    create_missing_masters, updated_by, updated_at
  )
  VALUES (
    v_agency_id, v_clean ->> 'tally_company_name', v_clean ->> 'voucher_type_name', v_clean ->> 'income_ledger',
    v_clean ->> 'igst_ledger', v_clean ->> 'cgst_ledger', v_clean ->> 'sgst_ledger', v_clean ->> 'tds_ledger',
    v_clean ->> 'round_off_ledger', v_clean ->> 'party_group', v_source, v_date,
    (p_mapping ->> 'include_narration')::boolean, (p_mapping ->> 'create_missing_masters')::boolean,
    auth.uid(), now()
  )
  ON CONFLICT (agency_id) DO UPDATE SET
    tally_company_name = EXCLUDED.tally_company_name,
    voucher_type_name = EXCLUDED.voucher_type_name,
    income_ledger = EXCLUDED.income_ledger,
    igst_ledger = EXCLUDED.igst_ledger,
    cgst_ledger = EXCLUDED.cgst_ledger,
    sgst_ledger = EXCLUDED.sgst_ledger,
    tds_ledger = EXCLUDED.tds_ledger,
    round_off_ledger = EXCLUDED.round_off_ledger,
    party_group = EXCLUDED.party_group,
    party_name_source = EXCLUDED.party_name_source,
    date_format = EXCLUDED.date_format,
    include_narration = EXCLUDED.include_narration,
    create_missing_masters = EXCLUDED.create_missing_masters,
    updated_by = EXCLUDED.updated_by,
    updated_at = EXCLUDED.updated_at;

  DELETE FROM public.agency_tally_client_overrides WHERE agency_id = v_agency_id;

  INSERT INTO public.agency_tally_client_overrides (agency_id, client_id, party_ledger_name, trade_name, updated_by, updated_at)
  SELECT v_agency_id, x.cid, x.party, x.trade, auth.uid(), now()
  FROM unnest(v_ids, v_parties, v_trades) AS x(cid, party, trade);

  RETURN jsonb_build_object('ok', true, 'overrides', cardinality(v_ids));
END;
$$;

REVOKE ALL ON FUNCTION public.agency_tally_mapping_save(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_tally_mapping_save(jsonb, jsonb) TO authenticated, service_role;
