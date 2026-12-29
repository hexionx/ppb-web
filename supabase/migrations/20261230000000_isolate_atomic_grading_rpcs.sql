-- Restore ppb_private isolation for the three SECURITY DEFINER RPCs added/updated in e288ef7.
-- Mirrors 20261229034106_isolate_portal_rpc_implementations.sql and is safely idempotent:
--   - If a target function is currently SECURITY DEFINER in public, drops any outdated
--     ppb_private copy, moves the implementation into ppb_private, and recreates a thin
--     LANGUAGE sql SECURITY INVOKER wrapper in public using a SQL-standard RETURN body
--     (binding the private OID at creation so client roles need no schema USAGE).
--   - If already isolated (public is SECURITY INVOKER and ppb_private is SECURITY DEFINER),
--     re-asserts grants and verifies all privileges cleanly.
-- Never add ppb_private to Data API schemas.
SET LOCAL lock_timeout = '3s';

DO $isolate$
DECLARE
  fn_name text;
  fn record;
  params text;
  pub_sig text;
  priv_sig text;
BEGIN
  FOREACH fn_name IN ARRAY ARRAY[
    'pb_admin_save_manual_grading_atomic',
    'pb_admin_publish_results_atomic',
    'pb_admin_attempt_change'
  ] LOOP
    -- Check if a SECURITY DEFINER copy currently resides in public
    SELECT p.oid, p.pronargs, p.provolatile,
           pg_get_function_arguments(p.oid) AS args,
           pg_get_function_identity_arguments(p.oid) AS signature,
           pg_get_function_result(p.oid) AS result_type
      INTO fn
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.proname = fn_name
       AND p.prosecdef
       AND NOT p.proretset
       AND NOT p.proisstrict
       AND p.prokind = 'f'
       AND p.provariadic = 0
       AND p.proowner = 'postgres'::regrole
       AND EXISTS (SELECT FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%');

    IF FOUND THEN
      pub_sig := format('public.%I(%s)', fn_name, fn.signature);
      priv_sig := format('ppb_private.%I(%s)', fn_name, fn.signature);

      -- Drop any outdated leftover private copy with the same signature before moving
      EXECUTE format('DROP FUNCTION IF EXISTS %s', priv_sig);
      EXECUTE format('ALTER FUNCTION %s SET SCHEMA ppb_private', pub_sig);
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', priv_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', priv_sig);

      SELECT coalesce(string_agg('$' || i, ', ' ORDER BY i), '') INTO params
        FROM generate_series(1, fn.pronargs) i;

      EXECUTE format(
        'CREATE FUNCTION public.%I(%s) RETURNS %s LANGUAGE sql SECURITY INVOKER %s
         SET search_path = pg_catalog, pg_temp RETURN ppb_private.%I(%s)',
        fn_name, fn.args, fn.result_type,
        CASE fn.provolatile WHEN 's' THEN 'STABLE' WHEN 'i' THEN 'IMMUTABLE' ELSE 'VOLATILE' END,
        fn_name, params
      );
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', pub_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', pub_sig);
    ELSE
      -- Already isolated: re-assert exact execute privileges on both public wrapper and ppb_private impl
      SELECT pg_get_function_identity_arguments(p.oid) AS signature INTO STRICT fn
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname = fn_name
         AND NOT p.prosecdef;
      pub_sig := format('public.%I(%s)', fn_name, fn.signature);
      priv_sig := format('ppb_private.%I(%s)', fn_name, fn.signature);

      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', priv_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', priv_sig);
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', pub_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', pub_sig);
    END IF;
  END LOOP;
END
$isolate$;

-- Verify isolation and privileges inside the migration transaction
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
