-- MONEY-5: the printed freight invoice needs the supplier's address.
--
-- CGST Rule 46 asks for the supplier's name, address and GSTIN on a tax invoice. The invoices page reads the agency's
-- legal name and GSTIN through agency_gst_treatment_read (owner and finance scope); the address the agency already
-- stores on transport_agencies (address, city, pincode) was not returned. This adds those three keys to the answer.
--
-- agency_gst_treatment_read: the 20261205010000_agency_gst_treatment.sql definition copied whole. The only change is
-- three more keys in the success answer. Same signature (no arguments), SECURITY DEFINER, search_path, caller
-- resolution (finance scope; the owner always passes), refusal and grants. Additive: no table or data change.

CREATE OR REPLACE FUNCTION public.agency_gst_treatment_read()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_row public.transport_agencies%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  SELECT * INTO v_row FROM public.transport_agencies WHERE id = v_agency_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'legal_name', v_row.company_name,
    'gstin', v_row.gstin,
    'state', v_row.state,
    'gst_treatment', v_row.gst_treatment,
    'sac_code', v_row.sac_code,
    'confirmed', v_row.gst_treatment_confirmed_at IS NOT NULL,
    'confirmed_at', v_row.gst_treatment_confirmed_at,
    -- MONEY-5: the business address the agency stored, for the printed invoice.
    'address', v_row.address,
    'city', v_row.city,
    'pincode', v_row.pincode
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_gst_treatment_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_gst_treatment_read() TO authenticated, service_role;
