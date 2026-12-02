-- Audit P1-2 follow-up: the sign-in screen now resolves login IDs through the rate-limited
-- resolve-login-identifier Edge Function (service_role), so anonymous clients no longer need
-- direct EXECUTE on the RPC. Authenticated and service_role keep it.
REVOKE ALL ON FUNCTION public.resolve_login_identifier(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_login_identifier(text) TO authenticated, service_role;
