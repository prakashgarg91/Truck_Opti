-- Gap audit BOOK-11 (P1): the customer-to-agency handoff could not be used.
--
-- To let an agency quote on a booking, the customer had to paste the agency's raw uuid, which no agency page
-- shows, and only on the one-time booking success screen. The agency then saw "Shipment ···xxxx" and a date,
-- with no route, weight or truck type to price it.
--
-- Change (additive; authorize_agency_for_shipment and its rules are unchanged and still do the grant):
--   * agency_share_codes: one short code per agency (8 characters, no 0/O/1/I), minted on first ask. RLS on,
--     no policy, no client grant.
--   * agency_share_code(): the caller's agency code (owner, or active staff of any scope via
--     agency_caller_agencies). {ok:false, error:'not_an_agency'} for anyone else. EXECUTE: authenticated.
--   * authorize_agency_by_share_code(p_shipment_id, p_code): the shipment owner authorises the agency behind
--     the code. The ownership check runs first, so a non-owner learns nothing about codes. The grant itself is
--     authorize_agency_for_shipment (no self-grant, approved agency, pending shipment, idempotent replay). The
--     answer adds the agency's company name, never its id. EXECUTE: authenticated.
--   * agency_consented_shipments(): for the caller's agencies (same scopes that read consents), the shipments
--     with an active consent and only what is needed to price them: reference, route, weight, truck type,
--     pickup date, status and when consent was given. No customer, goods, value or fare. EXECUTE: authenticated.

CREATE TABLE IF NOT EXISTS public.agency_share_codes (
  agency_id uuid PRIMARY KEY REFERENCES public.transport_agencies(id) ON DELETE CASCADE,
  code text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agency_share_codes_code_format CHECK (code ~ '^[2-9A-HJ-NP-Z]{8}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS agency_share_codes_code_key ON public.agency_share_codes (code);

ALTER TABLE public.agency_share_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agency_share_codes FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.agency_share_codes TO service_role;

CREATE OR REPLACE FUNCTION public.agency_share_code()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_agency_id uuid;
  v_code text;
  v_bytes bytea;
  v_try integer := 0;
  i integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_an_agency');
  END IF;

  -- The agency the caller owns comes first; otherwise one where they are active staff.
  SELECT a INTO v_agency_id
  FROM public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]) a
  ORDER BY (EXISTS (SELECT 1 FROM public.transport_agencies ta WHERE ta.id = a AND ta.user_id = auth.uid())) DESC, a
  LIMIT 1;

  IF v_agency_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_an_agency');
  END IF;

  SELECT sc.code INTO v_code FROM public.agency_share_codes sc WHERE sc.agency_id = v_agency_id;

  WHILE v_code IS NULL LOOP
    v_try := v_try + 1;
    IF v_try > 20 THEN
      RAISE EXCEPTION 'Could not create an agency code. Please try again.';
    END IF;
    -- 8 characters from the random bytes of a v4 uuid (bytes 0-5 and 10-11 carry no version bits).
    v_bytes := uuid_send(gen_random_uuid());
    v_code := '';
    FOREACH i IN ARRAY ARRAY[0, 1, 2, 3, 4, 5, 10, 11] LOOP
      v_code := v_code || substr(v_alphabet, 1 + (get_byte(v_bytes, i) % 32), 1);
    END LOOP;
    BEGIN
      INSERT INTO public.agency_share_codes (agency_id, code) VALUES (v_agency_id, v_code)
      ON CONFLICT (agency_id) DO NOTHING;
    EXCEPTION WHEN unique_violation THEN
      v_code := NULL; -- the code is taken by another agency: draw again
      CONTINUE;
    END;
    SELECT sc.code INTO v_code FROM public.agency_share_codes sc WHERE sc.agency_id = v_agency_id;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'code', v_code);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_share_code() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_share_code() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.authorize_agency_by_share_code(p_shipment_id uuid, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text;
  v_agency_id uuid;
  v_agency_name text;
  v_result jsonb;
BEGIN
  -- Same ownership predicate as authorize_agency_for_shipment, checked first so that a non-owner cannot use
  -- this to test codes.
  IF NOT EXISTS (
    SELECT 1
    FROM public.shipments s
    LEFT JOIN public.customers c ON c.id = s.customer_id
    WHERE s.id = p_shipment_id
      AND (
        s.customer_id = auth.uid()
        OR s.created_by = auth.uid()
        OR c.created_by = auth.uid()
      )
  ) THEN
    RAISE EXCEPTION 'Shipment not found or access denied';
  END IF;

  v_code := upper(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g'));

  SELECT sc.agency_id, ta.company_name
    INTO v_agency_id, v_agency_name
  FROM public.agency_share_codes sc
  JOIN public.transport_agencies ta ON ta.id = sc.agency_id
  WHERE sc.code = v_code;

  IF v_agency_id IS NULL THEN
    RAISE EXCEPTION 'No agency has this code. Check the code with the agency.';
  END IF;

  v_result := public.authorize_agency_for_shipment(p_shipment_id, v_agency_id);

  RETURN jsonb_build_object('state', v_result->>'state', 'agency_name', v_agency_name);
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_agency_by_share_code(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.authorize_agency_by_share_code(uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.agency_consented_shipments()
RETURNS TABLE (
  shipment_id uuid,
  reference text,
  origin text,
  destination text,
  total_weight numeric,
  vehicle_type text,
  pickup_date date,
  status text,
  granted_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT s.id,
         s.shipment_id::text,
         s.origin::text,
         s.destination::text,
         s.total_weight::numeric,
         s.vehicle_type::text,
         s.pickup_date::date,
         s.status::text,
         sac.created_at
  FROM public.shipment_agency_consents sac
  JOIN public.shipments s ON s.id = sac.shipment_id
  WHERE sac.revoked_at IS NULL
    AND sac.agency_id IN (
      SELECT public.agency_caller_agencies(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[])
    )
  ORDER BY sac.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.agency_consented_shipments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_consented_shipments() TO authenticated, service_role;
