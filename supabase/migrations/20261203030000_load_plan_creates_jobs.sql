-- #66 (roadmap 3): an approved load plan creates jobs.
--
-- Before: agency_load_plan_approve validated and approved a plan but created nothing, so an approved plan
-- was a dead end. After: approval creates, per truck load, one consignment row in public.shipments (the
-- agency is the consignor of its own client load; LR and invoice numbers come from the existing trigger),
-- an 'agency_own_load' consent for the agency, and one 'pending' agency_jobs row carrying the load's truck
-- and weight. The Jobs board lists it like any other job. public.agency_load_plan_jobs links load, job
-- and consignment.
--
-- Cancelling an approved plan, or approving a newer version of the same name, cancels the plan's pending
-- jobs and consignments. It is refused, with nothing written, when a job already has a driver, a live
-- driver offer, an active truck reservation, or has moved past 'pending' ('jobs_started' on cancel,
-- 'previous_plan_started' on approve).
--
-- Truck and driver reservation stays with the existing driver-assignment flow: reserve_fleet_assignment
-- needs a driver and a live job offer, which a plan does not have yet.
--
-- Additive only: one new table, one widened CHECK, one internal helper, two replaced functions.
-- No existing row is changed or removed.

-- ---------------------------------------------------------------------------
-- 1. The agency's own load is a valid consent source
-- ---------------------------------------------------------------------------
ALTER TABLE public.shipment_agency_consents DROP CONSTRAINT IF EXISTS shipment_agency_consents_granted_via_check;
ALTER TABLE public.shipment_agency_consents ADD CONSTRAINT shipment_agency_consents_granted_via_check
  CHECK (granted_via IN ('customer_consent', 'platform_dispatch', 'admin_grant', 'agency_own_load'));

-- ---------------------------------------------------------------------------
-- 2. Link table: load -> job -> consignment (read-only for staff, written only by the approve RPC)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agency_load_plan_jobs (
  load_id uuid PRIMARY KEY,
  plan_id uuid NOT NULL,
  agency_id uuid NOT NULL,
  agency_job_id uuid NOT NULL UNIQUE REFERENCES public.agency_jobs (id) ON DELETE CASCADE,
  shipment_id uuid NOT NULL UNIQUE REFERENCES public.shipments (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agency_load_plan_jobs_load_fk
    FOREIGN KEY (load_id, plan_id) REFERENCES public.agency_load_plan_loads (id, plan_id) ON DELETE CASCADE,
  CONSTRAINT agency_load_plan_jobs_tenant_fk
    FOREIGN KEY (load_id, agency_id) REFERENCES public.agency_load_plan_loads (id, agency_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS agency_load_plan_jobs_by_plan ON public.agency_load_plan_jobs (plan_id);

ALTER TABLE public.agency_load_plan_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_load_plan_jobs_select ON public.agency_load_plan_jobs;
CREATE POLICY agency_load_plan_jobs_select ON public.agency_load_plan_jobs
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[])));

REVOKE ALL ON public.agency_load_plan_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agency_load_plan_jobs TO authenticated;
GRANT ALL ON public.agency_load_plan_jobs TO service_role;
REVOKE TRUNCATE ON public.agency_load_plan_jobs FROM service_role;

-- ---------------------------------------------------------------------------
-- 3. Internal helper: cancel a plan's pending jobs, or raise LP001 when one has started
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_load_plan_release_jobs(p_plan_id uuid, p_reason text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cancelled integer := 0;
BEGIN
  -- Lock the plan's jobs so a driver cannot be assigned between the check and the cancel.
  PERFORM 1
  FROM public.agency_jobs j
  JOIN public.agency_load_plan_jobs pj ON pj.agency_job_id = j.id
  WHERE pj.plan_id = p_plan_id
  ORDER BY j.id
  FOR UPDATE OF j;

  IF EXISTS (
    SELECT 1
    FROM public.agency_load_plan_jobs pj
    JOIN public.agency_jobs j ON j.id = pj.agency_job_id
    WHERE pj.plan_id = p_plan_id
      AND (
        j.status NOT IN ('pending', 'cancelled')
        OR (j.status = 'pending' AND j.driver_id IS NOT NULL)
        OR EXISTS (SELECT 1 FROM public.fleet_assignment_reservations r
                   WHERE r.agency_job_id = j.id AND r.status = 'active')
        OR EXISTS (SELECT 1 FROM public.job_offers o
                   WHERE o.shipment_id = j.shipment_id
                     AND o.status NOT IN ('declined', 'expired', 'cancelled'))
      )
  ) THEN
    RAISE EXCEPTION 'Load plan jobs have already started (%).', coalesce(p_reason, 'jobs_started')
      USING ERRCODE = 'LP001';
  END IF;

  UPDATE public.agency_jobs j
  SET status = 'cancelled'
  FROM public.agency_load_plan_jobs pj
  WHERE pj.agency_job_id = j.id AND pj.plan_id = p_plan_id AND j.status = 'pending';
  GET DIAGNOSTICS v_cancelled = ROW_COUNT;

  UPDATE public.shipments s
  SET status = 'cancelled'
  FROM public.agency_load_plan_jobs pj
  WHERE pj.shipment_id = s.id AND pj.plan_id = p_plan_id AND s.status = 'pending';

  UPDATE public.shipment_agency_consents c
  SET revoked_at = now()
  FROM public.agency_load_plan_jobs pj
  WHERE pj.shipment_id = c.shipment_id AND pj.agency_id = c.agency_id AND pj.plan_id = p_plan_id
    AND c.granted_via = 'agency_own_load' AND c.revoked_at IS NULL;

  RETURN v_cancelled;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_load_plan_release_jobs(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_load_plan_release_jobs(uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Approve: also releases the superseded plan's jobs and creates this plan's jobs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_load_plan_approve(p_plan_id uuid, p_expected_version integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_plan public.agency_load_plans%ROWTYPE;
  v_problems jsonb;
  v_ids jsonb;
  v_clash jsonb;
  v_updated public.agency_load_plans%ROWTYPE;
  v_load record;
  v_seq integer := 0;
  v_origin text;
  v_destination text;
  v_pickup_from timestamptz;
  v_shipment uuid;
  v_job uuid;
  v_job_ids jsonb := '[]'::jsonb;
  v_prior uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  -- One approval or cancellation at a time per agency: allocation clashes cannot race.
  PERFORM pg_advisory_xact_lock(hashtextextended('load_plan_approve:' || v_agency_id::text, 0));

  -- TO-152 S2 subscription guard (dispatch).
  PERFORM public.agency_subscription_assert(v_agency_id, 'dispatch', 1);

  SELECT * INTO v_plan
  FROM public.agency_load_plans
  WHERE id = p_plan_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_plan.status <> 'draft' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'illegal_transition', 'status', v_plan.status);
  END IF;

  IF p_expected_version IS NULL OR v_plan.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_plan.version);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.agency_load_plan_loads l WHERE l.plan_id = v_plan.id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'empty_plan');
  END IF;

  -- Share-lock the order and truck rows so a concurrent cancel or maintenance block waits for this
  -- approval (and then sees the approved plan) instead of slipping in after the staleness check.
  PERFORM 1
  FROM public.agency_orders o
  WHERE o.agency_id = v_agency_id
    AND o.id IN (
      SELECT ol.order_id
      FROM public.agency_load_plan_lines li
      JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
      WHERE li.plan_id = v_plan.id)
  ORDER BY o.id
  FOR SHARE;

  PERFORM 1
  FROM public.agency_trucks t
  WHERE t.agency_id = v_agency_id
    AND t.id IN (SELECT l.truck_id FROM public.agency_load_plan_loads l WHERE l.plan_id = v_plan.id)
  ORDER BY t.id
  FOR SHARE;

  -- Re-validate against today's orders and trucks.
  SELECT coalesce(jsonb_agg(DISTINCT q.order_line_id), '[]'::jsonb) INTO v_ids
  FROM (
    SELECT li.order_line_id
    FROM public.agency_load_plan_lines li
    JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
    JOIN public.agency_orders o ON o.id = ol.order_id AND o.agency_id = ol.agency_id
    WHERE li.plan_id = v_plan.id AND o.status = 'cancelled'
  ) q;

  SELECT coalesce(jsonb_agg(p), '[]'::jsonb) INTO v_problems
  FROM (
    SELECT jsonb_build_object('code', 'order_cancelled', 'order_line_id', x.order_line_id) AS p
    FROM jsonb_array_elements_text(v_ids) AS x(order_line_id)
    UNION ALL
    SELECT jsonb_build_object('code', 'truck_unavailable', 'truck_id', l.truck_id)
    FROM public.agency_load_plan_loads l
    JOIN public.agency_trucks t ON t.id = l.truck_id AND t.agency_id = l.agency_id
    WHERE l.plan_id = v_plan.id AND t.maintenance_blocked
    UNION ALL
    SELECT jsonb_build_object('code', 'over_allocated', 'order_line_id', li.order_line_id)
    FROM public.agency_load_plan_lines li
    JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
    WHERE li.plan_id = v_plan.id AND li.quantity > ol.quantity
    UNION ALL
    SELECT jsonb_build_object('code', 'weight_missing', 'order_line_id', li.order_line_id)
    FROM public.agency_load_plan_lines li
    JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
    WHERE li.plan_id = v_plan.id
      AND public.agency_load_plan_weight(li.quantity, ol.unit, ol.weight_per_unit_kg) IS NULL
    UNION ALL
    SELECT jsonb_build_object('code', 'over_capacity', 'truck_id', l.truck_id,
                              'total_kg', sum(public.agency_load_plan_weight(li.quantity, ol.unit, ol.weight_per_unit_kg)),
                              'payload_kg', coalesce(max(t.payload_kg), 0))
    FROM public.agency_load_plan_loads l
    JOIN public.agency_trucks t ON t.id = l.truck_id AND t.agency_id = l.agency_id
    JOIN public.agency_load_plan_lines li ON li.load_id = l.id
    JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
    WHERE l.plan_id = v_plan.id
    GROUP BY l.id, l.truck_id
    HAVING sum(public.agency_load_plan_weight(li.quantity, ol.unit, ol.weight_per_unit_kg)) > coalesce(max(t.payload_kg), 0)
  ) s;

  IF jsonb_array_length(v_problems) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'stale_plan', 'order_line_ids', v_ids, 'problems', v_problems);
  END IF;

  -- A line may sit in only one APPROVED plan per name lineage (a newer version supersedes its own name).
  SELECT coalesce(jsonb_agg(DISTINCT li.order_line_id), '[]'::jsonb) INTO v_clash
  FROM public.agency_load_plan_lines li
  JOIN public.agency_load_plan_lines other ON other.order_line_id = li.order_line_id
                                          AND other.agency_id = li.agency_id
                                          AND other.plan_id <> li.plan_id
  JOIN public.agency_load_plans op ON op.id = other.plan_id AND op.agency_id = other.agency_id
  WHERE li.plan_id = v_plan.id AND op.status = 'approved' AND op.name <> v_plan.name;

  IF jsonb_array_length(v_clash) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'line_already_planned', 'order_line_ids', v_clash);
  END IF;

  -- A newer version replaces the approved plan of the same name, so that plan's jobs are cancelled.
  -- Refused (and nothing written) when one of them already has a driver, an offer or is moving.
  FOR v_prior IN
    SELECT op.id FROM public.agency_load_plans op
    WHERE op.agency_id = v_agency_id AND op.name = v_plan.name AND op.status = 'approved' AND op.id <> v_plan.id
    ORDER BY op.id
  LOOP
    PERFORM public.agency_load_plan_release_jobs(v_prior, 'previous_plan_started');
  END LOOP;

  -- Refresh the stored totals from the weights as they are now (the plan is still a draft).
  UPDATE public.agency_load_plan_loads l
  SET total_kg = round(s.total, 2),
      utilization_pct = CASE WHEN s.cap IS NOT NULL AND s.cap > 0 THEN round(s.total / s.cap * 100, 2) ELSE 0 END
  FROM (
    SELECT l2.id,
           sum(public.agency_load_plan_weight(li.quantity, ol.unit, ol.weight_per_unit_kg)) AS total,
           max(t.payload_kg) AS cap
    FROM public.agency_load_plan_loads l2
    JOIN public.agency_trucks t ON t.id = l2.truck_id AND t.agency_id = l2.agency_id
    JOIN public.agency_load_plan_lines li ON li.load_id = l2.id
    JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
    WHERE l2.plan_id = v_plan.id
    GROUP BY l2.id
  ) s
  WHERE l.id = s.id;

  PERFORM pg_advisory_xact_lock(hashtextextended('load_plan_name:' || v_agency_id::text || ':' || v_plan.name, 0));

  UPDATE public.agency_load_plans
  SET status = 'superseded', version = version + 1
  WHERE agency_id = v_agency_id AND name = v_plan.name AND status = 'approved' AND id <> v_plan.id;

  UPDATE public.agency_load_plans
  SET status = 'approved', version = version + 1, approved_by = auth.uid(), approved_at = now()
  WHERE id = v_plan.id
  RETURNING * INTO v_updated;

  -- #66: one consignment (shipment) and one pending agency job per truck load, so the approved plan
  -- shows on the Jobs board with its truck. The agency is the consignor of its own client loads.
  FOR v_load IN
    SELECT l.id, l.truck_id, l.total_kg, t.vehicle_type, t.rc_number
    FROM public.agency_load_plan_loads l
    JOIN public.agency_trucks t ON t.id = l.truck_id AND t.agency_id = l.agency_id
    WHERE l.plan_id = v_plan.id
    ORDER BY l.id
  LOOP
    v_seq := v_seq + 1;

    SELECT left(coalesce(string_agg(DISTINCT ps.label, ', '), 'Pickup not set'), 200),
           left(coalesce(string_agg(DISTINCT ds.label, ', '), 'Drop not set'), 200),
           min(ol.pickup_from)
      INTO v_origin, v_destination, v_pickup_from
    FROM public.agency_load_plan_lines li
    JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
    LEFT JOIN public.agency_client_sites ps ON ps.id = ol.pickup_site_id AND ps.agency_id = ol.agency_id
    LEFT JOIN public.agency_client_sites ds ON ds.id = ol.drop_site_id AND ds.agency_id = ol.agency_id
    WHERE li.load_id = v_load.id;

    INSERT INTO public.shipments (
      shipment_id, origin, destination, status, total_weight, vehicle_type, vehicle_number,
      pickup_date, goods_description, created_by
    ) VALUES (
      'LP-' || upper(right(replace(v_load.id::text, '-', ''), 12)),
      v_origin, v_destination, 'pending', v_load.total_kg, v_load.vehicle_type, v_load.rc_number,
      (v_pickup_from AT TIME ZONE 'Asia/Kolkata')::date,
      left(format('Load plan %s (version %s), load %s', v_plan.name, v_plan.plan_version, v_seq), 500),
      -- No personal owner: shipments RLS and revoke_agency_for_shipment treat created_by as the
      -- customer, so naming the approving dispatcher would give them access that outlives their
      -- agency membership. The agency reaches these rows through its job and consent instead.
      NULL
    )
    RETURNING id INTO v_shipment;

    INSERT INTO public.shipment_agency_consents (shipment_id, agency_id, granted_by, granted_via)
    VALUES (v_shipment, v_agency_id, auth.uid(), 'agency_own_load');

    INSERT INTO public.agency_jobs (agency_id, shipment_id, truck_id, status, weight_kg, notes)
    VALUES (
      v_agency_id, v_shipment, v_load.truck_id, 'pending', v_load.total_kg,
      left(format('From load plan %s (version %s), load %s', v_plan.name, v_plan.plan_version, v_seq), 500)
    )
    RETURNING id INTO v_job;

    INSERT INTO public.agency_load_plan_jobs (load_id, plan_id, agency_id, agency_job_id, shipment_id)
    VALUES (v_load.id, v_plan.id, v_agency_id, v_job, v_shipment);

    v_job_ids := v_job_ids || to_jsonb(v_job);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'state', 'approved', 'version', v_updated.version,
                            'jobs_created', jsonb_array_length(v_job_ids), 'job_ids', v_job_ids);
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'concurrent_conflict');
  WHEN SQLSTATE 'LP001' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'previous_plan_started');
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Cancel: an approved plan's pending jobs are cancelled with it
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_load_plan_cancel(p_plan_id uuid, p_expected_version integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_plan public.agency_load_plans%ROWTYPE;
  v_updated public.agency_load_plans%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('load_plan_approve:' || v_agency_id::text, 0));

  SELECT * INTO v_plan
  FROM public.agency_load_plans
  WHERE id = p_plan_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_plan.status NOT IN ('draft', 'approved') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'illegal_transition', 'status', v_plan.status);
  END IF;

  IF p_expected_version IS NULL OR v_plan.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_plan.version);
  END IF;

  IF v_plan.status = 'approved' AND EXISTS (
    SELECT 1
    FROM public.agency_load_plan_lines li
    JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
    JOIN public.agency_consignments c ON c.order_id = ol.order_id AND c.agency_id = ol.agency_id
    WHERE li.plan_id = v_plan.id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'has_consignments');
  END IF;

  -- #66: an approved plan's jobs are cancelled with it, unless one has already started.
  IF v_plan.status = 'approved' THEN
    PERFORM public.agency_load_plan_release_jobs(v_plan.id, 'jobs_started');
  END IF;

  UPDATE public.agency_load_plans
  SET status = 'cancelled', version = version + 1
  WHERE id = v_plan.id
  RETURNING * INTO v_updated;

  RETURN jsonb_build_object('ok', true, 'state', 'cancelled', 'version', v_updated.version);
EXCEPTION
  WHEN SQLSTATE 'LP001' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'jobs_started');
END;
$$;
REVOKE ALL ON FUNCTION public.agency_load_plan_cancel(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_load_plan_save(text, uuid, jsonb, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_load_plan_approve(uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_load_plan_cancel(uuid, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.agency_load_plan_approve(uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_load_plan_cancel(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_load_plan_approve(uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_load_plan_cancel(uuid, integer) TO authenticated, service_role;
