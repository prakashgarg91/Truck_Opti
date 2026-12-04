-- Rate card PIN codes (roadmap #70 item 4 follow-up). A client rate (agency_tariff_versions) may carry the
-- origin and destination PIN code, so a PIN-only quote can match it. Both columns are optional and additive:
-- existing rows keep NULL and keep matching by place name, exactly as before.
--
-- Scope: this is the client tariff table that the quote page and the load planner price from. The portal
-- agency_rate_cards table (20261045000000) is a separate city-based card and is not changed here.
--
-- Rows stay immutable (prevent_agency_tariff_mutation, 20261011000000). ADD COLUMN does not touch that trigger.
-- The lane identity (agreement, origin_key, destination_key, vehicle_key, version_no) is unchanged.
-- Idempotent: every statement can run again.

ALTER TABLE public.agency_tariff_versions ADD COLUMN IF NOT EXISTS origin_pincode TEXT;
ALTER TABLE public.agency_tariff_versions ADD COLUMN IF NOT EXISTS destination_pincode TEXT;

ALTER TABLE public.agency_tariff_versions DROP CONSTRAINT IF EXISTS agency_tariff_versions_origin_pincode_format;
ALTER TABLE public.agency_tariff_versions
  ADD CONSTRAINT agency_tariff_versions_origin_pincode_format
  CHECK (origin_pincode IS NULL OR origin_pincode ~ '^[0-9]{6}$');

ALTER TABLE public.agency_tariff_versions DROP CONSTRAINT IF EXISTS agency_tariff_versions_destination_pincode_format;
ALTER TABLE public.agency_tariff_versions
  ADD CONSTRAINT agency_tariff_versions_destination_pincode_format
  CHECK (destination_pincode IS NULL OR destination_pincode ~ '^[0-9]{6}$');

-- PIN-to-PIN lookups are made per agreement. Partial: only rows that carry both PINs can match by PIN.
CREATE INDEX IF NOT EXISTS agency_tariff_versions_pincode_lane_idx
  ON public.agency_tariff_versions (agreement_id, origin_pincode, destination_pincode)
  WHERE origin_pincode IS NOT NULL AND destination_pincode IS NOT NULL;

-- Publish gains two trailing optional arguments. A new argument list is a new function, so the old
-- 10-argument overload is dropped first (otherwise PostgREST would see two candidates). The body keeps
-- every guard of 20261012000000_staff_scope_enforcement.sql (finance scope, operational agency, agreement
-- ownership, lane advisory lock, idempotency, expected head, overlap) and adds PIN validation.
DROP FUNCTION IF EXISTS public.agency_tariff_version_publish(uuid, text, text, text, numeric, date, text, date, uuid, text);

CREATE OR REPLACE FUNCTION public.agency_tariff_version_publish(
  p_agreement_id uuid,
  p_origin text,
  p_destination text,
  p_rate_basis text,
  p_rate_amount numeric,
  p_effective_from date,
  p_vehicle_type text DEFAULT NULL,
  p_effective_to date DEFAULT NULL,
  p_supersedes_version_id uuid DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_origin_pincode text DEFAULT NULL,
  p_destination_pincode text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_agreement public.agency_client_agreements%ROWTYPE;
  v_origin_key text := lower(btrim(coalesce(p_origin, '')));
  v_destination_key text := lower(btrim(coalesce(p_destination, '')));
  v_vehicle_key text := coalesce(p_vehicle_type, '*');
  v_origin_pincode text := nullif(btrim(coalesce(p_origin_pincode, '')), '');
  v_destination_pincode text := nullif(btrim(coalesce(p_destination_pincode, '')), '');
  v_head public.agency_tariff_versions%ROWTYPE;
  v_existing public.agency_tariff_versions%ROWTYPE;
  v_inserted public.agency_tariff_versions%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_key = '' THEN
    RAISE EXCEPTION 'Idempotency key is required.';
  END IF;

  SELECT * INTO v_agreement
  FROM public.agency_client_agreements
  WHERE id = p_agreement_id AND agency_id = v_agency_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client agreement not found or access denied.';
  END IF;

  IF v_origin_key = '' OR v_destination_key = '' THEN
    RAISE EXCEPTION 'Lane origin and destination are required.';
  END IF;

  IF p_rate_basis IS NULL OR p_rate_basis NOT IN ('per_trip', 'per_tonne', 'per_km') THEN
    RAISE EXCEPTION 'Unknown rate basis.';
  END IF;

  IF p_rate_amount IS NULL OR p_rate_amount <= 0 THEN
    RAISE EXCEPTION 'Rate amount must be greater than zero.';
  END IF;

  -- Documented rounding policy: amounts are stored at two decimals and never
  -- silently rounded; a finer amount is refused.
  IF p_rate_amount <> round(p_rate_amount, 2) THEN
    RAISE EXCEPTION 'Rate amount must have at most two decimal places.';
  END IF;

  IF p_effective_from IS NULL THEN
    RAISE EXCEPTION 'Effective start is required.';
  END IF;

  IF p_effective_to IS NOT NULL AND p_effective_to <= p_effective_from THEN
    RAISE EXCEPTION 'Effective end must be after effective start.';
  END IF;

  IF p_vehicle_type IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.trucks t WHERE t.code = p_vehicle_type
  ) THEN
    RAISE EXCEPTION 'Unknown vehicle type.';
  END IF;

  IF v_origin_pincode IS NOT NULL AND v_origin_pincode !~ '^[0-9]{6}$' THEN
    RAISE EXCEPTION 'Origin PIN code must be 6 digits.';
  END IF;

  IF v_destination_pincode IS NOT NULL AND v_destination_pincode !~ '^[0-9]{6}$' THEN
    RAISE EXCEPTION 'Destination PIN code must be 6 digits.';
  END IF;

  -- Serialise writers per lane (transaction-scoped advisory lock).
  PERFORM pg_advisory_xact_lock(hashtext(
    p_agreement_id::text || '|' || v_origin_key || '|' || v_destination_key || '|' || v_vehicle_key
  ));

  SELECT * INTO v_existing
  FROM public.agency_tariff_versions
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.agreement_id = p_agreement_id
       AND v_existing.origin_key = v_origin_key
       AND v_existing.destination_key = v_destination_key
       AND v_existing.vehicle_key = v_vehicle_key
       AND v_existing.rate_basis = p_rate_basis
       AND v_existing.rate_amount = p_rate_amount
       AND v_existing.effective_from = p_effective_from
       AND v_existing.effective_to IS NOT DISTINCT FROM p_effective_to
       AND v_existing.supersedes_version_id IS NOT DISTINCT FROM p_supersedes_version_id
       AND v_existing.origin_pincode IS NOT DISTINCT FROM v_origin_pincode
       AND v_existing.destination_pincode IS NOT DISTINCT FROM v_destination_pincode THEN
      RETURN jsonb_build_object('ok', true, 'state', 'idempotent_replay', 'tariff', to_jsonb(v_existing));
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF v_agreement.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'agreement_not_active');
  END IF;

  SELECT * INTO v_head
  FROM public.agency_tariff_versions
  WHERE agreement_id = p_agreement_id
    AND origin_key = v_origin_key
    AND destination_key = v_destination_key
    AND vehicle_key = v_vehicle_key
  ORDER BY version_no DESC
  LIMIT 1;

  -- Expected head: the caller must name the current head (NULL when none).
  IF p_supersedes_version_id IS DISTINCT FROM v_head.id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version_id', v_head.id);
  END IF;

  IF v_head.id IS NOT NULL THEN
    IF p_effective_from <= v_head.effective_from THEN
      RETURN jsonb_build_object('ok', false, 'error', 'tariff_overlap');
    END IF;
    IF v_head.effective_to IS NOT NULL AND p_effective_from < v_head.effective_to THEN
      RETURN jsonb_build_object('ok', false, 'error', 'tariff_overlap');
    END IF;
  END IF;

  INSERT INTO public.agency_tariff_versions (
    agency_id, agreement_id, origin_label, origin_key, destination_label, destination_key,
    vehicle_type, vehicle_key, rate_basis, rate_amount, currency,
    effective_from, effective_to, version_no, supersedes_version_id, idempotency_key, created_by,
    origin_pincode, destination_pincode
  ) VALUES (
    v_agency_id, p_agreement_id, btrim(p_origin), v_origin_key, btrim(p_destination), v_destination_key,
    p_vehicle_type, v_vehicle_key, p_rate_basis, p_rate_amount, 'INR',
    p_effective_from, p_effective_to, coalesce(v_head.version_no, 0) + 1, v_head.id, v_key, auth.uid(),
    v_origin_pincode, v_destination_pincode
  )
  RETURNING * INTO v_inserted;

  RETURN jsonb_build_object('ok', true, 'state', 'published', 'tariff', to_jsonb(v_inserted));
END;
$$;

-- Grants mirror 20261011000000 (the drop above removed them): no PUBLIC or anon execute, authenticated may call.
REVOKE ALL ON FUNCTION public.agency_tariff_version_publish(uuid, text, text, text, numeric, date, text, date, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_tariff_version_publish(uuid, text, text, text, numeric, date, text, date, uuid, text, text, text) TO authenticated;
