-- ============================================================================
-- Admin 2-Device Concurrent Sessions (Strict 1-Device Limit Kept for Students)
-- Project: hexionx/ppb-web
-- Migration: 20261220_admin_two_device_sessions.sql
--
-- Behavior:
--   * ADMIN accounts (role = 'ADMIN') may hold up to 2 concurrent active
--     sessions without triggering Smart Session Guard or revoking Device 1.
--   * On a 3rd ADMIN device sign-in (active_count >= 2), Smart Session Guard
--     targets ONLY the oldest / least-recently-seen active session
--     (ORDER BY last_seen_at_utc ASC NULLS FIRST, created_at_utc ASC, session_id ASC LIMIT 1),
--     and revokes ONLY that 1 oldest session upon approval/force/tier-1 eviction,
--     leaving the other active Admin session untouched.
--   * STUDENT accounts (role = 'STUDENT') remain strictly limited to 1 active
--     device with full 3-Tier Smart Session Guard enforcement unchanged.
--   * Preserves SECURITY DEFINER, SET search_path = public, extensions, pg_temp,
--     audit_events logging, and locked-down RLS on public.login_challenges.
-- ============================================================================

BEGIN;

-- 1. Upgrade centralized session minting helper to respect per-role concurrency
--    (Admin = 2, Student = 1) and targeted single-session eviction.
DROP FUNCTION IF EXISTS public.pb_issue_session_for_user(public.users, boolean, text, text);

CREATE OR REPLACE FUNCTION public.pb_issue_session_for_user(
  p_user public.users,
  p_remember_me boolean,
  p_device_label text,
  p_revoke_reason text DEFAULT 'NEW_DEVICE_LOGIN',
  p_revoke_target_session_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_raw_token text;
  v_token_sha text;
  v_ses_id text;
  v_exp timestamptz;
  v_notice_ver text;
  v_user public.users%ROWTYPE;
  v_dev_label text;
  v_reason text;
  v_max_sessions integer;
  v_target_sid text;
  v_active_count integer;
  v_excess integer;
  v_concurrent_after integer;
BEGIN
  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_token_sha := encode(digest(convert_to(v_raw_token, 'UTF8'), 'sha256'), 'hex');
  v_ses_id := public.pb_gen_id('ses_');
  v_dev_label := public.pb_sanitize_device_label(p_device_label);
  v_reason := upper(coalesce(NULLIF(trim(p_revoke_reason), ''), 'NEW_DEVICE_LOGIN'));
  v_max_sessions := CASE WHEN upper(coalesce(p_user.role, 'STUDENT')) = 'ADMIN' THEN 2 ELSE 1 END;
  v_target_sid := NULLIF(trim(coalesce(p_revoke_target_session_id, '')), '');

  -- Preserve sliding role-based initial lifetime
  v_exp := now() + CASE
    WHEN coalesce(p_remember_me, false) THEN
      CASE WHEN upper(coalesce(p_user.role, 'STUDENT')) = 'ADMIN'
        THEN interval '7 days'
        ELSE interval '30 days'
      END
    ELSE interval '8 hours'
  END;

  -- Mark any naturally expired rows so concurrency counting reflects live sessions only
  UPDATE public.sessions
  SET status = 'EXPIRED',
      revoked_at_utc = coalesce(revoked_at_utc, now()),
      revoke_reason = coalesce(NULLIF(trim(revoke_reason), ''), 'EXPIRED')
  WHERE user_id = p_user.user_id
    AND status = 'ACTIVE'
    AND expires_at_utc <= now();

  -- If a specific target session was challenged/evicted, revoke only that target session first
  IF v_target_sid IS NOT NULL THEN
    UPDATE public.sessions
    SET status = 'REVOKED',
        revoked_at_utc = now(),
        revoke_reason = v_reason
    WHERE session_id = v_target_sid
      AND user_id = p_user.user_id
      AND status = 'ACTIVE';
  END IF;

  -- Count remaining live active sessions; only revoke oldest excess above (v_max_sessions - 1)
  SELECT count(*)::integer INTO v_active_count
  FROM public.sessions
  WHERE user_id = p_user.user_id
    AND status = 'ACTIVE'
    AND expires_at_utc > now();

  IF v_active_count >= v_max_sessions THEN
    v_excess := v_active_count - (v_max_sessions - 1);
    UPDATE public.sessions
    SET status = 'REVOKED',
        revoked_at_utc = now(),
        revoke_reason = v_reason
    WHERE session_id IN (
      SELECT s.session_id
      FROM public.sessions s
      WHERE s.user_id = p_user.user_id
        AND s.status = 'ACTIVE'
        AND s.expires_at_utc > now()
      ORDER BY s.last_seen_at_utc ASC NULLS FIRST, s.created_at_utc ASC, s.session_id ASC
      LIMIT v_excess
    );
  END IF;

  INSERT INTO public.sessions (
    session_id,
    token_sha256_hex,
    user_id,
    remember_me,
    status,
    created_at_utc,
    expires_at_utc,
    last_seen_at_utc,
    device_label,
    activity_state,
    activity_context_json,
    activity_updated_at_utc
  )
  VALUES (
    v_ses_id,
    v_token_sha,
    p_user.user_id,
    coalesce(p_remember_me, false),
    'ACTIVE',
    now(),
    v_exp,
    now(),
    v_dev_label,
    'BROWSING',
    '{}'::jsonb,
    now()
  );

  SELECT count(*)::integer INTO v_concurrent_after
  FROM public.sessions
  WHERE user_id = p_user.user_id
    AND status = 'ACTIVE'
    AND expires_at_utc > now();

  UPDATE public.users
  SET last_login_at_utc = now(),
      updated_at_utc = now(),
      version = coalesce(version, 0) + 1
  WHERE user_id = p_user.user_id
  RETURNING * INTO v_user;

  SELECT coalesce(NULLIF(trim(setting_value), ''), '2026-10-v1') INTO v_notice_ver
  FROM public.settings
  WHERE setting_key = 'CURRENT_PRIVACY_NOTICE_VERSION';
  IF v_notice_ver IS NULL THEN
    v_notice_ver := '2026-10-v1';
  END IF;

  INSERT INTO public.audit_events (
    audit_id,
    actor_user_id,
    actor_role,
    event_type,
    target_entity_type,
    target_entity_id,
    summary_json
  )
  VALUES (
    public.pb_gen_id('aud_'),
    v_user.user_id,
    v_user.role,
    'AUTH_LOGIN_SUCCESS',
    'Session',
    v_ses_id,
    jsonb_build_object(
      'rememberMe', coalesce(p_remember_me, false),
      'deviceLabel', v_dev_label,
      'revokeReason', v_reason,
      'concurrentSessionCount', v_concurrent_after,
      'maxAllowedSessions', v_max_sessions
    )
  );

  RETURN public.pb_ok(jsonb_build_object(
    'sessionToken', v_raw_token,
    'sessionId', v_ses_id,
    'expiresAtUtc', to_char(v_exp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'expiresAtBangkok', public.pb_format_bkk_ts(v_exp),
    'rememberMe', coalesce(p_remember_me, false),
    'privacyNoticeVersion', v_notice_ver,
    'concurrentSessionCount', v_concurrent_after,
    'maxAllowedSessions', v_max_sessions,
    'user', public.pb_build_user_summary(v_user, v_notice_ver)
  ));
END;
$$;

REVOKE ALL ON FUNCTION public.pb_issue_session_for_user(public.users, boolean, text, text, text) FROM PUBLIC, anon, authenticated;

-- 2. Update pb_auth_login: allow up to 2 active devices for ADMIN, 1 for STUDENT;
--    on capacity (v_active_count >= v_max_sessions), challenge/evict the oldest session.
CREATE OR REPLACE FUNCTION public.pb_auth_login(
  p_username text,
  p_password text,
  p_remember_me boolean DEFAULT false,
  p_device_label text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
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
  v_max_sessions integer;
  v_active_count integer := 0;
  v_active public.sessions%ROWTYPE;
  v_act_state text;
  v_act_age_sec double precision;
  v_seen_age_sec double precision;
  v_idle_age_sec double precision;
  v_req_device text;
  v_active_device text;
  v_ch_id text;
  v_ch_secret text;
  v_ch_sha text;
  v_attempt_id text;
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

  -- 1. Rate-limit checks FIRST (never leak account/session state)
  SELECT * INTO v_rl FROM public.login_attempts WHERE subject_key = v_global_key;
  IF v_rl.locked_until_utc IS NOT NULL AND v_rl.locked_until_utc > now() THEN
    v_retry := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_rl.locked_until_utc - now())))::integer);
    RETURN public.pb_err(
      'ERR_RATE_LIMITED',
      'Too many failed login attempts across the portal. Please wait ' || v_retry || ' seconds.',
      jsonb_build_object('retryAfterSeconds', v_retry::text)
    );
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

  -- 2. Verify password BEFORE inspecting public.sessions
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
    VALUES (
      public.pb_gen_id('aud_'),
      coalesce(v_user.user_id, 'ANONYMOUS'),
      coalesce(v_user.role, 'ANONYMOUS'),
      CASE WHEN v_exists THEN 'AUTH_LOGIN_FAILED_BAD_PASSWORD' ELSE 'AUTH_LOGIN_FAILED_UNKNOWN_USER' END,
      'User',
      coalesce(v_user.user_id, 'unknown_user'),
      jsonb_build_object('usernameLower', v_uname)
    );

    RETURN public.pb_err('ERR_INVALID_CREDENTIALS', 'Invalid username or password.');
  END IF;

  -- 3. Verify account is ACTIVE BEFORE inspecting sessions
  IF v_user.status <> 'ACTIVE' THEN
    RETURN public.pb_err('ERR_ACCOUNT_SUSPENDED', 'This account is currently ' || lower(v_user.status) || '. Please contact the school administrator.');
  END IF;

  -- Reset failure counter only after full authentication succeeds
  UPDATE public.login_attempts
  SET failure_count = 0, locked_until_utc = NULL, updated_at_utc = now()
  WHERE subject_key = v_subject_key;

  v_req_device := public.pb_sanitize_device_label(p_device_label);
  v_max_sessions := CASE WHEN upper(coalesce(v_user.role, 'STUDENT')) = 'ADMIN' THEN 2 ELSE 1 END;

  -- 4. Count live active non-expired sessions
  SELECT count(*)::integer INTO v_active_count
  FROM public.sessions
  WHERE user_id = v_user.user_id
    AND status = 'ACTIVE'
    AND expires_at_utc > now();

  -- Under per-role limit (Admin Device 1 or Device 2; Student Device 1) -> issue immediately without challenge
  IF v_active_count < v_max_sessions THEN
    RETURN public.pb_issue_session_for_user(
      v_user,
      coalesce(p_remember_me, false),
      v_req_device,
      'NEW_DEVICE_LOGIN',
      NULL
    );
  END IF;

  -- 5. At capacity -> inspect oldest / least-recently-seen active session for 3-Tier Smart Session Guard
  SELECT * INTO v_active
  FROM public.sessions
  WHERE user_id = v_user.user_id
    AND status = 'ACTIVE'
    AND expires_at_utc > now()
  ORDER BY last_seen_at_utc ASC NULLS FIRST, created_at_utc ASC, session_id ASC
  LIMIT 1;

  IF v_active.session_id IS NOT NULL THEN
    v_act_state := upper(trim(coalesce(v_active.activity_state, 'BROWSING')));
    v_act_age_sec := GREATEST(0, EXTRACT(EPOCH FROM (now() - coalesce(v_active.activity_updated_at_utc, v_active.last_seen_at_utc, v_active.created_at_utc))));
    v_seen_age_sec := GREATEST(0, EXTRACT(EPOCH FROM (now() - coalesce(v_active.last_seen_at_utc, v_active.created_at_utc))));
    v_idle_age_sec := LEAST(v_act_age_sec, v_seen_age_sec);
    v_active_device := coalesce(NULLIF(trim(v_active.device_label), ''), 'Another Device');
    v_attempt_id := left(coalesce(v_active.activity_context_json->>'attemptId', ''), 80);

    -- Tier 3: Protected Critical Mode with active <= 60s heartbeat -> Hard Block
    IF public.pb_is_critical_activity_state(v_act_state) AND v_act_age_sec <= 60 THEN
      INSERT INTO public.login_challenges (
        challenge_id,
        challenge_secret_sha256,
        user_id,
        target_session_id,
        requester_device_label,
        remember_me,
        status,
        blocked_activity_state,
        created_at_utc,
        force_allowed_at_utc,
        expires_at_utc,
        alert_acknowledged_at_utc
      )
      VALUES (
        public.pb_gen_id('lch_'),
        '',
        v_user.user_id,
        v_active.session_id,
        v_req_device,
        coalesce(p_remember_me, false),
        'BLOCKED_CRITICAL',
        v_act_state,
        now(),
        now() + interval '5 minutes',
        now() + interval '5 minutes',
        NULL
      );

      INSERT INTO public.audit_events (
        audit_id,
        actor_user_id,
        actor_role,
        event_type,
        target_entity_type,
        target_entity_id,
        summary_json
      )
      VALUES (
        public.pb_gen_id('aud_'),
        v_user.user_id,
        v_user.role,
        'AUTH_LOGIN_BLOCKED_CRITICAL',
        'Session',
        v_active.session_id,
        jsonb_strip_nulls(jsonb_build_object(
          'blockedActivityState', v_act_state,
          'requesterDevice', v_req_device,
          'activeDevice', v_active_device,
          'attemptId', NULLIF(v_attempt_id, ''),
          'activeSessionCount', v_active_count,
          'maxAllowedSessions', v_max_sessions
        ))
      );

      RETURN public.pb_err(
        'ERR_LOGIN_BLOCKED_CRITICAL_ACTIVITY',
        'Sign-in is temporarily blocked because this account is currently in a protected activity on another device.',
        jsonb_build_object(
          'activityState', v_act_state,
          'activeDeviceLabel', v_active_device,
          'retryAfterSeconds', 60
        )
      );
    END IF;

    -- Tier 2: Active non-IDLE target session within 5 minutes (<= 300s) -> Two-Sided Challenge
    IF v_act_state <> 'IDLE' AND v_idle_age_sec <= 300 THEN
      UPDATE public.login_challenges
      SET status = 'CANCELLED'
      WHERE user_id = v_user.user_id
        AND status = 'PENDING';

      v_ch_id := public.pb_gen_id('lch_');
      v_ch_secret := encode(gen_random_bytes(32), 'hex');
      v_ch_sha := encode(digest(convert_to(v_ch_secret, 'UTF8'), 'sha256'), 'hex');

      INSERT INTO public.login_challenges (
        challenge_id,
        challenge_secret_sha256,
        user_id,
        target_session_id,
        requester_device_label,
        remember_me,
        status,
        blocked_activity_state,
        created_at_utc,
        force_allowed_at_utc,
        expires_at_utc
      )
      VALUES (
        v_ch_id,
        v_ch_sha,
        v_user.user_id,
        v_active.session_id,
        v_req_device,
        coalesce(p_remember_me, false),
        'PENDING',
        '',
        now(),
        now() + interval '30 seconds',
        now() + interval '90 seconds'
      );

      INSERT INTO public.audit_events (
        audit_id,
        actor_user_id,
        actor_role,
        event_type,
        target_entity_type,
        target_entity_id,
        summary_json
      )
      VALUES (
        public.pb_gen_id('aud_'),
        v_user.user_id,
        v_user.role,
        'AUTH_LOGIN_CHALLENGE_CREATED',
        'LoginChallenge',
        v_ch_id,
        jsonb_build_object(
          'requesterDevice', v_req_device,
          'activeDevice', v_active_device,
          'activeActivityState', v_act_state,
          'targetSessionId', v_active.session_id,
          'activeSessionCount', v_active_count,
          'maxAllowedSessions', v_max_sessions
        )
      );

      RETURN public.pb_ok(jsonb_build_object(
        'challengeRequired', true,
        'challengeId', v_ch_id,
        'challengeSecret', v_ch_secret,
        'existingDeviceLabel', v_active_device,
        'existingActivityState', v_act_state,
        'hasUnsavedDraft', (v_act_state = 'UNSAVED_DRAFT'),
        'existingLastSeenSecondsAgo', GREATEST(0, floor(v_idle_age_sec)::integer),
        'forceAllowedAfterSeconds', 30,
        'expiresInSeconds', 90
      ));
    END IF;
  END IF;

  -- Tier 1: Target session is idle (> 5 min or IDLE state) -> evict ONLY that oldest session
  RETURN public.pb_issue_session_for_user(
    v_user,
    coalesce(p_remember_me, false),
    v_req_device,
    'NEW_DEVICE_LOGIN',
    v_active.session_id
  );
END;
$$;

-- 3. Deliver pending challenges & blocked alerts specifically to the targeted session
--    (so on 2-device Admin accounts, only the oldest device scheduled for replacement prompts)
CREATE OR REPLACE FUNCTION public.pb_auth_heartbeat(
  p_session_token text,
  p_activity_state text DEFAULT 'BROWSING',
  p_activity_context jsonb DEFAULT '{}'::jsonb,
  p_device_label text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_session_id text;
  v_user_id text;
  v_clean_state text;
  v_clean_ctx jsonb := '{}'::jsonb;
  v_raw_dev text;
  v_clean_dev text := '';
  v_pending record;
  v_pending_json jsonb := NULL;
  v_blocked_json jsonb := '[]'::jsonb;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;

  v_session_id := v_auth->'data'->>'sessionId';
  v_user_id := v_auth->'data'->>'userId';

  v_clean_state := upper(trim(coalesce(p_activity_state, 'BROWSING')));
  IF v_clean_state NOT IN (
    'IDLE',
    'BROWSING',
    'TAKING_EXAM',
    'PAYMENT_CHECKOUT',
    'EDITING_EXAM',
    'GRADING_OR_BULK_APPROVE',
    'UNSAVED_DRAFT'
  ) THEN
    v_clean_state := 'BROWSING';
  END IF;

  IF p_activity_context IS NOT NULL AND jsonb_typeof(p_activity_context) = 'object' THEN
    v_clean_ctx := jsonb_strip_nulls(jsonb_build_object(
      'attemptId', NULLIF(left(trim(coalesce(p_activity_context->>'attemptId', '')), 80), ''),
      'examTitle', NULLIF(left(trim(coalesce(p_activity_context->>'examTitle', '')), 80), ''),
      'step', NULLIF(left(trim(coalesce(p_activity_context->>'step', '')), 80), '')
    ));
  END IF;

  v_raw_dev := trim(coalesce(p_device_label, ''));
  IF v_raw_dev <> '' THEN
    v_clean_dev := public.pb_sanitize_device_label(v_raw_dev);
  END IF;

  UPDATE public.sessions
  SET activity_state = v_clean_state,
      activity_context_json = v_clean_ctx,
      activity_updated_at_utc = now(),
      last_seen_at_utc = now(),
      device_label = CASE
        WHEN coalesce(trim(device_label), '') = '' AND v_clean_dev <> '' THEN v_clean_dev
        ELSE device_label
      END
  WHERE session_id = v_session_id
    AND status = 'ACTIVE';

  SELECT challenge_id, requester_device_label, created_at_utc, expires_at_utc
  INTO v_pending
  FROM public.login_challenges
  WHERE user_id = v_user_id
    AND target_session_id = v_session_id
    AND status = 'PENDING'
    AND expires_at_utc > now()
  ORDER BY created_at_utc DESC
  LIMIT 1;

  IF v_pending.challenge_id IS NOT NULL THEN
    v_pending_json := jsonb_build_object(
      'challengeId', v_pending.challenge_id,
      'requesterDeviceLabel', v_pending.requester_device_label,
      'createdAtUtc', to_char(v_pending.created_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'secondsRemaining', GREATEST(0, CEIL(EXTRACT(EPOCH FROM (v_pending.expires_at_utc - now())))::integer)
    );
  END IF;

  WITH acked AS (
    UPDATE public.login_challenges
    SET alert_acknowledged_at_utc = now()
    WHERE challenge_id IN (
      SELECT challenge_id
      FROM public.login_challenges
      WHERE user_id = v_user_id
        AND target_session_id = v_session_id
        AND status = 'BLOCKED_CRITICAL'
        AND alert_acknowledged_at_utc IS NULL
        AND created_at_utc >= now() - interval '10 minutes'
      ORDER BY created_at_utc ASC
      LIMIT 10
      FOR UPDATE SKIP LOCKED
    )
    RETURNING requester_device_label, blocked_activity_state, created_at_utc
  )
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'requesterDeviceLabel', a.requester_device_label,
        'blockedActivityState', a.blocked_activity_state,
        'createdAtUtc', to_char(a.created_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
      ORDER BY a.created_at_utc ASC
    ),
    '[]'::jsonb
  )
  INTO v_blocked_json
  FROM acked a;

  RETURN public.pb_ok(jsonb_build_object(
    'sessionId', v_session_id,
    'activityState', v_clean_state,
    'pendingChallenge', v_pending_json,
    'blockedAlerts', v_blocked_json
  ));
END;
$$;

-- 4. Revoke only the targeted session when approving a challenge
CREATE OR REPLACE FUNCTION public.pb_auth_respond_login_challenge(
  p_session_token text,
  p_challenge_id text,
  p_decision text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_auth jsonb;
  v_user_id text;
  v_user_role text;
  v_session_id text;
  v_target_sid text;
  v_ch public.login_challenges%ROWTYPE;
  v_dec text;
  v_ch_id text;
BEGIN
  v_auth := public.pb_validate_session(p_session_token, ARRAY['STUDENT', 'ADMIN']);
  IF coalesce((v_auth->>'ok')::boolean, false) = false THEN
    RETURN v_auth;
  END IF;

  v_user_id := v_auth->'data'->>'userId';
  v_user_role := v_auth->'data'->>'role';
  v_session_id := v_auth->'data'->>'sessionId';
  v_dec := upper(trim(coalesce(p_decision, '')));
  v_ch_id := trim(coalesce(p_challenge_id, ''));

  IF v_ch_id = '' OR v_dec NOT IN ('APPROVE', 'DENY') THEN
    RETURN public.pb_err('ERR_VALIDATION_FAILED', 'Challenge ID and valid decision (APPROVE or DENY) are required.');
  END IF;

  SELECT * INTO v_ch
  FROM public.login_challenges
  WHERE challenge_id = v_ch_id
    AND user_id = v_user_id
  FOR UPDATE;

  IF v_ch.challenge_id IS NULL THEN
    RETURN public.pb_err('ERR_NOT_FOUND', 'Sign-in verification request not found.');
  END IF;

  IF v_ch.status <> 'PENDING' THEN
    RETURN public.pb_err('ERR_CHALLENGE_NOT_PENDING', 'This sign-in verification request is no longer pending.');
  END IF;

  IF v_ch.expires_at_utc <= now() THEN
    UPDATE public.login_challenges
    SET status = 'EXPIRED'
    WHERE challenge_id = v_ch.challenge_id;
    RETURN public.pb_err('ERR_CHALLENGE_EXPIRED', 'This sign-in verification request has expired.');
  END IF;

  IF v_dec = 'APPROVE' THEN
    v_target_sid := coalesce(NULLIF(trim(v_ch.target_session_id), ''), v_session_id);

    UPDATE public.login_challenges
    SET status = 'APPROVED',
        responded_at_utc = now()
    WHERE challenge_id = v_ch.challenge_id;

    UPDATE public.sessions
    SET status = 'REVOKED',
        revoked_at_utc = now(),
        revoke_reason = 'USER_APPROVED_NEW_DEVICE'
    WHERE session_id = v_target_sid
      AND user_id = v_user_id
      AND status = 'ACTIVE';

    INSERT INTO public.audit_events (
      audit_id, actor_user_id, actor_role, event_type, target_entity_type, target_entity_id, summary_json
    )
    VALUES (
      public.pb_gen_id('aud_'),
      v_user_id,
      v_user_role,
      'AUTH_LOGIN_CHALLENGE_APPROVED',
      'LoginChallenge',
      v_ch.challenge_id,
      jsonb_build_object(
        'requesterDevice', v_ch.requester_device_label,
        'revokedSessionId', v_target_sid
      )
    );

    RETURN public.pb_ok(jsonb_build_object(
      'decision', 'APPROVED',
      'signedOutCurrentDevice', (v_session_id = v_target_sid),
      'requesterDeviceLabel', v_ch.requester_device_label
    ));
  END IF;

  UPDATE public.login_challenges
  SET status = 'DENIED',
      responded_at_utc = now()
  WHERE challenge_id = v_ch.challenge_id;

  INSERT INTO public.audit_events (
    audit_id, actor_user_id, actor_role, event_type, target_entity_type, target_entity_id, summary_json
  )
  VALUES (
    public.pb_gen_id('aud_'),
    v_user_id,
    v_user_role,
    'AUTH_LOGIN_CHALLENGE_DENIED',
    'LoginChallenge',
    v_ch.challenge_id,
    jsonb_build_object('requesterDevice', v_ch.requester_device_label)
  );

  RETURN public.pb_ok(jsonb_build_object(
    'decision', 'DENIED',
    'recommendPasswordChange', true,
    'requesterDeviceLabel', v_ch.requester_device_label
  ));
END;
$$;

-- 5. Poll challenge: pass v_ch.target_session_id so only the targeted oldest session is replaced
CREATE OR REPLACE FUNCTION public.pb_auth_poll_login_challenge(
  p_challenge_id text,
  p_challenge_secret text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_ch_id text;
  v_secret text;
  v_sha text;
  v_ch public.login_challenges%ROWTYPE;
  v_user public.users%ROWTYPE;
  v_issued jsonb;
BEGIN
  v_ch_id := trim(coalesce(p_challenge_id, ''));
  v_secret := lower(trim(coalesce(p_challenge_secret, '')));

  IF v_ch_id = '' OR v_secret !~ '^[0-9a-f]{64}$' THEN
    RETURN public.pb_err('ERR_CHALLENGE_INVALID', 'Invalid verification challenge credentials.');
  END IF;

  v_sha := encode(digest(convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');

  SELECT * INTO v_ch
  FROM public.login_challenges
  WHERE challenge_id = v_ch_id
  FOR UPDATE;

  IF v_ch.challenge_id IS NULL OR v_ch.challenge_secret_sha256 = '' OR v_ch.challenge_secret_sha256 <> v_sha THEN
    RETURN public.pb_err('ERR_CHALLENGE_INVALID', 'Invalid or expired verification challenge.');
  END IF;

  IF v_ch.status = 'APPROVED' THEN
    IF v_ch.expires_at_utc <= now() THEN
      UPDATE public.login_challenges SET status = 'EXPIRED' WHERE challenge_id = v_ch.challenge_id;
      RETURN public.pb_ok(jsonb_build_object('challengeStatus', 'EXPIRED'));
    END IF;

    SELECT * INTO v_user FROM public.users WHERE user_id = v_ch.user_id LIMIT 1;
    IF v_user.user_id IS NULL OR v_user.status <> 'ACTIVE' THEN
      UPDATE public.login_challenges SET status = 'CANCELLED' WHERE challenge_id = v_ch.challenge_id;
      RETURN public.pb_err('ERR_ACCOUNT_SUSPENDED', 'This account is no longer active.');
    END IF;

    UPDATE public.login_challenges
    SET status = 'CONSUMED',
        consumed_at_utc = now()
    WHERE challenge_id = v_ch.challenge_id;

    v_issued := public.pb_issue_session_for_user(
      v_user,
      v_ch.remember_me,
      v_ch.requester_device_label,
      'USER_APPROVED_NEW_DEVICE',
      v_ch.target_session_id
    );

    RETURN public.pb_ok((v_issued->'data') || jsonb_build_object('challengeStatus', 'APPROVED'));
  END IF;

  IF v_ch.status = 'DENIED' THEN
    RETURN public.pb_ok(jsonb_build_object(
      'challengeStatus', 'DENIED',
      'message', 'Your sign-in request was declined by the currently active device.'
    ));
  END IF;

  IF v_ch.status IN ('CANCELLED', 'CONSUMED', 'EXPIRED', 'BLOCKED_CRITICAL') THEN
    RETURN public.pb_ok(jsonb_build_object('challengeStatus', v_ch.status));
  END IF;

  IF v_ch.expires_at_utc <= now() THEN
    UPDATE public.login_challenges SET status = 'EXPIRED' WHERE challenge_id = v_ch.challenge_id;
    RETURN public.pb_ok(jsonb_build_object('challengeStatus', 'EXPIRED'));
  END IF;

  RETURN public.pb_ok(jsonb_build_object(
    'challengeStatus', 'PENDING',
    'canForceTakeover', (now() >= v_ch.force_allowed_at_utc),
    'secondsUntilForce', GREATEST(0, CEIL(EXTRACT(EPOCH FROM (v_ch.force_allowed_at_utc - now())))::integer),
    'secondsRemaining', GREATEST(0, CEIL(EXTRACT(EPOCH FROM (v_ch.expires_at_utc - now())))::integer)
  ));
END;
$$;

-- 6. Force takeover: re-validate Tier-3 on the targeted oldest session & revoke only that session
CREATE OR REPLACE FUNCTION public.pb_auth_force_login_challenge(
  p_challenge_id text,
  p_challenge_secret text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_ch_id text;
  v_secret text;
  v_sha text;
  v_ch public.login_challenges%ROWTYPE;
  v_user public.users%ROWTYPE;
  v_active public.sessions%ROWTYPE;
  v_act_state text;
  v_act_age_sec double precision;
  v_active_device text;
  v_attempt_id text;
  v_issued jsonb;
BEGIN
  v_ch_id := trim(coalesce(p_challenge_id, ''));
  v_secret := lower(trim(coalesce(p_challenge_secret, '')));

  IF v_ch_id = '' OR v_secret !~ '^[0-9a-f]{64}$' THEN
    RETURN public.pb_err('ERR_CHALLENGE_INVALID', 'Invalid verification challenge credentials.');
  END IF;

  v_sha := encode(digest(convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');

  SELECT * INTO v_ch
  FROM public.login_challenges
  WHERE challenge_id = v_ch_id
  FOR UPDATE;

  IF v_ch.challenge_id IS NULL OR v_ch.challenge_secret_sha256 = '' OR v_ch.challenge_secret_sha256 <> v_sha THEN
    RETURN public.pb_err('ERR_CHALLENGE_INVALID', 'Invalid or expired verification challenge.');
  END IF;

  -- If active device just approved concurrently, honor approval cleanly
  IF v_ch.status = 'APPROVED' AND v_ch.expires_at_utc > now() THEN
    SELECT * INTO v_user FROM public.users WHERE user_id = v_ch.user_id LIMIT 1;
    IF v_user.user_id IS NULL OR v_user.status <> 'ACTIVE' THEN
      UPDATE public.login_challenges SET status = 'CANCELLED' WHERE challenge_id = v_ch.challenge_id;
      RETURN public.pb_err('ERR_ACCOUNT_SUSPENDED', 'This account is no longer active.');
    END IF;
    UPDATE public.login_challenges SET status = 'CONSUMED', consumed_at_utc = now() WHERE challenge_id = v_ch.challenge_id;
    v_issued := public.pb_issue_session_for_user(
      v_user,
      v_ch.remember_me,
      v_ch.requester_device_label,
      'USER_APPROVED_NEW_DEVICE',
      v_ch.target_session_id
    );
    RETURN public.pb_ok((v_issued->'data') || jsonb_build_object('challengeStatus', 'APPROVED'));
  END IF;

  IF v_ch.status = 'DENIED' THEN
    RETURN public.pb_err('ERR_CHALLENGE_DENIED', 'Your sign-in request was declined by the currently active device.');
  END IF;

  IF v_ch.status <> 'PENDING' THEN
    RETURN public.pb_err('ERR_CHALLENGE_NOT_PENDING', 'This sign-in verification request is no longer active.');
  END IF;

  IF v_ch.expires_at_utc <= now() THEN
    UPDATE public.login_challenges SET status = 'EXPIRED' WHERE challenge_id = v_ch.challenge_id;
    RETURN public.pb_err('ERR_CHALLENGE_EXPIRED', 'Verification timed out. Please sign in again.');
  END IF;

  IF now() < v_ch.force_allowed_at_utc THEN
    RETURN public.pb_err(
      'ERR_FORCE_TOO_EARLY',
      'Please wait for the active device to respond before forcing sign-in.',
      jsonb_build_object('secondsUntilForce', GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_ch.force_allowed_at_utc - now())))::integer))
    );
  END IF;

  SELECT * INTO v_user FROM public.users WHERE user_id = v_ch.user_id LIMIT 1;
  IF v_user.user_id IS NULL OR v_user.status <> 'ACTIVE' THEN
    UPDATE public.login_challenges SET status = 'CANCELLED' WHERE challenge_id = v_ch.challenge_id;
    RETURN public.pb_err('ERR_ACCOUNT_SUSPENDED', 'This account is no longer active.');
  END IF;

  -- Mandatory Tier-3 re-check on the targeted session (fallback to oldest active session if target ended)
  SELECT * INTO v_active
  FROM public.sessions
  WHERE user_id = v_ch.user_id
    AND session_id = v_ch.target_session_id
    AND status = 'ACTIVE'
    AND expires_at_utc > now()
  LIMIT 1;

  IF v_active.session_id IS NULL THEN
    SELECT * INTO v_active
    FROM public.sessions
    WHERE user_id = v_ch.user_id
      AND status = 'ACTIVE'
      AND expires_at_utc > now()
    ORDER BY last_seen_at_utc ASC NULLS FIRST, created_at_utc ASC, session_id ASC
    LIMIT 1;
  END IF;

  IF v_active.session_id IS NOT NULL THEN
    v_act_state := upper(trim(coalesce(v_active.activity_state, 'BROWSING')));
    v_act_age_sec := GREATEST(0, EXTRACT(EPOCH FROM (now() - coalesce(v_active.activity_updated_at_utc, v_active.last_seen_at_utc, v_active.created_at_utc))));
    IF public.pb_is_critical_activity_state(v_act_state) AND v_act_age_sec <= 60 THEN
      v_active_device := coalesce(NULLIF(trim(v_active.device_label), ''), 'Another Device');
      v_attempt_id := left(coalesce(v_active.activity_context_json->>'attemptId', ''), 80);

      UPDATE public.login_challenges SET status = 'CANCELLED' WHERE challenge_id = v_ch.challenge_id;

      INSERT INTO public.login_challenges (
        challenge_id, challenge_secret_sha256, user_id, target_session_id,
        requester_device_label, remember_me, status, blocked_activity_state,
        created_at_utc, force_allowed_at_utc, expires_at_utc, alert_acknowledged_at_utc
      )
      VALUES (
        public.pb_gen_id('lch_'), '', v_ch.user_id, v_active.session_id,
        v_ch.requester_device_label, v_ch.remember_me, 'BLOCKED_CRITICAL', v_act_state,
        now(), now() + interval '5 minutes', now() + interval '5 minutes', NULL
      );

      INSERT INTO public.audit_events (
        audit_id, actor_user_id, actor_role, event_type, target_entity_type, target_entity_id, summary_json
      )
      VALUES (
        public.pb_gen_id('aud_'), v_user.user_id, v_user.role, 'AUTH_LOGIN_BLOCKED_CRITICAL',
        'Session', v_active.session_id,
        jsonb_strip_nulls(jsonb_build_object(
          'blockedActivityState', v_act_state,
          'requesterDevice', v_ch.requester_device_label,
          'activeDevice', v_active_device,
          'attemptId', NULLIF(v_attempt_id, ''),
          'viaForceTakeover', true
        ))
      );

      RETURN public.pb_err(
        'ERR_LOGIN_BLOCKED_CRITICAL_ACTIVITY',
        'Sign-in is temporarily blocked because this account is currently in a protected activity on another device.',
        jsonb_build_object(
          'activityState', v_act_state,
          'activeDeviceLabel', v_active_device,
          'retryAfterSeconds', 60
        )
      );
    END IF;
  END IF;

  UPDATE public.login_challenges
  SET status = 'CONSUMED',
      consumed_at_utc = now()
  WHERE challenge_id = v_ch.challenge_id;

  INSERT INTO public.audit_events (
    audit_id, actor_user_id, actor_role, event_type, target_entity_type, target_entity_id, summary_json
  )
  VALUES (
    public.pb_gen_id('aud_'),
    v_user.user_id,
    v_user.role,
    'AUTH_LOGIN_CHALLENGE_FORCE_TAKEOVER',
    'LoginChallenge',
    v_ch.challenge_id,
    jsonb_build_object(
      'requesterDevice', v_ch.requester_device_label,
      'evictedSessionId', coalesce(v_active.session_id, v_ch.target_session_id)
    )
  );

  v_issued := public.pb_issue_session_for_user(
    v_user,
    v_ch.remember_me,
    v_ch.requester_device_label,
    'NEW_DEVICE_LOGIN',
    coalesce(v_active.session_id, v_ch.target_session_id)
  );

  RETURN public.pb_ok((v_issued->'data') || jsonb_build_object('challengeStatus', 'FORCE_TAKEN_OVER'));
END;
$$;

-- Re-confirm public RPC grants only (internal helper pb_issue_session_for_user stays revoked)
GRANT EXECUTE ON FUNCTION public.pb_auth_login(text, text, boolean, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_auth_heartbeat(text, text, jsonb, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_auth_respond_login_challenge(text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_auth_poll_login_challenge(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_auth_force_login_challenge(text, text) TO anon, authenticated;

COMMIT;
