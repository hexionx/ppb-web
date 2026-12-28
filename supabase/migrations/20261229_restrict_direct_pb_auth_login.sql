-- ============================================================================
-- Restrict Direct Browser Calls to public.pb_auth_login (Enforce reCAPTCHA v2)
-- Project: hexionx/ppb-web
-- Migration: 20261229_restrict_direct_pb_auth_login.sql
--
-- Security:
--   Revokes EXECUTE on all overloads of public.pb_auth_login from PUBLIC,
--   anon, and authenticated, and grants EXECUTE exclusively to service_role so
--   every browser sign-in must pass through the auth-login-recaptcha Edge
--   Function after server-side Google reCAPTCHA v2 verification.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_sig regprocedure;
BEGIN
  FOR v_sig IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'pb_auth_login'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_sig);
  END LOOP;
END
$$;

COMMIT;
