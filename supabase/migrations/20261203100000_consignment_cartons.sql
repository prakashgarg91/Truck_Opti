-- #70 item 5 (part 2): master and child cartons on a consignment (GR/LR).
--
-- The LR is the master. Its cartons are the children, numbered 1 of N to N of N, so each box can carry
-- its own label and a missing box is noticed at delivery. Staff enter cartons as lines of identical
-- boxes (for example "12 cartons, 40 x 30 x 30 cm, 8.5 kg each") rather than one row per box.
--
-- * agency_consignment_cartons: one row per line, read over RLS by the same scopes that read
--   consignments. No client role can write it directly.
-- * agency_consignments.cartons_revision: moves on every save, so two people editing the same LR cannot
--   silently overwrite each other (the save names the revision it started from).
-- * agency_consignment_set_cartons(id, cartons, expected_revision): dispatcher or fleet manager (and the
--   owner) replaces the whole list in one step while the LR is booked or picked up. Labels are printed
--   at booking, so once the truck is in transit the count is locked: renumbering boxes on the road would
--   make the labels on them wrong.
-- * agency_consignment_cartons_read(id): any consignment reader gets the lines, their revision and what a
--   label prints (GR, agency, pickup and drop places, client) from one snapshot.
-- * The public tracking link does not show cartons.
--
-- Additive only: one table, one column with a default, two functions. Nothing is dropped or rewritten.

ALTER TABLE public.agency_consignments
  ADD COLUMN IF NOT EXISTS cartons_revision INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'agency_consignments_cartons_revision_nonneg'
      AND conrelid = 'public.agency_consignments'::regclass
  ) THEN
    ALTER TABLE public.agency_consignments
      ADD CONSTRAINT agency_consignments_cartons_revision_nonneg CHECK (cartons_revision >= 0);
  END IF;
END;
$$;

GRANT SELECT (cartons_revision) ON public.agency_consignments TO authenticated;

CREATE TABLE IF NOT EXISTS public.agency_consignment_cartons (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  consignment_id UUID NOT NULL,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 50),
  description TEXT CHECK (description IS NULL OR (btrim(description) <> '' AND char_length(description) <= 80)),
  carton_count INTEGER NOT NULL CHECK (carton_count BETWEEN 1 AND 2000),
  weight_kg NUMERIC(8, 2) CHECK (weight_kg IS NULL OR (weight_kg > 0 AND weight_kg <= 10000)),
  length_cm NUMERIC(6, 1) CHECK (length_cm IS NULL OR (length_cm > 0 AND length_cm <= 1000)),
  width_cm NUMERIC(6, 1) CHECK (width_cm IS NULL OR (width_cm > 0 AND width_cm <= 1000)),
  height_cm NUMERIC(6, 1) CHECK (height_cm IS NULL OR (height_cm > 0 AND height_cm <= 1000)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_consignment_cartons_dims_all_or_none CHECK (
    (length_cm IS NULL AND width_cm IS NULL AND height_cm IS NULL)
    OR (length_cm IS NOT NULL AND width_cm IS NOT NULL AND height_cm IS NOT NULL)
  ),
  CONSTRAINT agency_consignment_cartons_consignment_fk
    FOREIGN KEY (consignment_id, agency_id)
    REFERENCES public.agency_consignments (id, agency_id) ON DELETE CASCADE,
  CONSTRAINT agency_consignment_cartons_position_key UNIQUE (consignment_id, position)
);

CREATE INDEX IF NOT EXISTS agency_consignment_cartons_by_agency
  ON public.agency_consignment_cartons (agency_id);

ALTER TABLE public.agency_consignment_cartons ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_consignment_cartons_select ON public.agency_consignment_cartons;
CREATE POLICY agency_consignment_cartons_select ON public.agency_consignment_cartons
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[])));

REVOKE ALL ON public.agency_consignment_cartons FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_consignment_cartons TO authenticated;
GRANT ALL ON public.agency_consignment_cartons TO service_role;

-- Replaces the carton lines of one consignment. p_cartons is a JSON array (0 to 50 lines, 2,000 cartons
-- in all) of {description, carton_count, weight_kg, length_cm, width_cm, height_cm}. weight_kg is per
-- carton. The three sizes are given together or not at all. A refusal is a typed result.
CREATE OR REPLACE FUNCTION public.agency_consignment_set_cartons(
  p_consignment_id uuid,
  p_cartons jsonb,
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
  v_total integer := 0;
  v_desc text;
  v_count numeric;
  v_weight numeric;
  v_dims numeric[];
  v_dim_key text;
  v_dim numeric;
  v_dim_given integer;
  v_raw jsonb;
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

  IF p_expected_revision IS NULL OR p_expected_revision <> v_c.cartons_revision THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_revision', v_c.cartons_revision);
  END IF;

  IF v_c.status NOT IN ('created', 'picked_up') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cartons_locked');
  END IF;

  IF p_cartons IS NULL OR jsonb_typeof(p_cartons) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', 0, 'field', 'list');
  END IF;

  IF jsonb_array_length(p_cartons) > 50 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_lines');
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_cartons)
  LOOP
    v_idx := v_idx + 1;

    IF jsonb_typeof(v_item) <> 'object'
       OR EXISTS (
         SELECT 1 FROM jsonb_object_keys(v_item) k
         WHERE k NOT IN ('description', 'carton_count', 'weight_kg', 'length_cm', 'width_cm', 'height_cm')
       ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', 'item');
    END IF;

    -- Description: optional text, trimmed, at most 80 characters.
    v_raw := v_item -> 'description';
    v_desc := NULL;
    IF v_raw IS NOT NULL AND jsonb_typeof(v_raw) <> 'null' THEN
      IF jsonb_typeof(v_raw) <> 'string' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', 'description');
      END IF;
      v_desc := nullif(btrim(v_raw #>> '{}'), '');
      IF char_length(v_desc) > 80 THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', 'description');
      END IF;
    END IF;

    -- Count: required whole number, 1 to 2,000.
    v_raw := v_item -> 'carton_count';
    IF v_raw IS NULL OR jsonb_typeof(v_raw) <> 'number' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', 'carton_count');
    END IF;
    v_count := (v_raw #>> '{}')::numeric;
    IF v_count <> trunc(v_count) OR v_count < 1 OR v_count > 2000 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', 'carton_count');
    END IF;
    v_total := v_total + v_count::integer;
    IF v_total > 2000 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'too_many_cartons');
    END IF;

    -- Weight per carton: optional kg, above 0 and at most 10,000, at most 2 decimals.
    v_raw := v_item -> 'weight_kg';
    v_weight := NULL;
    IF v_raw IS NOT NULL AND jsonb_typeof(v_raw) <> 'null' THEN
      IF jsonb_typeof(v_raw) <> 'number' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', 'weight_kg');
      END IF;
      v_weight := (v_raw #>> '{}')::numeric;
      IF v_weight <= 0 OR v_weight > 10000 OR v_weight <> round(v_weight, 2) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', 'weight_kg');
      END IF;
    END IF;

    -- Size: length, width and height in cm, all three or none, each above 0 and at most 1,000, 1 decimal.
    v_dims := ARRAY[NULL, NULL, NULL]::numeric[];
    v_dim_given := 0;
    FOR i IN 1..3 LOOP
      v_dim_key := (ARRAY['length_cm', 'width_cm', 'height_cm'])[i];
      v_raw := v_item -> v_dim_key;
      IF v_raw IS NOT NULL AND jsonb_typeof(v_raw) <> 'null' THEN
        IF jsonb_typeof(v_raw) <> 'number' THEN
          RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', v_dim_key);
        END IF;
        v_dim := (v_raw #>> '{}')::numeric;
        IF v_dim <= 0 OR v_dim > 1000 OR v_dim <> round(v_dim, 1) THEN
          RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', v_dim_key);
        END IF;
        v_dims[i] := v_dim;
        v_dim_given := v_dim_given + 1;
      END IF;
    END LOOP;
    IF v_dim_given NOT IN (0, 3) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_carton', 'index', v_idx, 'field', 'size');
    END IF;

    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'position', v_idx,
      'description', v_desc,
      'carton_count', v_count::integer,
      'weight_kg', v_weight,
      'length_cm', v_dims[1],
      'width_cm', v_dims[2],
      'height_cm', v_dims[3]
    ));
  END LOOP;

  DELETE FROM public.agency_consignment_cartons
  WHERE consignment_id = v_c.id AND agency_id = v_agency_id;

  INSERT INTO public.agency_consignment_cartons
    (consignment_id, agency_id, position, description, carton_count, weight_kg, length_cm, width_cm, height_cm)
  SELECT v_c.id, v_agency_id,
         (r ->> 'position')::smallint,
         r ->> 'description',
         (r ->> 'carton_count')::integer,
         (r ->> 'weight_kg')::numeric,
         (r ->> 'length_cm')::numeric,
         (r ->> 'width_cm')::numeric,
         (r ->> 'height_cm')::numeric
  FROM jsonb_array_elements(v_rows) r;

  UPDATE public.agency_consignments
  SET cartons_revision = cartons_revision + 1
  WHERE id = v_c.id AND agency_id = v_agency_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'description', k.description, 'carton_count', k.carton_count, 'weight_kg', k.weight_kg,
           'length_cm', k.length_cm, 'width_cm', k.width_cm, 'height_cm', k.height_cm
         ) ORDER BY k.position), '[]'::jsonb)
  INTO v_saved
  FROM public.agency_consignment_cartons k
  WHERE k.consignment_id = v_c.id AND k.agency_id = v_agency_id;

  RETURN jsonb_build_object('ok', true, 'revision', v_c.cartons_revision + 1, 'cartons', v_saved);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_set_cartons(uuid, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_set_cartons(uuid, jsonb, integer) TO authenticated, service_role;

-- Reads one consignment's carton lines, their revision and what a label prints, in one statement, so the
-- revision always describes exactly the lines returned. The editor and the label PDF both open from it.
CREATE OR REPLACE FUNCTION public.agency_consignment_cartons_read(p_consignment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_c public.agency_consignments%ROWTYPE;
  v_agency_name text;
  v_client_name text;
  v_pickups jsonb;
  v_drops jsonb;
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

  SELECT ta.company_name INTO v_agency_name
  FROM public.transport_agencies ta
  WHERE ta.id = v_agency_id;

  SELECT a.client_name INTO v_client_name
  FROM public.agency_orders o
  LEFT JOIN public.agency_client_agreements a ON a.id = o.agreement_id AND a.agency_id = o.agency_id
  WHERE o.id = v_c.order_id AND o.agency_id = v_agency_id;

  SELECT coalesce(jsonb_agg(site ORDER BY site ->> 'label'), '[]'::jsonb)
  INTO v_pickups
  FROM (
    SELECT DISTINCT jsonb_build_object('label', s.label, 'city', s.city, 'pincode', s.pincode) AS site
    FROM public.agency_order_lines l
    JOIN public.agency_client_sites s ON s.id = l.pickup_site_id AND s.agency_id = l.agency_id
    WHERE l.order_id = v_c.order_id AND l.agency_id = v_agency_id
  ) p;

  SELECT coalesce(jsonb_agg(site ORDER BY site ->> 'label'), '[]'::jsonb)
  INTO v_drops
  FROM (
    SELECT DISTINCT jsonb_build_object('label', s.label, 'city', s.city, 'pincode', s.pincode) AS site
    FROM public.agency_order_lines l
    JOIN public.agency_client_sites s ON s.id = l.drop_site_id AND s.agency_id = l.agency_id
    WHERE l.order_id = v_c.order_id AND l.agency_id = v_agency_id
  ) d;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'description', k.description, 'carton_count', k.carton_count, 'weight_kg', k.weight_kg,
           'length_cm', k.length_cm, 'width_cm', k.width_cm, 'height_cm', k.height_cm
         ) ORDER BY k.position), '[]'::jsonb)
  INTO v_list
  FROM public.agency_consignment_cartons k
  WHERE k.consignment_id = v_c.id AND k.agency_id = v_agency_id;

  RETURN jsonb_build_object(
    'ok', true,
    'revision', v_c.cartons_revision,
    'status', v_c.status,
    'gr_number', v_c.gr_number,
    'agency_name', v_agency_name,
    'client_name', v_client_name,
    'pickups', v_pickups,
    'drops', v_drops,
    'cartons', v_list
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_consignment_cartons_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consignment_cartons_read(uuid) TO authenticated, service_role;
