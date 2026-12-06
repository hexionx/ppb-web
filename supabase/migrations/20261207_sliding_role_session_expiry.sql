-- =============================================================================
-- Migration: 20261207_sliding_role_session_expiry.sql
-- Gold-Standard Role-Based Sliding Session Expiration (Cross-Platform: Web + PWA)
--
-- Policy:
--   - STUDENT (remember_me = true):
--       30-day sliding inactivity window (throttled extend when < 29 days left),
--       90-day absolute max lifetime from created_at_utc.
--   - ADMIN (remember_me = true):
--       7-day sliding inactivity window (throttled extend when < 6 days left),
--       14-day absolute max lifetime from created_at_utc.
--   - Non-Remember-Me browser tab sessions (remember_me = false):
--       Unchanged 8-hour session lifetime.
--
-- Preserves exact parameter signatures and return JSON shapes of
-- public.pb_auth_login and public.pb_validate_session.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.pb_auth_login(
  p_username text,
  p_password text,
  p_remember_me boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_uname text;
  v_user public.users%ROWTYPE;
  v_exists boolean := false;
  v_subject_key text;
  v_global_key text := 'login:global_bucket';
  v_unknown_key text := 'login:unknown_account_bucket';
  v_rl record;
  v_retry integer;
  v_max_fail integer;
  v_pwd_ok boolean;
  v_raw_token text;
  v_token_sha text;
  v_ses_id text;
  v_exp timestamptz;
  v_notice_ver text;
BEGIN
  v_uname := lower(trim(coalesce(p_username, '')));
  IF v_uname = '' OR coalesce(p_password, '') = '' THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Username and password are required.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.users) THEN
    RETURN public.pb_err('ERR_CONFIG_MISSING', 'No user accounts exist in Supabase yet. Import Users CSV or run pb_bootstrap_first_admin in SQL Editor.');
  END IF;

  SELECT * INTO v_user FROM public.users WHERE username_lower = v_uname LIMIT 1;
  v_exists := (v_user.user_id IS NOT NULL);
  v_subject_key := CASE WHEN v_exists THEN 'login:user:' || v_uname ELSE v_unknown_key END;

  SELECT * INTO v_rl FROM public.login_attempts WHERE subject_key = v_global_key;
  IF v_rl.locked_until_utc IS NOT NULL AND v_rl.locked_until_utc > now() THEN
    v_retry := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_rl.locked_until_utc - now())))::integer);
    RETURN public.pb_err('ERR_RATE_LIMITED', 'Too many failed login attempts across the portal. Please wait ' || v_retry || ' seconds.', jsonb_build_object('retryAfterSeconds', v_retry::text));
  END IF;

  SELECT * INTO v_rl FROM public.login_attempts WHERE subject_key = v_subject_key;
  IF v_rl.locked_until_utc IS NOT NULL AND v_rl.locked_until_utc > now() THEN
    v_retry := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_rl.locked_until_utc - now())))::integer);
    RETURN public.pb_err(
      'ERR_RATE_LIMITED',
      'Account locked after too many incorrect password attempts. Contact support or wait ' || v_retry || ' seconds.',
      jsonb_build_object('retryAfterSeconds', v_retry::text, 'accountLocked', 'true')
    );
  END IF;

  v_pwd_ok := CASE WHEN v_exists THEN public.pb_verify_password(p_password, v_user.password_hash) ELSE false END;

  IF (NOT v_exists) OR (NOT v_pwd_ok) THEN
    v_max_fail := CASE WHEN v_exists THEN 5 ELSE 20 END;
    INSERT INTO public.login_attempts (subject_key, window_start_utc, failure_count, locked_until_utc, last_attempt_at_utc, updated_at_utc)
    VALUES (v_subject_key, now(), 1, CASE WHEN 1 >= v_max_fail THEN now() + interval '15 minutes' ELSE NULL END, now(), now())
    ON CONFLICT (subject_key) DO UPDATE SET
      failure_count = CASE WHEN public.login_attempts.window_start_utc < now() - interval '15 minutes' THEN 1 ELSE public.login_attempts.failure_count + 1 END,
      window_start_utc = CASE WHEN public.login_attempts.window_start_utc < now() - interval '15 minutes' THEN now() ELSE public.login_attempts.window_start_utc END,
      locked_until_utc = CASE
        WHEN (CASE WHEN public.login_attempts.window_start_utc < now() - interval '15 minutes' THEN 1 ELSE public.login_attempts.failure_count + 1 END) >= v_max_fail
        THEN now() + interval '15 minutes'
        WHEN public.login_attempts.window_start_utc < now() - interval '15 minutes' THEN NULL
        ELSE public.login_attempts.locked_until_utc
      END,
      last_attempt_at_utc = now(),
      updated_at_utc = now();

    INSERT INTO public.login_attempts (subject_key, window_start_utc, failure_count, locked_until_utc, last_attempt_at_utc, updated_at_utc)
    VALUES (v_global_key, now(), 1, NULL, now(), now())
    ON CONFLICT (subject_key) DO UPDATE SET
      failure_count = CASE WHEN public.login_attempts.window_start_utc < now() - interval '15 minutes' THEN 1 ELSE public.login_attempts.failure_count + 1 END,
      window_start_utc = CASE WHEN public.login_attempts.window_start_utc < now() - interval '15 minutes' THEN now() ELSE public.login_attempts.window_start_utc END,
      locked_until_utc = CASE
        WHEN (CASE WHEN public.login_attempts.window_start_utc < now() - interval '15 minutes' THEN 1 ELSE public.login_attempts.failure_count + 1 END) >= 50
        THEN now() + interval '15 minutes' ELSE NULL END,
      last_attempt_at_utc = now(),
      updated_at_utc = now();

    INSERT INTO public.audit_events (audit_id, actor_user_id, actor_role, event_type, target_entity_type, target_entity_id, summary_json)
    VALUES (public.pb_gen_id('aud_'), coalesce(v_user.user_id, 'ANONYMOUS'), coalesce(v_user.role, 'ANONYMOUS'),
            CASE WHEN v_exists THEN 'AUTH_LOGIN_FAILED_BAD_PASSWORD' ELSE 'AUTH_LOGIN_FAILED_UNKNOWN_USER' END,
            'User', coalesce(v_user.user_id, 'unknown_user'), jsonb_build_object('usernameLower', v_uname));

    RETURN public.pb_err('ERR_INVALID_CREDENTIALS', 'Invalid username or password.');
  END IF;

  IF v_user.status <> 'ACTIVE' THEN
    RETURN public.pb_err('ERR_ACCOUNT_SUSPENDED', 'This account is currently ' || lower(v_user.status) || '. Please contact the school administrator.');
  END IF;

  UPDATE public.login_attempts SET failure_count = 0, locked_until_utc = NULL, updated_at_utc = now() WHERE subject_key = v_subject_key;

  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_token_sha := encode(digest(convert_to(v_raw_token, 'UTF8'), 'sha256'), 'hex');
  v_ses_id := public.pb_gen_id('ses_');

  -- Role-based persistent session expiry (STUDENT: 30 days sliding, ADMIN: 7 days sliding, non-remember: 8 hours)
  v_exp := now() + CASE
    WHEN coalesce(p_remember_me, false) THEN
      CASE WHEN upper(coalesce(v_user.role, 'STUDENT')) = 'ADMIN'
        THEN interval '7 days'
        ELSE interval '30 days'
      END
    ELSE interval '8 hours'
  END;

  UPDATE public.sessions
  SET status = 'REVOKED', revoked_at_utc = now(), revoke_reason = 'NEW_DEVICE_LOGIN'
  WHERE user_id = v_user.user_id AND status = 'ACTIVE';

  INSERT INTO public.sessions (session_id, token_sha256_hex, user_id, remember_me, status, created_at_utc, expires_at_utc, last_seen_at_utc)
  VALUES (v_ses_id, v_token_sha, v_user.user_id, coalesce(p_remember_me, false), 'ACTIVE', now(), v_exp, now());

  UPDATE public.users SET last_login_at_utc = now(), updated_at_utc = now(), version = version + 1 WHERE user_id = v_user.user_id RETURNING * INTO v_user;

  SELECT coalesce(NULLIF(trim(setting_value), ''), '2026-10-v1') INTO v_notice_ver
  FROM public.settings WHERE setting_key = 'CURRENT_PRIVACY_NOTICE_VERSION';
  IF v_notice_ver IS NULL THEN v_notice_ver := '2026-10-v1'; END IF;

  INSERT INTO public.audit_events (audit_id, actor_user_id, actor_role, event_type, target_entity_type, target_entity_id, summary_json)
  VALUES (public.pb_gen_id('aud_'), v_user.user_id, v_user.role, 'AUTH_LOGIN_SUCCESS', 'Session', v_ses_id, jsonb_build_object('rememberMe', coalesce(p_remember_me, false)));

  RETURN public.pb_ok(jsonb_build_object(
    'sessionToken', v_raw_token,
    'sessionId', v_ses_id,
    'expiresAtUtc', to_char(v_exp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'expiresAtBangkok', public.pb_format_bkk_ts(v_exp),
    'rememberMe', coalesce(p_remember_me, false),
    'privacyNoticeVersion', v_notice_ver,
    'user', public.pb_build_user_summary(v_user, v_notice_ver)
  ));
END;
$function$;

CREATE OR REPLACE FUNCTION public.pb_validate_session(
  p_session_token text,
  p_allowed_roles text[] DEFAULT ARRAY['STUDENT'::text, 'ADMIN'::text]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_clean text;
  v_digest text;
  v_ses public.sessions%ROWTYPE;
  v_usr public.users%ROWTYPE;
  v_notice_ver text;
  v_is_admin boolean;
  v_sliding_window interval;
  v_throttle_cutoff interval;
  v_abs_cap timestamptz;
  v_new_exp timestamptz;
BEGIN
  v_clean := lower(trim(coalesce(p_session_token, '')));
  IF v_clean = '' THEN
    RETURN public.pb_err('ERR_AUTH_REQUIRED', 'Authentication is required for this action. Please sign in.');
  END IF;
  IF v_clean !~ '^[0-9a-f]{64}$' THEN
    RETURN public.pb_err('ERR_AUTH_REQUIRED', 'Invalid or malformed session credential. Please sign in again.');
  END IF;

  v_digest := encode(digest(convert_to(v_clean, 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_ses FROM public.sessions WHERE token_sha256_hex = v_digest LIMIT 1;

  IF v_ses.session_id IS NULL THEN
    RETURN public.pb_err('ERR_AUTH_REQUIRED', 'Session is invalid or was not found. Please sign in again.');
  END IF;

  IF v_ses.status <> 'ACTIVE' THEN
    IF upper(coalesce(v_ses.revoke_reason, '')) = 'NEW_DEVICE_LOGIN' THEN
      RETURN public.pb_err(
        'ERR_AUTH_REQUIRED',
        'You have been logged out because your account was signed in on another device.',
        jsonb_build_object(
          'sessionSuperseded', true,
          'revokeReason', 'NEW_DEVICE_LOGIN',
          'revokedAtUtc', CASE WHEN v_ses.revoked_at_utc IS NOT NULL THEN to_char(v_ses.revoked_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ELSE '' END
        )
      );
    END IF;
    RETURN public.pb_err('ERR_AUTH_REQUIRED', 'Your session is no longer active (' || v_ses.status || '). Please sign in again.');
  END IF;

  IF v_ses.expires_at_utc <= now() THEN
    UPDATE public.sessions SET status = 'EXPIRED', revoked_at_utc = now(), revoke_reason = 'EXPIRED' WHERE session_id = v_ses.session_id;
    RETURN public.pb_err('ERR_AUTH_REQUIRED', 'Your session has expired. Please sign in again.');
  END IF;

  SELECT * INTO v_usr FROM public.users WHERE user_id = v_ses.user_id LIMIT 1;
  IF v_usr.user_id IS NULL THEN
    RETURN public.pb_err('ERR_AUTH_REQUIRED', 'The user account associated with this session no longer exists.');
  END IF;

  IF v_usr.status <> 'ACTIVE' THEN
    UPDATE public.sessions SET status = 'REVOKED', revoked_at_utc = now(), revoke_reason = 'ACCOUNT_' || v_usr.status
    WHERE user_id = v_usr.user_id AND status = 'ACTIVE';
    RETURN public.pb_err('ERR_ACCOUNT_SUSPENDED', 'Account is currently ' || lower(v_usr.status) || '. Please contact the school administrator.');
  END IF;

  IF p_allowed_roles IS NOT NULL AND NOT (v_usr.role = ANY(p_allowed_roles)) THEN
    RETURN public.pb_err('ERR_FORBIDDEN_ROLE', 'Access denied: insufficient privileges.');
  END IF;

  -- Gold-Standard Role-Based Sliding Expiration + Absolute Max Lifetime Cap (for Remember Me / PWA sessions)
  IF coalesce(v_ses.remember_me, false) THEN
    v_is_admin := (upper(coalesce(v_usr.role, 'STUDENT')) = 'ADMIN');
    v_sliding_window := CASE WHEN v_is_admin THEN interval '7 days' ELSE interval '30 days' END;
    v_throttle_cutoff := CASE WHEN v_is_admin THEN interval '6 days' ELSE interval '29 days' END;
    v_abs_cap := coalesce(v_ses.created_at_utc, now()) + CASE WHEN v_is_admin THEN interval '14 days' ELSE interval '90 days' END;

    IF now() >= v_abs_cap THEN
      UPDATE public.sessions
      SET status = 'EXPIRED', revoked_at_utc = now(), revoke_reason = 'EXPIRED'
      WHERE session_id = v_ses.session_id;
      RETURN public.pb_err('ERR_AUTH_REQUIRED', 'Your session has expired. Please sign in again.');
    END IF;

    -- Throttled sliding extension (at most once per 24h when expires_at_utc < now() + (window - 1 day))
    IF v_ses.expires_at_utc < (now() + v_throttle_cutoff) THEN
      v_new_exp := LEAST(v_abs_cap, now() + v_sliding_window);
      IF v_new_exp > v_ses.expires_at_utc THEN
        UPDATE public.sessions
        SET expires_at_utc = v_new_exp,
            last_seen_at_utc = now()
        WHERE session_id = v_ses.session_id;
        v_ses.expires_at_utc := v_new_exp;
        v_ses.last_seen_at_utc := now();
      END IF;
    END IF;
  END IF;

  IF v_ses.last_seen_at_utc IS NULL OR v_ses.last_seen_at_utc < (now() - interval '60 seconds') THEN
    UPDATE public.sessions SET last_seen_at_utc = now() WHERE session_id = v_ses.session_id;
  END IF;

  SELECT coalesce(NULLIF(trim(setting_value), ''), '2026-10-v1') INTO v_notice_ver
  FROM public.settings WHERE setting_key = 'CURRENT_PRIVACY_NOTICE_VERSION';
  IF v_notice_ver IS NULL THEN v_notice_ver := '2026-10-v1'; END IF;

  RETURN public.pb_ok(jsonb_build_object(
    'sessionId', v_ses.session_id,
    'userId', v_usr.user_id,
    'role', v_usr.role,
    'expiresAtUtc', to_char(v_ses.expires_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'expiresAtBangkok', public.pb_format_bkk_ts(v_ses.expires_at_utc),
    'rememberMe', v_ses.remember_me,
    'privacyNoticeVersion', v_notice_ver,
    'user', public.pb_build_user_summary(v_usr, v_notice_ver)
  ));
END;
$function$;
