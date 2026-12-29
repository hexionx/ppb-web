-- Read-only smoke test after isolating the portal RPCs. No session or mutation RPCs.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '8s';
DO $checks$
DECLARE
  client text;
  relation record;
BEGIN
  FOREACH client IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_schema_privilege(client, 'ppb_private', 'USAGE') OR EXISTS (
      SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
       AND p.prosecdef AND has_function_privilege(client, p.oid, 'EXECUTE')
    ) THEN
      RAISE EXCEPTION 'Unexpected privileged access for %', client;
    END IF;
    EXECUTE format('SET LOCAL ROLE %I', client);
    IF public.pb_public_get_bootstrap() IS NULL THEN
      RAISE EXCEPTION 'Portal bootstrap returned null for %', client;
    END IF;
    FOR relation IN SELECT oid, relname FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
        AND relrowsecurity AND has_table_privilege(current_user, oid, 'SELECT')
    LOOP
      EXECUTE format('SELECT 1 FROM public.%I LIMIT 1', relation.relname);
    END LOOP;
    RESET ROLE;
  END LOOP;
END
$checks$;
SELECT 'passed' AS portal_rpc_checks;
ROLLBACK;
