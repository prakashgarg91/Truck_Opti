-- AUTH-1 (gap audit, auth.md): every driver invitation failed with "Different account".
--
-- DriverInvitationsPanel stores the invited phone as +91XXXXXXXXXX, driver registration stored drivers.phone as a
-- bare 10-digit number, and agency_driver_invitation_accept compared the two raw strings (whitespace stripped from
-- the driver side only), so every app-registered driver got invitation_recipient_mismatch.
--
-- This migration CREATE OR REPLACEs agency_driver_invitation_accept(text) with the 20261027000000_subscription_limits.sql
-- body copied whole. The ONLY change is the recipient check: the raw comparison still matches, and additionally both
-- values are normalised with public.agency_messaging_phone_e164 (20261206030000, the database's E.164 authority:
-- 10-digit Indian mobile -> +91, leading 0 or 91 accepted, spaces/dashes/brackets/dots removed) and compared.
-- Signature, RETURNS, LANGUAGE, SECURITY DEFINER, search_path, lock order and every other check are unchanged.
-- CREATE OR REPLACE keeps the existing ACL (EXECUTE revoked from PUBLIC and anon, granted to authenticated,
-- 20261011000000), so no grant statement is repeated here.
--
-- The frontend now stores E.164 on both sides as well (DriverRegisterPage and DriverInvitationsPanel). Existing
-- drivers rows keep the bare form they were saved with; this comparison is what makes them match.
--
-- Additive only: one CREATE OR REPLACE. Nothing is dropped, updated or rewritten.

CREATE OR REPLACE FUNCTION public.agency_driver_invitation_accept(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_driver_count integer;
  v_driver public.drivers%ROWTYPE;
  v_inv public.agency_driver_invitations%ROWTYPE;
  v_emp public.agency_driver_employment%ROWTYPE;
  v_state text;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Sign-in is required.';
  END IF;

  SELECT count(*)::int INTO v_driver_count FROM public.drivers d WHERE d.user_id = v_caller;

  IF v_driver_count = 0 THEN
    RAISE EXCEPTION 'No driver profile found for this account.';
  END IF;

  IF v_driver_count > 1 THEN
    RAISE EXCEPTION 'Multiple driver profiles found for this account.';
  END IF;

  SELECT * INTO v_driver FROM public.drivers d WHERE d.user_id = v_caller;

  IF btrim(coalesce(p_token, '')) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invitation_invalid');
  END IF;

  -- Lock order: subscription lock first, then rows. The agency is read without a row lock to know which lock.
  PERFORM public.agency_subscription_lock((
    SELECT i0.agency_id FROM public.agency_driver_invitations i0
    WHERE i0.token_hash = public.agency_token_hash(btrim(p_token))
  ));

  SELECT * INTO v_inv
  FROM public.agency_driver_invitations
  WHERE token_hash = public.agency_token_hash(btrim(p_token))
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invitation_invalid');
  END IF;

  IF NOT public.agency_is_operational(v_inv.agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_inv.status = 'accepted' THEN
    IF v_inv.accepted_by = v_caller THEN
      SELECT * INTO v_emp FROM public.agency_driver_employment e WHERE e.id = v_inv.employment_id;
      RETURN jsonb_build_object('ok', true, 'state', 'idempotent_replay', 'employment', to_jsonb(v_emp));
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'invitation_not_pending');
  END IF;

  IF v_inv.status = 'revoked' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invitation_revoked');
  END IF;

  IF v_inv.status = 'expired' OR v_inv.expires_at <= now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invitation_expired');
  END IF;

  -- AUTH-1: compare both sides normalised to E.164 (+91 for a 10-digit Indian mobile, leading 0 or 91 accepted),
  -- so +919876543210 on the invitation matches 9876543210 on the driver row. The old raw comparison is kept as an
  -- alternative, so no pair that matched before stops matching. A value that does not normalise never matches
  -- through the E.164 branch, and IS NOT TRUE makes the check fail closed on NULL.
  IF (
    regexp_replace(v_driver.phone, '[[:space:]]', '', 'g') = v_inv.invited_phone
    OR public.agency_messaging_phone_e164(v_driver.phone) = public.agency_messaging_phone_e164(v_inv.invited_phone)
  ) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invitation_recipient_mismatch');
  END IF;

  IF NOT public.driver_is_approved_for_assignment(v_driver.id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'driver_not_approved');
  END IF;

  SELECT * INTO v_emp
  FROM public.agency_driver_employment e
  WHERE e.driver_id = v_driver.id AND e.status = 'active'
  FOR UPDATE;

  IF FOUND THEN
    IF v_emp.agency_id <> v_inv.agency_id THEN
      RETURN jsonb_build_object('ok', false, 'error', 'driver_already_employed_elsewhere');
    END IF;
    v_state := 'already_employed';
  ELSE
    -- TO-152 S2 subscription guard.
    PERFORM public.agency_subscription_assert(v_inv.agency_id, 'driver_add', 1);
    INSERT INTO public.agency_driver_employment (agency_id, driver_id, status)
    VALUES (v_inv.agency_id, v_driver.id, 'active')
    RETURNING * INTO v_emp;
    v_state := 'accepted';
  END IF;

  UPDATE public.agency_driver_invitations
  SET status = 'accepted',
      accepted_by = v_caller,
      accepted_at = now(),
      accepted_driver_id = v_driver.id,
      employment_id = v_emp.id,
      version = version + 1
  WHERE id = v_inv.id;

  RETURN jsonb_build_object('ok', true, 'state', v_state, 'employment', to_jsonb(v_emp));
END;
$$;
