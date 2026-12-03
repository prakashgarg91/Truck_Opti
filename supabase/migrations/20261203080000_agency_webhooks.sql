-- #70 item 7: outgoing signed webhooks, so a client's system hears about each LR (consignment) change.
--
-- agency_webhook_endpoints: up to 5 live endpoints per agency. Each has an https URL, the events it wants and a
--   signing secret. The secret is shown ONCE (create / rotate). It is kept in plaintext because the sender must
--   compute an HMAC with it (the receiver checks the same HMAC); authenticated has no SELECT on signing_secret,
--   and only the service-role claim function hands it to the dispatcher.
-- agency_webhook_deliveries: the outbox. One row per (endpoint, event). A trigger on agency_consignment_events
--   fills it in the same transaction as the status change, so no event is lost and none is sent twice by us.
--   The webhook-dispatch Edge Function claims due rows (lease + attempt counter), signs and POSTs them, and
--   records each result. Retries back off from 1 minute to 24 hours, 8 attempts in all (about 45 hours).
--   5 given-up deliveries in a row pause the endpoint (paused_reason 'failing').
-- Writes happen ONLY through the SECURITY DEFINER commands below, which take no agency id (agency from
-- auth.uid(), scope 'dispatcher' = owner + dispatcher), the same as the ERP connector. Creating, rotating,
-- resuming and testing are integration writes and use the existing 'erp' subscription guard (no plan or price
-- change). Pausing and revoking always stay open. Additive only: no existing table or function changes.

CREATE TABLE IF NOT EXISTS public.agency_webhook_endpoints (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 60),
  url TEXT NOT NULL CHECK (char_length(url) <= 500 AND url LIKE 'https://%'),
  events TEXT[] NOT NULL CHECK (
    cardinality(events) >= 1
    AND events <@ ARRAY[
      'consignment.created', 'consignment.picked_up', 'consignment.in_transit',
      'consignment.delivered', 'consignment.receipt_confirmed', 'consignment.disputed'
    ]::text[]
  ),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'revoked')),
  paused_reason TEXT CHECK (paused_reason IS NULL OR paused_reason IN ('manual', 'failing')),
  signing_secret TEXT NOT NULL CHECK (signing_secret ~ '^whsec_[0-9a-f]{64}$'),
  secret_hint TEXT NOT NULL,
  failure_streak INTEGER NOT NULL DEFAULT 0 CHECK (failure_streak >= 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agency_webhook_endpoints_name_key UNIQUE (agency_id, name),
  CONSTRAINT agency_webhook_endpoints_idem_key UNIQUE (agency_id, idempotency_key),
  CONSTRAINT agency_webhook_endpoints_tenant_key UNIQUE (id, agency_id)
);

CREATE TABLE IF NOT EXISTS public.agency_webhook_deliveries (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  endpoint_id UUID NOT NULL,
  agency_id UUID NOT NULL REFERENCES public.transport_agencies (id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type = 'ping' OR event_type LIKE 'consignment.%'),
  source_event_id UUID,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ,
  last_status_code INTEGER CHECK (last_status_code IS NULL OR last_status_code BETWEEN 100 AND 599),
  last_error TEXT CHECK (last_error IS NULL OR char_length(last_error) <= 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivered_at TIMESTAMPTZ,
  CONSTRAINT agency_webhook_deliveries_endpoint_fk
    FOREIGN KEY (endpoint_id, agency_id)
    REFERENCES public.agency_webhook_endpoints (id, agency_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS agency_webhook_deliveries_once
  ON public.agency_webhook_deliveries (endpoint_id, source_event_id)
  WHERE source_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agency_webhook_deliveries_due
  ON public.agency_webhook_deliveries (next_attempt_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS agency_webhook_deliveries_by_agency
  ON public.agency_webhook_deliveries (agency_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agency_webhook_endpoints_by_agency
  ON public.agency_webhook_endpoints (agency_id, status);

ALTER TABLE public.agency_webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_webhook_deliveries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agency_webhook_endpoints_select ON public.agency_webhook_endpoints;
CREATE POLICY agency_webhook_endpoints_select ON public.agency_webhook_endpoints
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher']::text[])));

DROP POLICY IF EXISTS agency_webhook_deliveries_select ON public.agency_webhook_deliveries;
CREATE POLICY agency_webhook_deliveries_select ON public.agency_webhook_deliveries
  FOR SELECT TO authenticated
  USING (agency_id IN (SELECT public.agency_caller_agencies(ARRAY['dispatcher']::text[])));

REVOKE ALL ON public.agency_webhook_endpoints, public.agency_webhook_deliveries FROM PUBLIC, anon, authenticated;
-- Column-level SELECT: everything except signing_secret and the internal idempotency key.
GRANT SELECT (id, agency_id, name, url, events, status, paused_reason, secret_hint, failure_streak, version,
              created_by, created_at)
  ON public.agency_webhook_endpoints TO authenticated;
GRANT SELECT (id, endpoint_id, agency_id, event_type, source_event_id, payload, status, attempts, next_attempt_at,
              last_status_code, last_error, created_at, delivered_at)
  ON public.agency_webhook_deliveries TO authenticated;
GRANT ALL ON public.agency_webhook_endpoints, public.agency_webhook_deliveries TO service_role;

-- Internal: the event names an endpoint may subscribe to.
CREATE OR REPLACE FUNCTION public.agency_webhook_event_types()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT ARRAY[
    'consignment.created', 'consignment.picked_up', 'consignment.in_transit',
    'consignment.delivered', 'consignment.receipt_confirmed', 'consignment.disputed'
  ]::text[];
$$;

-- Internal: a fresh signing secret (two v4 uuids = 244 random bits from the server CSPRNG), 64 hex characters.
CREATE OR REPLACE FUNCTION public.agency_webhook_new_secret()
RETURNS text
LANGUAGE sql
VOLATILE
SET search_path = public
AS $$
  SELECT 'whsec_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
$$;

-- Internal: why a URL may not be used, or NULL when it may. The dispatcher checks the same rules again before
-- every request (supabase/functions/_shared/webhooks.ts). Only public https host names on the default port:
-- no IP literals, no user:password@, no localhost or private-only suffixes.
CREATE OR REPLACE FUNCTION public.agency_webhook_url_problem(p_url text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_url text := coalesce(p_url, '');
  v_rest text;
  v_authority text;
  v_host text;
  v_port text;
BEGIN
  IF v_url = '' THEN
    RETURN 'url_required';
  END IF;
  IF char_length(v_url) > 500 THEN
    RETURN 'url_too_long';
  END IF;
  IF v_url ~ '[[:space:][:cntrl:]\\]' THEN
    RETURN 'url_invalid';
  END IF;
  IF lower(left(v_url, 8)) <> 'https://' THEN
    RETURN 'url_not_https';
  END IF;
  v_rest := substr(v_url, 9);
  IF left(v_url, 8) <> 'https://' THEN
    RETURN 'url_invalid';
  END IF;
  v_authority := substring(v_rest FROM '^[^/?#]*');
  IF v_authority IS NULL OR v_authority = '' THEN
    RETURN 'url_invalid';
  END IF;
  IF position('@' IN v_authority) > 0 THEN
    RETURN 'url_has_credentials';
  END IF;
  IF left(v_authority, 1) = '[' THEN
    RETURN 'url_ip_address';
  END IF;
  v_host := lower(split_part(v_authority, ':', 1));
  v_port := CASE WHEN position(':' IN v_authority) > 0 THEN substr(v_authority, position(':' IN v_authority) + 1) END;
  IF v_port IS NOT NULL AND v_port <> '443' THEN
    RETURN 'url_port';
  END IF;
  v_host := rtrim(v_host, '.');
  IF v_host ~ '^[0-9.]+$' THEN
    RETURN 'url_ip_address';
  END IF;
  IF v_host = 'localhost' OR v_host ~ '\.(localhost|local|internal|intranet|lan|home|corp|home\.arpa|test|invalid|example)$' THEN
    RETURN 'url_private_host';
  END IF;
  IF char_length(v_host) > 253
     OR v_host !~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$' THEN
    RETURN 'url_invalid';
  END IF;
  RETURN NULL;
END;
$$;

-- Internal: the events list as given, de-duplicated and validated; NULL when it is empty or has an unknown name.
CREATE OR REPLACE FUNCTION public.agency_webhook_clean_events(p_events text[])
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_events IS NULL OR cardinality(p_events) = 0 THEN NULL
    WHEN NOT (p_events <@ public.agency_webhook_event_types()) THEN NULL
    ELSE ARRAY(
      SELECT t FROM unnest(public.agency_webhook_event_types()) WITH ORDINALITY AS u(t, n)
      WHERE t = ANY (p_events) ORDER BY n
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.agency_webhook_event_types() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agency_webhook_new_secret() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agency_webhook_url_problem(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.agency_webhook_clean_events(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_webhook_event_types() TO service_role;
GRANT EXECUTE ON FUNCTION public.agency_webhook_new_secret() TO service_role;
GRANT EXECUTE ON FUNCTION public.agency_webhook_url_problem(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.agency_webhook_clean_events(text[]) TO service_role;

-- ---------------------------------------------------------------------------------------------------------
-- Commands (owner and dispatcher)
-- ---------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.agency_webhook_endpoint_create(
  p_name text,
  p_url text,
  p_events text[],
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_max_live CONSTANT integer := 5;
  v_agency_id uuid;
  v_key text;
  v_name text;
  v_url text;
  v_events text[];
  v_problem text;
  v_existing public.agency_webhook_endpoints%ROWTYPE;
  v_secret text;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  PERFORM public.agency_subscription_assert(v_agency_id, 'erp', 0);

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RAISE EXCEPTION 'Idempotency key is required.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('webhook_ep:' || v_agency_id::text, 0));

  v_name := btrim(coalesce(p_name, ''));
  v_url := btrim(coalesce(p_url, ''));
  v_events := public.agency_webhook_clean_events(p_events);

  SELECT * INTO v_existing
  FROM public.agency_webhook_endpoints
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;
  IF FOUND THEN
    IF v_existing.name = v_name AND v_existing.url = v_url AND v_existing.events IS NOT DISTINCT FROM v_events THEN
      RETURN jsonb_build_object('ok', true, 'endpoint_id', v_existing.id, 'secret', NULL, 'replay', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF v_name = '' OR char_length(v_name) > 60 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'name_required');
  END IF;

  v_problem := public.agency_webhook_url_problem(v_url);
  IF v_problem IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_url', 'reason', v_problem);
  END IF;

  IF v_events IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_events');
  END IF;

  IF EXISTS (SELECT 1 FROM public.agency_webhook_endpoints WHERE agency_id = v_agency_id AND name = v_name) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'name_exists');
  END IF;

  IF (SELECT count(*) FROM public.agency_webhook_endpoints WHERE agency_id = v_agency_id AND status <> 'revoked') >= c_max_live THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_endpoints', 'limit', c_max_live);
  END IF;

  v_secret := public.agency_webhook_new_secret();

  INSERT INTO public.agency_webhook_endpoints (
    agency_id, name, url, events, signing_secret, secret_hint, idempotency_key, created_by
  )
  VALUES (v_agency_id, v_name, v_url, v_events, v_secret, right(v_secret, 4), v_key, auth.uid())
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('ok', true, 'endpoint_id', v_id, 'secret', v_secret, 'replay', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_webhook_endpoint_update(
  p_endpoint_id uuid,
  p_url text,
  p_events text[],
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_ep public.agency_webhook_endpoints%ROWTYPE;
  v_url text;
  v_events text[];
  v_problem text;
  v_new_version integer;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  SELECT * INTO v_ep
  FROM public.agency_webhook_endpoints
  WHERE id = p_endpoint_id AND agency_id = v_agency_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'endpoint_not_found');
  END IF;

  IF v_ep.status = 'revoked' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'endpoint_revoked');
  END IF;

  IF p_expected_version IS NULL OR v_ep.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_ep.version);
  END IF;

  v_url := btrim(coalesce(p_url, ''));
  v_problem := public.agency_webhook_url_problem(v_url);
  IF v_problem IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_url', 'reason', v_problem);
  END IF;

  v_events := public.agency_webhook_clean_events(p_events);
  IF v_events IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_events');
  END IF;

  UPDATE public.agency_webhook_endpoints
  SET url = v_url, events = v_events, version = version + 1
  WHERE id = p_endpoint_id
  RETURNING version INTO v_new_version;

  RETURN jsonb_build_object('ok', true, 'version', v_new_version);
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_webhook_endpoint_set_status(
  p_endpoint_id uuid,
  p_to_status text,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_ep public.agency_webhook_endpoints%ROWTYPE;
  v_new_version integer;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF p_to_status IS NULL OR p_to_status NOT IN ('active', 'paused', 'revoked') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_status');
  END IF;

  -- Resuming starts sending again, so it follows the integration guard. Pausing and revoking always work.
  IF p_to_status = 'active' THEN
    PERFORM public.agency_subscription_assert(v_agency_id, 'erp', 0);
  END IF;

  SELECT * INTO v_ep
  FROM public.agency_webhook_endpoints
  WHERE id = p_endpoint_id AND agency_id = v_agency_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'endpoint_not_found');
  END IF;

  IF p_expected_version IS NULL OR v_ep.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_ep.version);
  END IF;

  IF v_ep.status = 'revoked' OR v_ep.status = p_to_status THEN
    RETURN jsonb_build_object('ok', false, 'error', 'illegal_transition');
  END IF;

  UPDATE public.agency_webhook_endpoints
  SET status = p_to_status,
      paused_reason = CASE WHEN p_to_status = 'paused' THEN 'manual' ELSE NULL END,
      failure_streak = CASE WHEN p_to_status = 'active' THEN 0 ELSE failure_streak END,
      version = version + 1
  WHERE id = p_endpoint_id
  RETURNING version INTO v_new_version;

  IF p_to_status = 'revoked' THEN
    UPDATE public.agency_webhook_deliveries
    SET status = 'failed', locked_until = NULL, last_error = 'endpoint_revoked'
    WHERE endpoint_id = p_endpoint_id AND status = 'pending';
  END IF;

  RETURN jsonb_build_object('ok', true, 'status', p_to_status, 'version', v_new_version);
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_webhook_endpoint_rotate_secret(
  p_endpoint_id uuid,
  p_expected_version integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_ep public.agency_webhook_endpoints%ROWTYPE;
  v_secret text;
  v_new_version integer;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  PERFORM public.agency_subscription_assert(v_agency_id, 'erp', 0);

  SELECT * INTO v_ep
  FROM public.agency_webhook_endpoints
  WHERE id = p_endpoint_id AND agency_id = v_agency_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'endpoint_not_found');
  END IF;

  IF v_ep.status = 'revoked' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'endpoint_revoked');
  END IF;

  IF p_expected_version IS NULL OR v_ep.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_ep.version);
  END IF;

  v_secret := public.agency_webhook_new_secret();

  UPDATE public.agency_webhook_endpoints
  SET signing_secret = v_secret, secret_hint = right(v_secret, 4), version = version + 1
  WHERE id = p_endpoint_id
  RETURNING version INTO v_new_version;

  RETURN jsonb_build_object('ok', true, 'secret', v_secret, 'version', v_new_version);
END;
$$;

-- Queues one 'ping' to an active endpoint. A ping still waiting is returned instead of queueing another.
CREATE OR REPLACE FUNCTION public.agency_webhook_endpoint_send_test(p_endpoint_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_ep public.agency_webhook_endpoints%ROWTYPE;
  v_existing uuid;
  v_id uuid := gen_random_uuid();
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  PERFORM public.agency_subscription_assert(v_agency_id, 'erp', 0);

  SELECT * INTO v_ep
  FROM public.agency_webhook_endpoints
  WHERE id = p_endpoint_id AND agency_id = v_agency_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'endpoint_not_found');
  END IF;

  IF v_ep.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'endpoint_not_active');
  END IF;

  SELECT id INTO v_existing
  FROM public.agency_webhook_deliveries
  WHERE endpoint_id = p_endpoint_id AND event_type = 'ping' AND status = 'pending'
  LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'delivery_id', v_existing, 'replay', true);
  END IF;

  INSERT INTO public.agency_webhook_deliveries (id, endpoint_id, agency_id, event_type, payload)
  VALUES (
    v_id, p_endpoint_id, v_agency_id, 'ping',
    jsonb_build_object(
      'id', v_id,
      'type', 'ping',
      'created_at', to_jsonb(now()),
      'data', jsonb_build_object('endpoint_id', p_endpoint_id, 'message', 'Test event from TruckOpti')
    )
  );

  RETURN jsonb_build_object('ok', true, 'delivery_id', v_id, 'replay', false);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_webhook_endpoint_create(text, text, text[], text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_webhook_endpoint_update(uuid, text, text[], integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_webhook_endpoint_set_status(uuid, text, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_webhook_endpoint_rotate_secret(uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.agency_webhook_endpoint_send_test(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_webhook_endpoint_create(text, text, text[], text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_webhook_endpoint_update(uuid, text, text[], integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_webhook_endpoint_set_status(uuid, text, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_webhook_endpoint_rotate_secret(uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_webhook_endpoint_send_test(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------
-- The outbox trigger: one delivery per active, subscribed endpoint, in the same transaction as the event.
-- The payload carries the LR's ids, number, status and the client's order reference. No notes, no people.
-- ---------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.agency_webhook_enqueue_consignment_event()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_type text;
  v_payload jsonb;
BEGIN
  IF NEW.to_status IS NULL OR NEW.to_status NOT IN (
    'created', 'picked_up', 'in_transit', 'delivered', 'receipt_confirmed', 'disputed'
  ) THEN
    RETURN NULL;
  END IF;
  v_type := 'consignment.' || NEW.to_status;

  IF NOT EXISTS (
    SELECT 1 FROM public.agency_webhook_endpoints
    WHERE agency_id = NEW.agency_id AND status = 'active' AND v_type = ANY (events)
  ) THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_build_object(
    'id', NEW.id,
    'type', v_type,
    'created_at', to_jsonb(NEW.created_at),
    'data', jsonb_build_object(
      'consignment_id', c.id,
      'gr_number', c.gr_number,
      'status', NEW.to_status,
      'previous_status', NEW.from_status,
      'event', NEW.event,
      'order_id', c.order_id,
      'client_order_ref', o.client_order_ref
    )
  )
  INTO v_payload
  FROM public.agency_consignments c
  LEFT JOIN public.agency_orders o ON o.id = c.order_id AND o.agency_id = c.agency_id
  WHERE c.id = NEW.consignment_id AND c.agency_id = NEW.agency_id;

  IF v_payload IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.agency_webhook_deliveries (endpoint_id, agency_id, event_type, source_event_id, payload)
  SELECT e.id, NEW.agency_id, v_type, NEW.id, v_payload
  FROM public.agency_webhook_endpoints e
  WHERE e.agency_id = NEW.agency_id AND e.status = 'active' AND v_type = ANY (e.events)
  ON CONFLICT DO NOTHING;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_webhook_enqueue_consignment_event() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS agency_consignment_events_webhooks ON public.agency_consignment_events;
CREATE TRIGGER agency_consignment_events_webhooks
  AFTER INSERT ON public.agency_consignment_events
  FOR EACH ROW EXECUTE FUNCTION public.agency_webhook_enqueue_consignment_event();

-- ---------------------------------------------------------------------------------------------------------
-- Service role only: the dispatcher's claim and result.
-- ---------------------------------------------------------------------------------------------------------

-- Claims up to p_limit due deliveries for p_lease_seconds and counts the attempt. Returns the URL and secret the
-- dispatcher needs to sign and send each one. Deliveries whose last attempt never reported back are closed first.
CREATE OR REPLACE FUNCTION public.webhook_deliveries_claim(p_limit integer, p_lease_seconds integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_lease interval := make_interval(secs => least(greatest(coalesce(p_lease_seconds, 60), 15), 300));
  v_rows jsonb;
BEGIN
  UPDATE public.agency_webhook_deliveries
  SET status = 'failed', locked_until = NULL, last_error = coalesce(last_error, 'no_result')
  WHERE status = 'pending'
    AND locked_until IS NOT NULL AND locked_until < now()
    AND (attempts >= 8 OR (event_type = 'ping' AND attempts >= 1));

  WITH due AS (
    SELECT d.id
    FROM public.agency_webhook_deliveries d
    JOIN public.agency_webhook_endpoints e ON e.id = d.endpoint_id AND e.agency_id = d.agency_id
    WHERE d.status = 'pending'
      AND d.next_attempt_at <= now()
      AND (d.locked_until IS NULL OR d.locked_until < now())
      AND d.attempts < 8
      AND e.status = 'active'
      AND public.agency_is_operational(e.agency_id)
    ORDER BY d.next_attempt_at, d.created_at, d.id
    LIMIT v_limit
    FOR UPDATE OF d SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.agency_webhook_deliveries d
    SET attempts = d.attempts + 1, locked_until = now() + v_lease
    FROM due
    WHERE d.id = due.id
    RETURNING d.id, d.endpoint_id, d.attempts, d.event_type, d.payload, d.next_attempt_at, d.created_at
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'delivery_id', c.id,
    'attempt', c.attempts,
    'event_type', c.event_type,
    'payload', c.payload,
    'url', e.url,
    'secret', e.signing_secret
  ) ORDER BY c.next_attempt_at, c.created_at, c.id), '[]'::jsonb)
  INTO v_rows
  FROM claimed c
  JOIN public.agency_webhook_endpoints e ON e.id = c.endpoint_id;

  RETURN jsonb_build_object('ok', true, 'deliveries', v_rows);
END;
$$;

-- Records one attempt's result. A result for an older attempt (a lease that ran out and was claimed again) is
-- ignored. Pings are tried once; events back off 1m, 5m, 30m, 2h, 6h, 12h, 24h and give up after attempt 8.
CREATE OR REPLACE FUNCTION public.webhook_delivery_record(
  p_delivery_id uuid,
  p_attempt integer,
  p_ok boolean,
  p_status_code integer,
  p_error text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_backoff CONSTANT interval[] := ARRAY[
    interval '1 minute', interval '5 minutes', interval '30 minutes', interval '2 hours',
    interval '6 hours', interval '12 hours', interval '24 hours'
  ];
  c_pause_after CONSTANT integer := 5;
  v_d public.agency_webhook_deliveries%ROWTYPE;
  v_code integer;
  v_error text;
  v_streak integer;
  v_endpoint_id uuid;
BEGIN
  -- Lock order is endpoint first, then delivery: the same order agency_webhook_endpoint_set_status uses when a
  -- revoke closes pending deliveries, so a revoke and a result recorded at the same moment cannot deadlock.
  -- A delivery never changes endpoint, so the unlocked lookup of endpoint_id is safe.
  SELECT endpoint_id INTO v_endpoint_id FROM public.agency_webhook_deliveries WHERE id = p_delivery_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'delivery_not_found');
  END IF;
  PERFORM 1 FROM public.agency_webhook_endpoints WHERE id = v_endpoint_id FOR UPDATE;
  SELECT * INTO v_d FROM public.agency_webhook_deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'delivery_not_found');
  END IF;
  IF v_d.status <> 'pending' OR p_attempt IS NULL OR v_d.attempts <> p_attempt THEN
    RETURN jsonb_build_object('ok', false, 'error', 'stale_attempt');
  END IF;

  v_code := CASE WHEN p_status_code BETWEEN 100 AND 599 THEN p_status_code END;
  v_error := left(nullif(btrim(coalesce(p_error, '')), ''), 200);

  IF coalesce(p_ok, false) THEN
    UPDATE public.agency_webhook_deliveries
    SET status = 'delivered', delivered_at = now(), locked_until = NULL, last_status_code = v_code, last_error = NULL
    WHERE id = p_delivery_id;
    IF v_d.event_type <> 'ping' THEN
      UPDATE public.agency_webhook_endpoints SET failure_streak = 0 WHERE id = v_d.endpoint_id AND failure_streak <> 0;
    END IF;
    RETURN jsonb_build_object('ok', true, 'status', 'delivered');
  END IF;

  IF v_d.event_type = 'ping' OR v_d.attempts >= 8 THEN
    UPDATE public.agency_webhook_deliveries
    SET status = 'failed', locked_until = NULL, last_status_code = v_code, last_error = coalesce(v_error, 'failed')
    WHERE id = p_delivery_id;
    IF v_d.event_type <> 'ping' THEN
      UPDATE public.agency_webhook_endpoints
      SET failure_streak = failure_streak + 1
      WHERE id = v_d.endpoint_id
      RETURNING failure_streak INTO v_streak;
      IF v_streak >= c_pause_after THEN
        UPDATE public.agency_webhook_endpoints
        SET status = 'paused', paused_reason = 'failing', version = version + 1
        WHERE id = v_d.endpoint_id AND status = 'active';
      END IF;
    END IF;
    RETURN jsonb_build_object('ok', true, 'status', 'failed');
  END IF;

  UPDATE public.agency_webhook_deliveries
  SET locked_until = NULL, last_status_code = v_code, last_error = coalesce(v_error, 'failed'),
      next_attempt_at = now() + c_backoff[least(v_d.attempts, cardinality(c_backoff))]
  WHERE id = p_delivery_id;
  RETURN jsonb_build_object('ok', true, 'status', 'retrying');
END;
$$;

REVOKE ALL ON FUNCTION public.webhook_deliveries_claim(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.webhook_delivery_record(uuid, integer, boolean, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.webhook_deliveries_claim(integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.webhook_delivery_record(uuid, integer, boolean, integer, text) TO service_role;
