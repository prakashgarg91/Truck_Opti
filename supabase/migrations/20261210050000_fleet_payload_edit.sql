-- OPS-1 (agency-ops audit, P0): trucks added in the app have no payload, so load planning cannot use them.
--
-- Problem: the Fleet page's Add Truck form sent no payload_kg and agency_vehicle_create stored p_payload_kg as
-- given (NULL), filling only the body size from the catalog. The load planner then shows "No payload set" and
-- the server counts the truck as 0 kg (coalesce(max(payload_kg), 0) in 20261203030000_load_plan_creates_jobs).
-- No page could edit the payload afterwards.
--
-- Change (additive; no existing row is rewritten):
--   1. agency_vehicle_create (same signature, grants and checks as 20261027000000_subscription_limits.sql)
--      fills payload_kg from the truck catalog (public.trucks.capacity, kg) when the caller sends none, and
--      refuses a payload that is not more than 0 kg or is above 60,000 kg.
--   2. agency_vehicle_set_payload(p_vehicle_id, p_expected_version, p_payload_kg): a narrow command to correct
--      one truck's payload. The agency comes from resolve_caller_agency_for_scopes, so only the agency owner
--      or an ACTIVE dispatcher / fleet manager of an approved agency may call it; viewers, finance staff,
--      drivers and other agencies are refused. Same bounds as create. Expected-version write: a stale version
--      is a {ok:false, error:'version_conflict'} result with nothing written (the version trigger bumps once).
--   Both stay SECURITY DEFINER with search_path pinned; EXECUTE is authenticated + service_role only.

-- ---------------------------------------------------------------------------
-- 1. Create: payload from the catalog when none is given, bounded
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_vehicle_create(
  p_rc_number text,
  p_vehicle_type text,
  p_insurance_expiry date DEFAULT NULL,
  p_fitness_expiry date DEFAULT NULL,
  p_permit_expiry date DEFAULT NULL,
  p_puc_expiry date DEFAULT NULL,
  p_payload_kg numeric DEFAULT NULL,
  p_body_length_m numeric DEFAULT NULL,
  p_body_width_m numeric DEFAULT NULL,
  p_body_height_m numeric DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_catalog public.trucks%ROWTYPE;
  v_inserted public.agency_trucks%ROWTYPE;
  v_existing public.agency_trucks%ROWTYPE;
  v_payload numeric;
BEGIN
  IF p_rc_number IS NULL OR btrim(p_rc_number) = '' THEN
    RAISE EXCEPTION 'RC number is required.';
  END IF;

  IF p_vehicle_type IS NULL OR btrim(p_vehicle_type) = '' THEN
    RAISE EXCEPTION 'Vehicle type is required.';
  END IF;

  IF p_payload_kg IS NOT NULL AND (p_payload_kg <= 0 OR p_payload_kg > 60000) THEN
    RAISE EXCEPTION 'Payload must be more than 0 kg and at most 60000 kg.';
  END IF;

  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['fleet_manager']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  SELECT * INTO v_catalog FROM public.trucks WHERE code = p_vehicle_type;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown vehicle type.';
  END IF;

  -- OPS-1: a truck without a payload is invisible to load planning, so fall back to the catalog model's.
  v_payload := COALESCE(p_payload_kg, CASE WHEN v_catalog.capacity > 0 THEN v_catalog.capacity END);

  -- TO-152 S2 subscription guard. A replayed RC number adds no truck, so only a new RC is counted.
  IF NOT EXISTS (
    SELECT 1 FROM public.agency_trucks t
    WHERE t.agency_id = v_agency_id AND t.rc_number = btrim(p_rc_number)
  ) THEN
    PERFORM public.agency_subscription_assert(v_agency_id, 'truck_add', 1);
  END IF;

  -- ONE atomic write; a replayed (agency_id, rc_number) conflicts on the
  -- settlement key and writes nothing.
  INSERT INTO public.agency_trucks (
    agency_id, vehicle_type, rc_number,
    insurance_expiry, fitness_expiry, permit_expiry, puc_expiry,
    payload_kg, body_length_m, body_width_m, body_height_m, notes
  ) VALUES (
    v_agency_id, p_vehicle_type, btrim(p_rc_number),
    p_insurance_expiry, p_fitness_expiry, p_permit_expiry, p_puc_expiry,
    v_payload,
    COALESCE(p_body_length_m, v_catalog.length),
    COALESCE(p_body_width_m, v_catalog.width),
    COALESCE(p_body_height_m, v_catalog.height),
    p_notes
  )
  ON CONFLICT (agency_id, rc_number) DO NOTHING
  RETURNING * INTO v_inserted;

  IF v_inserted.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'state', 'created',
      'vehicle', to_jsonb(v_inserted),
      'version', v_inserted.version
    );
  END IF;

  -- Idempotent replay: return the existing row unchanged.
  SELECT * INTO v_existing
  FROM public.agency_trucks
  WHERE agency_id = v_agency_id AND rc_number = btrim(p_rc_number);

  RETURN jsonb_build_object(
    'ok', true,
    'state', 'idempotent_replay',
    'vehicle', to_jsonb(v_existing),
    'version', v_existing.version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_vehicle_create(text, text, date, date, date, date, numeric, numeric, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_vehicle_create(text, text, date, date, date, date, numeric, numeric, numeric, numeric, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Set payload: owner, dispatcher or fleet manager of the truck's own agency
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_vehicle_set_payload(
  p_vehicle_id uuid,
  p_expected_version integer,
  p_payload_kg numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_updated public.agency_trucks%ROWTYPE;
  v_current_version integer;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.agency_trucks
    WHERE id = p_vehicle_id AND agency_id = v_agency_id
  ) THEN
    RAISE EXCEPTION 'Vehicle not found or access denied.';
  END IF;

  IF p_payload_kg IS NULL OR p_payload_kg <= 0 OR p_payload_kg > 60000 THEN
    RAISE EXCEPTION 'Payload must be more than 0 kg and at most 60000 kg.';
  END IF;

  -- The version trigger bumps exactly once; the WHERE clause is the atomic expected-version check.
  UPDATE public.agency_trucks t
  SET payload_kg = p_payload_kg
  WHERE t.id = p_vehicle_id
    AND t.agency_id = v_agency_id
    AND t.version = p_expected_version
  RETURNING * INTO v_updated;

  IF v_updated.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'state', 'updated',
      'vehicle', to_jsonb(v_updated),
      'version', v_updated.version
    );
  END IF;

  SELECT version INTO v_current_version
  FROM public.agency_trucks
  WHERE id = p_vehicle_id AND agency_id = v_agency_id;

  RETURN jsonb_build_object(
    'ok', false,
    'error', 'version_conflict',
    'current_version', v_current_version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_vehicle_set_payload(uuid, integer, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_vehicle_set_payload(uuid, integer, numeric) TO authenticated, service_role;
