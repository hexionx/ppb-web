-- Restore ppb_private isolation for the three SECURITY DEFINER RPCs added/updated in e288ef7.
-- Mirrors 20261229034106_isolate_portal_rpc_implementations.sql:
--   - Move SECURITY DEFINER implementations into ppb_private (schema has no USAGE for client roles).
--   - Expose thin LANGUAGE sql SECURITY INVOKER wrappers in public using SQL-standard RETURN bodies
--     so PostgreSQL binds the private function OID at creation without requiring schema USAGE.
-- Never add ppb_private to Data API schemas.
SET LOCAL lock_timeout = '3s';

-- 1. Drop outdated leftover ppb_private.pb_admin_attempt_change before moving the updated version
DROP FUNCTION IF EXISTS ppb_private.pb_admin_attempt_change(text, text, jsonb, boolean);

-- 2. Move the three SECURITY DEFINER implementations from public into ppb_private
ALTER FUNCTION public.pb_admin_save_manual_grading_atomic(text, text, integer, jsonb, boolean, boolean)
  SET SCHEMA ppb_private;
REVOKE EXECUTE ON FUNCTION ppb_private.pb_admin_save_manual_grading_atomic(text, text, integer, jsonb, boolean, boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ppb_private.pb_admin_save_manual_grading_atomic(text, text, integer, jsonb, boolean, boolean)
  TO anon, authenticated, service_role;

ALTER FUNCTION public.pb_admin_publish_results_atomic(text, text, text, text, text, text)
  SET SCHEMA ppb_private;
REVOKE EXECUTE ON FUNCTION ppb_private.pb_admin_publish_results_atomic(text, text, text, text, text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ppb_private.pb_admin_publish_results_atomic(text, text, text, text, text, text)
  TO anon, authenticated, service_role;

ALTER FUNCTION public.pb_admin_attempt_change(text, text, jsonb, boolean)
  SET SCHEMA ppb_private;
REVOKE EXECUTE ON FUNCTION ppb_private.pb_admin_attempt_change(text, text, jsonb, boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ppb_private.pb_admin_attempt_change(text, text, jsonb, boolean)
  TO anon, authenticated, service_role;

-- 3. Recreate thin LANGUAGE sql SECURITY INVOKER wrappers in public (preserving exact args, defaults, return types)
CREATE FUNCTION public.pb_admin_save_manual_grading_atomic(
  p_session_token text,
  p_attempt_id text,
  p_expected_version integer,
  p_grades jsonb,
  p_publish_now boolean DEFAULT false,
  p_release_explanations_now boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
VOLATILE
SET search_path = pg_catalog, pg_temp
RETURN ppb_private.pb_admin_save_manual_grading_atomic($1, $2, $3, $4, $5, $6);

REVOKE EXECUTE ON FUNCTION public.pb_admin_save_manual_grading_atomic(text, text, integer, jsonb, boolean, boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_save_manual_grading_atomic(text, text, integer, jsonb, boolean, boolean)
  TO anon, authenticated, service_role;

CREATE FUNCTION public.pb_admin_publish_results_atomic(
  p_session_token text,
  p_exam_set_id text DEFAULT ''::text,
  p_attempt_id text DEFAULT ''::text,
  p_publication_action text DEFAULT 'NO_CHANGE'::text,
  p_explanation_action text DEFAULT 'NO_CHANGE'::text,
  p_reason text DEFAULT 'Result publication update'::text
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
VOLATILE
SET search_path = pg_catalog, pg_temp
RETURN ppb_private.pb_admin_publish_results_atomic($1, $2, $3, $4, $5, $6);

REVOKE EXECUTE ON FUNCTION public.pb_admin_publish_results_atomic(text, text, text, text, text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_publish_results_atomic(text, text, text, text, text, text)
  TO anon, authenticated, service_role;

CREATE FUNCTION public.pb_admin_attempt_change(
  p_session_token text,
  p_id text,
  p_patch jsonb,
  p_remove boolean
)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
VOLATILE
SET search_path = pg_catalog, pg_temp
RETURN ppb_private.pb_admin_attempt_change($1, $2, $3, $4);

REVOKE EXECUTE ON FUNCTION public.pb_admin_attempt_change(text, text, jsonb, boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_attempt_change(text, text, jsonb, boolean)
  TO anon, authenticated, service_role;

-- 4. Verify isolation and permissions inside the migration transaction
DO $verify$
DECLARE
  fn_name text;
  pub_oid oid;
  priv_oid oid;
BEGIN
  FOREACH fn_name IN ARRAY ARRAY[
    'pb_admin_save_manual_grading_atomic',
    'pb_admin_publish_results_atomic',
    'pb_admin_attempt_change'
  ] LOOP
    SELECT p.oid INTO STRICT pub_oid
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname = fn_name
      AND NOT p.prosecdef;

    SELECT p.oid INTO STRICT priv_oid
    FROM pg_proc p
    WHERE p.pronamespace = 'ppb_private'::regnamespace
      AND p.proname = fn_name
      AND p.prosecdef;

    IF NOT has_function_privilege('anon', pub_oid, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', pub_oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', pub_oid, 'EXECUTE')
       OR NOT has_function_privilege('anon', priv_oid, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', priv_oid, 'EXECUTE')
       OR NOT has_function_privilege('service_role', priv_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'RPC permission check failed for %', fn_name;
    END IF;
  END LOOP;
END
$verify$;

NOTIFY pgrst, 'reload schema';
