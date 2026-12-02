-- ===========================================================================
-- 20261203010000_login_resolver_rate_limit.sql
--
-- Audit P1-2 (evidence/launch/security-audit.md): rate-limit counters for the
-- resolve-login-identifier Edge Function (supabase/functions/resolve-login-identifier).
--
-- NOT applied to any database. Review, then apply through the normal path.
--
-- What this adds:
--   * public.login_resolver_rate_limits: fixed-window hit counters, one row per
--     (bucket_key, window_start). No client access at all (RLS on, no policies,
--     anon/authenticated revoked).
--   * public.consume_login_resolver_quota(): increments one bucket and returns
--     true while the hit count is within p_max_hits. SECURITY DEFINER, EXECUTE
--     granted only to service_role.
--
-- What this does NOT change (deliberate, see the follow-up at the bottom):
--   * resolve_login_identifier(text) keeps its anon grant. The sign-in screen still
--     calls the old RPC until the Edge Function is deployed and the client is
--     switched. Revoking the anon grant is a separate, later migration.
-- ===========================================================================

CREATE TABLE IF NOT EXISTS public.login_resolver_rate_limits (
  bucket_key text NOT NULL CHECK (char_length(bucket_key) BETWEEN 1 AND 200),
  window_start timestamptz NOT NULL,
  hits integer NOT NULL DEFAULT 0 CHECK (hits >= 0),
  PRIMARY KEY (bucket_key, window_start)
);

-- Supports the expiry sweep in consume_login_resolver_quota.
CREATE INDEX IF NOT EXISTS login_resolver_rate_limits_window_start_idx
  ON public.login_resolver_rate_limits (window_start);

ALTER TABLE public.login_resolver_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.login_resolver_rate_limits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_login_resolver_quota(
  p_bucket_key text,
  p_window_seconds integer,
  p_max_hits integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_window timestamptz;
  v_hits integer;
BEGIN
  IF p_bucket_key IS NULL OR char_length(p_bucket_key) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'invalid bucket key' USING ERRCODE = '22023';
  END IF;
  IF p_window_seconds IS NULL OR p_window_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'invalid window' USING ERRCODE = '22023';
  END IF;
  IF p_max_hits IS NULL OR p_max_hits < 1 THEN
    RAISE EXCEPTION 'invalid limit' USING ERRCODE = '22023';
  END IF;

  v_window := to_timestamp(
    floor(extract(epoch FROM now())::double precision / p_window_seconds) * p_window_seconds
  );

  INSERT INTO public.login_resolver_rate_limits AS r (bucket_key, window_start, hits)
  VALUES (p_bucket_key, v_window, 1)
  ON CONFLICT (bucket_key, window_start) DO UPDATE SET hits = r.hits + 1
  RETURNING r.hits INTO v_hits;

  -- Expiry sweep: windows older than a day can never matter again.
  DELETE FROM public.login_resolver_rate_limits
  WHERE window_start < now() - interval '1 day';

  RETURN v_hits <= p_max_hits;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_login_resolver_quota(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_login_resolver_quota(text, integer, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- FOLLOW-UP (separate migration, after the Edge Function is deployed and the
-- client has shipped; do not run together with this file):
--
--   REVOKE ALL ON FUNCTION public.resolve_login_identifier(text) FROM PUBLIC, anon;
--   GRANT EXECUTE ON FUNCTION public.resolve_login_identifier(text) TO authenticated, service_role;
--
-- Keep `authenticated` only if any signed-in code path still calls the RPC;
-- grep frontend/src for "resolve_login_identifier" before revoking it.
-- ---------------------------------------------------------------------------
