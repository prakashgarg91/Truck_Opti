-- Issue #71 follow-up: TDS on freight invoices, stored instead of typed per Tally export.
--
-- A customer may deduct TDS (income tax at source) from an invoice and pay the rest in cash. The deducted TDS is a
-- settlement component, exactly like cash received: it reduces the balance and counts toward paid status.
--
--   agency_invoice_payments.tds_paise  TDS deducted on this receipt. bigint >= 0, default 0. amount_paise stays > 0.
--   agency_invoices.tds_paise          total TDS received on the invoice (the sum of its payment rows). Default 0.
--   agency_invoices.paid_paise         settlement total = cash + TDS, still <= total_paise.
--
-- Ledger invariant (checked at commit by agency_invoice_check_ledger, and inline by the command):
--   sum(amount_paise + tds_paise) = paid_paise   and   sum(tds_paise) = tds_paise.
--
-- agency_invoice_record_payment gains ONE optional trailing argument p_tds_paise bigint DEFAULT 0. The 7-argument
-- overload is dropped, so there is exactly one function (no ambiguity), and every existing 7-argument caller keeps
-- working with TDS 0. Replays compare the TDS as well. New refusals: invalid_tds (below zero),
-- tds_exceeds_balance (TDS above the outstanding balance), and overpayment now also covers cash + TDS above it.
--
-- Additive except the replaced functions. Grants, SECURITY DEFINER and search_path = public are kept.
-- Idempotent: ADD COLUMN IF NOT EXISTS, a guarded constraint, CREATE OR REPLACE, DROP ... IF EXISTS.

ALTER TABLE public.agency_invoice_payments
  ADD COLUMN IF NOT EXISTS tds_paise bigint NOT NULL DEFAULT 0 CHECK (tds_paise >= 0);

ALTER TABLE public.agency_invoices
  ADD COLUMN IF NOT EXISTS tds_paise bigint NOT NULL DEFAULT 0 CHECK (tds_paise >= 0);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agency_invoices_tds_le_paid') THEN
    ALTER TABLE public.agency_invoices
      ADD CONSTRAINT agency_invoices_tds_le_paid CHECK (tds_paise <= paid_paise);
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- Ledger check: TDS is a settlement component. Same shape as 20261021000000, plus the TDS sum.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.agency_invoice_check_ledger()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_invoice uuid;
  v_paid bigint;
  v_tds bigint;
  v_status text;
  v_sum bigint;
  v_tds_sum bigint;
BEGIN
  IF TG_TABLE_NAME = 'agency_invoices' THEN
    v_invoice := NEW.id;
  ELSE
    v_invoice := NEW.invoice_id;
  END IF;
  SELECT paid_paise, tds_paise, status INTO v_paid, v_tds, v_status FROM public.agency_invoices WHERE id = v_invoice;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(amount_paise + tds_paise), 0)::bigint, coalesce(sum(tds_paise), 0)::bigint
    INTO v_sum, v_tds_sum
  FROM public.agency_invoice_payments WHERE invoice_id = v_invoice;
  IF v_sum <> v_paid THEN
    RAISE EXCEPTION 'Payment ledger mismatch for invoice %: payments % vs paid %', v_invoice, v_sum, v_paid
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF v_tds_sum <> v_tds THEN
    RAISE EXCEPTION 'TDS ledger mismatch for invoice %: payments % vs tds %', v_invoice, v_tds_sum, v_tds
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF v_status = 'cancelled' AND v_sum > 0 THEN
    RAISE EXCEPTION 'Cancelled invoice % has payments.', v_invoice USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;

-- ---------------------------------------------------------------------------
-- Record a payment (cash plus optional TDS). Body copied from the current definition; the TDS rules are the only change.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.agency_invoice_record_payment(uuid, bigint, text, text, date, integer, text);

CREATE OR REPLACE FUNCTION public.agency_invoice_record_payment(
  p_invoice_id uuid,
  p_amount_paise bigint,
  p_method text,
  p_reference text,
  p_received_on date,
  p_expected_version integer,
  p_idempotency_key text,
  p_tds_paise bigint DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_agency_id uuid;
  v_key text;
  v_method text;
  v_ref text;
  v_tds bigint;
  v_inv public.agency_invoices%ROWTYPE;
  v_pay public.agency_invoice_payments%ROWTYPE;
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

  -- The invoice row lock serialises every payment on this invoice.
  SELECT * INTO v_inv
  FROM public.agency_invoices
  WHERE id = p_invoice_id AND agency_id = v_agency_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF v_key = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_required');
  END IF;

  v_method := lower(btrim(coalesce(p_method, '')));
  v_ref := nullif(btrim(coalesce(p_reference, '')), '');
  v_tds := coalesce(p_tds_paise, 0);

  -- Replay of the same request, answered before the version and state rules.
  SELECT * INTO v_pay
  FROM public.agency_invoice_payments
  WHERE agency_id = v_agency_id AND idempotency_key = v_key;

  IF FOUND THEN
    IF v_pay.invoice_id = p_invoice_id AND v_pay.amount_paise = p_amount_paise
       AND v_pay.tds_paise = v_tds
       AND v_pay.method = v_method AND v_pay.received_on IS NOT DISTINCT FROM p_received_on
       AND v_pay.reference IS NOT DISTINCT FROM v_ref THEN
      RETURN jsonb_build_object('ok', true, 'replay', true, 'paid_paise', v_inv.paid_paise,
                                'status', v_inv.status, 'version', v_inv.version);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
  END IF;

  IF v_inv.status = 'cancelled' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invoice_cancelled');
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_amount');
  END IF;

  IF v_tds < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_tds');
  END IF;

  IF v_method NOT IN ('upi', 'bank', 'cash', 'cheque') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_method');
  END IF;

  IF p_received_on IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_date');
  END IF;
  IF p_received_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RETURN jsonb_build_object('ok', false, 'error', 'future_date');
  END IF;

  IF p_expected_version IS NULL OR v_inv.version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'error', 'version_conflict', 'current_version', v_inv.version);
  END IF;

  IF v_tds > v_inv.total_paise - v_inv.paid_paise THEN
    RETURN jsonb_build_object('ok', false, 'error', 'tds_exceeds_balance',
                              'outstanding_paise', v_inv.total_paise - v_inv.paid_paise);
  END IF;

  IF p_amount_paise + v_tds > v_inv.total_paise - v_inv.paid_paise THEN
    RETURN jsonb_build_object('ok', false, 'error', 'overpayment',
                              'outstanding_paise', v_inv.total_paise - v_inv.paid_paise);
  END IF;

  IF v_ref IS NOT NULL AND char_length(v_ref) > 100 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_reference');
  END IF;

  BEGIN
    INSERT INTO public.agency_invoice_payments (invoice_id, agency_id, amount_paise, tds_paise, method, reference, received_on, idempotency_key, created_by)
    VALUES (p_invoice_id, v_agency_id, p_amount_paise, v_tds, v_method, v_ref, p_received_on, v_key, auth.uid());
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint = 'agency_invoice_payments_idem_key' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'idempotency_key_reused');
    END IF;
    RAISE;
  END;

  v_new_paid := v_inv.paid_paise + p_amount_paise + v_tds;
  v_new_tds := v_inv.tds_paise + v_tds;
  v_new_status := CASE WHEN v_new_paid = v_inv.total_paise THEN 'paid' ELSE 'partly_paid' END;

  UPDATE public.agency_invoices
  SET paid_paise = v_new_paid, tds_paise = v_new_tds, status = v_new_status, version = version + 1, updated_at = now()
  WHERE id = p_invoice_id
  RETURNING version INTO v_new_version;

  -- Invariant guard: the payment rows must add up to paid_paise and to tds_paise, or the whole call rolls back.
  SELECT coalesce(sum(amount_paise + tds_paise), 0)::bigint, coalesce(sum(tds_paise), 0)::bigint
    INTO v_sum, v_tds_sum
  FROM public.agency_invoice_payments WHERE invoice_id = p_invoice_id;
  IF v_sum <> v_new_paid THEN
    RAISE EXCEPTION 'Payment ledger mismatch for invoice %: payments % vs paid %', p_invoice_id, v_sum, v_new_paid;
  END IF;
  IF v_tds_sum <> v_new_tds THEN
    RAISE EXCEPTION 'TDS ledger mismatch for invoice %: payments % vs tds %', p_invoice_id, v_tds_sum, v_new_tds;
  END IF;

  RETURN jsonb_build_object('ok', true, 'paid_paise', v_new_paid, 'status', v_new_status, 'version', v_new_version);
END;
$$;

REVOKE ALL ON FUNCTION public.agency_invoice_record_payment(uuid, bigint, text, text, date, integer, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_invoice_record_payment(uuid, bigint, text, text, date, integer, text, bigint) TO authenticated, service_role;
