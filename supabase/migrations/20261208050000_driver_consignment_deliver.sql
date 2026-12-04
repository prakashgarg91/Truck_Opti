-- #70 item 3 (part 2): the driver records delivery of a consignment from the driver app.
--
-- Until now only dispatchers and fleet managers could record delivery (agency_consignment_record_delivery,
-- 20261203090000). The driver is the person at the receiver's door, so the same rules are now reachable
-- from the driver's trip page. Nothing about the staff path changes.
--
-- Link (read from the load plan, not from a new column):
--   agency_consignments.order_id -> agency_order_lines (order_id) -> agency_load_plan_lines (order_line_id)
--   -> agency_load_plan_jobs (load_id) -> agency_jobs (agency_job_id)
-- A driver may act on a consignment only when a job offer of theirs (job_offers.driver_id = caller's driver,
-- status accepted / pickup_arrived / in_transit / delivery_arrived) points at an agency job that carries
-- the consignment's order, and that agency job is assigned to the same driver.
--
-- Rules copied from agency_consignment_record_delivery (same order of checks, same error codes, same
-- lockout): receiver name, condition, note for damaged/short, version check, in_transit only, the receiver's
-- code with 5 wrong codes -> 15 minute lock, a right code -> code_confirmed. Differences, all deliberate:
--   * errors are returned as typed jsonb, never raised, for every caller-side refusal;
--   * the caller is the driver (drivers.user_id = auth.uid(), status approved); the driver never gets a code;
--   * an idempotent replay is answered only to the same driver, for the same consignment, before the
--     assignment check, so a retry after the trip has closed still gets its answer.
--
-- Also adds agency_driver_consignment_for_job(p_job_offer_id): what the driver app shows for the trip. It
-- returns the LR (gr_number), status, version, route labels (site label and city only), whether a delivery is
-- already recorded and how many code attempts remain. It never returns delivery_code, qr_token or tracking_token.
--
-- Additive only: two functions. No table, column, grant or policy is changed.

-- ---------------------------------------------------------------------------
-- 1. Read for the driver's trip page
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_driver_consignment_for_job(p_job_offer_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_driver_id uuid;
  v_driver_status text;
  v_job_id uuid;
  v_offer_status text;
  v_agency_id uuid;
  v_consignments jsonb;
BEGIN
  SELECT d.id, d.status INTO v_driver_id, v_driver_status
  FROM public.drivers d
  WHERE d.user_id = auth.uid();

  IF v_driver_id IS NULL OR v_driver_status IS DISTINCT FROM 'approved' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_assigned');
  END IF;

  SELECT jo.agency_job_id, jo.status INTO v_job_id, v_offer_status
  FROM public.job_offers jo
  WHERE jo.id = p_job_offer_id AND jo.driver_id = v_driver_id;

  IF v_job_id IS NULL
     OR v_offer_status NOT IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
     OR NOT EXISTS (SELECT 1 FROM public.agency_jobs aj WHERE aj.id = v_job_id AND aj.driver_id = v_driver_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_assigned');
  END IF;

  SELECT aj.agency_id INTO v_agency_id
  FROM public.agency_jobs aj
  WHERE aj.id = v_job_id;

  SELECT coalesce(
           jsonb_agg(jsonb_build_object(
             'consignment_id', c.id,
             'gr_number', c.gr_number,
             'status', c.status,
             'version', c.version,
             'delivery_recorded', EXISTS (
               SELECT 1 FROM public.agency_consignment_deliveries d WHERE d.consignment_id = c.id),
             'attempts_remaining', CASE
               WHEN c.delivery_code_locked_until IS NOT NULL AND c.delivery_code_locked_until > now() THEN 0
               ELSE 5 - c.delivery_code_failures END,
             'locked_until', CASE
               WHEN c.delivery_code_locked_until IS NOT NULL AND c.delivery_code_locked_until > now()
               THEN c.delivery_code_locked_until ELSE NULL END,
             'pickup_sites', (
               SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('label', s.label, 'city', s.city)), '[]'::jsonb)
               FROM public.agency_order_lines ol
               JOIN public.agency_client_sites s ON s.id = ol.pickup_site_id AND s.agency_id = ol.agency_id
               WHERE ol.order_id = c.order_id AND ol.agency_id = c.agency_id),
             'drop_sites', (
               SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('label', s.label, 'city', s.city)), '[]'::jsonb)
               FROM public.agency_order_lines ol
               JOIN public.agency_client_sites s ON s.id = ol.drop_site_id AND s.agency_id = ol.agency_id
               WHERE ol.order_id = c.order_id AND ol.agency_id = c.agency_id)
           ) ORDER BY c.gr_number),
           '[]'::jsonb)
  INTO v_consignments
  FROM public.agency_consignments c
  WHERE c.agency_id = v_agency_id
    AND c.order_id IN (
      SELECT ol.order_id
      FROM public.agency_load_plan_jobs pj
      JOIN public.agency_load_plan_lines li ON li.load_id = pj.load_id AND li.agency_id = pj.agency_id
      JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
      WHERE pj.agency_job_id = v_job_id);

  RETURN jsonb_build_object('ok', true, 'job_offer_id', p_job_offer_id, 'consignments', v_consignments);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_driver_consignment_for_job(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_driver_consignment_for_job(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The driver records the delivery
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_driver_consignment_deliver(
  p_job_offer_id uuid,
  p_consignment_id uuid,
  p_expected_version integer,
  p_idempotency_key text,
  p_received_by text,
  p_condition text,
  p_note text,
  p_delivery_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_driver_id uuid;
  v_driver_status text;
  v_job_id uuid;
  v_offer_status text;
  v_job public.agency_jobs%ROWTYPE;
  v_c public.agency_consignments%ROWTYPE;
  v_prev public.agency_consignment_events%ROWTYPE;
  v_key text;
  v_received_by text;
  v_condition text;
  v_note text;
  v_code text;
  v_confirmed boolean := false;
  v_failures integer;
  v_event_note text;
BEGIN
  SELECT d.id, d.status INTO v_driver_id, v_driver_status
  FROM public.drivers d
  WHERE d.user_id = auth.uid();

  IF v_driver_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'driver_not_found');
  END IF;
  IF v_driver_status IS DISTINCT FROM 'approved' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'driver_not_approved');
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;
  IF char_length(v_key) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'key_too_long');
  END IF;

  -- Lock order: agency job, then the idempotency key, then the consignment (the staff command takes the key
  -- and the consignment in the same order, so the two cannot deadlock on one key).
  SELECT jo.agency_job_id, jo.status INTO v_job_id, v_offer_status
  FROM public.job_offers jo
  WHERE jo.id = p_job_offer_id AND jo.driver_id = v_driver_id;

  IF v_job_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_assigned');
  END IF;

  SELECT * INTO v_job
  FROM public.agency_jobs aj
  WHERE aj.id = v_job_id
  FOR UPDATE;

  PERFORM pg_advisory_xact_lock(hashtext(v_job.agency_id::text || ':' || v_key));

  SELECT * INTO v_c
  FROM public.agency_consignments c
  WHERE c.id = p_consignment_id AND c.agency_id = v_job.agency_id
  FOR UPDATE;

  IF NOT FOUND OR NOT EXISTS (
    SELECT 1
    FROM public.agency_load_plan_jobs pj
    JOIN public.agency_load_plan_lines li ON li.load_id = pj.load_id AND li.agency_id = pj.agency_id
    JOIN public.agency_order_lines ol ON ol.id = li.order_line_id AND ol.agency_id = li.agency_id
    WHERE pj.agency_job_id = v_job_id AND ol.order_id = v_c.order_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- Replay of the same request by the same driver, answered before the assignment check.
  SELECT * INTO v_prev
  FROM public.agency_consignment_events e
  WHERE e.agency_id = v_c.agency_id AND e.idempotency_key = v_key;

  IF FOUND THEN
    IF v_prev.consignment_id = p_consignment_id AND v_prev.event = 'delivery_scanned' AND v_prev.actor = auth.uid() THEN
      RETURN jsonb_build_object(
        'ok', true, 'replay', true, 'status', v_prev.to_status, 'version', v_prev.version_after,
        'code_confirmed', coalesce(
          (SELECT d.code_confirmed FROM public.agency_consignment_deliveries d WHERE d.consignment_id = p_consignment_id),
          false)
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  -- The driver must be the one actively assigned to the job that carries this consignment.
  IF v_offer_status NOT IN ('accepted', 'pickup_arrived', 'in_transit', 'delivery_arrived')
     OR v_job.driver_id IS DISTINCT FROM v_driver_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_assigned');
  END IF;

  v_received_by := nullif(btrim(coalesce(p_received_by, '')), '');
  IF v_received_by IS NULL OR char_length(v_received_by) > 120 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_receiver');
  END IF;

  v_condition := btrim(coalesce(p_condition, ''));
  IF v_condition NOT IN ('good', 'damaged', 'short') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_condition');
  END IF;

  v_note := nullif(btrim(coalesce(p_note, '')), '');
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'note_too_long');
  END IF;
  IF v_condition <> 'good' AND v_note IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'note_required');
  END IF;

  IF p_expected_version IS NULL OR v_c.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_c.version);
  END IF;

  IF v_c.status = 'delivered' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_delivered');
  END IF;
  IF v_c.status <> 'in_transit' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'illegal_transition');
  END IF;

  v_code := nullif(regexp_replace(coalesce(p_delivery_code, ''), '\s', '', 'g'), '');
  IF v_code IS NOT NULL THEN
    IF v_c.delivery_code_locked_until IS NOT NULL AND v_c.delivery_code_locked_until > now() THEN
      RETURN jsonb_build_object('ok', false, 'error', 'code_locked', 'locked_until', v_c.delivery_code_locked_until);
    END IF;

    IF v_code !~ '^[0-9]{4}$' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_code');
    END IF;

    IF v_code <> v_c.delivery_code THEN
      -- Counted and kept: this RETURN commits the failure. The fifth wrong code locks for 15 minutes.
      v_failures := v_c.delivery_code_failures + 1;
      IF v_failures >= 5 THEN
        UPDATE public.agency_consignments
        SET delivery_code_failures = 0, delivery_code_locked_until = now() + interval '15 minutes'
        WHERE id = v_c.id;
        RETURN jsonb_build_object('ok', false, 'error', 'code_locked', 'locked_until', now() + interval '15 minutes');
      END IF;
      UPDATE public.agency_consignments
      SET delivery_code_failures = v_failures, delivery_code_locked_until = NULL
      WHERE id = v_c.id;
      RETURN jsonb_build_object('ok', false, 'error', 'code_incorrect', 'attempts_remaining', 5 - v_failures);
    END IF;

    v_confirmed := true;
  END IF;

  v_event_note := left(
    'Received by ' || v_received_by
      || CASE v_condition WHEN 'damaged' THEN ', goods damaged' WHEN 'short' THEN ', goods short' ELSE '' END
      || CASE WHEN v_confirmed THEN '; delivery code confirmed' ELSE '; no delivery code' END
      || CASE WHEN v_note IS NOT NULL THEN '. ' || v_note ELSE '' END,
    500);

  UPDATE public.agency_consignments
  SET status = 'delivered', version = version + 1, updated_at = now(),
      delivery_code_failures = 0, delivery_code_locked_until = NULL
  WHERE id = v_c.id
  RETURNING * INTO v_c;

  INSERT INTO public.agency_consignment_events
    (consignment_id, agency_id, event, from_status, to_status, actor, note, version_after, idempotency_key)
  VALUES
    (v_c.id, v_c.agency_id, 'delivery_scanned', 'in_transit', 'delivered', auth.uid(), v_event_note, v_c.version, v_key);

  INSERT INTO public.agency_consignment_deliveries
    (consignment_id, agency_id, received_by, condition, note, code_confirmed, recorded_by)
  VALUES
    (v_c.id, v_c.agency_id, v_received_by, v_condition, v_note, v_confirmed, auth.uid());

  RETURN jsonb_build_object('ok', true, 'status', v_c.status, 'version', v_c.version, 'code_confirmed', v_confirmed);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_driver_consignment_deliver(uuid, uuid, integer, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_driver_consignment_deliver(uuid, uuid, integer, text, text, text, text, text)
  TO authenticated, service_role;
