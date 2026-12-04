-- #70 to-pay / COD: a RECORD-ONLY ledger of freight terms and cash-on-delivery collections.
--
-- The platform never holds money (see 20261021000000_agency_invoices.sql). These tables only record what the
-- agency's staff say was collected from the consignee and what was handed over to the company. No payment
-- is initiated, moved or reconciled against a bank by this migration.
--
-- * agency_consignments.freight_terms ('paid' | 'to_pay' | 'tbb', default 'paid') and cod_amount_paise
--   (bigint >= 0, default 0). Set by agency_consignment_set_freight_terms (dispatcher or fleet manager, version
--   lock). Editable only while the status is created or picked_up; refused (terms_locked) from in_transit on.
--   Clients read both columns through an additive column grant. They never appear in public tracking.
-- * agency_consignment_collections: append-only. One row per cash or UPI receipt from the consignee, taken only
--   once the consignment is delivered (delivered, receipt_confirmed). The sum per consignment may not exceed
--   cod_amount_paise (over_collection). The only change ever allowed is the one-time link of deposit_id (NULL to
--   a deposit of the same agency); every other column is frozen, and DELETE is refused (except FK cascades).
-- * agency_collection_deposits: append-only. A handover of cash to the company covering a set of collections
--   whose amounts sum exactly to deposited_paise. Each collection is deposited at most once.
-- * agency_consignment_collection_record: dispatcher, fleet manager or finance. Idempotent by key.
-- * agency_collection_deposit: finance only. Idempotent by key; the exact-match and deposit-once rules are
--   checked before anything is written.
-- * agency_collection_reconciliation(from, to): finance only. Per consignment: expected (cod_amount_paise),
--   collected (collections not yet deposited), deposited, and variance = expected - collected - deposited.
--   Variance is the COD still outstanding from the consignee (a negative value would mean over-collection).
-- * Every write RPC runs agency_subscription_assert(agency, 'record_add', 0) after scope resolution (20261035).
-- * Reads go through scope-aware RLS (dispatcher, fleet_manager, finance). Viewers read nothing here.
--   No client role has a direct write grant.
--
-- Forward-only and additive. No data is read or rewritten.

-- ---------------------------------------------------------------------------
-- 1. Freight terms and COD on the consignment
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_consignments
  ADD COLUMN IF NOT EXISTS freight_terms TEXT NOT NULL DEFAULT 'paid'
    CHECK (freight_terms IN ('paid', 'to_pay', 'tbb')),
  ADD COLUMN IF NOT EXISTS cod_amount_paise BIGINT NOT NULL DEFAULT 0
    CHECK (cod_amount_paise >= 0);

GRANT SELECT (freight_terms, cod_amount_paise) ON public.agency_consignments TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_collection_deposits (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  deposited_paise BIGINT NOT NULL CHECK (deposited_paise > 0),
  deposited_on DATE NOT NULL,
  reference TEXT CHECK (reference IS NULL OR (btrim(reference) <> '' AND char_length(reference) <= 80)),
  recorded_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_collection_deposits_idem_key UNIQUE (agency_id, idempotency_key),
  CONSTRAINT agency_collection_deposits_tenant_key UNIQUE (id, agency_id)
);

CREATE TABLE IF NOT EXISTS public.agency_consignment_collections (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  consignment_id UUID NOT NULL,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  mode TEXT NOT NULL CHECK (mode IN ('cash', 'upi')),
  collected_on DATE NOT NULL,
  collected_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  reference TEXT CHECK (reference IS NULL OR (btrim(reference) <> '' AND char_length(reference) <= 80)),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  deposit_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_consignment_collections_consignment_fk
    FOREIGN KEY (consignment_id, agency_id)
    REFERENCES public.agency_consignments (id, agency_id) ON DELETE CASCADE,
  CONSTRAINT agency_consignment_collections_deposit_fk
    FOREIGN KEY (deposit_id, agency_id)
    REFERENCES public.agency_collection_deposits (id, agency_id) ON DELETE CASCADE,
  CONSTRAINT agency_consignment_collections_idem_key UNIQUE (agency_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS agency_consignment_collections_by_consignment
  ON public.agency_consignment_collections (consignment_id);
CREATE INDEX IF NOT EXISTS agency_consignment_collections_by_deposit
  ON public.agency_consignment_collections (deposit_id);

-- ---------------------------------------------------------------------------
-- 3. Append-only triggers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_collections_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Cascades from a parent delete (trigger depth > 1) pass.
  IF pg_trigger_depth() > 1 AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  -- The one allowed change: link an un-deposited collection to a deposit. Nothing else may change.
  IF TG_OP = 'UPDATE'
     AND OLD.deposit_id IS NULL
     AND NEW.deposit_id IS NOT NULL
     AND (to_jsonb(NEW) - 'deposit_id') = (to_jsonb(OLD) - 'deposit_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'agency_consignment_collections is append-only.' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

DROP TRIGGER IF EXISTS agency_consignment_collections_append_only ON public.agency_consignment_collections;
CREATE TRIGGER agency_consignment_collections_append_only
  BEFORE UPDATE OR DELETE ON public.agency_consignment_collections
  FOR EACH ROW EXECUTE FUNCTION public.agency_collections_append_only();

CREATE OR REPLACE FUNCTION public.agency_collection_deposits_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF pg_trigger_depth() > 1 AND TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'agency_collection_deposits is append-only.' USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

DROP TRIGGER IF EXISTS agency_collection_deposits_append_only ON public.agency_collection_deposits;
CREATE TRIGGER agency_collection_deposits_append_only
  BEFORE UPDATE OR DELETE ON public.agency_collection_deposits
  FOR EACH ROW EXECUTE FUNCTION public.agency_collection_deposits_append_only();

REVOKE ALL ON FUNCTION public.agency_collections_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agency_collection_deposits_append_only() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Row level security and grants: reads by scope, no client writes
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_consignment_collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_collection_deposits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_consignment_collections_select ON public.agency_consignment_collections;
CREATE POLICY agency_consignment_collections_select ON public.agency_consignment_collections
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[])));

DROP POLICY IF EXISTS agency_collection_deposits_select ON public.agency_collection_deposits;
CREATE POLICY agency_collection_deposits_select ON public.agency_collection_deposits
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance']::text[])));

REVOKE ALL ON public.agency_consignment_collections, public.agency_collection_deposits FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_consignment_collections, public.agency_collection_deposits TO authenticated;
GRANT ALL ON public.agency_consignment_collections, public.agency_collection_deposits TO service_role;

-- ---------------------------------------------------------------------------
-- 5. agency_consignment_set_freight_terms: dispatcher or fleet manager, version lock, frozen after pickup.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_consignment_set_freight_terms(
  p_consignment_id uuid,
  p_terms text,
  p_cod_amount_paise bigint,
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

  -- Subscription write guard (20261035): after scope resolution, before any other check or write.
  PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0);

  IF p_terms IS NULL OR p_terms NOT IN ('paid', 'to_pay', 'tbb') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_terms');
  END IF;

  IF p_cod_amount_paise IS NULL OR p_cod_amount_paise < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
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

  -- Frozen once the goods have been picked up: terms and COD are fixed for the trip.
  IF v_c.status NOT IN ('created', 'picked_up') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'terms_locked');
  END IF;

  UPDATE public.agency_consignments
  SET freight_terms = p_terms, cod_amount_paise = p_cod_amount_paise,
      version = version + 1, updated_at = now()
  WHERE id = v_c.id
  RETURNING * INTO v_c;

  RETURN jsonb_build_object(
    'ok', true, 'version', v_c.version,
    'freight_terms', v_c.freight_terms, 'cod_amount_paise', v_c.cod_amount_paise
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_set_freight_terms(uuid, text, bigint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_set_freight_terms(uuid, text, bigint, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. agency_consignment_collection_record: dispatcher, fleet manager or finance. Only after delivery.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_consignment_collection_record(
  p_consignment_id uuid,
  p_amount_paise bigint,
  p_mode text,
  p_collected_on date,
  p_reference text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_ref text;
  v_existing public.agency_consignment_collections%ROWTYPE;
  v_c public.agency_consignments%ROWTYPE;
  v_collected bigint;
  v_new public.agency_consignment_collections%ROWTYPE;
  v_today date;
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

  PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0);

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RAISE EXCEPTION 'Idempotency key is required.';
  END IF;
  IF char_length(v_key) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'key_too_long');
  END IF;

  -- Serialise collections per agency so the over-collection sum cannot race.
  PERFORM pg_advisory_xact_lock(hashtextextended('agency_collection:' || v_agency_id::text, 0));

  -- Replay of the same request, answered before any state rule.
  SELECT * INTO v_existing
  FROM public.agency_consignment_collections
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.consignment_id = p_consignment_id AND v_existing.amount_paise = p_amount_paise THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'collection_id', v_existing.id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  SELECT * INTO v_c
  FROM public.agency_consignments
  WHERE id = p_consignment_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  IF p_mode IS NULL OR p_mode NOT IN ('cash', 'upi') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mode');
  END IF;

  v_today := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  IF p_collected_on IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_date');
  END IF;
  IF p_collected_on > v_today THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;

  v_ref := nullif(btrim(coalesce(p_reference, '')), '');
  IF v_ref IS NOT NULL AND char_length(v_ref) > 80 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reference_too_long');
  END IF;

  -- A collection counts only once the goods are delivered (or later, closed by the receiver).
  IF v_c.status NOT IN ('delivered', 'receipt_confirmed') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_delivered', 'status', v_c.status);
  END IF;

  SELECT coalesce(sum(amount_paise), 0) INTO v_collected
  FROM public.agency_consignment_collections
  WHERE consignment_id = v_c.id AND agency_id = v_agency_id;

  IF v_collected + p_amount_paise > v_c.cod_amount_paise THEN
    RETURN jsonb_build_object(
      'ok', false, 'error', 'over_collection',
      'cod_amount_paise', v_c.cod_amount_paise, 'collected_paise', v_collected
    );
  END IF;

  INSERT INTO public.agency_consignment_collections (
    agency_id, consignment_id, amount_paise, mode, collected_on, collected_by, reference, idempotency_key
  )
  VALUES (v_agency_id, v_c.id, p_amount_paise, p_mode, p_collected_on, auth.uid(), v_ref, v_key)
  RETURNING * INTO v_new;

  RETURN jsonb_build_object(
    'ok', true, 'collection_id', v_new.id,
    'cod_amount_paise', v_c.cod_amount_paise,
    'collected_paise', v_collected + p_amount_paise
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_collection_record(uuid, bigint, text, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_collection_record(uuid, bigint, text, date, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. agency_collection_deposit: finance only. Exact match, each collection deposited once.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_collection_deposit(
  p_collection_ids uuid[],
  p_deposited_paise bigint,
  p_deposited_on date,
  p_reference text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_max_collections CONSTANT integer := 500;
  v_agency_id uuid;
  v_key text;
  v_ref text;
  v_today date;
  v_count integer;
  v_distinct integer;
  v_sum bigint;
  v_deposit public.agency_collection_deposits%ROWTYPE;
  v_linked uuid[];
  v_new_id uuid;
  v_linked_count integer;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (v_agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[]))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  PERFORM public.agency_subscription_assert(v_agency_id, 'record_add', 0);

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RAISE EXCEPTION 'Idempotency key is required.';
  END IF;
  IF char_length(v_key) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'key_too_long');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('agency_deposit:' || v_agency_id::text, 0));

  -- Replay of the same request: same amount and the same set of collections.
  SELECT * INTO v_deposit
  FROM public.agency_collection_deposits
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    SELECT coalesce(array_agg(c.id ORDER BY c.id), ARRAY[]::uuid[]) INTO v_linked
    FROM public.agency_consignment_collections c
    WHERE c.deposit_id = v_deposit.id AND c.agency_id = v_agency_id;
    IF v_deposit.deposited_paise = p_deposited_paise
       AND v_linked = (SELECT coalesce(array_agg(DISTINCT u ORDER BY u), ARRAY[]::uuid[]) FROM unnest(p_collection_ids) u) THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'deposit_id', v_deposit.id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF p_collection_ids IS NULL OR cardinality(p_collection_ids) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_collections');
  END IF;
  v_count := cardinality(p_collection_ids);
  IF v_count > c_max_collections THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_collections');
  END IF;
  SELECT count(DISTINCT u) INTO v_distinct FROM unnest(p_collection_ids) u;
  IF v_distinct <> v_count THEN
    RETURN jsonb_build_object('ok', false, 'error', 'duplicate_collection');
  END IF;

  IF p_deposited_paise IS NULL OR p_deposited_paise <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  v_today := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  IF p_deposited_on IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_date');
  END IF;
  IF p_deposited_on > v_today THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;

  v_ref := nullif(btrim(coalesce(p_reference, '')), '');
  IF v_ref IS NOT NULL AND char_length(v_ref) > 80 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reference_too_long');
  END IF;

  -- Lock the named collections; every one must belong to this agency and none may be deposited already.
  PERFORM 1
  FROM public.agency_consignment_collections c
  WHERE c.id = ANY (p_collection_ids) AND c.agency_id = v_agency_id
  FOR UPDATE;

  SELECT count(*), coalesce(sum(c.amount_paise), 0), count(c.deposit_id)
    INTO v_linked_count, v_sum, v_count
  FROM public.agency_consignment_collections c
  WHERE c.id = ANY (p_collection_ids) AND c.agency_id = v_agency_id;

  IF v_linked_count <> cardinality(p_collection_ids) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'collection_not_found');
  END IF;

  IF v_count > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_deposited');
  END IF;

  IF v_sum <> p_deposited_paise THEN
    RETURN jsonb_build_object('ok', false, 'error', 'amount_mismatch', 'collections_paise', v_sum);
  END IF;

  INSERT INTO public.agency_collection_deposits (
    agency_id, deposited_paise, deposited_on, reference, recorded_by, idempotency_key
  )
  VALUES (v_agency_id, p_deposited_paise, p_deposited_on, v_ref, auth.uid(), v_key)
  RETURNING id INTO v_new_id;

  UPDATE public.agency_consignment_collections
  SET deposit_id = v_new_id
  WHERE id = ANY (p_collection_ids) AND agency_id = v_agency_id AND deposit_id IS NULL;

  RETURN jsonb_build_object(
    'ok', true, 'deposit_id', v_new_id,
    'deposited_paise', p_deposited_paise, 'collection_count', v_linked_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_collection_deposit(uuid[], bigint, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_collection_deposit(uuid[], bigint, date, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. agency_collection_reconciliation: finance only. Per consignment for a created-date range.
--    collected_paise = collections not yet deposited; deposited_paise = collections already deposited;
--    variance_paise = expected - collected - deposited (COD still outstanding from the consignee).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_collection_reconciliation(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_rows jsonb;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (v_agency_id IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[]))) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_range');
  END IF;
  IF p_to - p_from > 366 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'range_too_long');
  END IF;

  SELECT coalesce(jsonb_agg(r ORDER BY r->>'gr_number'), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT jsonb_build_object(
      'consignment_id', c.id,
      'gr_number', c.gr_number,
      'status', c.status,
      'freight_terms', c.freight_terms,
      'expected_paise', c.cod_amount_paise,
      'collected_paise', coalesce(sum(k.amount_paise) FILTER (WHERE k.deposit_id IS NULL), 0),
      'deposited_paise', coalesce(sum(k.amount_paise) FILTER (WHERE k.deposit_id IS NOT NULL), 0),
      'variance_paise', c.cod_amount_paise
        - coalesce(sum(k.amount_paise) FILTER (WHERE k.deposit_id IS NULL), 0)
        - coalesce(sum(k.amount_paise) FILTER (WHERE k.deposit_id IS NOT NULL), 0)
    ) AS r
    FROM public.agency_consignments c
    LEFT JOIN public.agency_consignment_collections k ON k.consignment_id = c.id AND k.agency_id = c.agency_id
    WHERE c.agency_id = v_agency_id
      AND (c.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
    GROUP BY c.id, c.gr_number, c.status, c.freight_terms, c.cod_amount_paise
    HAVING c.cod_amount_paise > 0 OR count(k.id) > 0
  ) q;

  RETURN jsonb_build_object('ok', true, 'from', p_from, 'to', p_to, 'rows', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_collection_reconciliation(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_collection_reconciliation(date, date) TO authenticated, service_role;
