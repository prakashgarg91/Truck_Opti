-- Per-client switch: may the agency enter a negotiated (quoted) price for this customer?
-- Off by default. Writes go through the function below, with the same checks as
-- agency_client_agreement_update (finance scope, operational agency, own agency only).
ALTER TABLE public.agency_client_agreements
  ADD COLUMN IF NOT EXISTS allow_negotiated_price boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.agency_client_set_negotiated_price(
  p_agreement_id uuid,
  p_allow boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF p_allow IS NULL THEN
    RAISE EXCEPTION 'Choose on or off.';
  END IF;

  UPDATE public.agency_client_agreements
  SET allow_negotiated_price = p_allow
  WHERE id = p_agreement_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client agreement not found or access denied.';
  END IF;

  RETURN jsonb_build_object('ok', true, 'allow_negotiated_price', p_allow);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_client_set_negotiated_price(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_client_set_negotiated_price(uuid, boolean) TO authenticated;
