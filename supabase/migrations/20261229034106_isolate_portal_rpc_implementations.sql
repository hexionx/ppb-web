-- Keep named arguments, defaults, result types and policy dependencies intact.
-- Run as a single transaction. Never add ppb_private to Data API schemas.
SET LOCAL lock_timeout = '3s';
CREATE SCHEMA ppb_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA ppb_private FROM PUBLIC, anon, authenticated, service_role;

DO $migration$
DECLARE
  -- Reviewed browser and Edge Function entry points.
  api constant text[] := ARRAY[
    'pb_admin_attempt_change',
    'pb_admin_create_announcement',
    'pb_admin_delete_announcement',
    'pb_admin_delete_student_coaching_note',
    'pb_admin_delete_user',
    'pb_admin_execute_factory_reset',
    'pb_admin_factory_reset_preview',
    'pb_admin_get_dashboard_summary',
    'pb_admin_list_student_coaching_notes',
    'pb_admin_list_student_video_progress',
    'pb_admin_list_users',
    'pb_admin_override_video_progress',
    'pb_admin_reset_password',
    'pb_admin_save_user',
    'pb_admin_set_course_enrollments',
    'pb_admin_set_user_enrollments',
    'pb_admin_upsert_student_coaching_note',
    'pb_admin_verify_actor_password',
    'pb_auth_cancel_login_challenge',
    'pb_auth_force_login_challenge',
    'pb_auth_get_session_status',
    'pb_auth_heartbeat',
    'pb_auth_logout',
    'pb_auth_poll_login_challenge',
    'pb_auth_respond_login_challenge',
    'pb_check_file_download_access',
    'pb_exam_load_questions_secure',
    'pb_finalize_expired_exams',
    'pb_get_integrity_lock_status',
    'pb_list_portal_announcements',
    'pb_mark_announcement_read',
    'pb_portal_ack_release_notes',
    'pb_portal_get_release_ack_status',
    'pb_privacy_acknowledge',
    'pb_privacy_update_marketing',
    'pb_public_get_bootstrap',
    'pb_record_attempt_warning',
    'pb_remove_unused_exam_resource',
    'pb_save_exam_draft_atomic',
    'pb_set_user_integrity_status',
    'pb_student_can_access_exam',
    'pb_student_finalize_and_grade_attempt',
    'pb_student_get_attempt_responses',
    'pb_student_get_profile',
    'pb_student_get_video_progress',
    'pb_student_list_accessible_exam_sets',
    'pb_student_list_own_attempts',
    'pb_student_recompute_own_integrity_profile',
    'pb_student_save_attempt_flags',
    'pb_student_save_attempt_responses',
    'pb_student_start_exam_attempt',
    'pb_student_upsert_video_progress',
    'pb_user_change_own_password',
    'pb_validate_session'
  ];
  -- Policy expressions follow the original function OIDs across schema changes.
  policy_helpers constant text[] := ARRAY[
    'pb_is_attempt_published_for_rls',
    'pb_rls_role',
    'pb_rls_user_id',
    'pb_student_can_access_exam_version',
    'pb_student_can_access_file'
  ];
  -- Retain server-side and service access only.
  internal constant text[] := ARRAY[
    'pb_are_attempt_explanations_released',
    'pb_bootstrap_first_admin',
    'pb_get_verified_payment_slips',
    'pb_student_can_access_exam_solution_pdf',
    'pb_student_meets_exam_prerequisites',
    'pb_student_persist_auto_grade'
  ];
  fn record;
  fn_name text;
  params text;
  wrapper oid;
  original text;
  impl text;
BEGIN
  FOREACH fn_name IN ARRAY (api || policy_helpers || internal) LOOP
    SELECT p.oid, p.proname, p.pronargs, p.provolatile, p.proowner,
           pg_get_function_arguments(p.oid) AS args,
           pg_get_function_identity_arguments(p.oid) AS signature,
           pg_get_function_result(p.oid) AS result_type
      INTO STRICT fn
      FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = fn_name
       AND p.prosecdef AND NOT p.proretset AND NOT p.proisstrict
       AND p.prokind = 'f' AND p.provariadic = 0
       AND p.proowner = 'postgres'::regrole
       AND EXISTS (SELECT FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%');
    original := format('public.%I(%s)', fn_name, fn.signature);
    IF fn_name = ANY(internal) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', original);
      CONTINUE;
    END IF;
    IF NOT (has_function_privilege('anon',fn.oid,'EXECUTE') AND
            has_function_privilege('authenticated',fn.oid,'EXECUTE') AND
            has_function_privilege('service_role',fn.oid,'EXECUTE')) THEN
      RAISE EXCEPTION 'Unexpected permissions on %', fn_name;
    END IF;
    EXECUTE format('ALTER FUNCTION %s SET SCHEMA ppb_private', original);
    impl := format('ppb_private.%I(%s)', fn_name, fn.signature);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', impl);

    -- A SQL-standard body binds the private function by OID at creation.
    -- The caller needs EXECUTE but no schema USAGE or dynamic name lookup.
    SELECT coalesce(string_agg('$' || i, ', ' ORDER BY i), '') INTO params
      FROM generate_series(1, fn.pronargs) i;
    EXECUTE format(
      'CREATE FUNCTION public.%I(%s) RETURNS %s LANGUAGE sql SECURITY INVOKER %s
       SET search_path = pg_catalog, pg_temp RETURN ppb_private.%I(%s)',
      fn_name, fn.args, fn.result_type,
      CASE fn.provolatile WHEN 's' THEN 'STABLE' WHEN 'i' THEN 'IMMUTABLE' ELSE 'VOLATILE' END,
      fn_name, params);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', original);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', original);
    IF fn_name = ANY(api) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', original);
    END IF;
    SELECT p.oid INTO STRICT wrapper FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname = fn_name
       AND NOT p.prosecdef AND pg_get_function_arguments(p.oid) = fn.args
       AND pg_get_function_result(p.oid) = fn.result_type;
    IF has_function_privilege('anon',wrapper,'EXECUTE') IS DISTINCT FROM (fn_name = ANY(api))
       OR has_function_privilege('authenticated',wrapper,'EXECUTE') IS DISTINCT FROM (fn_name = ANY(api))
       OR NOT has_function_privilege('service_role',wrapper,'EXECUTE')
       OR NOT has_function_privilege('anon',fn.oid,'EXECUTE')
       OR NOT has_function_privilege('authenticated',fn.oid,'EXECUTE')
       OR NOT has_function_privilege('service_role',fn.oid,'EXECUTE') THEN
      RAISE EXCEPTION 'RPC permission check failed for %', fn_name;
    END IF;
  END LOOP;
END
$migration$;
NOTIFY pgrst, 'reload schema';
