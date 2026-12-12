-- #136 Detention: waiting at loading or unloading beyond the agreed free time.
--
-- 1. Per client agreement: free hours and a rate per hour or per day (finance sets them).
-- 2. Per LR: arrival and release time at pickup and at drop (dispatcher or fleet manager records them).
-- 3. One read for the LR screen that returns the times and the client's terms together.
-- The app works out the detention charge from these. Additive only: nullable columns, range checks,
-- three SECURITY DEFINER functions. Nothing is billed automatically.

-- ---------------------------------------------------------------------------
-- 1. Agreement terms
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_client_agreements
  ADD COLUMN IF NOT EXISTS detention_free_hours numeric(5,1),
  ADD COLUMN IF NOT EXISTS detention_rate_paise bigint,
  ADD COLUMN IF NOT EXISTS detention_rate_unit text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_client_agreements_detention_terms') THEN
    ALTER TABLE public.agency_client_agreements ADD CONSTRAINT agency_client_agreements_detention_terms CHECK (
      (detention_free_hours IS NULL AND detention_rate_paise IS NULL AND detention_rate_unit IS NULL)
      OR (detention_free_hours IS NOT NULL AND detention_rate_paise IS NOT NULL AND detention_rate_unit IS NOT NULL
          AND detention_free_hours BETWEEN 0 AND 72
          AND detention_rate_paise BETWEEN 1 AND 10000000
          AND detention_rate_unit IN ('hour', 'day'))
    );
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_client_set_detention(
  p_agreement_id uuid,
  p_free_hours numeric,
  p_rate_paise bigint,
  p_rate_unit text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT (p_free_hours IS NULL AND p_rate_paise IS NULL AND p_rate_unit IS NULL) THEN
    IF p_free_hours IS NULL OR p_rate_paise IS NULL OR p_rate_unit IS NULL THEN
      RAISE EXCEPTION 'Enter free hours, a rate and per hour or per day together.';
    END IF;
    IF p_free_hours < 0 OR p_free_hours > 72 OR p_free_hours <> round(p_free_hours, 1) THEN
      RAISE EXCEPTION 'Free hours must be between 0 and 72.';
    END IF;
    IF p_rate_paise < 1 OR p_rate_paise > 10000000 THEN
      RAISE EXCEPTION 'Detention rate must be between Rs 0.01 and Rs 1,00,000.';
    END IF;
    IF p_rate_unit NOT IN ('hour', 'day') THEN
      RAISE EXCEPTION 'Choose per hour or per day.';
    END IF;
  END IF;

  UPDATE public.agency_client_agreements
  SET detention_free_hours = p_free_hours,
      detention_rate_paise = p_rate_paise,
      detention_rate_unit = p_rate_unit
  WHERE id = p_agreement_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client agreement not found or access denied.';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'free_hours', p_free_hours,
    'rate_paise', p_rate_paise,
    'rate_unit', p_rate_unit
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_client_set_detention(uuid, numeric, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_client_set_detention(uuid, numeric, bigint, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Stop times on the LR
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_consignments
  ADD COLUMN IF NOT EXISTS pickup_arrived_at timestamptz,
  ADD COLUMN IF NOT EXISTS pickup_released_at timestamptz,
  ADD COLUMN IF NOT EXISTS drop_arrived_at timestamptz,
  ADD COLUMN IF NOT EXISTS drop_released_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_consignments_pickup_times_order') THEN
    ALTER TABLE public.agency_consignments ADD CONSTRAINT agency_consignments_pickup_times_order CHECK (
      pickup_released_at IS NULL OR (pickup_arrived_at IS NOT NULL AND pickup_released_at >= pickup_arrived_at)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_consignments_drop_times_order') THEN
    ALTER TABLE public.agency_consignments ADD CONSTRAINT agency_consignments_drop_times_order CHECK (
      drop_released_at IS NULL OR (drop_arrived_at IS NOT NULL AND drop_released_at >= drop_arrived_at)
    );
  END IF;
END;
$$;

-- The LR table uses column-level SELECT grants; the new columns are readable like the others.
GRANT SELECT (pickup_arrived_at, pickup_released_at, drop_arrived_at, drop_released_at)
  ON public.agency_consignments TO authenticated;

CREATE OR REPLACE FUNCTION public.agency_consignment_set_stop_times(
  p_consignment_id uuid,
  p_stop text,
  p_arrived_at timestamptz,
  p_released_at timestamptz,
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
  v_latest timestamptz := now() + interval '10 minutes';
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

  IF p_stop IS NULL OR p_stop NOT IN ('pickup', 'drop') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_stop');
  END IF;

  IF (p_arrived_at IS NULL AND p_released_at IS NOT NULL)
     OR (p_arrived_at IS NOT NULL AND (p_arrived_at < TIMESTAMPTZ '2000-01-01 00:00:00+00' OR p_arrived_at > v_latest))
     OR (p_released_at IS NOT NULL AND (p_released_at < p_arrived_at OR p_released_at > v_latest
                                         OR p_released_at - p_arrived_at > interval '30 days')) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_times');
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

  IF p_stop = 'pickup' THEN
    UPDATE public.agency_consignments
    SET pickup_arrived_at = p_arrived_at, pickup_released_at = p_released_at,
        version = version + 1, updated_at = now()
    WHERE id = v_c.id
    RETURNING * INTO v_c;
  ELSE
    UPDATE public.agency_consignments
    SET drop_arrived_at = p_arrived_at, drop_released_at = p_released_at,
        version = version + 1, updated_at = now()
    WHERE id = v_c.id
    RETURNING * INTO v_c;
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'version', v_c.version,
    'pickup_arrived_at', v_c.pickup_arrived_at, 'pickup_released_at', v_c.pickup_released_at,
    'drop_arrived_at', v_c.drop_arrived_at, 'drop_released_at', v_c.drop_released_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_set_stop_times(uuid, text, timestamptz, timestamptz, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_set_stop_times(uuid, text, timestamptz, timestamptz, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Read for the LR screen: stop times plus the client's detention terms
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_consignment_detention_read(p_consignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_c public.agency_consignments%ROWTYPE;
  v_a public.agency_client_agreements%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(
    ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]
  );

  SELECT * INTO v_c
  FROM public.agency_consignments
  WHERE id = p_consignment_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT a.* INTO v_a
  FROM public.agency_orders o
  JOIN public.agency_client_agreements a ON a.id = o.agreement_id AND a.agency_id = o.agency_id
  WHERE o.id = v_c.order_id AND o.agency_id = v_agency_id;

  RETURN jsonb_build_object(
    'ok', true,
    'version', v_c.version,
    'pickup_arrived_at', v_c.pickup_arrived_at, 'pickup_released_at', v_c.pickup_released_at,
    'drop_arrived_at', v_c.drop_arrived_at, 'drop_released_at', v_c.drop_released_at,
    'client_name', v_a.client_name,
    'free_hours', v_a.detention_free_hours,
    'rate_paise', v_a.detention_rate_paise,
    'rate_unit', v_a.detention_rate_unit
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_detention_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_detention_read(uuid) TO authenticated, service_role;
