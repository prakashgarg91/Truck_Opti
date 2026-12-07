-- PR #107 review follow-up (OPS-1): a truck's payload could still be set to 0, a negative number or NULL
-- through agency_vehicle_update.
--
-- Change (additive; no existing row is rewritten):
--   1. agency_vehicle_update: copied from its latest definition (20261025000000_agency_load_plans.sql) with
--      the same signature, grants, caller check (fleet_manager scope, operational agency, own truck) and
--      behaviour, except that a patch carrying payload_kg is refused unless the value is more than 0 kg and
--      at most 60,000 kg, with the same message as agency_vehicle_create / agency_vehicle_set_payload.
--   2. agency_trucks_payload_kg_bounds: CHECK (payload_kg IS NULL OR (payload_kg > 0 AND payload_kg <= 60000)),
--      added NOT VALID so old rows are not checked. NULL stays allowed for trucks added before OPS-1.
--      Note: PostgreSQL checks a NOT VALID constraint on every later INSERT and UPDATE of a row, so an old
--      row holding 0 or more than 60,000 kg must get a valid payload before any other column of it changes.

CREATE OR REPLACE FUNCTION public.agency_vehicle_update(
  p_vehicle_id uuid,
  p_expected_version integer,
  p_patch jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_owned boolean;
  v_updated public.agency_trucks%ROWTYPE;
  v_current_version integer;
  v_payload numeric;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['fleet_manager']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.agency_trucks
    WHERE id = p_vehicle_id AND agency_id = v_agency_id
  ) INTO v_owned;
  IF NOT v_owned THEN
    RAISE EXCEPTION 'Vehicle not found or access denied.';
  END IF;

  -- PR #107 follow-up: a payload in the patch must be more than 0 kg and at most 60,000 kg (never NULL),
  -- the same bounds as agency_vehicle_create and agency_vehicle_set_payload.
  IF p_patch ? 'payload_kg' THEN
    v_payload := (p_patch->>'payload_kg')::numeric;
    IF v_payload IS NULL OR v_payload <= 0 OR v_payload > 60000 THEN
      RAISE EXCEPTION 'Payload must be more than 0 kg and at most 60000 kg.';
    END IF;
  END IF;

  -- Added by the load plan migration: a truck allocated in an APPROVED load plan cannot be moved into
  -- maintenance until that plan is cancelled. Serialised with plan approval and order cancel.
  IF p_patch ? 'maintenance_blocked' AND COALESCE((p_patch->>'maintenance_blocked')::boolean, false) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('load_plan_approve:' || v_agency_id::text, 0));
    IF EXISTS (
      SELECT 1
      FROM public.agency_load_plan_loads l
      JOIN public.agency_load_plans p ON p.id = l.plan_id AND p.agency_id = l.agency_id
      WHERE l.truck_id = p_vehicle_id AND l.agency_id = v_agency_id AND p.status = 'approved'
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'truck_in_approved_plan');
    END IF;
  END IF;

  -- The version trigger bumps exactly once; the WHERE clause is the atomic
  -- expected-version check. A zero-row update IS the conflict (no write).
  UPDATE public.agency_trucks t SET
    is_available = CASE WHEN p_patch ? 'is_available' THEN COALESCE((p_patch->>'is_available')::boolean, t.is_available) ELSE t.is_available END,
    notes = CASE WHEN p_patch ? 'notes' THEN p_patch->>'notes' ELSE t.notes END,
    insurance_expiry = CASE WHEN p_patch ? 'insurance_expiry' THEN (p_patch->>'insurance_expiry')::date ELSE t.insurance_expiry END,
    fitness_expiry = CASE WHEN p_patch ? 'fitness_expiry' THEN (p_patch->>'fitness_expiry')::date ELSE t.fitness_expiry END,
    permit_expiry = CASE WHEN p_patch ? 'permit_expiry' THEN (p_patch->>'permit_expiry')::date ELSE t.permit_expiry END,
    puc_expiry = CASE WHEN p_patch ? 'puc_expiry' THEN (p_patch->>'puc_expiry')::date ELSE t.puc_expiry END,
    payload_kg = CASE WHEN p_patch ? 'payload_kg' THEN (p_patch->>'payload_kg')::numeric ELSE t.payload_kg END,
    body_length_m = CASE WHEN p_patch ? 'body_length_m' THEN (p_patch->>'body_length_m')::numeric ELSE t.body_length_m END,
    body_width_m = CASE WHEN p_patch ? 'body_width_m' THEN (p_patch->>'body_width_m')::numeric ELSE t.body_width_m END,
    body_height_m = CASE WHEN p_patch ? 'body_height_m' THEN (p_patch->>'body_height_m')::numeric ELSE t.body_height_m END,
    maintenance_blocked = CASE WHEN p_patch ? 'maintenance_blocked' THEN COALESCE((p_patch->>'maintenance_blocked')::boolean, t.maintenance_blocked) ELSE t.maintenance_blocked END,
    maintenance_block_reason = CASE WHEN p_patch ? 'maintenance_block_reason' THEN p_patch->>'maintenance_block_reason' ELSE t.maintenance_block_reason END,
    maintenance_blocked_until = CASE WHEN p_patch ? 'maintenance_blocked_until' THEN (p_patch->>'maintenance_blocked_until')::timestamptz ELSE t.maintenance_blocked_until END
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
  WHERE id = p_vehicle_id;

  RETURN jsonb_build_object(
    'ok', false,
    'error', 'version_conflict',
    'current_version', v_current_version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_vehicle_update(uuid, integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_vehicle_update(uuid, integer, jsonb) TO authenticated;

ALTER TABLE public.agency_trucks DROP CONSTRAINT IF EXISTS agency_trucks_payload_kg_bounds;
ALTER TABLE public.agency_trucks
  ADD CONSTRAINT agency_trucks_payload_kg_bounds
  CHECK (payload_kg IS NULL OR (payload_kg > 0 AND payload_kg <= 60000)) NOT VALID;
