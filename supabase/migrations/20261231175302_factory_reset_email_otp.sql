-- Enable real 8-character alphanumeric Email OTP verification (^[A-Z]{2}[0-9]{6}$,
-- displayed as AA-000000) for Database Factory Reset / Selective Data Deletion.
-- Preserves the ppb_private SECURITY DEFINER + public SECURITY INVOKER wrapper
-- isolation architecture verified by tools/check-portal-rpcs.sql.
SET LOCAL lock_timeout = '3s';

-- 1. Update pb_admin_factory_reset_preview to advertise requiresEmailOtp = true
--    and resolve designatedEmail with the exact same server-side fallback as
--    supabase/functions/send-admin-email-otp/index.ts.
CREATE OR REPLACE FUNCTION ppb_private.pb_admin_factory_reset_preview(
  p_session_token text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_auth jsonb;
  v_actor_id text;
  v_cats jsonb;
  v_admin_email text;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF (v_auth->>'ok') IS DISTINCT FROM 'true'
     OR (v_auth#>>'{data,role}') IS DISTINCT FROM 'ADMIN' THEN
    RETURN v_auth;
  END IF;
  v_actor_id := v_auth->'data'->>'userId';

  SELECT coalesce(
    CASE
      WHEN trim(coalesce(u.email, '')) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
      THEN trim(u.email)
      ELSE NULL
    END,
    (
      SELECT trim(s.setting_value)
      FROM public.settings s
      WHERE s.setting_key IN ('ADMIN_NOTIFICATION_EMAIL', 'CONTACT_EMAIL')
        AND trim(coalesce(s.setting_value, '')) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
      ORDER BY CASE s.setting_key WHEN 'ADMIN_NOTIFICATION_EMAIL' THEN 1 ELSE 2 END
      LIMIT 1
    ),
    ''
  )
  INTO v_admin_email
  FROM public.users u
  WHERE u.user_id = v_actor_id;

  v_cats := jsonb_build_array(
    jsonb_build_object(
      'id', 'COURSES_CONTENT',
      'label', 'Courses, Sections, Cards & Quizzes',
      'description', 'Course catalog, sections, lesson cards, and legacy assessment scores.',
      'rowCount', (SELECT count(*) FROM public.courses) + (SELECT count(*) FROM public.sections) + (SELECT count(*) FROM public.cards) + (SELECT count(*) FROM public.assessments) + (SELECT count(*) FROM public.assessment_scores)
    ),
    jsonb_build_object(
      'id', 'EXAMS_QBANK',
      'label', 'Question Bank & Exam Studio Tests',
      'description', 'Shared passages, questions, exam sets, sections, and student assignments.',
      'rowCount', (SELECT count(*) FROM public.shared_stimuli) + (SELECT count(*) FROM public.question_bank) + (SELECT count(*) FROM public.exam_sets) + (SELECT count(*) FROM public.exam_assignments)
    ),
    jsonb_build_object(
      'id', 'SUBMISSIONS_INTEGRITY',
      'label', 'Exam Submissions, Grades & Integrity Logs',
      'description', 'Student exam attempts, responses, result revisions, and integrity logs.',
      'rowCount', (SELECT count(*) FROM public.exam_attempts) + (SELECT count(*) FROM public.attempt_responses) + (SELECT count(*) FROM public.exam_integrity_events)
    ),
    jsonb_build_object(
      'id', 'STUDENTS_ENROLLMENTS',
      'label', 'Student Accounts & Enrollments',
      'description', 'Student accounts, privacy choices, and course enrollments (Admin stays intact in selective reset).',
      'rowCount', (SELECT count(*) FROM public.users WHERE role <> 'ADMIN') + (SELECT count(*) FROM public.enrollments)
    ),
    jsonb_build_object(
      'id', 'BILLING_PAYMENTS',
      'label', 'Invoices, Payment Slips & Billing Journal',
      'description', 'Tuition invoices, uploaded transfer slips, and income journal logs.',
      'rowCount', (SELECT count(*) FROM public.invoices) + (SELECT count(*) FROM public.payments) + (SELECT count(*) FROM public.payment_journal)
    ),
    jsonb_build_object(
      'id', 'CALENDAR_AVAILABILITY',
      'label', 'Class Calendar & Unavailability Requests',
      'description', 'Portal calendar events and student unavailability requests.',
      'rowCount', (SELECT count(*) FROM public.calendar_events) + (SELECT count(*) FROM public.unavailability_requests)
    ),
    jsonb_build_object(
      'id', 'FILES_MEDIA',
      'label', 'Uploaded Files & Media Index',
      'description', 'Database file references in public.files.',
      'rowCount', (SELECT count(*) FROM public.files)
    ),
    jsonb_build_object(
      'id', 'SECURITY_AUDIT',
      'label', 'Audit Logs, Login Attempts & Other Sessions',
      'description', 'Audit history, login rate-limit counters, and non-current sessions.',
      'rowCount', (SELECT count(*) FROM public.audit_events) + (SELECT count(*) FROM public.login_attempts)
    ),
    jsonb_build_object(
      'id', 'SETTINGS_RESET',
      'label', 'Portal Settings (Restore Defaults)',
      'description', 'Resets portal branding, bank transfer instructions, and display settings to defaults.',
      'rowCount', (SELECT count(*) FROM public.settings)
    )
  );

  RETURN public.pb_ok(jsonb_build_object(
    'categories', v_cats,
    'requiresEmailOtp', true,
    'designatedEmail', coalesce(v_admin_email, '')
  ));
END;
$function$;

CREATE OR REPLACE FUNCTION public.pb_admin_factory_reset_preview(
  p_session_token text
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
RETURN ppb_private.pb_admin_factory_reset_preview(p_session_token);

REVOKE EXECUTE ON FUNCTION ppb_private.pb_admin_factory_reset_preview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ppb_private.pb_admin_factory_reset_preview(text) TO anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.pb_admin_factory_reset_preview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_factory_reset_preview(text) TO anon, authenticated, service_role;

-- 2. Upgrade pb_admin_execute_factory_reset to accept p_otp_code and strictly verify
--    the domain-separated 8-character OTP (target_email = 'factory_reset:' || email)
--    before deleting any rows. Drop old 6-arg overloads to avoid PGRST203 conflicts.
DROP FUNCTION IF EXISTS public.pb_admin_execute_factory_reset(text, text, text[], text, text, boolean);
DROP FUNCTION IF EXISTS ppb_private.pb_admin_execute_factory_reset(text, text, text[], text, text, boolean);

CREATE OR REPLACE FUNCTION ppb_private.pb_admin_execute_factory_reset(
  p_session_token text,
  p_mode text,
  p_categories text[],
  p_admin_password text,
  p_phrase text,
  p_keep_current_admin boolean DEFAULT true,
  p_otp_code text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_auth jsonb;
  v_actor_id text;
  v_cur_ses_id text;
  v_admin public.users%ROWTYPE;
  v_recipient_email text;
  v_otp_code text;
  v_otp_hash text;
  v_otp_row public.admin_email_otps%ROWTYPE;
  v_cats text[];
  v_all_cats text[] := ARRAY[
    'COURSES_CONTENT','EXAMS_QBANK','SUBMISSIONS_INTEGRITY',
    'STUDENTS_ENROLLMENTS','BILLING_PAYMENTS','CALENDAR_AVAILABILITY',
    'FILES_MEDIA','SECURITY_AUDIT','SETTINGS_RESET'
  ];
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF (v_auth->>'ok') IS DISTINCT FROM 'true'
     OR (v_auth#>>'{data,role}') IS DISTINCT FROM 'ADMIN' THEN
    RETURN v_auth;
  END IF;
  v_actor_id := v_auth->'data'->>'userId';
  v_cur_ses_id := v_auth->'data'->>'sessionId';

  SELECT * INTO v_admin FROM public.users WHERE user_id = v_actor_id;
  IF v_admin.user_id IS NULL
     OR NOT public.pb_verify_password(coalesce(p_admin_password, ''), v_admin.password_hash) THEN
    RETURN public.pb_err('ERR_INVALID_CREDENTIALS', 'Administrator password verification failed.');
  END IF;

  IF upper(trim(coalesce(p_phrase, ''))) <> 'FACTORY RESET' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Confirmation phrase must match FACTORY RESET.');
  END IF;

  -- Resolve locked recipient email with the exact same server-side rule as send-admin-email-otp
  v_recipient_email := coalesce(
    CASE
      WHEN trim(coalesce(v_admin.email, '')) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
      THEN trim(v_admin.email)
      ELSE NULL
    END,
    (
      SELECT trim(s.setting_value)
      FROM public.settings s
      WHERE s.setting_key IN ('ADMIN_NOTIFICATION_EMAIL', 'CONTACT_EMAIL')
        AND trim(coalesce(s.setting_value, '')) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
      ORDER BY CASE s.setting_key WHEN 'ADMIN_NOTIFICATION_EMAIL' THEN 1 ELSE 2 END
      LIMIT 1
    ),
    ''
  );
  IF v_recipient_email = '' THEN
    RETURN public.pb_err(
      'ERR_VALIDATION_FAILED',
      'No valid administrator email address is configured on your account for Factory Reset verification.'
    );
  END IF;

  -- Normalize and verify mandatory 8-character alphanumeric Email OTP before deleting any rows
  v_otp_code := upper(regexp_replace(trim(coalesce(p_otp_code, '')), '[^A-Za-z0-9]', '', 'g'));
  IF v_otp_code !~ '^[A-Z]{2}[0-9]{6}$' THEN
    RETURN public.pb_err(
      'ERR_INVALID_OTP',
      'Enter the 8-character verification code (2 letters + 6 digits, e.g. AB-482910).'
    );
  END IF;

  SELECT * INTO v_otp_row
  FROM public.admin_email_otps
  WHERE actor_user_id = v_actor_id
    AND lower(target_email) = 'factory_reset:' || lower(v_recipient_email)
    AND consumed_at_utc IS NULL
    AND expires_at_utc > now()
  ORDER BY created_at_utc DESC
  LIMIT 1;

  IF v_otp_row.otp_id IS NULL THEN
    RETURN public.pb_err(
      'ERR_OTP_EXPIRED',
      'Verification code not found or expired. Please request a new 8-character OTP.'
    );
  END IF;

  IF coalesce(v_otp_row.attempt_count, 0) >= 5 THEN
    RETURN public.pb_err(
      'ERR_OTP_LOCKED',
      'Too many failed verification attempts. Please request a new 8-character OTP.'
    );
  END IF;

  v_otp_hash := encode(extensions.digest(convert_to(v_otp_code, 'UTF8'), 'sha256'), 'hex');
  IF lower(v_otp_hash) IS DISTINCT FROM lower(v_otp_row.otp_sha256_hex) THEN
    UPDATE public.admin_email_otps
    SET attempt_count = coalesce(attempt_count, 0) + 1
    WHERE otp_id = v_otp_row.otp_id;
    RETURN public.pb_err(
      'ERR_INVALID_OTP',
      'The 8-character verification code does not match. Check your inbox and try again.'
    );
  END IF;

  UPDATE public.admin_email_otps
  SET consumed_at_utc = now()
  WHERE otp_id = v_otp_row.otp_id;

  v_cats := CASE WHEN upper(trim(coalesce(p_mode, ''))) = 'FULL' THEN v_all_cats ELSE coalesce(p_categories, ARRAY[]::text[]) END;

  IF 'SUBMISSIONS_INTEGRITY' = ANY(v_cats) THEN
    DELETE FROM public.exam_integrity_reviews;
    DELETE FROM public.student_integrity_profiles;
    DELETE FROM public.exam_policy_acknowledgments;
    DELETE FROM public.exam_integrity_events;
    DELETE FROM public.result_revisions;
    DELETE FROM public.exam_operation_journal;
    DELETE FROM public.attempt_responses;
    DELETE FROM public.attempt_items;
    DELETE FROM public.exam_attempts;
  END IF;

  IF 'EXAMS_QBANK' = ANY(v_cats) THEN
    DELETE FROM public.exam_assignments;
    DELETE FROM public.exam_items;
    DELETE FROM public.exam_sections;
    DELETE FROM public.exam_versions;
    DELETE FROM public.exam_sets;
    DELETE FROM public.question_options;
    DELETE FROM public.question_versions;
    DELETE FROM public.question_bank;
    DELETE FROM public.shared_stimuli;
  END IF;

  IF 'COURSES_CONTENT' = ANY(v_cats) THEN
    DELETE FROM public.assessment_scores;
    DELETE FROM public.cards;
    DELETE FROM public.sections;
    DELETE FROM public.assessments;
    DELETE FROM public.courses;
  END IF;

  IF 'BILLING_PAYMENTS' = ANY(v_cats) THEN
    DELETE FROM public.payment_journal;
    DELETE FROM public.payments;
    DELETE FROM public.invoices;
  END IF;

  IF 'CALENDAR_AVAILABILITY' = ANY(v_cats) THEN
    DELETE FROM public.unavailability_requests;
    DELETE FROM public.calendar_events;
  END IF;

  IF 'FILES_MEDIA' = ANY(v_cats) THEN
    DELETE FROM public.files;
  END IF;

  IF 'STUDENTS_ENROLLMENTS' = ANY(v_cats) THEN
    DELETE FROM public.enrollments;
    DELETE FROM public.privacy_choices WHERE user_id <> v_actor_id;
    IF upper(trim(coalesce(p_mode, ''))) = 'FULL' AND NOT coalesce(p_keep_current_admin, true) THEN
      DELETE FROM public.users WHERE user_id <> v_actor_id;
    ELSE
      DELETE FROM public.users WHERE role <> 'ADMIN';
    END IF;
  END IF;

  IF 'SECURITY_AUDIT' = ANY(v_cats) THEN
    DELETE FROM public.audit_events;
    DELETE FROM public.login_attempts;
    DELETE FROM public.sessions WHERE session_id <> v_cur_ses_id;
  END IF;

  IF 'SETTINGS_RESET' = ANY(v_cats) THEN
    DELETE FROM public.settings;
    INSERT INTO public.settings (setting_key, setting_value, updated_by_user_id, version) VALUES
      ('SCHOOL_NAME', 'Pattanabhumi Biology', v_actor_id, 1),
      ('CURRENT_PRIVACY_NOTICE_VERSION', '2026-10-v1', v_actor_id, 1),
      ('DEK_DISPLAY_MODE', 'AUTO_YEAR', v_actor_id, 1)
    ON CONFLICT (setting_key) DO NOTHING;
  END IF;

  RETURN public.pb_ok(jsonb_build_object(
    'resetMode', upper(coalesce(p_mode, 'SELECTIVE')),
    'categories', to_jsonb(v_cats)
  ));
END;
$function$;

CREATE OR REPLACE FUNCTION public.pb_admin_execute_factory_reset(
  p_session_token text,
  p_mode text,
  p_categories text[],
  p_admin_password text,
  p_phrase text,
  p_keep_current_admin boolean DEFAULT true,
  p_otp_code text DEFAULT ''
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
RETURN ppb_private.pb_admin_execute_factory_reset(
  p_session_token,
  p_mode,
  p_categories,
  p_admin_password,
  p_phrase,
  p_keep_current_admin,
  p_otp_code
);

REVOKE EXECUTE ON FUNCTION ppb_private.pb_admin_execute_factory_reset(text, text, text[], text, text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ppb_private.pb_admin_execute_factory_reset(text, text, text[], text, text, boolean, text) TO anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.pb_admin_execute_factory_reset(text, text, text[], text, text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pb_admin_execute_factory_reset(text, text, text[], text, text, boolean, text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
