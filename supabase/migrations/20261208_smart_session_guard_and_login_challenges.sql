-- ============================================================================
-- 3-Tier Smart Session Guard, Two-Sided Login Verification & Critical-Mode Lock
-- Project: hexionx/ppb-web
-- Migration: 20261208_smart_session_guard_and_login_challenges.sql
--
-- Security Design:
--   * Zero-trust server-side enforcement in SECURITY DEFINER RPCs
--   * Locked-down RLS on public.login_challenges (no anon/authenticated policies)
--   * No pre-auth state leakage (rate limits, password & ACTIVE check precede session lookup)
--   * 256-bit challenge_secret stored hashed (SHA-256 hex) only
--   * Atomic single-use challenge state machine via SELECT ... FOR UPDATE
--   * Preserves sliding role-based session expiry (30d Student / 7d Admin / 8h non-remember)
-- ============================================================================

-- 1. Extend public.sessions with device label and live activity telemetry
ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS device_label text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS activity_state text NOT NULL DEFAULT 'BROWSING',
  ADD COLUMN IF NOT EXISTS activity_context_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS activity_updated_at_utc timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_sessions_user_status_expires
  ON public.sessions (user_id, status, expires_at_utc DESC);

-- 2. Create public.login_challenges with locked-down RLS
CREATE TABLE IF NOT EXISTS public.login_challenges (
  challenge_id text PRIMARY KEY,
  challenge_secret_sha256 text NOT NULL,
  user_id text NOT NULL REFERENCES public.users(user_id) ON DELETE CASCADE,
  target_session_id text NOT NULL,
  requester_device_label text NOT NULL DEFAULT 'Unknown Device',
  remember_me boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'DENIED', 'CONSUMED', 'EXPIRED', 'CANCELLED', 'BLOCKED_CRITICAL')),
  blocked_activity_state text NOT NULL DEFAULT '',
  created_at_utc timestamptz NOT NULL DEFAULT now(),
  force_allowed_at_utc timestamptz NOT NULL,
  expires_at_utc timestamptz NOT NULL,
  responded_at_utc timestamptz,
  consumed_at_utc timestamptz,
  alert_acknowledged_at_utc timestamptz
);

CREATE INDEX IF NOT EXISTS idx_login_challenges_user_status_exp
  ON public.login_challenges (user_id, status, expires_at_utc DESC);

ALTER TABLE public.login_challenges ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.login_challenges FROM PUBLIC, anon, authenticated;

-- 3. Sanitize human-readable device label (strips control chars/HTML quotes, max 64 chars)
CREATE OR REPLACE FUNCTION public.pb_sanitize_device_label(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean text;
BEGIN
  v_clean := coalesce(p_raw, '');
  v_clean := regexp_replace(v_clean, E'[\\x01-\\x1F\\x7F<>"''\\\\]+', '', 'g');
  v_clean := regexp_replace(v_clean, '\s+', ' ', 'g');
  v_clean := left(btrim(v_clean), 64);
  v_clean := btrim(v_clean);
  IF v_clean = '' THEN
    RETURN 'Unknown Device';
  END IF;
  RETURN v_clean;
END;
$$;

REVOKE ALL ON FUNCTION public.pb_sanitize_device_label(text) FROM PUBLIC, anon, authenticated;

-- 4. Helper: check whether an activity_state is a protected Tier-3 critical mode
CREATE OR REPLACE FUNCTION public.pb_is_critical_activity_state(p_state text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT upper(trim(coalesce(p_state, ''))) IN (
    'TAKING_EXAM',
    'PAYMENT_CHECKOUT',
    'EDITING_EXAM',
    'GRADING_OR_BULK_APPROVE'
  );
$$;

REVOKE ALL ON FUNCTION public.pb_is_critical_activity_state(text) FROM PUBLIC, anon, authenticated;

-- 5. Internal Helper: centralized single-session minting (DO NOT grant to anon/authenticated)
CREATE OR REPLACE FUNCTION public.pb_issue_session_for_user(
  p_user public.users,
  p_remember_me boolean,
  p_device_label text,
  p_revoke_reason text DEFAULT 'NEW_DEVICE_LOGIN'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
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
BEGIN
  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_token_sha := encode(digest(convert_to(v_raw_token, 'UTF8'), 'sha256'), 'hex');
  v_ses_id := public.pb_gen_id('ses_');
  v_dev_label := public.pb_sanitize_device_label(p_device_label);
  v_reason := upper(coalesce(NULLIF(trim(p_revoke_reason), ''), 'NEW_DEVICE_LOGIN'));

  -- Preserve sliding role-based initial lifetime
  v_exp := now() + CASE
    WHEN coalesce(p_remember_me, false) THEN
      CASE WHEN upper(coalesce(p_user.role, 'STUDENT')) = 'ADMIN'
        THEN interval '7 days'
        ELSE interval '30 days'
      END
    ELSE interval '8 hours'
  END;

  UPDATE public.sessions
  SET status = 'REVOKED',
      revoked_at_utc = now(),
      revoke_reason = v_reason
  WHERE user_id = p_user.user_id
    AND status = 'ACTIVE';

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
      'revokeReason', v_reason
    )
  );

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
$$;

REVOKE ALL ON FUNCTION public.pb_issue_session_for_user(public.users, boolean, text, text) FROM PUBLIC, anon, authenticated;

-- 6. Drop old 3-arg pb_auth_login overload so PostgREST sees only 4-arg version
DROP FUNCTION IF EXISTS public.pb_auth_login(text, text, boolean);

CREATE OR REPLACE FUNCTION public.pb_auth_login(
  p_username text,
  p_password text,
  p_remember_me boolean DEFAULT false,
  p_device_label text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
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

  -- 4. Inspect active session for 3-Tier Smart Session Guard
  SELECT * INTO v_active
  FROM public.sessions
  WHERE user_id = v_user.user_id
    AND status = 'ACTIVE'
    AND expires_at_utc > now()
  ORDER BY last_seen_at_utc DESC NULLS LAST, created_at_utc DESC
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
          'attemptId', NULLIF(v_attempt_id, '')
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

    -- Tier 2: Active non-IDLE session within 5 minutes (<= 300s) -> Two-Sided Challenge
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
          'activeActivityState', v_act_state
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

  -- Tier 1: Idle (> 5 min or IDLE state) or no active session -> immediate issuance
  RETURN public.pb_issue_session_for_user(
    v_user,
    coalesce(p_remember_me, false),
    v_req_device,
    'NEW_DEVICE_LOGIN'
  );
END;
$$;

-- 7. Dynamic Session Heartbeat RPC (updates activity telemetry + returns incoming challenges & blocked alerts)
CREATE OR REPLACE FUNCTION public.pb_auth_heartbeat(
  p_session_token text,
  p_activity_state text DEFAULT 'BROWSING',
  p_activity_context jsonb DEFAULT '{}'::jsonb,
  p_device_label text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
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

-- 8. Existing Device Responds to Incoming Login Challenge (APPROVE / DENY)
CREATE OR REPLACE FUNCTION public.pb_auth_respond_login_challenge(
  p_session_token text,
  p_challenge_id text,
  p_decision text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_auth jsonb;
  v_user_id text;
  v_user_role text;
  v_session_id text;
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
    UPDATE public.login_challenges
    SET status = 'APPROVED',
        responded_at_utc = now()
    WHERE challenge_id = v_ch.challenge_id;

    UPDATE public.sessions
    SET status = 'REVOKED',
        revoked_at_utc = now(),
        revoke_reason = 'USER_APPROVED_NEW_DEVICE'
    WHERE session_id = v_session_id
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
        'revokedSessionId', v_session_id
      )
    );

    RETURN public.pb_ok(jsonb_build_object(
      'decision', 'APPROVED',
      'signedOutCurrentDevice', true,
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

-- 9. Requester Polls Pending Challenge Status & Mints Session on Approval
CREATE OR REPLACE FUNCTION public.pb_auth_poll_login_challenge(
  p_challenge_id text,
  p_challenge_secret text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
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
      'USER_APPROVED_NEW_DEVICE'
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

-- 10. Requester Force Takeover After 30s Server Clock + Fresh Tier-3 Re-Validation
CREATE OR REPLACE FUNCTION public.pb_auth_force_login_challenge(
  p_challenge_id text,
  p_challenge_secret text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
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
    v_issued := public.pb_issue_session_for_user(v_user, v_ch.remember_me, v_ch.requester_device_label, 'USER_APPROVED_NEW_DEVICE');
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

  -- Mandatory Tier-3 re-check: refuse takeover if existing session entered critical mode during wait
  SELECT * INTO v_active
  FROM public.sessions
  WHERE user_id = v_ch.user_id
    AND status = 'ACTIVE'
    AND expires_at_utc > now()
  ORDER BY last_seen_at_utc DESC NULLS LAST, created_at_utc DESC
  LIMIT 1;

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
    jsonb_build_object('requesterDevice', v_ch.requester_device_label)
  );

  v_issued := public.pb_issue_session_for_user(
    v_user,
    v_ch.remember_me,
    v_ch.requester_device_label,
    'NEW_DEVICE_LOGIN'
  );

  RETURN public.pb_ok((v_issued->'data') || jsonb_build_object('challengeStatus', 'FORCE_TAKEN_OVER'));
END;
$$;

-- 11. Requester Cancels Pending Challenge
CREATE OR REPLACE FUNCTION public.pb_auth_cancel_login_challenge(
  p_challenge_id text,
  p_challenge_secret text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_ch_id text;
  v_secret text;
  v_sha text;
  v_ch public.login_challenges%ROWTYPE;
BEGIN
  v_ch_id := trim(coalesce(p_challenge_id, ''));
  v_secret := lower(trim(coalesce(p_challenge_secret, '')));

  IF v_ch_id = '' OR v_secret !~ '^[0-9a-f]{64}$' THEN
    RETURN public.pb_ok(jsonb_build_object('cancelled', false));
  END IF;

  v_sha := encode(digest(convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');

  SELECT * INTO v_ch
  FROM public.login_challenges
  WHERE challenge_id = v_ch_id
  FOR UPDATE;

  IF v_ch.challenge_id IS NOT NULL
     AND v_ch.challenge_secret_sha256 <> ''
     AND v_ch.challenge_secret_sha256 = v_sha
     AND v_ch.status = 'PENDING' THEN
    UPDATE public.login_challenges
    SET status = 'CANCELLED'
    WHERE challenge_id = v_ch.challenge_id;
    RETURN public.pb_ok(jsonb_build_object('cancelled', true));
  END IF;

  RETURN public.pb_ok(jsonb_build_object('cancelled', false));
END;
$$;

-- 12. Update pb_validate_session to distinguish NEW_DEVICE_LOGIN vs USER_APPROVED_NEW_DEVICE
CREATE OR REPLACE FUNCTION public.pb_validate_session(
  p_session_token text,
  p_allowed_roles text[] DEFAULT ARRAY['STUDENT'::text, 'ADMIN'::text]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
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
  v_rev_reason text;
  v_rev_msg text;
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
    v_rev_reason := upper(coalesce(v_ses.revoke_reason, ''));
    IF v_rev_reason IN ('NEW_DEVICE_LOGIN', 'USER_APPROVED_NEW_DEVICE') THEN
      v_rev_msg := CASE
        WHEN v_rev_reason = 'USER_APPROVED_NEW_DEVICE'
          THEN 'You approved signing in on another device and were signed out here.'
        ELSE 'You have been logged out because your account was signed in on another device.'
      END;
      RETURN public.pb_err(
        'ERR_AUTH_REQUIRED',
        v_rev_msg,
        jsonb_build_object(
          'sessionSuperseded', true,
          'revokeReason', v_rev_reason,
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
  IF v_notice_ver IS NULL THEN
    v_notice_ver := '2026-10-v1';
  END IF;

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
$$;

-- 13. Explicitly grant EXECUTE on public RPC entrypoints only
GRANT EXECUTE ON FUNCTION public.pb_auth_login(text, text, boolean, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_auth_heartbeat(text, text, jsonb, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_auth_respond_login_challenge(text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_auth_poll_login_challenge(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_auth_force_login_challenge(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_auth_cancel_login_challenge(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pb_validate_session(text, text[]) TO anon, authenticated;
