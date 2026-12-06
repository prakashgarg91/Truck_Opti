-- MONEY-4: reverse a wrongly recorded invoice receipt, vendor payment or driver advance recovery.
--
-- Before: the three ledgers (agency_invoice_payments, agency_vendor_payments, agency_driver_advance_recoveries) are
-- append-only and accept only positive amounts, and the parent can be cancelled only while it has no ledger row at
-- all. A double-entered or mistyped receipt therefore left the invoice, bill or advance wrong for good.
--
-- After (the ledgers stay append-only; no existing row is changed or deleted):
--   * Each ledger gains two nullable columns: reverses_<row>_id (the row this one reverses) and reversal_reason.
--     A reversal is a contra row: the same amounts negated (TDS too for receipts), the same method / mode, reference
--     and date as the original, a required reason, created_by = the caller. A row is reversed at most once (unique
--     index) and a contra row is never reversed itself.
--   * The positive-amount CHECKs are replaced by CHECKs that keep every ordinary row exactly as before (amount > 0,
--     TDS >= 0, no reason) and allow only a properly linked contra row to be negative. Every existing row satisfies
--     the new CHECKs (they have no reversal link and positive amounts), so they are added validated.
--   * Three finance-only commands, SECURITY DEFINER with a fixed search_path, no agency argument, same caller checks as
--     the matching record command, mandatory idempotency key with replay:
--       agency_invoice_payment_reverse(payment, expected_version, reason, key)   (as agency_invoice_record_payment)
--       agency_vendor_payment_reverse(payment, reason, key)                       (as agency_vendor_payment_record)
--       agency_driver_advance_recovery_reverse(recovery, reason, key)             (as agency_driver_advance_recover)
--     Each locks the parent, adds the contra row, recomputes paid_paise / tds_paise / recovered_paise and the status
--     (nothing left = issued or open), bumps the invoice version, and checks that the ledger still adds up.
--   * agency_invoice_cancel, agency_vendor_bill_cancel and agency_driver_advance_cancel (copied from their latest
--     definitions) now refuse only while a ledger row is not reversed, so a fully reversed parent can be cancelled.

-- ---------------------------------------------------------------------------
-- Columns, links and CHECKs
-- ---------------------------------------------------------------------------
ALTER TABLE public.agency_invoice_payments
  ADD COLUMN IF NOT EXISTS reverses_payment_id uuid REFERENCES public.agency_invoice_payments (id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reversal_reason text;

ALTER TABLE public.agency_vendor_payments
  ADD COLUMN IF NOT EXISTS reverses_payment_id uuid REFERENCES public.agency_vendor_payments (id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reversal_reason text;

ALTER TABLE public.agency_driver_advance_recoveries
  ADD COLUMN IF NOT EXISTS reverses_recovery_id uuid REFERENCES public.agency_driver_advance_recoveries (id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reversal_reason text;

CREATE UNIQUE INDEX IF NOT EXISTS agency_invoice_payments_reversed_once
  ON public.agency_invoice_payments (reverses_payment_id) WHERE reverses_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS agency_vendor_payments_reversed_once
  ON public.agency_vendor_payments (reverses_payment_id) WHERE reverses_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS agency_driver_advance_recoveries_reversed_once
  ON public.agency_driver_advance_recoveries (reverses_recovery_id) WHERE reverses_recovery_id IS NOT NULL;

-- Replace the bare positive-amount CHECKs (unnamed column constraints, found by their definition).
DO $chk$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c
    WHERE c.contype = 'c'
      AND (
        (c.conrelid = 'public.agency_invoice_payments'::regclass
           AND pg_get_constraintdef(c.oid) IN ('CHECK ((amount_paise > 0))', 'CHECK ((tds_paise >= 0))'))
        OR (c.conrelid = 'public.agency_vendor_payments'::regclass
           AND pg_get_constraintdef(c.oid) = 'CHECK ((amount_paise > 0))')
        OR (c.conrelid = 'public.agency_driver_advance_recoveries'::regclass
           AND pg_get_constraintdef(c.oid) = 'CHECK ((amount_paise > 0))')
      )
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_invoice_payments_amount_or_contra') THEN
    ALTER TABLE public.agency_invoice_payments ADD CONSTRAINT agency_invoice_payments_amount_or_contra CHECK (
      (reverses_payment_id IS NULL AND amount_paise > 0 AND tds_paise >= 0 AND reversal_reason IS NULL)
      OR (reverses_payment_id IS NOT NULL AND amount_paise < 0 AND tds_paise <= 0
          AND reversal_reason IS NOT NULL AND char_length(btrim(reversal_reason)) BETWEEN 1 AND 300)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_vendor_payments_amount_or_contra') THEN
    ALTER TABLE public.agency_vendor_payments ADD CONSTRAINT agency_vendor_payments_amount_or_contra CHECK (
      (reverses_payment_id IS NULL AND amount_paise > 0 AND reversal_reason IS NULL)
      OR (reverses_payment_id IS NOT NULL AND amount_paise < 0
          AND reversal_reason IS NOT NULL AND char_length(btrim(reversal_reason)) BETWEEN 1 AND 300)
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_driver_advance_recoveries_amount_or_contra') THEN
    ALTER TABLE public.agency_driver_advance_recoveries ADD CONSTRAINT agency_driver_advance_recoveries_amount_or_contra CHECK (
      (reverses_recovery_id IS NULL AND amount_paise > 0 AND reversal_reason IS NULL)
      OR (reverses_recovery_id IS NOT NULL AND amount_paise < 0
          AND reversal_reason IS NOT NULL AND char_length(btrim(reversal_reason)) BETWEEN 1 AND 300)
    );
  END IF;
END
$chk$;

-- ---------------------------------------------------------------------------
-- agency_invoice_payment_reverse (caller checks as agency_invoice_record_payment, 20261207010000)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_invoice_payment_reverse(
  p_payment_id uuid,
  p_expected_version integer,
  p_reason text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_reason text;
  v_orig public.agency_invoice_payments%ROWTYPE;
  v_existing public.agency_invoice_payments%ROWTYPE;
  v_inv public.agency_invoices%ROWTYPE;
  v_id uuid;
  v_new_paid bigint;
  v_new_tds bigint;
  v_new_status text;
  v_new_version integer;
  v_sum bigint;
  v_tds_sum bigint;
  v_constraint text;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  SELECT * INTO v_orig
  FROM public.agency_invoice_payments
  WHERE id = p_payment_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- The invoice row lock serialises every payment and reversal on this invoice.
  SELECT * INTO v_inv
  FROM public.agency_invoices
  WHERE id = v_orig.invoice_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_reason := btrim(coalesce(p_reason, ''));

  -- Replay of the same request, answered before the version and state rules.
  SELECT * INTO v_existing
  FROM public.agency_invoice_payments
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.reverses_payment_id = p_payment_id AND v_existing.reversal_reason = v_reason THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'payment_id', v_existing.id,
                                'paid_paise', v_inv.paid_paise, 'status', v_inv.status, 'version', v_inv.version);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF v_reason = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  IF char_length(v_reason) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_too_long');
  END IF;

  IF v_orig.reverses_payment_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_reverse_reversal');
  END IF;

  IF EXISTS (SELECT 1 FROM public.agency_invoice_payments c WHERE c.reverses_payment_id = v_orig.id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_reversed');
  END IF;

  IF v_inv.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invoice_cancelled');
  END IF;

  IF p_expected_version IS NULL OR v_inv.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_inv.version);
  END IF;

  BEGIN
    INSERT INTO public.agency_invoice_payments (
      invoice_id, agency_id, amount_paise, tds_paise, method, reference, received_on, idempotency_key, created_by,
      reverses_payment_id, reversal_reason
    ) VALUES (
      v_orig.invoice_id, v_agency_id, -v_orig.amount_paise, -v_orig.tds_paise, v_orig.method, v_orig.reference,
      v_orig.received_on, v_key, auth.uid(), v_orig.id, v_reason
    )
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint = 'agency_invoice_payments_idem_key' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
    END IF;
    IF v_constraint = 'agency_invoice_payments_reversed_once' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'already_reversed');
    END IF;
    RAISE;
  END;

  v_new_paid := v_inv.paid_paise - (v_orig.amount_paise + v_orig.tds_paise);
  v_new_tds := v_inv.tds_paise - v_orig.tds_paise;
  v_new_status := CASE
    WHEN v_new_paid = 0 THEN 'issued'
    WHEN v_new_paid = v_inv.total_paise THEN 'paid'
    ELSE 'partly_paid'
  END;

  UPDATE public.agency_invoices
  SET paid_paise = v_new_paid, tds_paise = v_new_tds, status = v_new_status, version = version + 1, updated_at = now()
  WHERE id = v_inv.id
  RETURNING version INTO v_new_version;

  -- Invariant guard: the payment rows must still add up to paid_paise and to tds_paise, or the whole call rolls back.
  SELECT coalesce(sum(amount_paise + tds_paise), 0)::bigint, coalesce(sum(tds_paise), 0)::bigint
    INTO v_sum, v_tds_sum
  FROM public.agency_invoice_payments WHERE invoice_id = v_inv.id;
  IF v_sum <> v_new_paid THEN
    RAISE EXCEPTION 'Payment ledger mismatch for invoice %: payments % vs paid %', v_inv.id, v_sum, v_new_paid;
  END IF;
  IF v_tds_sum <> v_new_tds THEN
    RAISE EXCEPTION 'TDS ledger mismatch for invoice %: payments % vs tds %', v_inv.id, v_tds_sum, v_new_tds;
  END IF;

  RETURN jsonb_build_object('ok', true, 'replay', false, 'payment_id', v_id,
                            'paid_paise', v_new_paid, 'status', v_new_status, 'version', v_new_version);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_invoice_payment_reverse(uuid, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_invoice_payment_reverse(uuid, integer, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- agency_vendor_payment_reverse (caller checks as agency_vendor_payment_record, 20261208010000)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_vendor_payment_reverse(
  p_payment_id uuid,
  p_reason text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_reason text;
  v_orig public.agency_vendor_payments%ROWTYPE;
  v_existing public.agency_vendor_payments%ROWTYPE;
  v_bill public.agency_vendor_bills%ROWTYPE;
  v_new_paid bigint;
  v_new_status text;
  v_sum bigint;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;
  -- Subscription write guard (rulings B 1), the same 'settle' action as recording a payment.
  PERFORM public.agency_subscription_assert(v_agency_id, 'settle', 0);

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_reason := btrim(coalesce(p_reason, ''));

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':vpay:' || v_key, 0));

  SELECT * INTO v_existing
  FROM public.agency_vendor_payments
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.reverses_payment_id = p_payment_id AND v_existing.reversal_reason = v_reason THEN
      SELECT * INTO v_bill FROM public.agency_vendor_bills WHERE id = v_existing.bill_id;
      RETURN jsonb_build_object(
        'ok', true, 'payment_id', v_existing.id, 'reversed_payment_id', p_payment_id, 'bill_id', v_bill.id,
        'bill_status', v_bill.status, 'balance_paise', v_bill.amount_paise - v_bill.paid_paise, 'replay', true
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  SELECT * INTO v_orig
  FROM public.agency_vendor_payments
  WHERE id = p_payment_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'payment_not_found');
  END IF;

  IF v_reason = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  IF char_length(v_reason) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_too_long');
  END IF;

  IF v_orig.reverses_payment_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_reverse_reversal');
  END IF;

  -- The bill row lock serialises every payment and reversal on this bill.
  SELECT * INTO v_bill
  FROM public.agency_vendor_bills
  WHERE id = v_orig.bill_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_not_found');
  END IF;

  IF EXISTS (SELECT 1 FROM public.agency_vendor_payments c WHERE c.reverses_payment_id = v_orig.id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_reversed');
  END IF;

  INSERT INTO public.agency_vendor_payments (
    agency_id, bill_id, amount_paise, paid_on, mode, reference, idempotency_key, created_by,
    reverses_payment_id, reversal_reason
  ) VALUES (
    v_agency_id, v_bill.id, -v_orig.amount_paise, v_orig.paid_on, v_orig.mode, v_orig.reference, v_key, auth.uid(),
    v_orig.id, v_reason
  )
  RETURNING id INTO v_id;

  v_new_paid := v_bill.paid_paise - v_orig.amount_paise;
  v_new_status := CASE
    WHEN v_new_paid = 0 THEN 'open'
    WHEN v_new_paid = v_bill.amount_paise THEN 'paid'
    ELSE 'part_paid'
  END;

  UPDATE public.agency_vendor_bills
  SET paid_paise = v_new_paid, status = v_new_status, updated_at = now()
  WHERE id = v_bill.id;

  SELECT coalesce(sum(amount_paise), 0)::bigint INTO v_sum
  FROM public.agency_vendor_payments WHERE bill_id = v_bill.id;
  IF v_sum <> v_new_paid THEN
    RAISE EXCEPTION 'Payment ledger mismatch for bill %: payments % vs paid %', v_bill.id, v_sum, v_new_paid;
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'payment_id', v_id, 'reversed_payment_id', v_orig.id, 'bill_id', v_bill.id,
    'bill_status', v_new_status, 'balance_paise', v_bill.amount_paise - v_new_paid, 'replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_vendor_payment_reverse(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_vendor_payment_reverse(uuid, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- agency_driver_advance_recovery_reverse (caller checks as agency_driver_advance_recover, 20261208010000)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_driver_advance_recovery_reverse(
  p_recovery_id uuid,
  p_reason text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_reason text;
  v_orig public.agency_driver_advance_recoveries%ROWTYPE;
  v_existing public.agency_driver_advance_recoveries%ROWTYPE;
  v_advance public.agency_driver_advances%ROWTYPE;
  v_new_recovered bigint;
  v_new_status text;
  v_sum bigint;
  v_id uuid;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;
  -- Subscription write guard (rulings B 1), the same 'settle' action as recording a recovery.
  PERFORM public.agency_subscription_assert(v_agency_id, 'settle', 0);

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_reason := btrim(coalesce(p_reason, ''));

  PERFORM pg_advisory_xact_lock(hashtextextended(v_agency_id::text || ':drec:' || v_key, 0));

  SELECT * INTO v_existing
  FROM public.agency_driver_advance_recoveries
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing.reverses_recovery_id = p_recovery_id AND v_existing.reversal_reason = v_reason THEN
      SELECT * INTO v_advance FROM public.agency_driver_advances WHERE id = v_existing.advance_id;
      RETURN jsonb_build_object(
        'ok', true, 'recovery_id', v_existing.id, 'reversed_recovery_id', p_recovery_id, 'advance_id', v_advance.id,
        'advance_status', v_advance.status, 'outstanding_paise', v_advance.amount_paise - v_advance.recovered_paise,
        'replay', true
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  SELECT * INTO v_orig
  FROM public.agency_driver_advance_recoveries
  WHERE id = p_recovery_id AND agency_id = v_agency_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'recovery_not_found');
  END IF;

  IF v_reason = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;
  IF char_length(v_reason) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_too_long');
  END IF;

  IF v_orig.reverses_recovery_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_reverse_reversal');
  END IF;

  -- The advance row lock serialises every recovery and reversal on this advance.
  SELECT * INTO v_advance
  FROM public.agency_driver_advances
  WHERE id = v_orig.advance_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'advance_not_found');
  END IF;

  IF EXISTS (SELECT 1 FROM public.agency_driver_advance_recoveries c WHERE c.reverses_recovery_id = v_orig.id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_reversed');
  END IF;

  INSERT INTO public.agency_driver_advance_recoveries (
    agency_id, advance_id, amount_paise, recovered_on, note, idempotency_key, created_by,
    reverses_recovery_id, reversal_reason
  ) VALUES (
    v_agency_id, v_advance.id, -v_orig.amount_paise, v_orig.recovered_on, v_orig.note, v_key, auth.uid(),
    v_orig.id, v_reason
  )
  RETURNING id INTO v_id;

  v_new_recovered := v_advance.recovered_paise - v_orig.amount_paise;
  v_new_status := CASE WHEN v_new_recovered = v_advance.amount_paise THEN 'recovered' ELSE 'open' END;

  UPDATE public.agency_driver_advances
  SET recovered_paise = v_new_recovered, status = v_new_status, updated_at = now()
  WHERE id = v_advance.id;

  SELECT coalesce(sum(amount_paise), 0)::bigint INTO v_sum
  FROM public.agency_driver_advance_recoveries WHERE advance_id = v_advance.id;
  IF v_sum <> v_new_recovered THEN
    RAISE EXCEPTION 'Recovery ledger mismatch for advance %: recoveries % vs recovered %', v_advance.id, v_sum, v_new_recovered;
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'recovery_id', v_id, 'reversed_recovery_id', v_orig.id, 'advance_id', v_advance.id,
    'advance_status', v_new_status, 'outstanding_paise', v_advance.amount_paise - v_new_recovered, 'replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_driver_advance_recovery_reverse(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_driver_advance_recovery_reverse(uuid, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Cancels: copied from the latest definitions; the only change is that a ledger row whose reversal exists no
-- longer blocks the cancel (the parent's paid / recovered amount is back at zero).
-- ---------------------------------------------------------------------------

-- agency_invoice_cancel (from 20261021000000_agency_invoices.sql)
CREATE OR REPLACE FUNCTION public.agency_invoice_cancel(
  p_invoice_id uuid,
  p_expected_version integer,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_reason text;
  v_inv public.agency_invoices%ROWTYPE;
  v_new_version integer;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['finance']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  SELECT * INTO v_inv
  FROM public.agency_invoices
  WHERE id = p_invoice_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_inv.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_cancelled');
  END IF;

  v_reason := btrim(coalesce(p_reason, ''));
  IF v_reason = '' OR char_length(v_reason) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'reason_required');
  END IF;

  IF p_expected_version IS NULL OR v_inv.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_inv.version);
  END IF;

  IF v_inv.paid_paise > 0 OR EXISTS (
    SELECT 1 FROM public.agency_invoice_payments p
    WHERE p.invoice_id = p_invoice_id
      AND p.reverses_payment_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.agency_invoice_payments c WHERE c.reverses_payment_id = p.id)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'has_payments');
  END IF;

  UPDATE public.agency_invoices
  SET status = 'cancelled', cancelled_reason = v_reason, cancelled_at = now(),
      version = version + 1, updated_at = now()
  WHERE id = p_invoice_id
  RETURNING version INTO v_new_version;

  RETURN jsonb_build_object('ok', true, 'status', 'cancelled', 'version', v_new_version);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_invoice_cancel(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_invoice_cancel(uuid, integer, text) TO authenticated, service_role;

-- agency_vendor_bill_cancel [settle] (from 20261208010000_payables_subscription_guard.sql)
CREATE OR REPLACE FUNCTION public.agency_vendor_bill_cancel(p_bill_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_bill public.agency_vendor_bills%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;
  -- Subscription write guard (rulings B 1): after scope resolution, before any other check or write.
  PERFORM public.agency_subscription_assert(v_agency_id, 'settle', 0);

  SELECT * INTO v_bill
  FROM public.agency_vendor_bills
  WHERE id = p_bill_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_not_found');
  END IF;
  IF v_bill.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', true, 'bill_id', v_bill.id, 'status', 'cancelled', 'replay', true);
  END IF;
  IF v_bill.paid_paise > 0 OR EXISTS (
    SELECT 1 FROM public.agency_vendor_payments p
    WHERE p.bill_id = v_bill.id
      AND p.reverses_payment_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.agency_vendor_payments c WHERE c.reverses_payment_id = p.id)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bill_has_payments');
  END IF;

  UPDATE public.agency_vendor_bills
  SET status = 'cancelled', updated_at = now()
  WHERE id = v_bill.id;

  RETURN jsonb_build_object('ok', true, 'bill_id', v_bill.id, 'status', 'cancelled', 'replay', false);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_vendor_bill_cancel(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_vendor_bill_cancel(uuid) TO authenticated, service_role;

-- agency_driver_advance_cancel [settle] (from 20261208010000_payables_subscription_guard.sql)
CREATE OR REPLACE FUNCTION public.agency_driver_advance_cancel(p_advance_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_agency_id uuid;
  v_advance public.agency_driver_advances%ROWTYPE;
BEGIN
  v_agency_id := public.resolve_caller_agency_for_scopes(ARRAY['dispatcher', 'fleet_manager', 'finance', 'viewer']::text[]);

  IF NOT public.agency_is_operational(v_agency_id) THEN
    RAISE EXCEPTION 'Agency approval is required.';
  END IF;

  IF v_agency_id NOT IN (SELECT public.agency_caller_agencies(ARRAY['finance']::text[])) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden_scope');
  END IF;
  -- Subscription write guard (rulings B 1): after scope resolution, before any other check or write.
  PERFORM public.agency_subscription_assert(v_agency_id, 'settle', 0);

  SELECT * INTO v_advance
  FROM public.agency_driver_advances
  WHERE id = p_advance_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'advance_not_found');
  END IF;
  IF v_advance.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', true, 'advance_id', v_advance.id, 'status', 'cancelled', 'replay', true);
  END IF;
  IF v_advance.recovered_paise > 0 OR EXISTS (
    SELECT 1 FROM public.agency_driver_advance_recoveries r
    WHERE r.advance_id = v_advance.id
      AND r.reverses_recovery_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.agency_driver_advance_recoveries c WHERE c.reverses_recovery_id = r.id)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'advance_has_recoveries');
  END IF;

  UPDATE public.agency_driver_advances
  SET status = 'cancelled', updated_at = now()
  WHERE id = v_advance.id;

  RETURN jsonb_build_object('ok', true, 'advance_id', v_advance.id, 'status', 'cancelled', 'replay', false);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_driver_advance_cancel(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_driver_advance_cancel(uuid) TO authenticated, service_role;
