-- Upgrade administrator email-change OTP verification in ppb_private.pb_admin_save_user
-- to 8-character alphanumeric format (^[A-Z]{2}[0-9]{6}$, displayed as AA-000000).
-- Normalizes incoming OTP by stripping hyphens/whitespace and uppercasing before
-- SHA-256 comparison, and updates ppb_private.pb_admin_save_user in place so the
-- OID-bound public.pb_admin_save_user SECURITY INVOKER wrapper stays intact.
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION ppb_private.pb_admin_save_user(
  p_session_token text,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $function$
DECLARE
  v_auth jsonb;
  v_actor_id text;
  v_user_id text;
  v_uname text;
  v_uname_lower text;
  v_email text;
  v_full_name text;
  v_role text;
  v_status text;
  v_minor boolean;
  v_pwd text;
  v_exp_ver integer;
  v_existing public.users%ROWTYPE;
  v_updated public.users%ROWTYPE;
  v_admin_cnt integer;
  v_notice_ver text;
  v_otp_code text;
  v_otp_hash text;
  v_otp_row public.admin_email_otps%ROWTYPE;
  v_desired_courses text[];
  v_cid text;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['ADMIN']);
  IF (v_auth->>'ok') IS DISTINCT FROM 'true'
     OR (v_auth#>>'{data,role}') IS DISTINCT FROM 'ADMIN' THEN
    RETURN v_auth;
  END IF;
  v_actor_id := v_auth->'data'->>'userId';

  v_user_id := trim(coalesce(p_payload->>'userId', ''));
  v_uname := trim(coalesce(p_payload->>'username', p_payload->>'usernameDisplay', ''));
  v_uname_lower := lower(v_uname);
  v_email := trim(coalesce(p_payload->>'email', ''));
  v_full_name := trim(coalesce(p_payload->>'fullName', ''));
  v_role := upper(trim(coalesce(p_payload->>'role', 'STUDENT')));
  v_status := upper(trim(coalesce(p_payload->>'status', 'ACTIVE')));
  v_minor := coalesce((p_payload->>'isMinorFlag')::boolean, false);
  v_pwd := coalesce(p_payload->>'password', p_payload->>'initialPassword', '');

  IF v_role NOT IN ('STUDENT', 'ADMIN') THEN v_role := 'STUDENT'; END IF;
  IF v_status NOT IN ('ACTIVE', 'SUSPENDED', 'ARCHIVED', 'INTEGRITY_LOCKED') THEN v_status := 'ACTIVE'; END IF;

  SELECT coalesce(NULLIF(trim(setting_value), ''), '2026-10-v1') INTO v_notice_ver
  FROM public.settings WHERE setting_key = 'CURRENT_PRIVACY_NOTICE_VERSION';
  IF v_notice_ver IS NULL THEN v_notice_ver := '2026-10-v1'; END IF;

  IF v_user_id = '' THEN
    IF v_uname_lower !~ '^[a-z0-9._-]{3,40}$' THEN
      RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Username must be 3-40 letters, digits, ., _, or -.', jsonb_build_object('username', 'Invalid username format.'));
    END IF;
    IF v_full_name = '' THEN
      RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Full name is required.', jsonb_build_object('fullName', 'Full name is required.'));
    END IF;
    IF char_length(v_pwd) < 8 THEN
      RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Initial password must be at least 8 characters.', jsonb_build_object('password', 'Minimum 8 characters.'));
    END IF;
    IF EXISTS (SELECT 1 FROM public.users WHERE username_lower = v_uname_lower) THEN
      RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Username "' || v_uname || '" already exists.', jsonb_build_object('username', 'Username already exists.'));
    END IF;

    v_user_id := public.pb_gen_id('usr_');
    INSERT INTO public.users (
      user_id, username_lower, username_display, email, full_name, role, status,
      password_hash, password_updated_at_utc, marketing_opt_in, is_minor_flag, created_at_utc, updated_at_utc, version
    ) VALUES (
      v_user_id, v_uname_lower, v_uname, v_email, v_full_name, v_role, v_status,
      public.pb_hash_password(v_pwd), now(), false, v_minor, now(), now(), 1
    ) RETURNING * INTO v_updated;

    INSERT INTO public.audit_events (audit_id, actor_user_id, actor_role, event_type, target_entity_type, target_entity_id, summary_json)
    VALUES (public.pb_gen_id('aud_'), v_actor_id, 'ADMIN', 'ADMIN_USER_CREATED', 'User', v_user_id, jsonb_build_object('usernameLower', v_uname_lower, 'role', v_role));
  ELSE
    SELECT * INTO v_existing FROM public.users WHERE user_id = v_user_id;
    IF v_existing.user_id IS NULL THEN
      RETURN public.pb_err('ERR_NOT_FOUND', 'User not found.');
    END IF;
    IF p_payload ? 'expectedVersion' AND (p_payload->>'expectedVersion') ~ '^\d+$' THEN
      v_exp_ver := (p_payload->>'expectedVersion')::integer;
      IF v_exp_ver IS DISTINCT FROM v_existing.version THEN
        RETURN public.pb_err('ERR_CONFLICT_VERSION', 'User record was modified by another administrator. Reload and retry.');
      END IF;
    END IF;

    IF v_existing.role = 'ADMIN' AND v_existing.status = 'ACTIVE' AND (v_role IS DISTINCT FROM 'ADMIN' OR v_status IS DISTINCT FROM 'ACTIVE') THEN
      SELECT count(*) INTO v_admin_cnt FROM public.users WHERE role = 'ADMIN' AND status = 'ACTIVE' AND user_id IS DISTINCT FROM v_user_id;
      IF v_admin_cnt < 1 THEN
        RETURN public.pb_err('ERR_FORBIDDEN_OPERATION', 'Cannot remove or deactivate the last active administrator account.');
      END IF;
    END IF;

    IF (v_existing.role = 'ADMIN' OR v_role = 'ADMIN')
       AND p_payload ? 'email'
       AND lower(v_email) IS DISTINCT FROM lower(coalesce(v_existing.email, '')) THEN
      IF v_email = '' OR v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
        RETURN public.pb_err('ERR_VALIDATION_FAILED', 'A valid email address is required for an administrator account.', jsonb_build_object('email', 'Valid email address required.'));
      END IF;

      -- Normalize incoming OTP: strip hyphens/whitespace/punctuation and uppercase (e.g. "ab-482910" -> "AB482910")
      v_otp_code := upper(regexp_replace(trim(coalesce(p_payload->>'emailChangeOtpCode', '')), '[^A-Za-z0-9]', '', 'g'));
      IF v_otp_code = '' THEN
        RETURN public.pb_err(
          'ERR_OTP_REQUIRED',
          'Email change for administrator accounts requires an 8-character verification code sent to ' || v_email || '.',
          jsonb_build_object('emailChangeOtpCode', 'Enter the 8-character verification code (e.g. AB-482910) sent to the new email address.')
        );
      END IF;

      IF v_otp_code !~ '^[A-Z]{2}[0-9]{6}$' THEN
        RETURN public.pb_err(
          'ERR_VALIDATION_FAILED',
          'Verification code must be 2 letters followed by 6 digits (e.g. AB-482910).',
          jsonb_build_object('emailChangeOtpCode', 'Enter 2 letters followed by 6 digits (e.g. AB-482910).')
        );
      END IF;

      SELECT * INTO v_otp_row
      FROM public.admin_email_otps
      WHERE actor_user_id = v_actor_id
        AND lower(target_email) = lower(v_email)
        AND consumed_at_utc IS NULL
        AND expires_at_utc > now()
      ORDER BY created_at_utc DESC
      LIMIT 1;

      IF v_otp_row.otp_id IS NULL THEN
        RETURN public.pb_err(
          'ERR_INVALID_OTP',
          'Verification code has expired or was not requested for ' || v_email || '. Click "Send Verification OTP" first.',
          jsonb_build_object('emailChangeOtpCode', 'Request a new 8-character verification code.')
        );
      END IF;

      IF coalesce(v_otp_row.attempt_count, 0) >= 5 THEN
        RETURN public.pb_err(
          'ERR_OTP_LOCKED',
          'Too many failed OTP attempts. Please request a new 8-character verification code.',
          jsonb_build_object('emailChangeOtpCode', 'Request a new verification code.')
        );
      END IF;

      v_otp_hash := encode(extensions.digest(convert_to(v_otp_code, 'UTF8'), 'sha256'), 'hex');
      IF lower(v_otp_hash) IS DISTINCT FROM lower(v_otp_row.otp_sha256_hex) THEN
        UPDATE public.admin_email_otps
        SET attempt_count = attempt_count + 1
        WHERE otp_id = v_otp_row.otp_id;
        RETURN public.pb_err(
          'ERR_INVALID_OTP',
          'The 8-character verification code does not match. Check your inbox and try again.',
          jsonb_build_object('emailChangeOtpCode', 'Invalid 8-character verification code.')
        );
      END IF;

      UPDATE public.admin_email_otps
      SET consumed_at_utc = now()
      WHERE otp_id = v_otp_row.otp_id;
    END IF;

    UPDATE public.users SET
      email = CASE WHEN p_payload ? 'email' THEN v_email ELSE email END,
      full_name = CASE WHEN v_full_name <> '' THEN v_full_name ELSE full_name END,
      role = CASE WHEN p_payload ? 'role' THEN v_role ELSE role END,
      status = CASE WHEN p_payload ? 'status' THEN v_status ELSE status END,
      is_minor_flag = CASE WHEN p_payload ? 'isMinorFlag' THEN v_minor ELSE is_minor_flag END,
      updated_at_utc = now(),
      version = version + 1
    WHERE user_id = v_user_id
    RETURNING * INTO v_updated;

    IF v_updated.role IS DISTINCT FROM v_existing.role OR v_updated.status IS DISTINCT FROM v_existing.status THEN
      UPDATE public.sessions SET status = 'REVOKED', revoked_at_utc = now(), revoke_reason = 'USER_SECURITY_UPDATE'
      WHERE user_id = v_user_id AND status = 'ACTIVE';
    END IF;
  END IF;

  IF p_payload ? 'assignedCourseIds' THEN
    SELECT coalesce(array_agg(DISTINCT val), ARRAY[]::text[])
    INTO v_desired_courses
    FROM jsonb_array_elements_text(coalesce(p_payload->'assignedCourseIds', '[]'::jsonb)) AS t(val)
    WHERE trim(coalesce(val, '')) <> '';

    UPDATE public.enrollments
    SET status = 'REVOKED', updated_at_utc = now(), version = version + 1
    WHERE user_id = v_updated.user_id AND status = 'ACTIVE' AND NOT (course_id = ANY(v_desired_courses));

    FOREACH v_cid IN ARRAY v_desired_courses LOOP
      IF EXISTS (SELECT 1 FROM public.courses WHERE course_id = v_cid) THEN
        IF EXISTS (SELECT 1 FROM public.enrollments WHERE user_id = v_updated.user_id AND course_id = v_cid) THEN
          UPDATE public.enrollments
          SET status = 'ACTIVE', assigned_by_user_id = v_actor_id, assigned_at_utc = now(), updated_at_utc = now(), version = version + 1
          WHERE user_id = v_updated.user_id AND course_id = v_cid;
        ELSE
          INSERT INTO public.enrollments (enrollment_id, user_id, course_id, status, assigned_by_user_id, assigned_at_utc, updated_at_utc, version)
          VALUES (public.pb_gen_id('enr_'), v_updated.user_id, v_cid, 'ACTIVE', v_actor_id, now(), now(), 1);
        END IF;
      END IF;
    END LOOP;
  END IF;

  RETURN public.pb_ok(jsonb_build_object('user', public.pb_build_user_summary(v_updated, v_notice_ver)));
END;
$function$;

REVOKE EXECUTE ON FUNCTION ppb_private.pb_admin_save_user(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ppb_private.pb_admin_save_user(text, jsonb) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
