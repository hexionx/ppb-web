/**
 * supabase-backend.js — Primary Supabase PostgreSQL Data Layer & Service Router
 *
 * Replaces Google Sheets + Google Apps Script RPC backend (`Code.gs` / `AdminService.gs` /
 * `PaymentService.gs` / `CalendarService.gs` / `DriveService.gs`) using:
 *   - PostgreSQL SECURITY DEFINER RPCs (`supabase.rpc('pb_...')`) for authentication,
 *     password hashing verification, single-device session kickout, privacy consent,
 *     and admin user/reset operations so `users.password_hash` is never sent to browsers.
 *   - Direct `@supabase/supabase-js` queries for LMS courses, settings/CMS, files,
 *     tuition invoices/payments, calendar events, and unavailability requests.
 *   - Client-side `window.PB_DRIVE` for Canvas image compression and direct Google
 *     Drive REST v3 uploads via the standalone `gas-token-provider` token endpoint.
 */
(function (global) {
  'use strict';

  var cachedSupabaseClient = null;
  var activeClientSessionToken = '';
  var DOMAIN_EXAM_ACTIONS_PREFIX = /^(admin\.(stimuli|questions|exams|attempts|grading|results|integrity)\.|exams\.)/;

  function setActiveSessionToken(tok) {
    activeClientSessionToken = tok ? String(tok).trim() : '';
  }

  function getActiveSessionToken() {
    if (activeClientSessionToken) return activeClientSessionToken;
    if (global.__PB_SESSION_TOKEN__) return String(global.__PB_SESSION_TOKEN__).trim();
    var storageKeys = ['pb_lms_session_token_v1', 'pb_portal_session_token_v1', 'pb_session_token_v1'];
    try {
      if (global.sessionStorage) {
        for (var i = 0; i < storageKeys.length; i++) {
          var sTok = global.sessionStorage.getItem(storageKeys[i]);
          if (sTok && String(sTok).trim()) return String(sTok).trim();
        }
      }
    } catch (_eSs) {}
    try {
      if (global.localStorage) {
        for (var j = 0; j < storageKeys.length; j++) {
          var lTok = global.localStorage.getItem(storageKeys[j]);
          if (lTok && String(lTok).trim()) return String(lTok).trim();
        }
      }
    } catch (_eLs) {}
    return '';
  }

  function isTransientNetworkError(errOrMsg) {
    if (!errOrMsg) return false;
    if (typeof errOrMsg === 'object' && errOrMsg.name === 'AbortError') return false;
    var msg = typeof errOrMsg === 'string'
      ? errOrMsg
      : String((errOrMsg && (errOrMsg.message || errOrMsg.details)) || errOrMsg || '');
    if (typeof errOrMsg === 'object' && errOrMsg instanceof TypeError && /fetch|network|load failed/i.test(msg)) {
      return true;
    }
    return /Failed to fetch|NetworkError|Load failed|fetch failed|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|network request failed/i.test(msg);
  }

  function isStatementTimeoutError(errOrMsg) {
    if (!errOrMsg) return false;
    if (typeof errOrMsg === 'object' && String(errOrMsg.code || '') === '57014') {
      return true;
    }
    var msg = typeof errOrMsg === 'string'
      ? errOrMsg
      : String((errOrMsg && (errOrMsg.message || errOrMsg.details)) || errOrMsg || '');
    return /canceling statement due to statement timeout|statement timeout/i.test(msg);
  }

  function isRetryableReadRequest(input, opts) {
    var method = String((opts && opts.method) || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET') || 'GET').toUpperCase();
    return method === 'GET' || method === 'HEAD';
  }

  function sleepMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function pbAuthenticatedFetch(input, init) {
    var tok = getActiveSessionToken();
    var opts = Object.assign({}, init || {});
    if (tok && /^[0-9a-f]{64}$/i.test(tok)) {
      var hdrs = new Headers(opts.headers || (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined));
      hdrs.set('x-pb-session', tok);
      opts.headers = hdrs;
    }
    // Medium #14: Only retry idempotent GET/HEAD reads; never retry POST/PUT/PATCH/DELETE writes or RPCs
    var retryDelays = isRetryableReadRequest(input, opts) ? [500, 1200] : [];
    var attempt = 0;

    function execFetch() {
      return fetch(input, opts).catch(function (err) {
        var aborted = Boolean(opts.signal && opts.signal.aborted);
        if (!aborted && attempt < retryDelays.length && isTransientNetworkError(err)) {
          var delay = retryDelays[attempt];
          attempt += 1;
          return sleepMs(delay).then(execFetch);
        }
        throw err;
      });
    }

    return execFetch();
  }

  function getCfg() {
    return global.PB_CONFIG && typeof global.PB_CONFIG === 'object' ? global.PB_CONFIG : {};
  }

  function isConfiguredStr(val) {
    var s = String(val || '').trim();
    return Boolean(s && s.indexOf('PASTE_') !== 0 && s.indexOf('REPLACE_') !== 0);
  }

  function getSupabase() {
    if (cachedSupabaseClient) return cachedSupabaseClient;
    var cfg = getCfg();
    var url = String(cfg.SUPABASE_URL || '')
      .trim()
      .replace(/\/rest\/v1\/?$/i, '')
      .replace(/\/+$/, '');
    var anonKey = String(cfg.SUPABASE_ANON_KEY || '').trim();
    if (!isConfiguredStr(url) || !isConfiguredStr(anonKey)) {
      throw pbError(
        'ERR_CONFIG_MISSING',
        'Supabase URL / Anon Key are not configured in docs/js/config.js. Follow MIGRATION_GUIDE.md to set SUPABASE_URL and SUPABASE_ANON_KEY.'
      );
    }
    if (!global.supabase || typeof global.supabase.createClient !== 'function') {
      throw pbError(
        'ERR_CONFIG_MISSING',
        '@supabase/supabase-js CDN library failed to load. Check network access or index.html script tag.'
      );
    }
    cachedSupabaseClient = global.supabase.createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false
      },
      global: {
        fetch: pbAuthenticatedFetch
      }
    });
    return cachedSupabaseClient;
  }

  function invokeRpcKeepalive(rpcName, rpcParams, sessionToken) {
    var cfg = getCfg();
    var sbBase = String(cfg.SUPABASE_URL || '')
      .trim()
      .replace(/\/rest\/v1\/?$/i, '')
      .replace(/\/+$/, '');
    var anonKey = String(cfg.SUPABASE_ANON_KEY || '').trim();
    if (!isConfiguredStr(sbBase) || !isConfiguredStr(anonKey)) {
      return Promise.resolve({
        data: null,
        error: pbError('ERR_CONFIG_MISSING', 'Supabase URL / Anon Key are not configured.')
      });
    }
    var tok = String(sessionToken || getActiveSessionToken() || '').trim();
    if (!tok || !/^[0-9a-f]{64}$/i.test(tok)) {
      return Promise.resolve({
        data: null,
        error: pbError('ERR_UNAUTHORIZED', 'Session token missing or expired.')
      });
    }
    var headers = {
      'Content-Type': 'application/json',
      'apikey': anonKey,
      'Authorization': 'Bearer ' + anonKey,
      'x-pb-session': tok
    };
    var paramsToSend = Object.assign({}, rpcParams || {});
    var bodyStr = JSON.stringify(paramsToSend);
    // Keep keepalive payload strictly well below the 64 KB browser keepalive cap
    if (bodyStr.length > 52000 && Array.isArray(paramsToSend.p_new_segments)) {
      var trimmedSegs = paramsToSend.p_new_segments.slice();
      while (bodyStr.length > 52000 && trimmedSegs.length > 0) {
        trimmedSegs = trimmedSegs.slice(Math.ceil(trimmedSegs.length / 2));
        paramsToSend.p_new_segments = trimmedSegs;
        bodyStr = JSON.stringify(paramsToSend);
      }
      if (bodyStr.length > 52000) {
        paramsToSend.p_new_segments = [];
        bodyStr = JSON.stringify(paramsToSend);
      }
    }
    // Fire fetch(..., { keepalive: true }) synchronously before returning a Promise so iPadOS Safari /
    // Home Screen PWA pagehide & visibilitychange(hidden) deliver the payload reliably before suspension.
    var fetchPromise;
    try {
      fetchPromise = fetch(sbBase + '/rest/v1/rpc/' + encodeURIComponent(rpcName), {
        method: 'POST',
        headers: headers,
        body: bodyStr,
        keepalive: true
      });
    } catch (syncFetchErr) {
      return Promise.resolve({ data: null, error: syncFetchErr });
    }
    return fetchPromise.then(
      function (resp) {
        return resp.json().catch(function () { return null; }).then(function (parsed) {
          if (!resp.ok) {
            var msg =
              (parsed && (parsed.message || parsed.error_description || parsed.hint)) ||
              ('RPC failed (HTTP ' + resp.status + ')');
            return {
              data: null,
              error: { code: (parsed && parsed.code) || String(resp.status), message: msg }
            };
          }
          return { data: parsed, error: null };
        });
      },
      function (netErr) {
        return { data: null, error: netErr };
      }
    );
  }

  function pbError(code, message, opt_fieldErrors) {
    var err = new Error(message || 'Request failed.');
    err.pbCode = code || 'ERR_INTERNAL';
    err.code = err.pbCode;
    err.isAppError = true;
    err.fieldErrors = opt_fieldErrors && typeof opt_fieldErrors === 'object' ? opt_fieldErrors : {};
    return err;
  }

  function unwrapRpcResult(res) {
    if (res && res.error) {
      if (isStatementTimeoutError(res.error)) {
        throw pbError('ERR_TIMEOUT', 'The database took too long to respond. Please wait a moment and try again.');
      }
      var errMsg = res.error.message || 'Supabase RPC execution failed.';
      if (isTransientNetworkError(errMsg)) {
        throw pbError('ERR_NETWORK', errMsg);
      }
      throw pbError('ERR_INTERNAL', errMsg);
    }
    var payload = res ? res.data : null;
    if (payload && typeof payload === 'object' && payload.ok === false) {
      var eObj = payload.error || {};
      if (isStatementTimeoutError(eObj)) {
        throw pbError('ERR_TIMEOUT', 'The database took too long to respond. Please wait a moment and try again.');
      }
      throw pbError(eObj.code || 'ERR_INTERNAL', eObj.message || 'RPC rejected request.', eObj.fieldErrors);
    }
    return payload && typeof payload === 'object' && Object.prototype.hasOwnProperty.call(payload, 'data')
      ? payload.data
      : payload;
  }

  function throwIfPgErr(res, opt_contextLabel) {
    if (res && res.error) {
      if (isStatementTimeoutError(res.error)) {
        throw pbError('ERR_TIMEOUT', 'The database took too long to respond. Please wait a moment and try again.');
      }
      var rawMsg = res.error.message || 'Database error.';
      if (isTransientNetworkError(rawMsg)) {
        throw pbError('ERR_NETWORK', rawMsg);
      }
      var code = res.error.code === '23505' ? 'ERR_VALIDATION_FAILED' : 'ERR_INTERNAL';
      throw pbError(
        code,
        (opt_contextLabel ? opt_contextLabel + ': ' : '') + rawMsg
      );
    }
    return res ? res.data : null;
  }

  function nowUtcIso() {
    return new Date().toISOString();
  }

  function formatBangkokTimestamp(opt_dateOrIso, opt_onlyDate) {
    if (opt_dateOrIso === '') return '';
    var d = opt_dateOrIso ? new Date(opt_dateOrIso) : new Date();
    if (isNaN(d.getTime())) return '';
    try {
      var parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Bangkok',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).formatToParts(d);
      var map = {};
      for (var i = 0; i < parts.length; i++) map[parts[i].type] = parts[i].value;
      var hh = map.hour === '24' ? '00' : map.hour;
      var ymd = map.year + '-' + map.month + '-' + map.day;
      if (opt_onlyDate) return ymd;
      return ymd + ' ' + hh + ':' + map.minute + ':' + map.second + ' ICT (UTC+07:00)';
    } catch (e) {
      return d.toISOString();
    }
  }

  function todayBangkokYmd() {
    return formatBangkokTimestamp(new Date(), true);
  }

  function genId(prefix) {
    return global.PBUtils.genId(prefix);
  }

  function cleanSingleLine(val, maxLen) {
    if (val === null || val === undefined) return '';
    var s = String(val).replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
    return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
  }

  function parseJsonSafe(raw, fallback) {
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw !== 'string' || !raw.trim()) return fallback;
    try { return JSON.parse(raw); } catch (e) { return fallback; }
  }

  function isMissingRpcError(res, fnName) {
    if (!res || !res.error) return false;
    var code = String(res.error.code || '').toUpperCase();
    var msg = String(res.error.message || '');
    var status = Number(res.status || res.error.status || 0);
    if (code === 'PGRST202' || code === '42883' || status === 404) return true;
    if (msg.indexOf('Could not find the function') !== -1) return true;
    if (fnName && msg.indexOf(fnName) !== -1 && msg.indexOf('schema cache') !== -1) return true;
    return false;
  }

  function toArabicNumerals(val) {
    return global.PBUtils.toArabicNumerals(val);
  }

  function normalizeRichTextDoc(rawInput, fieldName, label, requireNonEmpty) {
    var doc = null;
    if (typeof rawInput === 'string') {
      var trimmed = toArabicNumerals(rawInput).trim();
      if (trimmed.indexOf('{') === 0) {
        doc = parseJsonSafe(trimmed, null);
      }
      if (!doc) {
        doc = trimmed
          ? { schemaVersion: 'pb-richtext-v1', blocks: [{ type: 'paragraph', spans: [{ text: trimmed }] }] }
          : { schemaVersion: 'pb-richtext-v1', blocks: [] };
      }
    } else if (rawInput && typeof rawInput === 'object') {
      doc = rawInput;
    } else {
      doc = { schemaVersion: 'pb-richtext-v1', blocks: [] };
    }

    var blocks = Array.isArray(doc.blocks) ? doc.blocks : [];
    var normBlocks = [];
    var textParts = [];

    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (!b || typeof b !== 'object') continue;
      var bt = String(b.type || 'paragraph').trim().toLowerCase();
      var normSpan = function (sp) {
        if (!sp || typeof sp !== 'object') return null;
        var txt = toArabicNumerals(String(sp.text || ''));
        var outSp = { text: txt };
        if (sp.bold) outSp.bold = true;
        if (sp.italic) outSp.italic = true;
        if (sp.underline) outSp.underline = true;
        if (sp.strike) outSp.strike = true;
        if (sp.sub) outSp.sub = true;
        if (sp.sup) outSp.sup = true;
        if (sp.size && sp.size !== 'base') outSp.size = String(sp.size);
        if (sp.color) outSp.color = String(sp.color);
        if (sp.link) outSp.link = String(sp.link);
        if (sp.linkUrl) outSp.link = String(sp.linkUrl);
        return (outSp.text || outSp.link) ? outSp : null;
      };
      if (bt === 'paragraph') {
        var spans = Array.isArray(b.spans) ? b.spans : (b.text ? [{ text: String(b.text) }] : []);
        var cleanSpans = [];
        for (var s = 0; s < spans.length; s++) {
          var cs = normSpan(spans[s]);
          if (cs) {
            if (cs.text) textParts.push(cs.text);
            cleanSpans.push(cs);
          }
        }
        if (cleanSpans.length > 0) normBlocks.push({ type: 'paragraph', spans: cleanSpans });
      } else if (bt === 'bullet_list' || bt === 'ordered_list') {
        var items = Array.isArray(b.items) ? b.items : [];
        var normItems = [];
        for (var li = 0; li < items.length; li++) {
          var rawLi = items[li];
          var arrSp = Array.isArray(rawLi)
            ? rawLi
            : (rawLi && typeof rawLi === 'object' && Array.isArray(rawLi.spans) ? rawLi.spans : [{ text: String(rawLi || '') }]);
          var cleanedLi = [];
          for (var j = 0; j < arrSp.length; j++) {
            var cs2 = normSpan(arrSp[j]);
            if (cs2) {
              if (cs2.text) textParts.push(cs2.text);
              cleanedLi.push(cs2);
            }
          }
          if (cleanedLi.length > 0) normItems.push({ type: 'list_item', spans: cleanedLi });
        }
        if (normItems.length > 0) normBlocks.push({ type: bt, items: normItems });
      } else if (bt === 'image_attachment') {
        var fid = cleanSingleLine(b.fileId, 64);
        if (fid) {
          var imgOut = {
            type: 'image_attachment',
            fileId: fid,
            altText: cleanSingleLine(b.altText, 240) || 'Image',
            caption: cleanSingleLine(b.caption, 240) || ''
          };
          if (b.widthPct !== undefined && b.widthPct !== '') {
            imgOut.widthPct = Math.min(100, Math.max(20, Math.round(Number(b.widthPct) || 100)));
          }
          normBlocks.push(imgOut);
          textParts.push('[Image: ' + imgOut.altText + ']');
        }
      } else if (bt === 'pdf_attachment') {
        var pfid = cleanSingleLine(b.fileId, 64);
        if (pfid) {
          var allowDl = !(b.allowDownload === false || String(b.allowDownload || '').toLowerCase() === 'false');
          var pdfOut = {
            type: 'pdf_attachment',
            fileId: pfid,
            title: cleanSingleLine(b.title || b.filename, 200) || 'PDF Document',
            allowDownload: allowDl
          };
          if (b.widthPct) pdfOut.widthPct = Math.min(100, Math.max(30, Math.round(Number(b.widthPct) || 100)));
          if (b.heightPx) pdfOut.heightPx = Math.min(900, Math.max(180, Math.round(Number(b.heightPx) || 420)));
          if (b.displayMode) pdfOut.displayMode = String(b.displayMode).toLowerCase();
          normBlocks.push(pdfOut);
          textParts.push('[PDF: ' + pdfOut.title + ']');
        }
      } else if (bt === 'table') {
        var headers = Array.isArray(b.headers) ? b.headers.slice(0, 12).map(function (h) { return String(h || ''); }) : [];
        var rows = Array.isArray(b.rows) ? b.rows.slice(0, 40).map(function (r) {
          return Array.isArray(r) ? r.slice(0, 12).map(function (c) { return String(c || ''); }) : [];
        }) : [];
        var tblCap = cleanSingleLine(b.caption, 240);
        normBlocks.push({ type: 'table', caption: tblCap, headers: headers, rows: rows });
        textParts.push('[Table: ' + (tblCap || (rows.length + ' rows')) + ']');
      }
    }

    var plain = textParts.join(' ').trim();
    if (requireNonEmpty && normBlocks.length === 0 && !plain) {
      var fe = {};
      fe[fieldName || 'content'] = (label || 'Content') + ' cannot be empty.';
      throw pbError('ERR_VALIDATION_FAILED', (label || 'Content') + ' cannot be empty.', fe);
    }

    return {
      doc: { schemaVersion: 'pb-richtext-v1', blocks: normBlocks },
      plainTextSummary: plain
    };
  }

  var _sessionValidationCache = {};
  var _sessionValidationInFlight = {};
  var SESSION_VALIDATION_TTL_MS = 5000;

  function clearSessionValidationCache() {
    _sessionValidationCache = {};
    _sessionValidationInFlight = {};
  }

  function checkAllowedSessionRoles(sesData, allowedRoles) {
    if (Array.isArray(allowedRoles) && allowedRoles.length > 0) {
      var role = sesData && sesData.role ? String(sesData.role) : '';
      if (allowedRoles.indexOf(role) === -1) {
        throw pbError('ERR_FORBIDDEN_ROLE', 'Access denied: insufficient privileges.');
      }
    }
    return sesData;
  }

  async function requireSession(sessionToken, allowedRoles) {
    var tokKey = String(sessionToken || '').trim().toLowerCase();
    var nowMs = Date.now();
    if (tokKey && _sessionValidationCache[tokKey] && (nowMs - _sessionValidationCache[tokKey].ts) < SESSION_VALIDATION_TTL_MS) {
      return checkAllowedSessionRoles(_sessionValidationCache[tokKey].data, allowedRoles);
    }
    if (tokKey && _sessionValidationInFlight[tokKey]) {
      var sharedData = await _sessionValidationInFlight[tokKey];
      return checkAllowedSessionRoles(sharedData, allowedRoles);
    }
    var sb = getSupabase();
    var p = sb.rpc('pb_validate_session', {
      p_session_token: sessionToken || '',
      p_allowed_roles: ['STUDENT', 'ADMIN']
    }).then(function (res) {
      delete _sessionValidationInFlight[tokKey];
      var unwrapped = unwrapRpcResult(res);
      if (tokKey && unwrapped && unwrapped.userId) {
        _sessionValidationCache[tokKey] = { ts: Date.now(), data: unwrapped };
      }
      return unwrapped;
    }, function (err) {
      delete _sessionValidationInFlight[tokKey];
      throw err;
    });
    if (tokKey) {
      _sessionValidationInFlight[tokKey] = p;
    }
    var verified = await p;
    return checkAllowedSessionRoles(verified, allowedRoles);
  }

  async function writeAuditEvent(actorUserId, actorRole, eventType, targetType, targetId, summaryObj) {
    try {
      var sb = getSupabase();
      await sb.from('audit_events').insert({
        audit_id: genId('aud_'),
        actor_user_id: actorUserId || 'SYSTEM',
        actor_role: actorRole || 'SYSTEM',
        event_type: eventType || 'EVENT',
        target_entity_type: targetType || 'System',
        target_entity_id: targetId || '',
        summary_json: summaryObj || {},
        created_at_utc: nowUtcIso()
      });
    } catch (ignoreAuditErr) {}
  }

  function calculateDekCohorts(opt_bangkokYear, opt_mode, opt_manualBase) {
    var resolvedYr = Number(opt_bangkokYear);
    if (!isFinite(resolvedYr) || resolvedYr < 2020 || resolvedYr > 2100) {
      resolvedYr = parseInt(todayBangkokYmd().slice(0, 4), 10) || 2026;
    }
    return global.PBUtils.calculateDekCohorts(resolvedYr, opt_mode, opt_manualBase);
  }

  function getDefaultPublicContent(dekCfg) {
    var em = '\u2014';
    return {
      dek: dekCfg || calculateDekCohorts(),
      hero: {
        eyebrow: 'Online Learning Platform ' + em + ' Asia/Bangkok (UTC+7)',
        title: 'Pattanabhumi Biology',
        lead: 'Welcome to the Pattanabhumi Biology online learning platform. We built this portal to give enrolled students a clear, organized, and distraction-free environment for mastering biology.'
      },
      benefits: {
        heading: 'A Better Way to Learn Biology',
        lead: 'Welcome to the Pattanabhumi Biology online learning platform. We built this portal to give enrolled students a clear, organized, and distraction-free environment for mastering biology.',
        subheading: 'Why Learn on This Platform',
        items: [
          { id: 'benefit-materials', icon: 'book-open', title: 'Centralized Course Materials', body: 'Access your reading materials, downloadable PDFs, and class resources in one organized place ' + em + ' no more searching through scattered chat messages or links.' },
          { id: 'benefit-progress', icon: 'clipboard-check', title: 'Clear Progress and Score Tracking', body: 'View course objectives, learning outcomes, assessment links, and your published scores so you always know how you are progressing.' },
          { id: 'benefit-recordings', icon: 'video-play', title: 'Recorded Classes and Lesson Documents', body: 'Review class recordings at your own pace, complete with supporting documents listed right below each video lesson.' },
          { id: 'benefit-payments', icon: 'credit-card', title: 'Simple, Transparent Tuition Payments', body: 'Check your tuition installments, pay securely via PromptPay QR or bank transfer, upload payment slips, and track verification status step by step.' },
          { id: 'benefit-calendar', icon: 'calendar', title: 'Class Calendar and Schedule Support', body: 'Stay up to date with upcoming classes in Bangkok time and easily report unavailability when you need to notify the school in advance.' }
        ],
        securityCallout: {
          title: 'Built with Security and Privacy in Mind',
          body: 'Access to courses, learning documents, recordings, scores, and payment records is strictly reserved for enrolled students. Each student signs in with a personal account issued by the school.'
        }
      },
      howToLogIn: {
        heading: 'How to Log In',
        intro: 'This platform is for enrolled Pattanabhumi Biology students. Follow the steps below to access your account:',
        steps: [
          { stepNumber: 1, title: 'Receive Your Account Credentials', body: 'After your enrollment is confirmed, the school administrator will provide your personal Username and Password.' },
          { stepNumber: 2, title: 'Open the Sign-In Section', body: 'Click the Log In button in the top navigation bar (or scroll to the sign-in panel on this page).' },
          { stepNumber: 3, title: 'Enter Your Username and Password', body: 'Type your assigned username and password carefully. Choose "Keep me signed in on this device" only if you are using your own private device.' },
          { stepNumber: 4, title: 'Review the Privacy Notice (First Sign-In)', body: 'On your first sign-in ' + em + ' or whenever terms are updated ' + em + ' review and accept the Privacy Notice before entering the platform.' },
          { stepNumber: 5, title: 'Access Your Courses and Learning Tools', body: 'Once signed in, open My Profile to access assigned courses, scores, class calendar, and tuition payments.' },
          { stepNumber: 6, title: 'Need Help Signing In?', body: 'If you forget your password or need assistance, contact the school directly from the Contact page.' }
        ]
      },
      aboutUs: {
        eyebrowBadge: 'Established 2025',
        heading: 'About Us',
        subtitle: 'Education Site for Biology Courses Since 2025',
        paragraphs: [
          'Founded in 2025, Pattanabhumi Biology is a dedicated online education platform created to make high school and pre-university biology clear, structured, and deeply understandable.',
          'We believe strong performance in biology comes from genuine conceptual understanding rather than rote memorization.',
          'Through this learning portal, enrolled students can study course materials, review recorded lessons, track scores, follow class schedules, and manage tuition payments.'
        ]
      },
      instructorProfile: {
        heading: 'Instructor Profile',
        headlineBadge: "100/100 Full Score " + em + " A-Level Biology '23",
        education: 'Medical Student ' + em + ' 4th Year, Faculty of Medicine Siriraj Hospital, Mahidol University',
        awards: [
          '1st Runner-Up ' + em + ' National Round, 21st Thailand Biology Olympiad (21st TBO)',
          'Gold Medal ' + em + ' National Round, 19th Thailand Biology Olympiad (19th TBO)',
          'Highest Score (Theoretical Exam) ' + em + ' 19th Thailand Biology Olympiad (19th TBO)',
          'Highest Aggregate Score (Central Region) ' + em + ' 19th Thailand Biology Olympiad (19th TBO)'
        ],
        teachingExperience: 'Over 3 years of experience teaching high school biology, combining Olympiad-level depth with clear, exam-ready problem-solving strategies.'
      }
    };
  }

  function mergePublicContentWithOverrides(baseContent, rawJson, dekCfg) {
    var base = JSON.parse(JSON.stringify(baseContent || getDefaultPublicContent(dekCfg)));
    if (dekCfg) base.dek = dekCfg;
    var ov = parseJsonSafe(rawJson, null);
    if (!ov || typeof ov !== 'object') return base;
    function pick(val, fb) { return typeof val === 'string' && val.trim() ? val.trim() : fb; }
    if (ov.heroEyebrow !== undefined) base.hero.eyebrow = pick(ov.heroEyebrow, base.hero.eyebrow);
    if (ov.heroLead !== undefined) base.hero.lead = pick(ov.heroLead, base.hero.lead);
    if (ov.aboutSubtitle !== undefined) base.aboutUs.subtitle = pick(ov.aboutSubtitle, base.aboutUs.subtitle);
    if (ov.aboutParagraph1 !== undefined || ov.aboutParagraph2 !== undefined || ov.aboutParagraph3 !== undefined) {
      base.aboutUs.paragraphs = [
        pick(ov.aboutParagraph1, base.aboutUs.paragraphs[0]),
        pick(ov.aboutParagraph2, base.aboutUs.paragraphs[1]),
        pick(ov.aboutParagraph3, base.aboutUs.paragraphs[2])
      ];
    }
    if (ov.instructorHeadlineBadge !== undefined) base.instructorProfile.headlineBadge = pick(ov.instructorHeadlineBadge, base.instructorProfile.headlineBadge);
    if (ov.instructorEducation !== undefined) base.instructorProfile.education = pick(ov.instructorEducation, base.instructorProfile.education);
    if (ov.instructorTeachingExperience !== undefined) base.instructorProfile.teachingExperience = pick(ov.instructorTeachingExperience, base.instructorProfile.teachingExperience);
    if (Array.isArray(ov.instructorAwards) && ov.instructorAwards.length > 0) base.instructorProfile.awards = ov.instructorAwards;
    return base;
  }

  async function resolvePublicMediaAssetDto(fileId, opt_slotNum) {
    var cleanId = cleanSingleLine(fileId, 64);
    if (!cleanId) return { available: false, slotIndex: opt_slotNum || 0, fileId: '' };
    var sb = getSupabase();
    var res = await sb.from('files').select('*').eq('file_id', cleanId).eq('status', 'ACTIVE').maybeSingle();
    var row = res && res.data ? res.data : null;
    if (!row || !row.drive_file_id) {
      return { available: false, slotIndex: opt_slotNum || 0, fileId: cleanId };
    }
    var directUrl = global.PB_DRIVE ? global.PB_DRIVE.getGoogleDriveImageUrl(row.drive_file_id) : '';
    return {
      available: Boolean(directUrl),
      slotIndex: opt_slotNum || 0,
      fileId: row.file_id,
      driveFileId: row.drive_file_id,
      webViewLink: row.web_view_link || '',
      imageUrl: directUrl,
      mimeType: row.mime_type,
      originalFilename: row.original_filename,
      sizeBytes: Number(row.size_bytes || 0)
    };
  }

  function evalContactChannels(settingsMap) {
    var lineUrl = cleanSingleLine(settingsMap.CONTACT_LINE_URL, 500);
    var fbUrl = cleanSingleLine(settingsMap.CONTACT_FACEBOOK_URL, 500);
    var email = cleanSingleLine(settingsMap.CONTACT_EMAIL, 254);
    var lineOk = /^https:\/\/[^\s]+$/i.test(lineUrl) && lineUrl.toLowerCase().indexOf('placeholder') === -1;
    var fbOk = /^https:\/\/[^\s]+$/i.test(fbUrl) && fbUrl.toLowerCase().indexOf('placeholder') === -1;
    var emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.toLowerCase().indexOf('example.com') === -1 && email.toLowerCase().indexOf('placeholder') === -1;
    return {
      lineUrl: lineOk ? lineUrl : '',
      lineConfigured: lineOk,
      facebookUrl: fbOk ? fbUrl : '',
      facebookConfigured: fbOk,
      email: emailOk ? email : '',
      emailConfigured: emailOk
    };
  }

  // ==================== PUBLIC / AUTH HANDLERS ====================

  async function handlePublicGetBootstrap(payload, sessionToken) {
    var sb = getSupabase();
    var req = payload && typeof payload === 'object' ? payload : {};
    var candToken = sessionToken || req.existingSessionToken || req.sessionToken || req.authToken || null;
    var rpcRes = await sb.rpc('pb_public_get_bootstrap', { p_session_token: candToken });
    var d = unwrapRpcResult(rpcRes);
    var sMap = d.settings || {};

    var dekCfg = calculateDekCohorts(
      null,
      sMap.DEK_DISPLAY_MODE || 'AUTO_YEAR',
      parseInt(sMap.DEK_MANUAL_BASE_NUMBER || '70', 10) || 70
    );
    var pubContent = mergePublicContentWithOverrides(
      getDefaultPublicContent(dekCfg),
      sMap.PUBLIC_CONTENT_PUBLISHED_JSON || '',
      dekCfg
    );
    var contact = evalContactChannels(sMap);

    var mediaResults = await Promise.all([
      resolvePublicMediaAssetDto(sMap.LOGO_FILE_ID, 0),
      resolvePublicMediaAssetDto(sMap.INSTRUCTOR_PORTRAIT_FILE_ID, 0),
      resolvePublicMediaAssetDto(sMap.HERO_CARD_1_FILE_ID, 1),
      resolvePublicMediaAssetDto(sMap.HERO_CARD_2_FILE_ID, 2),
      resolvePublicMediaAssetDto(sMap.HERO_CARD_3_FILE_ID, 3),
      Promise.resolve(
        sb.from('settings').select('setting_value').eq('setting_key', 'REQUIRE_PWA_FOR_MOBILE_EXAMS').maybeSingle()
      ).catch(function () { return null; })
    ]);
    var pwaSettingRow = mediaResults[5] && !mediaResults[5].error ? mediaResults[5].data : null;
    var pwaSettingRaw = (pwaSettingRow && pwaSettingRow.setting_value !== undefined && pwaSettingRow.setting_value !== null)
      ? String(pwaSettingRow.setting_value)
      : String(sMap.REQUIRE_PWA_FOR_MOBILE_EXAMS || 'true');

    var logoDto = mediaResults[0];
    var logoPayload = logoDto && logoDto.available
      ? {
          fileId: logoDto.fileId,
          driveFileId: logoDto.driveFileId,
          mimeType: logoDto.mimeType,
          imageUrl: logoDto.imageUrl,
          source: 'SUPABASE_DRIVE_OVERRIDE'
        }
      : { source: 'DEFAULT_EMBEDDED_ASSET' };

    var sessionObj = d.session || d.activeSession || null;
    if (sessionObj && !sessionObj.sessionToken && candToken) {
      sessionObj = Object.assign({ sessionToken: candToken }, sessionObj);
    }

    return {
      schoolName: cleanSingleLine(sMap.SCHOOL_NAME, 120) || 'Pattanabhumi Biology',
      logoText: 'PB',
      logo: logoPayload,
      contact: contact,
      privacyNoticeVersion: sMap.CURRENT_PRIVACY_NOTICE_VERSION || '2026-10-v1',
      privacyNoticeDocumentText: sMap.PRIVACY_NOTICE_DOCUMENT_TEXT || '',
      requirePwaForMobileExams: pwaSettingRaw.trim().toLowerCase() !== 'false',
      hasAnyUserAccount: Boolean(d.hasAnyUserAccount),
      dekConfig: dekCfg,
      publicContent: pubContent,
      instructorPortrait: mediaResults[1],
      heroShuffleCards: [mediaResults[2], mediaResults[3], mediaResults[4]],
      sessionRestoreStatus: d.sessionRestoreStatus || 'NO_TOKEN',
      sessionRestoreReason: d.sessionRestoreReason || (d.sessionRestoreStatus === 'NEW_DEVICE_LOGIN' ? 'NEW_DEVICE_LOGIN' : ''),
      sessionRestoreMessage: d.sessionRestoreMessage || '',
      session: sessionObj,
      activeSession: d.activeSession || null,
      bangkokYear: dekCfg.bangkokYear
    };
  }

  // ==================== SETTINGS & CMS ====================

  async function handleAdminGetSettings(sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var sb = getSupabase();
    var rows = throwIfPgErr(await sb.from('settings').select('*'), 'Load settings');
    var byKey = {};
    var versions = {};
    for (var i = 0; i < (rows || []).length; i++) {
      byKey[rows[i].setting_key] = rows[i].setting_value || '';
      versions[rows[i].setting_key] = Number(rows[i].version || 1);
    }

    var dekCfg = calculateDekCohorts(null, byKey.DEK_DISPLAY_MODE, parseInt(byKey.DEK_MANUAL_BASE_NUMBER || '70', 10) || 70);
    var defContent = getDefaultPublicContent(dekCfg);
    var pubContent = mergePublicContentWithOverrides(defContent, byKey.PUBLIC_CONTENT_PUBLISHED_JSON || '', dekCfg);
    var draftContent = byKey.PUBLIC_CONTENT_DRAFT_JSON
      ? mergePublicContentWithOverrides(defContent, byKey.PUBLIC_CONTENT_DRAFT_JSON, dekCfg)
      : pubContent;

    var assets = await Promise.all([
      resolvePublicMediaAssetDto(byKey.INSTRUCTOR_PORTRAIT_FILE_ID, 0),
      resolvePublicMediaAssetDto(byKey.HERO_CARD_1_FILE_ID, 1),
      resolvePublicMediaAssetDto(byKey.HERO_CARD_2_FILE_ID, 2),
      resolvePublicMediaAssetDto(byKey.HERO_CARD_3_FILE_ID, 3)
    ]);

    return {
      publicSettings: {
        schoolName: byKey.SCHOOL_NAME || 'Pattanabhumi Biology',
        contactEmail: byKey.CONTACT_EMAIL || '',
        contactLineUrl: byKey.CONTACT_LINE_URL || '',
        contactFacebookUrl: byKey.CONTACT_FACEBOOK_URL || '',
        privacyNoticeVersion: byKey.CURRENT_PRIVACY_NOTICE_VERSION || '2026-10-v1',
        privacyNoticeDocumentText: byKey.PRIVACY_NOTICE_DOCUMENT_TEXT || '',
        dekDisplayMode: byKey.DEK_DISPLAY_MODE === 'MANUAL_OVERRIDE' ? 'MANUAL_OVERRIDE' : 'AUTO_YEAR',
        dekManualBaseNumber: parseInt(byKey.DEK_MANUAL_BASE_NUMBER || '70', 10) || 70,
        instructorPortraitFileId: byKey.INSTRUCTOR_PORTRAIT_FILE_ID || '',
        instructorProfileLastVerifiedAt: byKey.INSTRUCTOR_PROFILE_LAST_VERIFIED_AT || ''
      },
      publicWebsiteCms: {
        dekConfig: dekCfg,
        defaultContent: defContent,
        publishedContent: pubContent,
        draftContent: draftContent,
        hasUnpublishedDraft: Boolean(byKey.PUBLIC_CONTENT_DRAFT_JSON && byKey.PUBLIC_CONTENT_DRAFT_JSON !== byKey.PUBLIC_CONTENT_PUBLISHED_JSON),
        rawDraftJson: byKey.PUBLIC_CONTENT_DRAFT_JSON || '',
        rawPublishedJson: byKey.PUBLIC_CONTENT_PUBLISHED_JSON || '',
        instructorPortraitFileId: byKey.INSTRUCTOR_PORTRAIT_FILE_ID || '',
        instructorPortrait: assets[0],
        heroShuffleCards: [assets[1], assets[2], assets[3]],
        academicYearVerification: { needsVerification: false }
      },
      privateSettings: {
        notificationRecipientEmail: byKey.ADMIN_NOTIFICATION_EMAIL || '',
        promptPayTarget: byKey.PROMPTPAY_ID_DISPLAY || '',
        bankAccountName: byKey.BANK_ACCOUNT_NAME || '',
        bankName: byKey.BANK_NAME || '',
        bankAccountNumber: byKey.BANK_ACCOUNT_NUMBER || '',
        logoFileIdOverride: byKey.LOGO_FILE_ID || '',
        rdcwAutoVerifyEnabled: String(byKey.RDCW_AUTO_VERIFY_ENABLED || 'true').toLowerCase() !== 'false',
        rdcwAutoApproveMatched: String(byKey.RDCW_AUTO_APPROVE_MATCHED || 'true').toLowerCase() !== 'false',
        requirePwaForMobileExams: String(byKey.REQUIRE_PWA_FOR_MOBILE_EXAMS || 'true').toLowerCase() !== 'false'
      },
      versions: versions,
      logoUploadFeature: {
        uploadConnected: true,
        statusCode: 'CONNECTED_GOOGLE_DRIVE_DIRECT_V3',
        maxFileBytes: 209715200,
        allowedFormats: ['image/png', 'image/jpeg', 'image/webp']
      }
    };
  }

  async function upsertSettingKeys(actorId, entriesMap) {
    var sb = getSupabase();
    var nowIso = nowUtcIso();
    var existingRows = throwIfPgErr(await sb.from('settings').select('setting_key, version'), 'Read setting versions');
    var verMap = {};
    for (var i = 0; i < (existingRows || []).length; i++) {
      verMap[existingRows[i].setting_key] = Number(existingRows[i].version || 1);
    }
    var upsertList = Object.keys(entriesMap).map(function (k) {
      return {
        setting_key: k,
        setting_value: String(entriesMap[k] !== undefined && entriesMap[k] !== null ? entriesMap[k] : ''),
        updated_by_user_id: actorId || 'ADMIN',
        updated_at_utc: nowIso,
        version: (verMap[k] || 0) + 1
      };
    });
    if (upsertList.length > 0) {
      throwIfPgErr(await sb.from('settings').upsert(upsertList, { onConflict: 'setting_key' }), 'Save settings');
    }
  }

  async function handleAdminUpdateSettings(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var updates = {};
    if (req.schoolName !== undefined) updates.SCHOOL_NAME = cleanSingleLine(req.schoolName, 100);
    if (req.contactEmail !== undefined) updates.CONTACT_EMAIL = cleanSingleLine(req.contactEmail, 254);
    if (req.contactLineUrl !== undefined) updates.CONTACT_LINE_URL = cleanSingleLine(req.contactLineUrl, 500);
    if (req.contactFacebookUrl !== undefined) updates.CONTACT_FACEBOOK_URL = cleanSingleLine(req.contactFacebookUrl, 500);
    if (req.notificationRecipientEmail !== undefined) updates.ADMIN_NOTIFICATION_EMAIL = cleanSingleLine(req.notificationRecipientEmail, 254);
    if (req.promptPayTarget !== undefined) updates.PROMPTPAY_ID_DISPLAY = cleanSingleLine(req.promptPayTarget, 64);
    if (req.bankAccountName !== undefined) updates.BANK_ACCOUNT_NAME = cleanSingleLine(req.bankAccountName, 120);
    if (req.bankName !== undefined) updates.BANK_NAME = cleanSingleLine(req.bankName, 120);
    if (req.bankAccountNumber !== undefined) updates.BANK_ACCOUNT_NUMBER = cleanSingleLine(req.bankAccountNumber, 64);
    if (req.privacyNoticeVersion !== undefined) updates.CURRENT_PRIVACY_NOTICE_VERSION = cleanSingleLine(req.privacyNoticeVersion, 64);
    if (req.privacyNoticeDocumentText !== undefined) updates.PRIVACY_NOTICE_DOCUMENT_TEXT = String(req.privacyNoticeDocumentText || '');
    if (req.logoFileIdOverride !== undefined) updates.LOGO_FILE_ID = cleanSingleLine(req.logoFileIdOverride, 120);
    if (req.rdcwAutoVerifyEnabled !== undefined) updates.RDCW_AUTO_VERIFY_ENABLED = req.rdcwAutoVerifyEnabled ? 'true' : 'false';
    if (req.rdcwAutoApproveMatched !== undefined) updates.RDCW_AUTO_APPROVE_MATCHED = req.rdcwAutoApproveMatched ? 'true' : 'false';
    if (req.requirePwaForMobileExams !== undefined) updates.REQUIRE_PWA_FOR_MOBILE_EXAMS = req.requirePwaForMobileExams ? 'true' : 'false';

    await upsertSettingKeys(ses.userId, updates);
    await writeAuditEvent(ses.userId, 'ADMIN', 'ADMIN_SETTINGS_UPDATED', 'Setting', 'SCHOOL_SETTINGS', { keys: Object.keys(updates) });
    var out = await handleAdminGetSettings(sessionToken);
    out.updatedCount = Object.keys(updates).length;
    out.updatedKeys = Object.keys(updates);
    out.updatedAtUtc = nowUtcIso();
    out.updatedAtBangkok = formatBangkokTimestamp();
    return out;
  }

  async function handleAdminSavePublicWebsiteContent(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var mode = String(req.mode || 'PUBLISH').trim().toUpperCase();
    var updates = {};
    var nowIso = nowUtcIso();

    if (mode === 'RESET_DEFAULT') {
      updates.PUBLIC_CONTENT_DRAFT_JSON = '';
      updates.PUBLIC_CONTENT_PUBLISHED_JSON = '';
      updates.DEK_DISPLAY_MODE = 'AUTO_YEAR';
      updates.DEK_MANUAL_BASE_NUMBER = '70';
    } else if (mode === 'VERIFY_INSTRUCTOR_YEAR') {
      updates.INSTRUCTOR_PROFILE_LAST_VERIFIED_AT = nowIso;
    } else {
      if (req.dekDisplayMode) updates.DEK_DISPLAY_MODE = req.dekDisplayMode === 'MANUAL_OVERRIDE' ? 'MANUAL_OVERRIDE' : 'AUTO_YEAR';
      if (req.dekManualBaseNumber !== undefined && req.dekManualBaseNumber !== '') {
        updates.DEK_MANUAL_BASE_NUMBER = String(req.dekManualBaseNumber);
      }
      var ov = req.contentOverrides && typeof req.contentOverrides === 'object' ? req.contentOverrides : req;
      var serialized = JSON.stringify({
        heroEyebrow: ov.heroEyebrow || '',
        heroLead: ov.heroLead || '',
        aboutSubtitle: ov.aboutSubtitle || '',
        aboutParagraph1: ov.aboutParagraph1 || '',
        aboutParagraph2: ov.aboutParagraph2 || '',
        aboutParagraph3: ov.aboutParagraph3 || '',
        instructorHeadlineBadge: ov.instructorHeadlineBadge || '',
        instructorEducation: ov.instructorEducation || '',
        instructorTeachingExperience: ov.instructorTeachingExperience || '',
        instructorAwards: Array.isArray(ov.instructorAwards)
          ? ov.instructorAwards
          : String(ov.instructorAwards || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean)
      });
      updates.PUBLIC_CONTENT_DRAFT_JSON = serialized;
      if (mode === 'PUBLISH') {
        updates.PUBLIC_CONTENT_PUBLISHED_JSON = serialized;
        if (req.markAcademicYearVerified) updates.INSTRUCTOR_PROFILE_LAST_VERIFIED_AT = nowIso;
      }
    }

    await upsertSettingKeys(ses.userId, updates);
    var out = await handleAdminGetSettings(sessionToken);
    out.cmsModeExecuted = mode;
    out.updatedAtUtc = nowIso;
    out.savedMessage = mode === 'PUBLISH' ? 'Published website content to Supabase.' : 'Saved public website changes.';
    return out;
  }

  // ==================== DIRECT GOOGLE DRIVE UPLOAD & SUPABASE FILES ====================

  function mapFileRowToDto(r) {
    if (!r) return null;
    var directUrl = global.PB_DRIVE ? global.PB_DRIVE.getGoogleDriveImageUrl(r.drive_file_id) : '';
    return {
      fileId: r.file_id,
      driveFileId: r.drive_file_id,
      webViewLink: r.web_view_link || ('https://drive.google.com/file/d/' + encodeURIComponent(r.drive_file_id) + '/view'),
      webContentLink: r.web_content_link || '',
      directImageUrl: directUrl,
      purpose: r.purpose,
      courseId: r.course_id || '',
      ownerUserId: r.owner_user_id || '',
      originalFilename: r.original_filename,
      mimeType: r.mime_type,
      sizeBytes: Number(r.size_bytes || 0),
      sha256Hex: r.sha256_hex || '',
      status: r.status || 'ACTIVE',
      createdAtUtc: r.created_at_utc,
      createdAtBangkok: formatBangkokTimestamp(r.created_at_utc)
    };
  }

  function base64ToBlob(b64, mimeType) {
    var clean = String(b64 || '').replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
    var bin = atob(clean);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mimeType || 'application/octet-stream' });
  }

  var DRIVE_PURPOSE_PREFIX_MAP = {
    PDF_ATTACHMENT: 'PDF',
    QUESTION_IMAGE: 'QIMG',
    EXPLANATION_ATTACHMENT: 'EXPL',
    RICHTEXT_IMAGE: 'RTIMG',
    COURSE_COVER: 'COVER',
    CARD_IMAGE: 'CARD',
    HERO_SHUFFLE_CARD: 'HERO',
    SCHOOL_LOGO: 'LOGO',
    INSTRUCTOR_PORTRAIT: 'PORTRAIT',
    PROMPTPAY_QR_IMAGE: 'QR'
  };

  function formatBangkokYyyyMmDd(rawTs) {
    var ms = rawTs ? Date.parse(String(rawTs)) : NaN;
    if (!isFinite(ms)) ms = Date.now();
    var bkk = new Date(ms + 7 * 3600 * 1000);
    return (
      String(bkk.getUTCFullYear()) +
      String(bkk.getUTCMonth() + 1).padStart(2, '0') +
      String(bkk.getUTCDate()).padStart(2, '0')
    );
  }

  function sanitizeDriveSlugSegment(raw, maxLen) {
    var s = String(raw || '')
      .replace(/[\\/:*?"<>|#%]+/g, ' ')
      .replace(/\s+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/_{2,}/g, '_')
      .replace(/^[-_]+|[-_]+$/g, '');
    if (maxLen && s.length > maxLen) {
      s = s.slice(0, maxLen).replace(/[-_]+$/g, '');
    }
    return s;
  }

  function buildCourseFolderSlug(courseId, courseInfo) {
    var code = courseInfo && courseInfo.courseCode ? sanitizeDriveSlugSegment(courseInfo.courseCode, 24) : '';
    var title = courseInfo && courseInfo.title ? sanitizeDriveSlugSegment(courseInfo.title, 36) : '';
    if (code && title) {
      var joined = code + '_' + title;
      if (joined.length > 56) joined = joined.slice(0, 56).replace(/[-_]+$/g, '');
      return joined;
    }
    if (code) return code;
    if (title) return title.slice(0, 56);
    return sanitizeDriveSlugSegment(courseId || 'Course', 56) || 'Course';
  }

  function buildSystematicDrivePlan(opts) {
    var o = opts && typeof opts === 'object' ? opts : {};
    var fileId = String(o.fileId || '').trim();
    var purpose = String(o.purpose || 'FILE').trim().toUpperCase();
    var prefix = DRIVE_PURPOSE_PREFIX_MAP[purpose] || 'FILE';
    var mime = String(o.mimeType || '').trim().toLowerCase();
    var orig = String(o.originalFilename || '').trim();
    var datePart = formatBangkokYyyyMmDd(o.createdAtUtc);

    var mimeExtMap = {
      'application/pdf': 'pdf',
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif'
    };
    var extMatch = orig.match(/\.([A-Za-z0-9]{1,8})$/);
    var extFromName = extMatch ? extMatch[1].toLowerCase().replace(/[^a-z0-9]/g, '') : '';
    var ext = mimeExtMap[mime] || extFromName || 'bin';

    var shortId = String(fileId).replace(/^fil_/i, '').replace(/[^A-Za-z0-9]/g, '').toLowerCase().slice(0, 6);
    if (!shortId) {
      shortId = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
    }

    // Clean base name (preserve Thai Unicode \u0E00-\u0E7F + ASCII, avoid stripping legitimate 6-char suffixes)
    var base = orig.replace(/^fil_[A-Za-z0-9_-]+_/i, '');
    var existingPrefixRx = new RegExp('^' + prefix + '_\\d{8}_', 'i');
    var hadSystematicPrefix = existingPrefixRx.test(base);
    base = base.replace(existingPrefixRx, '');
    base = base.replace(/\.[^./\\]+$/, '');
    if (hadSystematicPrefix) {
      base = base.replace(/_[a-z0-9]{6}$/i, '');
    } else if (shortId && base.toLowerCase().slice(-(shortId.length + 1)) === '_' + shortId) {
      base = base.slice(0, -(shortId.length + 1));
    }
    base = sanitizeDriveSlugSegment(base, 60);
    if (!base) {
      base = ext === 'pdf' || mime === 'application/pdf'
        ? 'document'
        : (mime.indexOf('image/') === 0 ? 'image' : 'file');
    }
    var storageFilename = prefix + '_' + datePart + '_' + base + '_' + shortId + '.' + ext;

    var courseId = String(o.courseId || '').trim();
    var courseInfo = o.courseInfo && typeof o.courseInfo === 'object' ? o.courseInfo : null;
    var isExamPdf = Boolean(o.isExamPdf);
    var pathSegments = [];

    if (purpose === 'PDF_ATTACHMENT') {
      if (courseId) {
        pathSegments = ['Courses', buildCourseFolderSlug(courseId, courseInfo), 'PDFs'];
      } else if (isExamPdf) {
        pathSegments = ['Exam_Bank', 'Exam_PDFs'];
      } else {
        pathSegments = ['General_PDFs'];
      }
    } else if (purpose === 'COURSE_COVER' || purpose === 'CARD_IMAGE' || purpose === 'RICHTEXT_IMAGE') {
      if (courseId) {
        pathSegments = ['Courses', buildCourseFolderSlug(courseId, courseInfo), 'Media'];
      } else {
        pathSegments = ['General_Media'];
      }
    } else if (purpose === 'QUESTION_IMAGE') {
      pathSegments = ['Exam_Bank', 'Question_Images'];
    } else if (purpose === 'EXPLANATION_ATTACHMENT') {
      pathSegments = ['Exam_Bank', 'Explanations'];
    } else if (purpose === 'SCHOOL_LOGO' || purpose === 'INSTRUCTOR_PORTRAIT' || purpose === 'HERO_SHUFFLE_CARD') {
      pathSegments = ['Site_Assets', 'Branding'];
    } else if (purpose === 'PROMPTPAY_QR_IMAGE') {
      pathSegments = ['Site_Assets', 'Billing'];
    } else {
      pathSegments = ['Misc_Files'];
    }

    return {
      storageFilename: storageFilename,
      pathSegments: pathSegments,
      folderPathDisplay: pathSegments.join('/')
    };
  }

  async function handleDirectFileUpload(payload, sessionToken, isAdminOnly) {
    var ses = await requireSession(sessionToken, isAdminOnly ? ['ADMIN'] : ['STUDENT', 'ADMIN']);
    var isAdminActor = String(ses.role || '').toUpperCase() === 'ADMIN';
    var req = payload && typeof payload === 'object' ? payload : {};
    // High #4: Non-admin uploads are strictly locked to PAYMENT_RECEIPT with no entity-linkage overrides
    var purpose = isAdminActor ? String(req.purpose || 'PDF_ATTACHMENT').trim().toUpperCase() : 'PAYMENT_RECEIPT';
    var targetType = isAdminActor ? String(req.targetEntityType || '').trim().toUpperCase() : '';
    var targetId = isAdminActor ? cleanSingleLine(req.targetEntityId, 64) : '';
    var courseId = isAdminActor ? cleanSingleLine(req.courseId, 64) : '';

    if (!global.PB_DRIVE) {
      throw pbError('ERR_CONFIG_MISSING', 'PB_DRIVE helper module (docs/js/drive-storage.js) is not loaded.');
    }

    var sourceBlob = req._directFileBlob instanceof Blob ? req._directFileBlob : null;
    var usedDirectBlobToken = false;
    if (!sourceBlob && typeof req.dataBase64 === 'string' && global.PB_DRIVE.peekPendingBlob(req.dataBase64)) {
      sourceBlob = global.PB_DRIVE.peekPendingBlob(req.dataBase64);
      usedDirectBlobToken = true;
    }
    if (!sourceBlob && req.dataBase64 && String(req.dataBase64).indexOf(global.PB_DRIVE.DIRECT_BLOB_PREFIX) !== 0) {
      sourceBlob = base64ToBlob(req.dataBase64, req.mimeType || 'application/octet-stream');
    }
    if (!sourceBlob) {
      throw pbError('ERR_VALIDATION_FAILED', 'No file content or compressed blob provided for Drive upload.');
    }

    var fileId = genId('fil_');
    var safeName = cleanSingleLine(req.originalFilename, 180) || 'upload.bin';
    var storageFilename = fileId + '_' + safeName;
    var driveCategory = cleanSingleLine(req.category, 80) || '';
    var driveSubFolder = cleanSingleLine(req.subFolder, 80) || '';
    var drivePathSegments = null;
    var slipTargetInvoiceIds = [];
    var boundPaymentId = '';

    var sb = getSupabase();
    if (purpose === 'PAYMENT_RECEIPT') {
      driveCategory = driveCategory || 'Payment_Slips';
      boundPaymentId = cleanSingleLine(req.paymentId, 64);
      if (!boundPaymentId) {
        throw pbError('ERR_VALIDATION_FAILED', 'A valid paymentId is required to upload a payment receipt.');
      }
      var payQ = sb.from('payments').select('*').eq('payment_id', boundPaymentId);
      if (!isAdminActor) payQ = payQ.eq('user_id', ses.userId);
      var payLookup = await payQ.maybeSingle();
      var pRec = payLookup && payLookup.data ? payLookup.data : null;
      if (!pRec) {
        throw pbError('ERR_NOT_FOUND', 'Payment session not found or does not belong to your account.');
      }
      var pStatusUp = String(pRec.status || '').toUpperCase();
      if (['PENDING_TRANSFER', 'RECEIPT_UPLOADED', 'PARTIAL_VERIFIED'].indexOf(pStatusUp) === -1) {
        throw pbError('ERR_CONFLICT_VERSION', 'Cannot upload a payment slip for a payment in status ' + pStatusUp + '.');
      }
      // High #5: Derive invoiceIds exclusively from the verified owned payment row (never trust client invoiceIds fallback)
      slipTargetInvoiceIds = Array.isArray(pRec.invoice_ids_json) ? pRec.invoice_ids_json : parseJsonSafe(pRec.invoice_ids_json, []);

      var invLookupRows = [];
      if (slipTargetInvoiceIds.length > 0) {
        var invQBuilder = sb.from('invoices').select('*').in('invoice_id', slipTargetInvoiceIds);
        if (!isAdminActor) invQBuilder = invQBuilder.eq('user_id', ses.userId);
        var invQ = await invQBuilder;
        invLookupRows = (invQ && invQ.data) || [];
      }
      var primaryInv = invLookupRows[0] || null;
      var invNoStr = primaryInv && primaryInv.invoice_no
        ? invLookupRows.map(function (r) { return r.invoice_no || '1'; }).join('-')
        : '1';
      var invYearNum = (primaryInv && Number(primaryInv.invoice_year)) || (new Date(Date.now() + 7 * 3600 * 1000).getUTCFullYear() + 543);
      var bkkMonthNum = new Date(Date.now() + 7 * 3600 * 1000).getUTCMonth() + 1;
      if (!driveSubFolder) {
        driveSubFolder = String(invYearNum) + '-' + String(bkkMonthNum).padStart(2, '0');
      }
      var studentRaw = (primaryInv && primaryInv.student_display_name)
        ? String(primaryInv.student_display_name).split('-')[0].trim()
        : (ses.fullName || ses.username || ses.userId);
      var studentSlug = String(studentRaw || 'Student')
        .replace(/[\\/:*?"<>|\s]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48) || 'Student';
      var extMatch = safeName.match(/\.([A-Za-z0-9]{2,5})$/);
      var mimeExtMap = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' };
      var resolvedExt = mimeExtMap[String(req.mimeType || sourceBlob.type || '').toLowerCase()] || (extMatch ? extMatch[1].toLowerCase() : 'jpg');
      storageFilename = 'INV-' + invNoStr + '-' + String(invYearNum) + '_' + studentSlug + '.' + resolvedExt;
    } else if (purpose !== 'PAYMENT_RECEIPT') {
      var courseInfoForPlan = null;
      if (courseId) {
        try {
          var crsQ = await sb.from('courses').select('course_code,title').eq('course_id', courseId).maybeSingle();
          if (crsQ && crsQ.data) {
            courseInfoForPlan = {
              courseCode: crsQ.data.course_code || '',
              title: crsQ.data.title || ''
            };
          }
        } catch (_eCrsPlan) {}
      }
      var isExamPdfFlag =
        targetType === 'EXAM_SET' ||
        targetType === 'EXAM_PDF' ||
        String(req.category || '').toUpperCase().indexOf('EXAM') !== -1;
      var sysPlan = buildSystematicDrivePlan({
        fileId: fileId,
        purpose: purpose,
        originalFilename: safeName,
        mimeType: req.mimeType || sourceBlob.type,
        createdAtUtc: nowUtcIso(),
        courseId: courseId,
        courseInfo: courseInfoForPlan,
        isExamPdf: isExamPdfFlag
      });
      storageFilename = sysPlan.storageFilename;
      if (!driveCategory && !driveSubFolder) {
        drivePathSegments = sysPlan.pathSegments;
      }
    }

    var useServerProxiedSlipUpload =
      purpose === 'PAYMENT_RECEIPT' || !isAdminOnly || String(ses.role || '').toUpperCase() !== 'ADMIN';
    var driveRes = useServerProxiedSlipUpload && typeof global.PB_DRIVE.uploadPaymentSlipProxied === 'function'
      ? await global.PB_DRIVE.uploadPaymentSlipProxied(sourceBlob, {
          originalFilename: safeName,
          storageFilename: storageFilename,
          category: driveCategory || 'Payment_Slips',
          subFolder: driveSubFolder,
          mimeType: req.mimeType || sourceBlob.type,
          skipCompression: Boolean((req._directFileBlob && req._alreadyCompressed) || usedDirectBlobToken)
        })
      : await global.PB_DRIVE.uploadFileDirectToDrive(sourceBlob, {
          originalFilename: safeName,
          storageFilename: storageFilename,
          category: driveCategory,
          subFolder: driveSubFolder,
          pathSegments: drivePathSegments,
          purpose: purpose,
          allowPublicReader: (purpose === 'HERO_SHUFFLE_CARD' || purpose === 'SCHOOL_LOGO'),
          mimeType: req.mimeType || sourceBlob.type,
          skipCompression: Boolean((req._directFileBlob && req._alreadyCompressed) || usedDirectBlobToken)
        });

    var nowIso = nowUtcIso();
    var insertObj = {
      file_id: fileId,
      drive_file_id: driveRes.driveFileId,
      web_view_link: driveRes.webViewLink || '',
      web_content_link: driveRes.webContentLink || '',
      storage_provider: 'GOOGLE_DRIVE',
      purpose: purpose,
      course_id: courseId || '',
      owner_user_id: ses.userId,
      original_filename: driveRes.originalFilename || safeName,
      mime_type: driveRes.mimeType,
      size_bytes: Number(driveRes.sizeBytes || 0),
      sha256_hex: driveRes.sha256Hex || '',
      status: 'ACTIVE',
      created_at_utc: nowIso
    };

    var inserted;
    try {
      inserted = throwIfPgErr(
        await sb.from('files').insert(insertObj).select('*').single(),
        'Save Drive file metadata to Supabase'
      );
    } catch (insErr) {
      var insMsg = (insErr && insErr.message) ? String(insErr.message) : String(insErr || 'Insert failed');
      if (insMsg.indexOf('[Step 5:') === -1) {
        var wrappedInsErr = new Error('[Step 5: supabase-files-insert] ' + insMsg);
        if (insErr && insErr.pbCode) wrappedInsErr.pbCode = insErr.pbCode;
        if (insErr && insErr.code) wrappedInsErr.code = insErr.code;
        throw wrappedInsErr;
      }
      throw insErr;
    }

    // Optional entity linkage matching legacy DriveService behavior
    var updatedLogo = null;
    var updatedPortrait = null;
    var updatedHeroCard = null;
    var linkedEntity = null;
    if (isAdminActor && (purpose === 'SCHOOL_LOGO' || targetType === 'SETTINGS_LOGO')) {
      await upsertSettingKeys(ses.userId, { LOGO_FILE_ID: fileId });
      updatedLogo = {
        available: true,
        sourceType: 'ADMIN_OVERRIDE',
        cacheKey: fileId,
        fileId: fileId,
        driveFileId: driveRes.driveFileId,
        mimeType: driveRes.mimeType,
        imageUrl: driveRes.directImageUrl
      };
      updatedLogo.publicLogo = Object.assign({}, updatedLogo);
    } else if (isAdminActor && (purpose === 'INSTRUCTOR_PORTRAIT' || targetType === 'INSTRUCTOR_PORTRAIT' || targetType === 'SETTINGS_INSTRUCTOR_PORTRAIT')) {
      await upsertSettingKeys(ses.userId, { INSTRUCTOR_PORTRAIT_FILE_ID: fileId });
      updatedPortrait = await resolvePublicMediaAssetDto(fileId, 0);
    } else if (isAdminActor && (targetType === 'HERO_CARD_1' || targetType === 'HERO_CARD_2' || targetType === 'HERO_CARD_3' || purpose === 'HERO_SHUFFLE_CARD')) {
      var slotMatch = targetType.match(/HERO_CARD_([123])/);
      var slotNum = slotMatch ? Number(slotMatch[1]) : 1;
      var keyName = 'HERO_CARD_' + slotNum + '_FILE_ID';
      await upsertSettingKeys(ses.userId, (function () { var o = {}; o[keyName] = fileId; return o; })());
      updatedHeroCard = await resolvePublicMediaAssetDto(fileId, slotNum);
    } else if (isAdminActor && (purpose === 'PROMPTPAY_QR_IMAGE' || targetType === 'SETTINGS_PROMPTPAY_QR')) {
      await upsertSettingKeys(ses.userId, { PROMPTPAY_QR_FILE_ID: fileId });
    } else if (purpose === 'PAYMENT_RECEIPT' && boundPaymentId) {
      var payUpdQ = sb.from('payments').update({
        receipt_file_id: fileId,
        status: 'RECEIPT_UPLOADED',
        updated_at_utc: nowIso
      }).eq('payment_id', boundPaymentId);
      if (!isAdminActor) payUpdQ = payUpdQ.eq('user_id', ses.userId);
      throwIfPgErr(await payUpdQ, 'Link receipt to payment');
      if (slipTargetInvoiceIds.length > 0) {
        var invUpdQ = sb.from('invoices').update({
          slip_drive_file_id: driveRes.driveFileId || '',
          slip_drive_url: driveRes.fileUrl || driveRes.webViewLink || '',
          slip_folder_name: driveRes.folderName || '',
          updated_at_utc: nowIso
        }).in('invoice_id', slipTargetInvoiceIds);
        if (!isAdminActor) invUpdQ = invUpdQ.eq('user_id', ses.userId);
        throwIfPgErr(await invUpdQ, 'Link receipt metadata to invoices');
      }
    } else if (isAdminActor && (targetType === 'COURSE' || targetType === 'COURSE_COVER') && targetId) {
      var curCrs = await sb.from('courses').select('version').eq('course_id', targetId).maybeSingle();
      var nextCrsVer = curCrs && curCrs.data ? Number(curCrs.data.version || 1) + 1 : 1;
      throwIfPgErr(await sb.from('courses').update({ cover_file_id: fileId, updated_at_utc: nowIso, version: nextCrsVer }).eq('course_id', targetId));
      linkedEntity = { newVersion: nextCrsVer };
    } else if (isAdminActor && (targetType === 'CARD' || targetType === 'CARD_IMAGE') && targetId) {
      var curCrd = await sb.from('cards').select('version').eq('card_id', targetId).maybeSingle();
      var nextCrdVer = curCrd && curCrd.data ? Number(curCrd.data.version || 1) + 1 : 1;
      throwIfPgErr(await sb.from('cards').update({ image_file_id: fileId, updated_at_utc: nowIso, version: nextCrdVer }).eq('card_id', targetId));
      linkedEntity = { newVersion: nextCrdVer };
    } else if (isAdminActor && (targetType === 'ASSESSMENT' || targetType === 'ASSESSMENT_PDF') && targetId) {
      var curAsm = await sb.from('assessments').select('version').eq('assessment_id', targetId).maybeSingle();
      var nextAsmVer = curAsm && curAsm.data ? Number(curAsm.data.version || 1) + 1 : 1;
      throwIfPgErr(await sb.from('assessments').update({ pdf_file_id: fileId, updated_at_utc: nowIso, version: nextAsmVer }).eq('assessment_id', targetId));
      linkedEntity = { newVersion: nextAsmVer };
    }

    await writeAuditEvent(ses.userId, ses.role, 'DRIVE_FILE_UPLOADED_DIRECT', 'File', fileId, {
      purpose: purpose,
      driveFileId: driveRes.driveFileId,
      sizeBytes: insertObj.size_bytes
    });

    return {
      file: mapFileRowToDto(inserted),
      receiptFileId: fileId,
      driveFileId: driveRes.driveFileId || '',
      fileId: driveRes.driveFileId || fileId,
      fileUrl: driveRes.fileUrl || driveRes.webViewLink || '',
      folderName: driveRes.folderName || '',
      storageFilename: storageFilename,
      updatedLogo: updatedLogo,
      updatedInstructorPortrait: updatedPortrait,
      updatedHeroCard: updatedHeroCard,
      linkedEntity: linkedEntity
    };
  }

  function isOnlySolutionPdfRefForExam(ex, fileId, driveFileId) {
    var coverId = String((ex && ex.cover_image_file_id) || '').trim();
    if (coverId && (coverId === fileId || (driveFileId && coverId === driveFileId))) return false;
    var pdfCfg = (ex && ex.pdf_config && typeof ex.pdf_config === 'object') ? ex.pdf_config : null;
    if (!pdfCfg) return false;
    var solKeys = ['solutionPdfFileId', 'answerKeyPdfFileId', 'solutionFileId', 'solution_pdf_file_id'];
    var matchedSol = false;
    for (var i = 0; i < solKeys.length; i++) {
      var v = String(pdfCfg[solKeys[i]] || '').trim();
      if (v && (v === fileId || (driveFileId && v === driveFileId))) matchedSol = true;
    }
    if (!matchedSol) return false;
    var rest = Object.assign({}, pdfCfg);
    for (var j = 0; j < solKeys.length; j++) delete rest[solKeys[j]];
    var restStr = JSON.stringify(rest);
    if ((fileId && restStr.indexOf(fileId) !== -1) || (driveFileId && restStr.indexOf(driveFileId) !== -1)) {
      return false;
    }
    return true;
  }

  async function hasExamAssetAccessForStudent(sb, userId, fileId, driveFileId) {
    var exams = throwIfPgErr(
      await sb.from('exam_sets')
        .select('exam_set_id,course_id,assignment_scope,cover_image_file_id,pdf_config')
        .in('status', ['PUBLISHED', 'CLOSED']),
      'Check exam asset access'
    ) || [];

    var matchedExams = exams.filter(function (ex) {
      var coverId = String((ex && ex.cover_image_file_id) || '').trim();
      if (coverId && ((fileId && coverId === fileId) || (driveFileId && coverId === driveFileId))) {
        return true;
      }
      if (ex && ex.pdf_config) {
        var ser = typeof ex.pdf_config === 'string' ? ex.pdf_config : JSON.stringify(ex.pdf_config);
        if ((fileId && ser.indexOf(fileId) !== -1) || (driveFileId && ser.indexOf(driveFileId) !== -1)) {
          return true;
        }
      }
      return false;
    });
    if (matchedExams.length === 0) return { allowed: false };

    var matchedIds = matchedExams.map(function (ex) { return ex.exam_set_id; }).filter(Boolean);
    var assignRes = await sb.from('exam_assignments')
      .select('exam_set_id,target_type,course_id,student_user_id,assignment_status')
      .in('exam_set_id', matchedIds);
    var activeEnrRes = await sb.from('enrollments')
      .select('course_id')
      .eq('user_id', userId)
      .eq('status', 'ACTIVE');

    var assignRows = (!assignRes.error && Array.isArray(assignRes.data)) ? assignRes.data : [];
    var activeEnrRows = (!activeEnrRes.error && Array.isArray(activeEnrRes.data)) ? activeEnrRes.data : [];
    var activeCourseIds = {};
    activeEnrRows.forEach(function (r) { if (r && r.course_id) activeCourseIds[r.course_id] = true; });

    var assignsByExam = {};
    assignRows.forEach(function (a) {
      if (!a || !a.exam_set_id) return;
      if (!assignsByExam[a.exam_set_id]) assignsByExam[a.exam_set_id] = [];
      assignsByExam[a.exam_set_id].push(a);
    });

    var sawRestrictedSolution = false;
    for (var i = 0; i < matchedExams.length; i++) {
      var ex = matchedExams[i];
      var exCourseId = String(ex.course_id || '').trim();
      var scope = String(ex.assignment_scope || 'COURSE_ENROLLED').toUpperCase();
      var exAssigns = assignsByExam[ex.exam_set_id] || [];
      var stuAsg = null;
      var crsAsgRevoked = false;
      for (var j = 0; j < exAssigns.length; j++) {
        var a = exAssigns[j];
        var tType = String(a.target_type || '').toUpperCase();
        if (tType === 'STUDENT' && a.student_user_id === userId) stuAsg = a;
        if (tType === 'COURSE' && exCourseId && a.course_id === exCourseId && String(a.assignment_status || '').toUpperCase() === 'REVOKED') {
          crsAsgRevoked = true;
        }
      }
      if (stuAsg && String(stuAsg.assignment_status || '').toUpperCase() === 'REVOKED') continue;
      var hasStudentAllow = Boolean(stuAsg && String(stuAsg.assignment_status || '').toUpperCase() === 'ASSIGNED');
      var authorized = scope === 'SELECTED_STUDENTS'
        ? hasStudentAllow
        : (hasStudentAllow || (Boolean(exCourseId) && Boolean(activeCourseIds[exCourseId]) && !crsAsgRevoked));
      if (!authorized) continue;

      if (isOnlySolutionPdfRefForExam(ex, fileId, driveFileId)) {
        var pol = ex.pdf_config && ex.pdf_config.solutionAccessPolicy;
        if (pol && (pol.enableSolutions === false || pol.allowSolutionPdfDownload === false)) {
          sawRestrictedSolution = true;
          continue;
        }
      }
      return { allowed: true };
    }
    return { allowed: false, restrictedSolution: sawRestrictedSolution };
  }

  async function handleFileGetContent(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['STUDENT', 'ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var fileId = cleanSingleLine(req.fileId, 64);
    if (!/^fil_[A-Za-z0-9_-]{4,64}$/.test(fileId)) {
      throw pbError('ERR_VALIDATION_FAILED', 'Invalid file reference.');
    }

    var sb = getSupabase();
    if (ses.role !== 'ADMIN') {
      // High #6: Authoritative server-side file authorization covering QUESTION_IMAGE,
      // EXPLANATION_ATTACHMENT, EXAM_PDF_ASSET, unbound PDF_ATTACHMENT, course files, and receipts
      var accessCheck = unwrapRpcResult(await sb.rpc('pb_check_file_download_access', {
        p_session_token: sessionToken,
        p_file_id: fileId,
        p_drive_file_id: null
      })) || {};
      if (!accessCheck.allowed || !accessCheck.file) {
        throw pbError('ERR_FORBIDDEN_RESOURCE', 'Access denied: you are not authorized to access this file.');
      }
      return mapFileRowToDto(accessCheck.file);
    }

    var fileRow = throwIfPgErr(
      await sb.from('files').select('*').eq('file_id', fileId).eq('status', 'ACTIVE').maybeSingle(),
      'Load file record'
    );
    if (!fileRow) {
      throw pbError('ERR_NOT_FOUND', 'Requested file "' + fileId + '" was not found or has been deleted.');
    }
    return mapFileRowToDto(fileRow);
  }

  async function handleAdminListFiles(sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var sb = getSupabase();
    var rows = throwIfPgErr(
      await sb.from('files').select('*').eq('status', 'ACTIVE').order('created_at_utc', { ascending: false }).limit(200),
      'List files'
    );
    return { files: (rows || []).map(mapFileRowToDto) };
  }

  async function handleAdminRemoveFileReference(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var sb = getSupabase();
    var tt = String(req.targetEntityType || '').trim().toUpperCase();
    var tid = cleanSingleLine(req.targetEntityId, 64);
    var nowIso = nowUtcIso();
    if ((tt === 'COURSE' || tt === 'COURSE_COVER') && tid) await sb.from('courses').update({ cover_file_id: '', updated_at_utc: nowIso }).eq('course_id', tid);
    else if ((tt === 'CARD' || tt === 'CARD_IMAGE') && tid) await sb.from('cards').update({ image_file_id: '', updated_at_utc: nowIso }).eq('card_id', tid);
    else if ((tt === 'ASSESSMENT' || tt === 'ASSESSMENT_PDF') && tid) await sb.from('assessments').update({ pdf_file_id: '', updated_at_utc: nowIso }).eq('assessment_id', tid);
    else if (tt === 'SETTINGS_LOGO' || tt === 'SCHOOL_LOGO') await upsertSettingKeys(ses.userId, { LOGO_FILE_ID: '' });
    else if (tt === 'INSTRUCTOR_PORTRAIT' || tt === 'SETTINGS_INSTRUCTOR_PORTRAIT') await upsertSettingKeys(ses.userId, { INSTRUCTOR_PORTRAIT_FILE_ID: '' });
    else if (/^HERO_CARD_([123])$/.test(tt)) {
      var hm = tt.match(/^HERO_CARD_([123])$/);
      var ho = {}; ho['HERO_CARD_' + hm[1] + '_FILE_ID'] = '';
      await upsertSettingKeys(ses.userId, ho);
    }
    else if (tt === 'PROMPTPAY_QR_IMAGE' || tt === 'SETTINGS_PROMPTPAY_QR') await upsertSettingKeys(ses.userId, { PROMPTPAY_QR_FILE_ID: '' });
    if (req.fileId) await sb.from('files').update({ status: 'DELETED' }).eq('file_id', cleanSingleLine(req.fileId, 64));
    return {
      removed: true,
      removedFileId: cleanSingleLine(req.fileId, 64) || '',
      updatedLogo: (tt === 'SETTINGS_LOGO' || tt === 'SCHOOL_LOGO')
        ? { available: false, source: 'DEFAULT_EMBEDDED_ASSET', publicLogo: { source: 'DEFAULT_EMBEDDED_ASSET' } }
        : null
    };
  }

  async function fetchAllPaginatedTableRows(sb, tableName, selectCols, opt_eqCol, opt_eqVal) {
    var pageSize = 1000;
    var offset = 0;
    var allRows = [];
    for (var guard = 0; guard < 100; guard++) {
      var q = sb.from(tableName).select(selectCols || '*').range(offset, offset + pageSize - 1);
      if (opt_eqCol !== undefined && opt_eqVal !== undefined) {
        q = q.eq(opt_eqCol, opt_eqVal);
      }
      var res = await q;
      if (res && res.error) {
        throw pbError(
          'ERR_ORPHAN_SCAN_ABORTED',
          'Aborted orphan file scan because reference query on "' + tableName + '" failed: ' + (res.error.message || 'Database error.')
        );
      }
      var batch = Array.isArray(res && res.data) ? res.data : [];
      for (var i = 0; i < batch.length; i++) allRows.push(batch[i]);
      if (batch.length < pageSize) break;
      offset += pageSize;
    }
    return allRows;
  }

  async function moveDriveFileToTrashSafe(driveFileId) {
    if (!driveFileId) return { ok: true, skipped: true };
    if (!global.PB_DRIVE || typeof global.PB_DRIVE.fetchDriveOAuthToken !== 'function') {
      throw pbError('ERR_DRIVE_UNAVAILABLE', 'Google Drive OAuth helper is unavailable.');
    }
    var url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(driveFileId) + '?supportsAllDrives=true';
    var attemptTrash = async function (forceRefresh) {
      var tok = await global.PB_DRIVE.fetchDriveOAuthToken(Boolean(forceRefresh));
      return await fetch(url, {
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer ' + tok,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ trashed: true })
      });
    };
    var resp = await attemptTrash(false);
    if (resp.status === 401) {
      resp = await attemptTrash(true);
    }
    if (resp.status === 404) {
      return { ok: true, alreadyGone: true };
    }
    if (!resp.ok) {
      var errTxt = '';
      try { errTxt = await resp.text(); } catch (_eTxt) {}
      throw pbError('ERR_DRIVE_TRASH_FAILED', 'Drive API returned HTTP ' + resp.status + (errTxt ? ': ' + errTxt.slice(0, 140) : ''));
    }
    return { ok: true };
  }

  async function handleAdminCleanupOrphanFiles(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var isDryRun = req.dryRun !== undefined
      ? (req.dryRun !== false)
      : (String(req.mode || 'DRY_RUN').toUpperCase() !== 'EXECUTE');
    var minAgeMin = Math.max(60, Math.min(43200, Number(req.minAgeMinutes) || 1440));
    var graceMs = minAgeMin * 60000;
    var sb = getSupabase();

    // 1. Fetch ALL ACTIVE file registry rows via paginated queries (never capped at 500)
    var activeFiles = await fetchAllPaginatedTableRows(
      sb,
      'files',
      'file_id,drive_file_id,original_filename,purpose,size_bytes,created_at_utc,status',
      'status',
      'ACTIVE'
    );

    // 2. Exhaustive reference scan across every table that can hold a fil_... reference.
    // Safety Guard: ANY failed table query aborts immediately so referenced files are NEVER misclassified.
    var refTables = [
      'settings',
      'billing_settings',
      'courses',
      'sections',
      'cards',
      'assessments',
      'exam_sets',
      'question_versions',
      'question_options',
      'shared_stimuli',
      'payments',
      'invoices'
    ];
    var tableResults = await Promise.all(
      refTables.map(function (tbl) {
        return fetchAllPaginatedTableRows(sb, tbl, '*');
      })
    );

    var referencedFileIds = {};
    var fileIdRe = /fil_[A-Za-z0-9_-]{4,64}/g;
    for (var t = 0; t < tableResults.length; t++) {
      var serialized = JSON.stringify(tableResults[t] || []);
      var matches = serialized.match(fileIdRe);
      if (matches) {
        for (var m = 0; m < matches.length; m++) {
          referencedFileIds[matches[m]] = true;
        }
      }
    }

    // 3. Classify every ACTIVE file conservatively (24h grace window)
    var nowMs = Date.now();
    var referencedCount = 0;
    var graceProtectedCount = 0;
    var eligibleOrphans = [];
    var totalOrphanBytes = 0;

    for (var f = 0; f < activeFiles.length; f++) {
      var row = activeFiles[f];
      var fid = cleanSingleLine(row.file_id, 64);
      if (!fid) continue;
      if (referencedFileIds[fid]) {
        referencedCount += 1;
        continue;
      }
      var createdMs = row.created_at_utc ? Date.parse(row.created_at_utc) : NaN;
      if (!isFinite(createdMs) || (nowMs - createdMs) < graceMs) {
        graceProtectedCount += 1;
        continue;
      }
      var sz = Math.max(0, Number(row.size_bytes) || 0);
      totalOrphanBytes += sz;
      eligibleOrphans.push({
        fileId: fid,
        driveFileId: cleanSingleLine(row.drive_file_id, 128),
        originalFilename: row.original_filename || fid,
        purpose: row.purpose || 'OTHER',
        sizeBytes: sz,
        createdAtUtc: row.created_at_utc || '',
        createdAtBangkok: row.created_at_utc ? formatBangkokTimestamp(row.created_at_utc) : ''
      });
    }

    // Sort oldest orphans first for clear inspection
    eligibleOrphans.sort(function (a, b) {
      return (Date.parse(a.createdAtUtc || '') || 0) - (Date.parse(b.createdAtUtc || '') || 0);
    });

    if (isDryRun) {
      return {
        dryRun: true,
        scannedTablesCount: refTables.length,
        activeFileCount: activeFiles.length,
        referencedCount: referencedCount,
        graceProtectedCount: graceProtectedCount,
        eligibleOrphanCount: eligibleOrphans.length,
        totalOrphanBytes: totalOrphanBytes,
        eligibleOrphans: eligibleOrphans.map(function (o) {
          return {
            fileId: o.fileId,
            originalFilename: o.originalFilename,
            purpose: o.purpose,
            sizeBytes: o.sizeBytes,
            createdAtUtc: o.createdAtUtc,
            createdAtBangkok: o.createdAtBangkok
          };
        }),
        cleanedCount: 0,
        failedCount: 0
      };
    }

    // 4. Safe Removal: Move to Google Drive Trash (30-day recovery) + mark files.status = 'DELETED'
    var cleanedCount = 0;
    var failedCount = 0;
    var freedBytes = 0;
    var failedDetails = [];

    for (var k = 0; k < eligibleOrphans.length; k++) {
      var orph = eligibleOrphans[k];
      try {
        if (orph.driveFileId) {
          await moveDriveFileToTrashSafe(orph.driveFileId);
        }
        throwIfPgErr(
          await sb.from('files').update({ status: 'DELETED' }).eq('file_id', orph.fileId),
          'Mark orphan file deleted'
        );
        cleanedCount += 1;
        freedBytes += orph.sizeBytes;
      } catch (errClean) {
        failedCount += 1;
        failedDetails.push({
          fileId: orph.fileId,
          originalFilename: orph.originalFilename,
          error: (errClean && errClean.message) || 'Cleanup failed'
        });
      }
    }

    await writeAuditEvent(ses.userId, 'ADMIN', 'ADMIN_ORPHAN_FILES_CLEANED', 'FileStorage', 'ORPHAN_CLEANUP', {
      scannedTablesCount: refTables.length,
      activeFileCount: activeFiles.length,
      referencedCount: referencedCount,
      graceProtectedCount: graceProtectedCount,
      eligibleOrphanCount: eligibleOrphans.length,
      cleanedCount: cleanedCount,
      failedCount: failedCount,
      freedBytes: freedBytes
    });

    return {
      dryRun: false,
      scannedTablesCount: refTables.length,
      activeFileCount: Math.max(0, activeFiles.length - cleanedCount),
      referencedCount: referencedCount,
      graceProtectedCount: graceProtectedCount,
      eligibleOrphanCount: failedCount,
      totalOrphanBytes: Math.max(0, totalOrphanBytes - freedBytes),
      freedBytes: freedBytes,
      cleanedCount: cleanedCount,
      failedCount: failedCount,
      failedDetails: failedDetails,
      eligibleOrphans: []
    };
  }

  async function runWithBoundedConcurrency(items, maxWorkers, workerFn) {
    var list = Array.isArray(items) ? items : [];
    if (list.length === 0) return;
    var limit = Math.max(1, Math.min(maxWorkers || 4, list.length));
    var cursor = 0;
    var runners = [];
    for (var w = 0; w < limit; w++) {
      runners.push((async function () {
        while (cursor < list.length) {
          var idx = cursor++;
          await workerFn(list[idx], idx);
        }
      })());
    }
    await Promise.all(runners);
  }

  async function handleAdminOrganizeDriveFiles(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['ADMIN']);
    if (!global.PB_DRIVE || typeof global.PB_DRIVE.getRootFolderId !== 'function') {
      throw pbError('ERR_CONFIG_MISSING', 'PB_DRIVE helper module is not loaded.');
    }
    var rootFolderId = global.PB_DRIVE.getRootFolderId();
    if (!rootFolderId) {
      throw pbError('ERR_CONFIG_MISSING', 'GOOGLE_DRIVE_FOLDER_ID is not configured.');
    }

    var req = payload && typeof payload === 'object' ? payload : {};
    var isDryRun = req.dryRun !== undefined
      ? Boolean(req.dryRun)
      : String(req.mode || 'DRY_RUN').trim().toUpperCase() !== 'EXECUTE';
    var rawBatchSize = parseInt(req.batchSize, 10);
    var batchSize = isFinite(rawBatchSize) ? Math.max(1, Math.min(100, rawBatchSize)) : 50;
    var includePaymentSlips = Boolean(req.includePaymentSlips);

    var sb = getSupabase();
    var fetched = await Promise.all([
      fetchAllPaginatedTableRows(
        sb,
        'files',
        'file_id,drive_file_id,original_filename,purpose,course_id,mime_type,size_bytes,created_at_utc,status',
        'status',
        'ACTIVE'
      ),
      fetchAllPaginatedTableRows(sb, 'courses', 'course_id,course_code,title'),
      fetchAllPaginatedTableRows(sb, 'exam_sets', '*'),
      fetchAllPaginatedTableRows(sb, 'cards', '*')
    ]);

    var activeFiles = fetched[0] || [];
    var courseRows = fetched[1] || [];
    var examRows = fetched[2] || [];
    var cardRows = fetched[3] || [];

    var courseMap = {};
    courseRows.forEach(function (c) {
      if (c && c.course_id) {
        courseMap[c.course_id] = { courseCode: c.course_code || '', title: c.title || '' };
      }
    });

    var filRx = /\bfil_[A-Za-z0-9_-]{8,64}\b/g;
    var examReferencedFileIds = {};
    examRows.forEach(function (ex) {
      if (!ex) return;
      var blob = JSON.stringify(ex);
      var m;
      filRx.lastIndex = 0;
      while ((m = filRx.exec(blob)) !== null) {
        examReferencedFileIds[m[0]] = true;
      }
    });

    var inferredCourseByFileId = {};
    cardRows.forEach(function (crd) {
      if (!crd || !crd.course_id) return;
      var blob = JSON.stringify(crd);
      var m;
      filRx.lastIndex = 0;
      while ((m = filRx.exec(blob)) !== null) {
        if (!inferredCourseByFileId[m[0]]) {
          inferredCourseByFileId[m[0]] = crd.course_id;
        }
      }
    });

    var skippedPaymentSlipsCount = 0;
    var skippedNoDriveIdCount = 0;
    var candidates = [];

    for (var i = 0; i < activeFiles.length; i++) {
      var fRow = activeFiles[i];
      if (!fRow) continue;
      var purpose = String(fRow.purpose || 'FILE').trim().toUpperCase();
      if (purpose === 'PAYMENT_RECEIPT' && !includePaymentSlips) {
        skippedPaymentSlipsCount += 1;
        continue;
      }
      var dFid = String(fRow.drive_file_id || '').trim();
      if (!dFid) {
        skippedNoDriveIdCount += 1;
        continue;
      }
      var effectiveCourseId = String(fRow.course_id || '').trim();
      if (!effectiveCourseId && (purpose === 'PDF_ATTACHMENT' || purpose === 'CARD_IMAGE' || purpose === 'RICHTEXT_IMAGE')) {
        effectiveCourseId = inferredCourseByFileId[fRow.file_id] || '';
      }
      var plan = buildSystematicDrivePlan({
        fileId: fRow.file_id,
        purpose: purpose,
        originalFilename: fRow.original_filename || '',
        mimeType: fRow.mime_type || '',
        createdAtUtc: fRow.created_at_utc || '',
        courseId: effectiveCourseId,
        courseInfo: effectiveCourseId ? (courseMap[effectiveCourseId] || null) : null,
        isExamPdf: Boolean(examReferencedFileIds[fRow.file_id])
      });
      candidates.push({
        fileId: fRow.file_id,
        driveFileId: dFid,
        purpose: purpose,
        originalFilename: fRow.original_filename || '',
        plan: plan
      });
    }

    var token = await global.PB_DRIVE.fetchDriveOAuthToken(false);

    // Resolve existing target folder IDs read-only first (zero folders created during DRY_RUN)
    var uniqueFolderPaths = {};
    candidates.forEach(function (c) {
      uniqueFolderPaths[c.plan.folderPathDisplay] = c.plan.pathSegments;
    });
    var existingFolderIdByPath = {};
    var folderLookupErrorByPath = {};
    var folderPathKeys = Object.keys(uniqueFolderPaths);
    await runWithBoundedConcurrency(folderPathKeys, 4, async function (pathKey) {
      try {
        var found = await global.PB_DRIVE.findDriveSubfolderPathReadOnly(token, rootFolderId, uniqueFolderPaths[pathKey]);
        existingFolderIdByPath[pathKey] = (found && found.exists && found.folderId) ? found.folderId : '';
      } catch (eFld) {
        existingFolderIdByPath[pathKey] = '';
        folderLookupErrorByPath[pathKey] = (eFld && eFld.message) || 'Subfolder lookup failed';
      }
    });

    var alreadyOrganizedCount = 0;
    var missingInDriveCount = 0;
    var lookupFailedCount = 0;
    var lookupFailedDetails = [];
    var plannedChanges = [];

    await runWithBoundedConcurrency(candidates, 4, async function (cand) {
      var fldErr = folderLookupErrorByPath[cand.plan.folderPathDisplay];
      if (fldErr) {
        lookupFailedCount += 1;
        if (lookupFailedDetails.length < 25) {
          lookupFailedDetails.push({
            fileId: cand.fileId,
            driveFileId: cand.driveFileId,
            error: fldErr
          });
        }
        return;
      }
      var meta;
      try {
        meta = await global.PB_DRIVE.getDriveFileMetadataSafe(cand.driveFileId);
      } catch (eMeta) {
        lookupFailedCount += 1;
        if (lookupFailedDetails.length < 25) {
          lookupFailedDetails.push({
            fileId: cand.fileId,
            driveFileId: cand.driveFileId,
            error: (eMeta && eMeta.message) || 'Drive metadata lookup failed'
          });
        }
        return;
      }
      if (!meta || !meta.exists || meta.trashed) {
        missingInDriveCount += 1;
        return;
      }
      var targetFolderId = existingFolderIdByPath[cand.plan.folderPathDisplay] || '';
      var willRename = meta.name !== cand.plan.storageFilename;
      var inExactTargetFolder = Boolean(
        targetFolderId &&
        meta.parents.indexOf(targetFolderId) !== -1 &&
        meta.parents.length === 1
      );
      var willMove = !inExactTargetFolder;

      if (!willRename && !willMove) {
        alreadyOrganizedCount += 1;
        return;
      }
      plannedChanges.push({
        fileId: cand.fileId,
        driveFileId: cand.driveFileId,
        purpose: cand.purpose,
        originalFilename: cand.originalFilename,
        currentName: meta.name,
        targetName: cand.plan.storageFilename,
        targetFolderPath: cand.plan.folderPathDisplay,
        pathSegments: cand.plan.pathSegments,
        willRename: willRename,
        willMove: willMove,
        currentParents: meta.parents
      });
    });

    if (isDryRun) {
      return {
        dryRun: true,
        totalActiveCount: activeFiles.length,
        alreadyOrganizedCount: alreadyOrganizedCount,
        skippedPaymentSlipsCount: skippedPaymentSlipsCount,
        skippedNoDriveIdCount: skippedNoDriveIdCount,
        missingInDriveCount: missingInDriveCount,
        lookupFailedCount: lookupFailedCount,
        lookupFailedDetails: lookupFailedDetails,
        needsActionCount: plannedChanges.length,
        plannedChanges: plannedChanges.map(function (item) {
          return {
            fileId: item.fileId,
            driveFileId: item.driveFileId,
            purpose: item.purpose,
            originalFilename: item.originalFilename,
            currentName: item.currentName,
            targetName: item.targetName,
            targetFolderPath: item.targetFolderPath,
            willRename: item.willRename,
            willMove: item.willMove
          };
        })
      };
    }

    var batch = plannedChanges.slice(0, batchSize);
    var organizedCount = 0;
    var renamedCount = 0;
    var movedCount = 0;
    var failedCount = 0;
    var failedDetails = [];

    await runWithBoundedConcurrency(batch, 3, async function (item) {
      try {
        var ensured = await global.PB_DRIVE.ensureDriveSubfolderPath(token, rootFolderId, item.pathSegments);
        var res = await global.PB_DRIVE.renameAndMoveDriveFileSafe(item.driveFileId, {
          targetName: item.targetName,
          targetFolderId: ensured && ensured.folderId ? ensured.folderId : rootFolderId,
          currentName: item.currentName,
          currentParents: item.currentParents,
          appProperties: {
            pbFileId: item.fileId,
            pbPurpose: item.purpose
          }
        });
        if (res && res.skippedMissing) {
          missingInDriveCount += 1;
        } else if (res && res.alreadyOrganized) {
          alreadyOrganizedCount += 1;
        } else {
          organizedCount += 1;
          if (res && res.renamed) renamedCount += 1;
          if (res && res.moved) movedCount += 1;
        }
      } catch (errOrg) {
        failedCount += 1;
        if (failedDetails.length < 25) {
          failedDetails.push({
            fileId: item.fileId,
            currentName: item.currentName,
            targetFolderPath: item.targetFolderPath,
            error: (errOrg && errOrg.message) || 'Rename/move failed'
          });
        }
      }
      await new Promise(function (resolve) { setTimeout(resolve, 150); });
    });

    await writeAuditEvent(ses.userId, 'ADMIN', 'ADMIN_DRIVE_FILES_ORGANIZED', 'FileStorage', 'DRIVE_ORGANIZER', {
      totalActiveCount: activeFiles.length,
      processedBatchCount: batch.length,
      organizedCount: organizedCount,
      renamedCount: renamedCount,
      movedCount: movedCount,
      remainingCount: Math.max(0, plannedChanges.length - batch.length),
      failedCount: failedCount
    });

    return {
      dryRun: false,
      totalActiveCount: activeFiles.length,
      processedBatchCount: batch.length,
      organizedCount: organizedCount,
      renamedCount: renamedCount,
      movedCount: movedCount,
      alreadyOrganizedCount: alreadyOrganizedCount,
      skippedPaymentSlipsCount: skippedPaymentSlipsCount,
      skippedNoDriveIdCount: skippedNoDriveIdCount,
      missingInDriveCount: missingInDriveCount,
      lookupFailedCount: lookupFailedCount,
      lookupFailedDetails: lookupFailedDetails,
      remainingCount: Math.max(0, plannedChanges.length - batch.length),
      failedCount: failedCount,
      failedDetails: failedDetails
    };
  }

  // ==================== COURSES, SECTIONS, CARDS, ASSESSMENTS & SCORES ====================

  function mapCourseRowToDto(c, secCount, cardCount, enrCount) {
    var sCnt = Number(secCount || 0);
    var cCnt = Number(cardCount || 0);
    var eCnt = Number(enrCount || 0);
    return {
      courseId: c.course_id,
      courseCode: c.course_code,
      title: c.title,
      subtitle: c.subtitle || '',
      coverFileId: c.cover_file_id || '',
      status: c.status,
      sortOrder: Number(c.sort_order || 0),
      objectivesRichText: parseJsonSafe(c.objectives_richtext_json, { schemaVersion: 'pb-richtext-v1', blocks: [] }),
      outcomesRichText: parseJsonSafe(c.outcomes_richtext_json, { schemaVersion: 'pb-richtext-v1', blocks: [] }),
      calendarTag: c.calendar_tag || '',
      assessmentUpdatedAtUtc: c.assessment_updated_at_utc || '',
      assessmentUpdatedAtBangkok: c.assessment_updated_at_utc ? formatBangkokTimestamp(c.assessment_updated_at_utc) : '',
      readingUpdatedAtUtc: c.reading_updated_at_utc || '',
      readingUpdatedAtBangkok: c.reading_updated_at_utc ? formatBangkokTimestamp(c.reading_updated_at_utc) : '',
      sectionCount: sCnt,
      sectionsCount: sCnt,
      cardCount: cCnt,
      cardsCount: cCnt,
      activeEnrollmentCount: eCnt,
      enrollmentsCount: eCnt,
      createdAtUtc: c.created_at_utc,
      updatedAtUtc: c.updated_at_utc,
      updatedAtBangkok: formatBangkokTimestamp(c.updated_at_utc),
      version: Number(c.version || 1)
    };
  }

  function mapAssessmentRowToDto(a) {
    return {
      assessmentId: a.assessment_id,
      title: a.title,
      descriptionRichText: parseJsonSafe(a.description_richtext_json, { schemaVersion: 'pb-richtext-v1', blocks: [] }),
      externalUrl: a.external_url || '',
      pdfFileId: a.pdf_file_id || '',
      status: a.status,
      isArchived: a.status === 'ARCHIVED',
      createdAtUtc: a.created_at_utc,
      updatedAtUtc: a.updated_at_utc,
      version: Number(a.version || 1)
    };
  }

  function mapCardRowToDto(crd, asmMap, filesMap) {
    var contentDoc = parseJsonSafe(crd.content_richtext_json, { schemaVersion: 'pb-richtext-v1', blocks: [] });
    var linkedAsm = crd.assessment_id && asmMap[crd.assessment_id] ? mapAssessmentRowToDto(asmMap[crd.assessment_id]) : null;
    var extractedPdfs = [];
    if (contentDoc && Array.isArray(contentDoc.blocks)) {
      contentDoc.blocks.forEach(function (blk) {
        if (blk && blk.type === 'pdf_attachment' && blk.fileId) {
          extractedPdfs.push({
            fileId: blk.fileId,
            title: blk.title || 'Course PDF Handout',
            allowDownload: blk.allowDownload !== false,
            meta: filesMap[blk.fileId] ? mapFileRowToDto(filesMap[blk.fileId]) : null
          });
        }
      });
    }
    return {
      cardId: crd.card_id,
      courseId: crd.course_id,
      sectionId: crd.section_id,
      cardType: crd.card_type,
      title: crd.title,
      subtitle: crd.subtitle || '',
      imageFileId: crd.image_file_id || '',
      imageCaption: crd.image_caption || '',
      contentRichText: contentDoc,
      extractedPdfs: extractedPdfs,
      recordingUrl: crd.recording_url || '',
      recordingUploadedAtUtc: crd.recording_uploaded_at_utc || '',
      assessmentId: crd.assessment_id || '',
      linkedAssessment: linkedAsm,
      assessmentArchivedWarning: Boolean(linkedAsm && linkedAsm.status === 'ARCHIVED'),
      status: crd.status,
      sortOrder: Number(crd.sort_order || 0),
      createdAtUtc: crd.created_at_utc,
      updatedAtUtc: crd.updated_at_utc,
      updatedAtBangkok: formatBangkokTimestamp(crd.updated_at_utc),
      version: Number(crd.version || 1)
    };
  }

  async function handleAdminListCourses(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var sb = getSupabase();
    var all = await Promise.all([
      sb.from('courses').select('*').order('sort_order', { ascending: true }).order('created_at_utc', { ascending: false }),
      sb.from('sections').select('section_id,course_id,status'),
      sb.from('cards').select('card_id,course_id,status'),
      sb.from('enrollments').select('enrollment_id,course_id,user_id,status'),
      sb.from('assessments').select('*').order('created_at_utc', { ascending: false })
    ]);
    var coursesRows = throwIfPgErr(all[0], 'List courses') || [];
    var secRows = throwIfPgErr(all[1]) || [];
    var cardRows = throwIfPgErr(all[2]) || [];
    var enrRows = throwIfPgErr(all[3]) || [];
    var asmRows = throwIfPgErr(all[4]) || [];

    var secCnt = {}, cardCnt = {}, enrCnt = {}, enrUserIds = {};
    secRows.forEach(function (s) { if (s.status !== 'ARCHIVED') secCnt[s.course_id] = (secCnt[s.course_id] || 0) + 1; });
    cardRows.forEach(function (c) { if (c.status !== 'ARCHIVED') cardCnt[c.course_id] = (cardCnt[c.course_id] || 0) + 1; });
    enrRows.forEach(function (e) {
      if (e.status === 'ACTIVE') {
        enrCnt[e.course_id] = (enrCnt[e.course_id] || 0) + 1;
        if (!enrUserIds[e.course_id]) enrUserIds[e.course_id] = [];
        enrUserIds[e.course_id].push(e.user_id);
      }
    });

    var statusFilter = String(req.statusFilter || 'ALL').trim().toUpperCase();
    var kw = String(req.searchQuery || '').trim().toLowerCase();
    var dtos = coursesRows
      .filter(function (c) {
        if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
        if (kw && (c.course_code + ' ' + c.title + ' ' + (c.subtitle || '')).toLowerCase().indexOf(kw) === -1) return false;
        return true;
      })
      .map(function (c) {
        var dto = mapCourseRowToDto(c, secCnt[c.course_id], cardCnt[c.course_id], enrCnt[c.course_id]);
        dto.enrolledUserIds = enrUserIds[c.course_id] || [];
        return dto;
      });

    return {
      courses: dtos,
      assessments: asmRows.map(mapAssessmentRowToDto),
      gradingPolicyNotice: 'Assessment links can point to external forms or native Portal Exam Studio exams.'
    };
  }

  async function handleAdminGetCourseEditorDetail(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var courseId = cleanSingleLine(payload && payload.courseId, 64);
    if (!courseId) throw pbError('ERR_VALIDATION_FAILED', 'courseId is required.');
    var sb = getSupabase();
    var all = await Promise.all([
      sb.from('courses').select('*').eq('course_id', courseId).maybeSingle(),
      sb.from('sections').select('*').eq('course_id', courseId).order('sort_order', { ascending: true }),
      sb.from('cards').select('*').eq('course_id', courseId).order('sort_order', { ascending: true }),
      sb.from('assessments').select('*'),
      sb.from('files').select('*').eq('status', 'ACTIVE'),
      sb.from('enrollments').select('*').eq('course_id', courseId).eq('status', 'ACTIVE'),
      sb.rpc('pb_admin_list_users', { p_session_token: sessionToken, p_limit: 500 })
    ]);
    var cRow = throwIfPgErr(all[0], 'Load course detail');
    if (!cRow) throw pbError('ERR_NOT_FOUND', 'Course not found.');
    var secs = throwIfPgErr(all[1]) || [];
    var cards = throwIfPgErr(all[2]) || [];
    var asms = throwIfPgErr(all[3]) || [];
    var files = throwIfPgErr(all[4]) || [];
    var enrs = throwIfPgErr(all[5]) || [];
    var usersData = unwrapRpcResult(all[6]) || {};
    var usersById = {};
    (Array.isArray(usersData.users) ? usersData.users : []).forEach(function (u) {
      if (u && u.userId) usersById[u.userId] = u;
    });

    var asmMap = {};
    asms.forEach(function (a) { asmMap[a.assessment_id] = a; });
    var filesMap = {};
    files.forEach(function (f) { filesMap[f.file_id] = f; });
    var cardsBySec = {};
    cards.forEach(function (crd) {
      if (!cardsBySec[crd.section_id]) cardsBySec[crd.section_id] = [];
      cardsBySec[crd.section_id].push(mapCardRowToDto(crd, asmMap, filesMap));
    });

    var sectionDtos = secs.map(function (s) {
      var secCards = cardsBySec[s.section_id] || [];
      var secTypeUpper = String(s.section_type || '').toUpperCase();
      var isDefSec = Boolean(
        s.is_default_section ||
        s.is_default ||
        secTypeUpper === 'ASSESSMENT' ||
        secTypeUpper === 'READING' ||
        secTypeUpper === 'RECORDING'
      );
      return {
        sectionId: s.section_id,
        courseId: s.course_id,
        sectionType: s.section_type,
        isDefaultSection: isDefSec,
        title: s.title,
        status: s.status,
        sortOrder: Number(s.sort_order || 0),
        updatedAtUtc: s.updated_at_utc,
        version: Number(s.version || 1),
        canHardDelete: secCards.length === 0,
        cards: secCards
      };
    });

    var enrolledStudents = enrs
      .map(function (e) {
        var u = usersById[e.user_id];
        return {
          userId: e.user_id,
          username: u ? u.username : e.user_id,
          userStatus: u ? u.status || 'ACTIVE' : 'ACTIVE',
          fullName: u ? u.fullName || u.username : e.user_id,
          email: u ? u.email || '' : '',
          assignedAtUtc: e.created_at_utc || e.updated_at_utc || '',
          assignedAtBangkok: (e.created_at_utc || e.updated_at_utc)
            ? formatBangkokTimestamp(e.created_at_utc || e.updated_at_utc)
            : ''
        };
      })
      .filter(function (st) {
        var u = usersById[st.userId];
        return !u || u.role === 'STUDENT';
      });

    var asmDtos = asms.map(mapAssessmentRowToDto);
    return {
      course: mapCourseRowToDto(cRow, secs.length, cards.length, enrolledStudents.length || enrs.length),
      sections: sectionDtos,
      assessments: asmDtos,
      assessmentsLibrary: asmDtos,
      enrolledUserIds: enrs.map(function (e) { return e.user_id; }),
      enrolledStudents: enrolledStudents
    };
  }

  async function handleAdminSaveCourse(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var sb = getSupabase();
    var nowIso = nowUtcIso();
    var courseId = cleanSingleLine(req.courseId, 64);
    var courseCode = cleanSingleLine(req.courseCode, 40).toUpperCase();
    var title = cleanSingleLine(req.title, 160);
    if (!courseCode || !title) throw pbError('ERR_VALIDATION_FAILED', 'Course code and title are required.');

    var objDoc = normalizeRichTextDoc(req.objectivesRichText, 'objectivesRichText', 'Objectives', false).doc;
    var outDoc = normalizeRichTextDoc(req.outcomesRichText, 'outcomesRichText', 'Outcomes', false).doc;
    var row = {
      course_id: courseId || genId('crs_'),
      course_code: courseCode,
      title: title,
      subtitle: cleanSingleLine(req.subtitle, 240),
      cover_file_id: cleanSingleLine(req.coverFileId, 64),
      status: String(req.status || 'PUBLISHED').toUpperCase(),
      sort_order: Number(req.sortOrder || 10),
      objectives_richtext_json: objDoc,
      outcomes_richtext_json: outDoc,
      calendar_tag: cleanSingleLine(req.calendarTag, 60),
      updated_at_utc: nowIso
    };
    var savedCourseId = courseId;
    if (!courseId) {
      row.created_at_utc = nowIso;
      row.version = 1;
      var created = throwIfPgErr(await sb.from('courses').insert(row).select('*').single(), 'Create course');
      savedCourseId = created.course_id;
      // Seed 3 standard sections
      await sb.from('sections').insert([
        { section_id: genId('sec_'), course_id: savedCourseId, section_type: 'ASSESSMENT', title: 'Assessments & Quizzes', status: 'PUBLISHED', sort_order: 10, updated_at_utc: nowIso, version: 1 },
        { section_id: genId('sec_'), course_id: savedCourseId, section_type: 'READING', title: 'Reading Materials & PDFs', status: 'PUBLISHED', sort_order: 20, updated_at_utc: nowIso, version: 1 },
        { section_id: genId('sec_'), course_id: savedCourseId, section_type: 'RECORDING', title: 'Recorded Lessons', status: 'PUBLISHED', sort_order: 30, updated_at_utc: nowIso, version: 1 }
      ]);
    } else {
      var cur = throwIfPgErr(await sb.from('courses').select('version').eq('course_id', courseId).single());
      row.version = Number(cur.version || 1) + 1;
      throwIfPgErr(await sb.from('courses').update(row).eq('course_id', courseId), 'Update course');
    }

    if (Array.isArray(req.enrolledUserIds)) {
      unwrapRpcResult(await sb.rpc('pb_admin_set_course_enrollments', {
        p_session_token: sessionToken,
        p_course_id: savedCourseId,
        p_user_ids: req.enrolledUserIds
      }));
    }

    return await handleAdminGetCourseEditorDetail({ courseId: savedCourseId }, sessionToken);
  }

  async function handleAdminDeleteCourse(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var courseId = cleanSingleLine(payload && payload.courseId, 64);
    if (!courseId) throw pbError('ERR_VALIDATION_FAILED', 'courseId is required.');
    var sb = getSupabase();
    throwIfPgErr(await sb.from('assessment_scores').delete().eq('course_id', courseId), 'Delete course scores');
    throwIfPgErr(await sb.from('calendar_events').delete().eq('course_id', courseId), 'Delete course calendar events');
    throwIfPgErr(await sb.from('exam_sets').update({ course_id: '', updated_at_utc: nowUtcIso() }).eq('course_id', courseId), 'Detach course exam sets');
    throwIfPgErr(await sb.from('courses').delete().eq('course_id', courseId), 'Delete course');
    return await handleAdminListCourses({}, sessionToken);
  }

  async function handleAdminSaveSection(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var sb = getSupabase();
    var nowIso = nowUtcIso();
    var secId = cleanSingleLine(req.sectionId, 64);
    var row = {
      section_id: secId || genId('sec_'),
      course_id: cleanSingleLine(req.courseId, 64),
      section_type: String(req.sectionType || 'CUSTOM').toUpperCase(),
      title: cleanSingleLine(req.title, 160),
      status: String(req.status || 'PUBLISHED').toUpperCase(),
      sort_order: Number(req.sortOrder || 40),
      updated_at_utc: nowIso
    };
    if (!secId) {
      row.version = 1;
      throwIfPgErr(await sb.from('sections').insert(row), 'Create section');
    } else {
      throwIfPgErr(await sb.from('sections').update(row).eq('section_id', secId), 'Update section');
    }
    return await handleAdminGetCourseEditorDetail({ courseId: row.course_id }, sessionToken);
  }

  async function handleAdminReorderSections(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    var orderIds = Array.isArray(req.orderedSectionIds) ? req.orderedSectionIds : [];
    for (var i = 0; i < orderIds.length; i++) {
      await sb.from('sections').update({ sort_order: (i + 1) * 10, updated_at_utc: nowUtcIso() }).eq('section_id', orderIds[i]);
    }
    return await handleAdminGetCourseEditorDetail({ courseId: req.courseId }, sessionToken);
  }

  async function handleAdminRemoveSection(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    if (req.mode === 'DELETE' || req.hardDelete) {
      throwIfPgErr(await sb.from('sections').delete().eq('section_id', cleanSingleLine(req.sectionId, 64)), 'Delete section');
    } else {
      throwIfPgErr(await sb.from('sections').update({ status: 'ARCHIVED', updated_at_utc: nowUtcIso() }).eq('section_id', cleanSingleLine(req.sectionId, 64)));
    }
    return await handleAdminGetCourseEditorDetail({ courseId: req.courseId }, sessionToken);
  }

  async function handleAdminSaveCard(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var sb = getSupabase();
    var nowIso = nowUtcIso();
    var cardId = cleanSingleLine(req.cardId, 64);
    var doc = normalizeRichTextDoc(req.contentRichText, 'contentRichText', 'Card content', false).doc;
    var row = {
      card_id: cardId || genId('crd_'),
      course_id: cleanSingleLine(req.courseId, 64),
      section_id: cleanSingleLine(req.sectionId, 64),
      card_type: String(req.cardType || 'READING_CARD').toUpperCase(),
      title: cleanSingleLine(req.title, 160),
      subtitle: cleanSingleLine(req.subtitle, 240),
      image_file_id: cleanSingleLine(req.imageFileId, 64),
      image_caption: cleanSingleLine(req.imageCaption, 240),
      content_richtext_json: doc,
      recording_url: cleanSingleLine(req.recordingUrl, 500),
      recording_uploaded_at_utc: cleanSingleLine(req.recordingUploadedAtUtc || req.recordingUploadedDate, 64),
      assessment_id: cleanSingleLine(req.assessmentId, 64),
      status: String(req.status || 'PUBLISHED').toUpperCase(),
      sort_order: Number(req.sortOrder || 10),
      updated_at_utc: nowIso
    };
    if (!cardId) {
      row.created_at_utc = nowIso;
      row.version = 1;
      throwIfPgErr(await sb.from('cards').insert(row), 'Create card');
    } else {
      throwIfPgErr(await sb.from('cards').update(row).eq('card_id', cardId), 'Update card');
    }
    return await handleAdminGetCourseEditorDetail({ courseId: row.course_id }, sessionToken);
  }

  async function handleAdminReorderCards(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    var ids = Array.isArray(req.orderedCardIds) ? req.orderedCardIds : [];
    for (var i = 0; i < ids.length; i++) {
      await sb.from('cards').update({ sort_order: (i + 1) * 10, updated_at_utc: nowUtcIso() }).eq('card_id', ids[i]);
    }
    return await handleAdminGetCourseEditorDetail({ courseId: req.courseId }, sessionToken);
  }

  async function handleAdminRemoveCard(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    if (req.mode === 'DELETE' || req.hardDelete) {
      throwIfPgErr(await sb.from('cards').delete().eq('card_id', cleanSingleLine(req.cardId, 64)), 'Delete card');
    } else {
      throwIfPgErr(await sb.from('cards').update({ status: 'ARCHIVED', updated_at_utc: nowUtcIso() }).eq('card_id', cleanSingleLine(req.cardId, 64)));
    }
    return await handleAdminGetCourseEditorDetail({ courseId: req.courseId }, sessionToken);
  }

  async function handleAdminSaveAssessment(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    var nowIso = nowUtcIso();
    var asmId = cleanSingleLine(req.assessmentId, 64);
    var descDoc = normalizeRichTextDoc(req.descriptionRichText, 'descriptionRichText', 'Description', false).doc;
    var row = {
      assessment_id: asmId || genId('asm_'),
      title: cleanSingleLine(req.title, 160),
      description_richtext_json: descDoc,
      external_url: cleanSingleLine(req.externalUrl, 500),
      pdf_file_id: cleanSingleLine(req.pdfFileId, 64),
      status: String(req.status || 'ACTIVE').toUpperCase(),
      updated_at_utc: nowIso
    };
    if (!asmId) {
      row.created_at_utc = nowIso;
      row.version = 1;
      throwIfPgErr(await sb.from('assessments').insert(row), 'Create assessment');
    } else {
      throwIfPgErr(await sb.from('assessments').update(row).eq('assessment_id', asmId), 'Update assessment');
    }
    var listRes = await handleAdminListCourses({}, sessionToken);
    return { assessment: mapAssessmentRowToDto(row), assessments: listRes.assessments };
  }

  async function handleStudentGetCourseDetail(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['STUDENT', 'ADMIN']);
    var courseId = cleanSingleLine(payload && payload.courseId, 64);
    if (!courseId) throw pbError('ERR_VALIDATION_FAILED', 'courseId is required.');
    var sb = getSupabase();
    var cRow = throwIfPgErr(await sb.from('courses').select('*').eq('course_id', courseId).maybeSingle());
    if (!cRow) throw pbError('ERR_NOT_FOUND', 'Requested course was not found.');

    if (ses.role !== 'ADMIN') {
      var enr = throwIfPgErr(await sb.from('enrollments').select('*').eq('user_id', ses.userId).eq('course_id', courseId).eq('status', 'ACTIVE').maybeSingle());
      if (!enr) throw pbError('ERR_FORBIDDEN_RESOURCE', 'Access denied: Active enrollment is required for this course.');
      if (cRow.status !== 'PUBLISHED') throw pbError('ERR_FORBIDDEN_RESOURCE', 'This course is not published yet.');
    }

    var all = await Promise.all([
      sb.from('sections').select('*').eq('course_id', courseId).eq('status', 'PUBLISHED').order('sort_order', { ascending: true }),
      sb.from('cards').select('*').eq('course_id', courseId).eq('status', 'PUBLISHED').order('sort_order', { ascending: true }),
      sb.from('assessments').select('*'),
      sb.from('files').select('*').eq('status', 'ACTIVE'),
      sb.from('assessment_scores').select('*').eq('student_user_id', ses.userId).eq('course_id', courseId).eq('status', 'PUBLISHED').order('updated_at_utc', { ascending: false }),
      sb.rpc('pb_student_list_accessible_exam_sets', { p_session_token: sessionToken, p_exam_set_id: null, p_course_id: courseId })
    ]);
    var secs = throwIfPgErr(all[0]) || [];
    var cards = throwIfPgErr(all[1]) || [];
    var asms = throwIfPgErr(all[2]) || [];
    var files = throwIfPgErr(all[3]) || [];
    var scoreRows = throwIfPgErr(all[4]) || [];
    var pubExamRpc = (all[5] && !all[5].error && all[5].data && all[5].data.ok && all[5].data.data) ? all[5].data.data.examSets : [];
    var pubExamRows = Array.isArray(pubExamRpc) ? pubExamRpc : [];
    var asmMap = {}, filesMap = {}, cardsBySec = {};
    asms.forEach(function (a) { asmMap[a.assessment_id] = a; });
    files.forEach(function (f) { filesMap[f.file_id] = f; });
    cards.forEach(function (crd) {
      if (!cardsBySec[crd.section_id]) cardsBySec[crd.section_id] = [];
      cardsBySec[crd.section_id].push(mapCardRowToDto(crd, asmMap, filesMap));
    });
    var crsMapSingle = {};
    crsMapSingle[cRow.course_id] = cRow;
    var courseDto = mapCourseRowToDto(cRow, secs.length, cards.length, 0);
    courseDto.publishedExamCount = pubExamRows.length;

    return {
      course: courseDto,
      publishedExamCount: pubExamRows.length,
      sections: secs.map(function (s) {
        var secTypeUpper = String(s.section_type || '').toUpperCase();
        var isDefSec = Boolean(
          s.is_default_section ||
          s.is_default ||
          secTypeUpper === 'ASSESSMENT' ||
          secTypeUpper === 'READING' ||
          secTypeUpper === 'RECORDING'
        );
        return {
          sectionId: s.section_id,
          sectionType: s.section_type,
          isDefaultSection: isDefSec,
          title: s.title,
          sortOrder: Number(s.sort_order || 0),
          updatedAtUtc: s.updated_at_utc || '',
          updatedAtBangkok: s.updated_at_utc ? formatBangkokTimestamp(s.updated_at_utc) : '',
          cards: cardsBySec[s.section_id] || []
        };
      }),
      publishedScores: scoreRows.map(function (r) { return mapAssessmentScoreRowDto(r, crsMapSingle, asmMap); }),
      accessControlNotice: 'Enrollment verified.',
      isAdminPreview: ses.role === 'ADMIN'
    };
  }

  function mapAssessmentScoreRowDto(r, crsMap, asmMap, userMap) {
    var maxP = Number(r.max_points || 0);
    var scP = Number(r.score_points || 0);
    var pct = maxP > 0 ? Math.round((scP * 1000) / maxP) / 10 : 0;
    var c = crsMap ? crsMap[r.course_id] : null;
    var a = asmMap ? asmMap[r.assessment_id] : null;
    var u = userMap ? userMap[r.student_user_id] : null;
    return {
      scoreId: r.score_id,
      courseId: r.course_id,
      courseCode: c ? c.course_code : '',
      courseTitle: c ? c.title : '',
      assessmentId: r.assessment_id,
      assessmentTitle: a ? a.title : r.assessment_id,
      studentUserId: r.student_user_id,
      studentUsername: u ? (u.username || '') : '',
      studentFullName: u ? (u.fullName || '') : '',
      scorePoints: scP,
      maxPoints: maxP,
      percentageFormatted: pct.toFixed(1) + '%',
      feedbackText: r.feedback_text || '',
      status: r.status,
      publishedAtBangkok: r.published_at_utc ? formatBangkokTimestamp(r.published_at_utc) : '',
      version: Number(r.version || 1)
    };
  }

  async function handleListAssessmentScores(payload, sessionToken, isAdminView) {
    var ses = await requireSession(sessionToken, isAdminView ? ['ADMIN'] : ['STUDENT', 'ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    var q = sb.from('assessment_scores').select('*').order('updated_at_utc', { ascending: false });
    if (!isAdminView) q = q.eq('student_user_id', ses.userId).eq('status', 'PUBLISHED');
    if (req.courseId) q = q.eq('course_id', req.courseId);
    if (req.status && isAdminView && req.status !== 'ALL') q = q.eq('status', req.status);

    var queries = [
      q,
      sb.from('courses').select('course_id,course_code,title'),
      sb.from('assessments').select('assessment_id,title')
    ];
    if (isAdminView) {
      queries.push(sb.rpc('pb_admin_list_users', { p_session_token: sessionToken, p_limit: 500 }));
    }
    var all = await Promise.all(queries);
    var rows = throwIfPgErr(all[0]) || [];
    var crsMap = {}, asmMap = {}, userMap = {};
    (throwIfPgErr(all[1]) || []).forEach(function (c) { crsMap[c.course_id] = c; });
    (throwIfPgErr(all[2]) || []).forEach(function (a) { asmMap[a.assessment_id] = a; });
    if (isAdminView && all[3]) {
      try {
        ((unwrapRpcResult(all[3]) || {}).users || []).forEach(function (u) { userMap[u.userId] = u; });
      } catch (_eScoreUsers) {}
    }

    var scores = rows.map(function (r) {
      return mapAssessmentScoreRowDto(r, crsMap, asmMap, userMap);
    });
    return { scores: scores };
  }

  async function handleAdminSaveAssessmentScore(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    var nowIso = nowUtcIso();
    var id = cleanSingleLine(req.scoreId, 64);
    var status = String(req.status || 'PUBLISHED').toUpperCase();
    var row = {
      score_id: id || genId('scr_'),
      course_id: cleanSingleLine(req.courseId, 64),
      assessment_id: cleanSingleLine(req.assessmentId, 64),
      student_user_id: cleanSingleLine(req.studentUserId, 64),
      score_points: Number(req.scorePoints || 0),
      max_points: Number(req.maxPoints || 100),
      feedback_text: cleanSingleLine(req.feedbackText, 2000),
      status: status,
      published_at_utc: status === 'PUBLISHED' ? nowIso : null,
      updated_by_user_id: ses.userId,
      updated_at_utc: nowIso
    };
    if (!id) {
      row.created_at_utc = nowIso;
      row.version = 1;
      throwIfPgErr(await sb.from('assessment_scores').insert(row), 'Save assessment score');
    } else {
      throwIfPgErr(await sb.from('assessment_scores').update(row).eq('score_id', id), 'Update assessment score');
    }
    return await handleListAssessmentScores({}, sessionToken, true);
  }

  // ==================== PROMPTPAY QR & BILLING / INVOICES / PAYMENTS ====================

  function formatSatangToThb(satang) {
    return global.PBUtils.formatSatangToThb(satang, { numericOnly: true });
  }

  function formatSatangDisplay(satang) {
    return global.PBUtils.formatSatangToThb(satang, { suffix: ' THB' });
  }

  function buildPromptPayPayload(rawTarget, totalSatang) {
    var digits = String(rawTarget || '').replace(/\D+/g, '');
    var subTag = '01';
    var formattedTarget = digits;
    if (digits.length === 10 && digits.indexOf('0') === 0) {
      formattedTarget = '0066' + digits.slice(1);
    } else if (digits.length === 13) {
      subTag = '02';
    } else if (digits.length >= 15) {
      subTag = '03';
    }
    var tlv = global.PBUtils.tlv;
    var merchantAcc = tlv('00', 'A000000677010111') + tlv(subTag, formattedTarget);
    var amtStr = formatSatangToThb(totalSatang);
    var parts = [
      tlv('00', '01'),
      tlv('01', totalSatang > 0 ? '12' : '11'),
      tlv('29', merchantAcc),
      tlv('58', 'TH'),
      tlv('53', '764')
    ];
    if (totalSatang > 0) parts.push(tlv('54', amtStr));
    var body = parts.join('') + '6304';
    var crc = 0xffff;
    for (var i = 0; i < body.length; i++) {
      crc ^= (body.charCodeAt(i) & 0xff) << 8;
      for (var b = 0; b < 8; b++) {
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
    }
    var crcHex = crc.toString(16).toUpperCase().padStart(4, '0');
    return { payload: body + crcHex, crcHex: crcHex, amountThb: amtStr };
  }

  async function buildRecipientDetailsFromSettings() {
    var sb = getSupabase();
    var allRes = await Promise.all([
      sb.from('billing_settings').select('*').eq('id', 'default').maybeSingle(),
      sb.from('settings').select('setting_key,setting_value')
    ]);
    var bRow = (allRes[0] && allRes[0].data) || null;
    var rows = (allRes[1] && allRes[1].data) || [];
    var s = {};
    rows.forEach(function (r) { s[r.setting_key] = r.setting_value || ''; });

    var rawAcct = (bRow && bRow.account_no) || s.BANK_ACCOUNT_NUMBER || '';
    var digitsAcct = String(rawAcct).replace(/[^0-9]/g, '');
    var formattedAcct = digitsAcct.length === 10
      ? (digitsAcct.slice(0, 3) + '-' + digitsAcct.slice(3, 4) + '-' + digitsAcct.slice(4, 9) + '-' + digitsAcct.slice(9, 10))
      : rawAcct;

    return {
      schoolName: s.SCHOOL_NAME || 'Pattanabhumi Biology',
      bankName: (bRow && bRow.bank_name) || s.BANK_NAME || 'Krungthai Bank',
      bankAccountName: (bRow && bRow.account_name) || s.BANK_ACCOUNT_NAME || '',
      bankAccountNumber: formattedAcct,
      accountNoDigits: digitsAcct || rawAcct,
      promptPayTarget: (bRow && bRow.promptpay_id) || s.PROMPTPAY_ID_DISPLAY || '',
      promptPayId: (bRow && bRow.promptpay_id) || s.PROMPTPAY_ID_DISPLAY || '',
      promptPayQrFileId: s.PROMPTPAY_QR_FILE_ID || '',
      qrCodeUrl: null
    };
  }

  function mapInvoiceItemRowDto(row) {
    var hrs = Number(row.hours || 0);
    var rate = Number(row.hourly_rate || 200);
    var amt = row.amount !== undefined && row.amount !== null ? Number(row.amount) : Math.round(hrs * rate * 100) / 100;
    return {
      id: row.id,
      invoiceId: row.invoice_id,
      sessionNo: row.session_no,
      sessionDate: row.session_date || '',
      timeRange: row.time_range || '',
      note: row.note || '',
      hours: hrs,
      hourlyRate: rate,
      amount: amt,
      sortOrder: Number(row.sort_order || 0)
    };
  }

  function mapInvoiceRowDto(inv, coursesById, opt_itemsByInvoiceId) {
    var amt = Number(inv.amount_satang || 0);
    var c = inv.course_id && coursesById ? coursesById[inv.course_id] : null;
    var st = String(inv.status || 'UNPAID');
    var items = (opt_itemsByInvoiceId && opt_itemsByInvoiceId[inv.invoice_id]) || [];
    var simpleStatus = st === 'PAID'
      ? 'paid'
      : (st === 'AWAITING_VERIFICATION' || st === 'APPROVING')
      ? 'pending'
      : 'unpaid';
    return {
      invoiceId: inv.invoice_id,
      id: inv.invoice_id,
      invoiceNo: Number(inv.invoice_no || 1),
      invoiceYear: Number(inv.invoice_year || 2569),
      userId: inv.user_id,
      studentId: inv.user_id,
      studentDisplayName: inv.student_display_name || '',
      courseId: inv.course_id || '',
      courseCode: c ? c.course_code : '',
      courseTitle: inv.course_name || (c ? c.title : ''),
      courseName: inv.course_name || (c ? c.title : '') || inv.installment_label || '',
      installmentLabel: inv.installment_label,
      amountSatang: amt,
      totalAmount: Number((amt / 100).toFixed(2)),
      amountThb: formatSatangToThb(amt),
      amountThbFormatted: formatSatangDisplay(amt),
      dueDateBkk: inv.due_date_bkk || '',
      dueDate: inv.due_date_bkk || '',
      status: st,
      tuitionStatus: simpleStatus,
      isEligibleUnpaid: st === 'UNPAID' || st === 'REJECTED',
      activePaymentId: inv.active_payment_id || '',
      slipDriveFileId: inv.slip_drive_file_id || '',
      slipDriveUrl: inv.slip_drive_url || '',
      slipFolderName: inv.slip_folder_name || '',
      paidAtUtc: inv.paid_at_utc || '',
      paidAtBangkok: inv.paid_at_utc ? formatBangkokTimestamp(inv.paid_at_utc) : '',
      items: items,
      reservationExpiresAtUtc: inv.reservation_expires_at_utc || '',
      reservationExpiresAtBangkok: inv.reservation_expires_at_utc ? formatBangkokTimestamp(inv.reservation_expires_at_utc) : '',
      lastRejectionReason: inv.last_rejection_reason || '',
      createdAtUtc: inv.created_at_utc,
      createdAtBangkok: formatBangkokTimestamp(inv.created_at_utc),
      updatedAtUtc: inv.updated_at_utc || inv.created_at_utc,
      updatedAtBangkok: formatBangkokTimestamp(inv.updated_at_utc || inv.created_at_utc),
      version: Number(inv.version || 1)
    };
  }

  function mapPaymentRowDto(p, invoicesById, recipientSnap, opt_coursesById, opt_itemsByInvoiceId) {
    var invIds = Array.isArray(p.invoice_ids_json) ? p.invoice_ids_json : parseJsonSafe(p.invoice_ids_json, []);
    var tot = Number(p.total_amount_satang || 0);
    var expectedThb = Math.round((tot / 100) * 100) / 100;
    var verifiedSlips = Array.isArray(p.verified_slips_json) ? p.verified_slips_json : parseJsonSafe(p.verified_slips_json, []);
    if (!Array.isArray(verifiedSlips)) verifiedSlips = [];
    var paidThb = Math.round((Number(p.paid_amount_thb || 0)) * 100) / 100;
    var overpaidThb = Math.round((Number(p.overpaid_amount_thb || 0)) * 100) / 100;
    var remThb = Math.round(Math.max(0, expectedThb - paidThb) * 100) / 100;
    var remSatang = Math.round(remThb * 100);
    var isResumableStatus = p.status === 'PENDING_TRANSFER' || p.status === 'RECEIPT_UPLOADED' || p.status === 'PARTIAL_VERIFIED';
    var expMs = p.expires_at_utc ? Date.parse(p.expires_at_utc) : NaN;
    var remSec = !isNaN(expMs) && expMs > Date.now() && isResumableStatus
      ? Math.max(0, Math.ceil((expMs - Date.now()) / 1000))
      : 0;
    var qrSatang = paidThb > 0 && remSatang > 0 ? remSatang : tot;
    var pp = recipientSnap && recipientSnap.promptPayTarget
      ? buildPromptPayPayload(recipientSnap.promptPayTarget, qrSatang)
      : null;
    var mappedInvs = invIds
      .map(function (id) {
        return invoicesById[id] ? mapInvoiceRowDto(invoicesById[id], opt_coursesById || null, opt_itemsByInvoiceId || null) : null;
      })
      .filter(Boolean);

    return {
      paymentId: p.payment_id,
      userId: p.user_id,
      invoiceIds: invIds,
      invoices: mappedInvs,
      invoiceBreakdown: mappedInvs,
      totalAmountSatang: tot,
      totalAmountThb: formatSatangToThb(tot),
      totalAmountThbFormatted: formatSatangDisplay(tot),
      expectedAmountThb: expectedThb,
      paidAmountThb: paidThb,
      overpaidAmountThb: overpaidThb,
      isOverpaid: overpaidThb > 0.01,
      remainingAmountThb: remThb,
      remainingAmountSatang: remSatang,
      verifiedSlips: verifiedSlips,
      rdcwLastStatus: p.rdcw_last_status || '',
      rdcwLastReason: p.rdcw_last_reason || '',
      method: p.method,
      status: p.status,
      expiresAt: p.expires_at_utc || '',
      expiresAtUtc: p.expires_at_utc || '',
      expiresAtBangkok: p.expires_at_utc ? formatBangkokTimestamp(p.expires_at_utc) : '',
      remainingSeconds: remSec,
      canResume: isResumableStatus,
      receiptFileId: p.receipt_file_id || '',
      hasReceipt: Boolean(p.receipt_file_id),
      recipientSnapshot: recipientSnap || {},
      recipientPromptPayTarget: (recipientSnap && recipientSnap.promptPayTarget) || '',
      recipientBankName: (recipientSnap && recipientSnap.bankName) || '',
      recipientBankAccountNo: (recipientSnap && recipientSnap.bankAccountNumber) || '',
      promptPayQrPayload: pp ? pp.payload : '',
      promptPayEmvCo: pp,
      submittedAtUtc: p.submitted_at_utc || '',
      submittedAtBangkok: p.submitted_at_utc ? formatBangkokTimestamp(p.submitted_at_utc) : '',
      reviewedAtUtc: p.reviewed_at_utc || '',
      reviewedAtBangkok: p.reviewed_at_utc ? formatBangkokTimestamp(p.reviewed_at_utc) : '',
      reviewNote: p.rejection_reason || '',
      rejectionReason: p.rejection_reason || '',
      createdAtUtc: p.created_at_utc,
      createdAtBangkok: formatBangkokTimestamp(p.created_at_utc),
      version: Number(p.version || 1)
    };
  }

  async function loadInvoiceItemsMapForIds(sb, invoiceIds) {
    var out = {};
    if (!Array.isArray(invoiceIds) || invoiceIds.length === 0) return out;
    var res = await sb
      .from('tuition_invoice_items')
      .select('*')
      .in('invoice_id', invoiceIds)
      .order('sort_order', { ascending: true })
      .order('session_no', { ascending: true });
    var rows = (res && res.data) || [];
    rows.forEach(function (r) {
      if (!out[r.invoice_id]) out[r.invoice_id] = [];
      out[r.invoice_id].push(mapInvoiceItemRowDto(r));
    });
    return out;
  }

  async function handlePaymentGetStudentSummary(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['STUDENT', 'ADMIN']);
    var targetUid = ses.role === 'ADMIN' && payload && payload.userId ? payload.userId : ses.userId;
    var sb = getSupabase();
    var all = await Promise.all([
      sb.from('invoices').select('*').eq('user_id', targetUid).order('due_date_bkk', { ascending: true }),
      sb.from('payments').select('*').eq('user_id', targetUid).order('created_at_utc', { ascending: false }),
      sb.from('courses').select('course_id,course_code,title'),
      buildRecipientDetailsFromSettings()
    ]);
    var invRows = throwIfPgErr(all[0], 'Load invoices') || [];
    var payRows = throwIfPgErr(all[1], 'Load payments') || [];
    var crsMap = {}, invById = {};
    (throwIfPgErr(all[2]) || []).forEach(function (c) { crsMap[c.course_id] = c; });
    invRows.forEach(function (i) { invById[i.invoice_id] = i; });
    var itemsByInvId = await loadInvoiceItemsMapForIds(sb, invRows.map(function (i) { return i.invoice_id; }));
    var recip = all[3];

    var allInvoices = invRows.map(function (i) {
      var d = mapInvoiceRowDto(i, crsMap, itemsByInvId);
      if (!d.studentDisplayName) {
        d.studentDisplayName = ses.fullName || ses.username || ses.userId;
      }
      return d;
    });
    var eligible = allInvoices.filter(function (d) { return d.isEligibleUnpaid; });
    var awaitingInv = allInvoices.filter(function (d) { return d.status === 'AWAITING_VERIFICATION' || d.status === 'APPROVING' || d.status === 'PARTIAL_PAID'; });
    var paidInv = allInvoices.filter(function (d) { return d.status === 'PAID'; });
    var activeResRow = payRows.find(function (p) { return p.status === 'PENDING_TRANSFER' || p.status === 'RECEIPT_UPLOADED' || p.status === 'PARTIAL_VERIFIED'; }) || null;
    var eligibleSatang = eligible.reduce(function (s, d) { return s + d.amountSatang; }, 0);
    var awaitingSatang = awaitingInv.reduce(function (s, d) { return s + d.amountSatang; }, 0);
    var paidSatang = paidInv.reduce(function (s, d) { return s + d.amountSatang; }, 0);
    var serverNowIso = nowUtcIso();
    var serverNowBkk = formatBangkokTimestamp(serverNowIso);
    var totalsSummaryObj = {
      eligibleUnpaidCount: eligible.length,
      eligibleUnpaidTotalThbFormatted: formatSatangDisplay(eligibleSatang),
      awaitingVerificationTotalThbFormatted: formatSatangDisplay(awaitingSatang),
      paidTotalThbFormatted: formatSatangDisplay(paidSatang)
    };
    var activeDto = activeResRow ? mapPaymentRowDto(activeResRow, invById, recip, crsMap, itemsByInvId) : null;

    return {
      invoices: allInvoices,
      allInvoices: allInvoices,
      eligibleUnpaidInvoices: eligible,
      activeReservation: activeDto,
      payment: activeDto,
      paymentHistory: payRows.map(function (p) { return mapPaymentRowDto(p, invById, recip, crsMap, itemsByInvId); }),
      recipientDefaults: recip,
      billingSettings: recip,
      serverNow: serverNowIso,
      serverNowBangkok: serverNowBkk,
      totalsSummary: totalsSummaryObj,
      totals: totalsSummaryObj
    };
  }

  async function handlePaymentCreateReservation(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['STUDENT', 'ADMIN']);
    var req = payload || {};
    var invIds = Array.isArray(req.invoiceIds) ? req.invoiceIds : [];
    if (invIds.length === 0) throw pbError('ERR_VALIDATION_FAILED', 'Select at least one unpaid installment.');
    var sb = getSupabase();
    var invRows = throwIfPgErr(await sb.from('invoices').select('*').in('invoice_id', invIds).eq('user_id', ses.userId)) || [];
    if (invRows.length !== invIds.length) throw pbError('ERR_NOT_FOUND', 'One or more invoices could not be found.');
    var totalSatang = invRows.reduce(function (sum, i) { return sum + Number(i.amount_satang || 0); }, 0);
    var nowIso = nowUtcIso();
    var expIso = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    var payId = genId('pay_');
    var method = String(req.method || 'PROMPTPAY_QR').toUpperCase();

    throwIfPgErr(await sb.from('payments').insert({
      payment_id: payId,
      user_id: ses.userId,
      invoice_ids_json: invIds,
      total_amount_satang: totalSatang,
      method: method,
      status: 'PENDING_TRANSFER',
      idempotency_key: req.idempotencyKey || genId('idem_'),
      expires_at_utc: expIso,
      created_at_utc: nowIso,
      updated_at_utc: nowIso,
      version: 1
    }), 'Create payment reservation');

    await sb.from('invoices').update({
      status: 'RESERVED',
      active_payment_id: payId,
      reservation_expires_at_utc: expIso,
      updated_at_utc: nowIso
    }).in('invoice_id', invIds);

    return await handlePaymentGetStudentSummary({}, sessionToken);
  }

  async function handlePaymentCancelReservation(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['STUDENT', 'ADMIN']);
    var payId = cleanSingleLine(payload && payload.paymentId, 64);
    var sb = getSupabase();
    var pRow = throwIfPgErr(await sb.from('payments').select('*').eq('payment_id', payId).eq('user_id', ses.userId).maybeSingle());
    if (!pRow) throw pbError('ERR_NOT_FOUND', 'Payment reservation not found.');
    if (Number(pRow.paid_amount_thb || 0) > 0) {
      throw pbError('ERR_VALIDATION_FAILED', 'Cannot cancel a payment session that already has verified partial slip(s). Please transfer the remaining balance or contact the administrator.');
    }
    var invIds = Array.isArray(pRow.invoice_ids_json) ? pRow.invoice_ids_json : parseJsonSafe(pRow.invoice_ids_json, []);
    var nowIso = nowUtcIso();
    await sb.from('payments').update({ status: 'CANCELLED', updated_at_utc: nowIso }).eq('payment_id', payId);
    if (invIds.length > 0) {
      await sb.from('invoices').update({ status: 'UNPAID', active_payment_id: '', reservation_expires_at_utc: null, updated_at_utc: nowIso }).in('invoice_id', invIds);
    }
    return await handlePaymentGetStudentSummary({}, sessionToken);
  }

  async function handlePaymentConfirmSubmission(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['STUDENT', 'ADMIN']);
    var payId = cleanSingleLine(payload && payload.paymentId, 64);
    var sb = getSupabase();
    var pRow = throwIfPgErr(await sb.from('payments').select('*').eq('payment_id', payId).eq('user_id', ses.userId).maybeSingle());
    if (!pRow) throw pbError('ERR_NOT_FOUND', 'Payment session not found.');
    var curStatus = String(pRow.status || '').toUpperCase();
    // Medium #19: Only allow confirming from RECEIPT_UPLOADED or PARTIAL_VERIFIED (never rewind PAID/APPROVED/CANCELLED/REJECTED)
    if (curStatus === 'AWAITING_VERIFICATION') {
      var alreadySummary = await handlePaymentGetStudentSummary({}, sessionToken);
      alreadySummary.payment = (alreadySummary.paymentHistory || []).find(function (p) { return p.paymentId === payId; }) || null;
      return alreadySummary;
    }
    if (curStatus !== 'RECEIPT_UPLOADED' && curStatus !== 'PARTIAL_VERIFIED') {
      throw pbError('ERR_CONFLICT_VERSION', 'This payment session (' + curStatus + ') cannot be submitted for verification.');
    }
    if (!pRow.receipt_file_id) throw pbError('ERR_VALIDATION_FAILED', 'Please upload a transfer slip before submitting.');
    var invIds = Array.isArray(pRow.invoice_ids_json) ? pRow.invoice_ids_json : parseJsonSafe(pRow.invoice_ids_json, []);
    var nowIso = nowUtcIso();
    throwIfPgErr(await sb.from('payments').update({ status: 'AWAITING_VERIFICATION', submitted_at_utc: nowIso, updated_at_utc: nowIso }).eq('payment_id', payId).eq('user_id', ses.userId), 'Confirm payment submission');
    if (invIds.length > 0) {
      throwIfPgErr(await sb.from('invoices').update({ status: 'AWAITING_VERIFICATION', updated_at_utc: nowIso }).in('invoice_id', invIds).eq('user_id', ses.userId).in('status', ['RESERVED', 'PARTIAL_PAID', 'UNPAID']), 'Update invoice verification status');
    }
    // Low #32: Surface notification delivery failure warning instead of silently dropping it
    var emailNotificationWarning = '';
    try {
      await invokePortalEdgeFunction('send-payment-notification', {
        sessionToken: sessionToken,
        eventType: 'SLIP_SUBMITTED',
        paymentId: payId
      }, 'ERR_EMAIL_NOTIFY');
    } catch (mailErr) {
      emailNotificationWarning = (mailErr && mailErr.message) ? String(mailErr.message) : 'Administrator notification email could not be sent.';
    }

    var summary = await handlePaymentGetStudentSummary({}, sessionToken);
    var submittedDto = (summary.paymentHistory || []).find(function (p) { return p.paymentId === payId; }) || null;
    summary.payment = submittedDto;
    if (emailNotificationWarning) summary.emailNotificationWarning = emailNotificationWarning;
    return summary;
  }

  async function handleAdminCreateInvoice(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    var nowIso = nowUtcIso();
    var targetUserId = cleanSingleLine(req.userId || req.studentUserId, 64);
    if (!targetUserId) throw pbError('ERR_VALIDATION_FAILED', 'Student account is required.');

    var rawItems = Array.isArray(req.items) ? req.items : [];
    var normalizedItems = [];
    var computedItemsTotalThb = 0;
    rawItems.forEach(function (it, idx) {
      if (!it || typeof it !== 'object') return;
      var sDate = cleanSingleLine(it.sessionDate || it.date, 80);
      var tRange = cleanSingleLine(it.timeRange || it.time, 80);
      var hrs = Number(it.hours);
      var rate = it.hourlyRate !== undefined && it.hourlyRate !== '' ? Number(it.hourlyRate) : 200;
      if (!sDate && (!isFinite(hrs) || hrs <= 0)) return;
      if (!isFinite(hrs) || hrs <= 0) hrs = 2;
      if (!isFinite(rate) || rate <= 0) rate = 200;
      var rowAmt = it.amount !== undefined && it.amount !== '' && isFinite(Number(it.amount))
        ? Math.round(Number(it.amount) * 100) / 100
        : Math.round(hrs * rate * 100) / 100;
      computedItemsTotalThb += rowAmt;
      normalizedItems.push({
        sessionNo: Number(it.sessionNo || (idx + 1)) || (idx + 1),
        sessionDate: sDate || '-',
        timeRange: tRange || '',
        note: cleanSingleLine(it.note, 160),
        hours: Math.round(hrs * 100) / 100,
        hourlyRate: Math.round(rate * 100) / 100,
        amount: rowAmt,
        sortOrder: idx + 1
      });
    });

    var amtSatang = normalizedItems.length > 0 && (!req.amountThb || Number(req.amountThb) <= 0)
      ? Math.round(computedItemsTotalThb * 100)
      : Math.round(Number(req.amountThb || req.amountSatang / 100 || computedItemsTotalThb || 0) * 100);
    if (req.amountSatang && !req.amountThb && normalizedItems.length === 0) amtSatang = Math.round(Number(req.amountSatang));
    if (!amtSatang || amtSatang < 100) throw pbError('ERR_VALIDATION_FAILED', 'Invoice amount must be at least 1.00 THB.');

    var currentBeYear = new Date(Date.now() + 7 * 3600 * 1000).getUTCFullYear() + 543;
    var invYear = Number(req.invoiceYear) >= 2500 ? Math.floor(Number(req.invoiceYear)) : currentBeYear;
    var invNo = Number(req.invoiceNo) >= 1 ? Math.floor(Number(req.invoiceNo)) : 0;
    if (!invNo) {
      var existingForStudent = await sb.from('invoices').select('invoice_no').eq('user_id', targetUserId).eq('invoice_year', invYear);
      var maxNo = 0;
      ((existingForStudent && existingForStudent.data) || []).forEach(function (r) {
        if (Number(r.invoice_no) > maxNo) maxNo = Number(r.invoice_no);
      });
      invNo = maxNo + 1;
    }

    var courseId = cleanSingleLine(req.courseId, 64);
    var courseName = cleanSingleLine(req.courseName, 200);
    if (!courseName && courseId) {
      var crsLookup = await sb.from('courses').select('title').eq('course_id', courseId).maybeSingle();
      if (crsLookup && crsLookup.data && crsLookup.data.title) courseName = crsLookup.data.title;
    }
    var studentDisp = cleanSingleLine(req.studentDisplayName, 180);
    var instLabel = cleanSingleLine(req.installmentLabel, 160) || ('Tuition Installment #' + String(invNo));
    var newInvoiceId = genId('inv_');

    var invRow = {
      invoice_id: newInvoiceId,
      invoice_no: invNo,
      invoice_year: invYear,
      user_id: targetUserId,
      student_display_name: studentDisp,
      course_id: courseId,
      course_name: courseName || instLabel,
      installment_label: instLabel,
      amount_satang: amtSatang,
      due_date_bkk: cleanSingleLine(req.dueDateBkk, 16) || todayBangkokYmd(),
      status: 'UNPAID',
      created_at_utc: nowIso,
      updated_at_utc: nowIso,
      version: 1
    };
    throwIfPgErr(await sb.from('invoices').insert(invRow), 'Create invoice');

    if (normalizedItems.length > 0) {
      var itemRowsToInsert = normalizedItems.map(function (it) {
        return {
          id: genId('tii_'),
          invoice_id: newInvoiceId,
          session_no: it.sessionNo,
          session_date: it.sessionDate,
          time_range: it.timeRange,
          note: it.note,
          hours: it.hours,
          hourly_rate: it.hourlyRate,
          amount: it.amount,
          sort_order: it.sortOrder,
          created_at: nowIso
        };
      });
      throwIfPgErr(await sb.from('tuition_invoice_items').insert(itemRowsToInsert), 'Create tuition invoice session items');
    }

    var listRes = await handleAdminListInvoices({}, sessionToken);
    listRes.invoice = (listRes.invoices || []).find(function (x) { return x.invoiceId === newInvoiceId; }) || mapInvoiceRowDto(invRow, null, {});
    listRes.savedMessage = 'Created Tuition Invoice #' + invNo + '/' + invYear + ' (' + formatSatangDisplay(amtSatang) + ').';
    return listRes;
  }

  async function handleAdminDeleteInvoice(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var invId = cleanSingleLine(req.invoiceId, 64);
    if (!invId) throw pbError('ERR_VALIDATION_FAILED', 'invoiceId is required.');

    var sb = getSupabase();
    var existing = throwIfPgErr(
      await sb.from('invoices').select('*').eq('invoice_id', invId).maybeSingle(),
      'Lookup invoice for deletion'
    );
    if (!existing) {
      throw pbError('ERR_NOT_FOUND', 'Invoice "' + invId + '" was not found.');
    }

    // Clean up or detach any payment sessions referencing this invoiceId
    var payRes = await sb.from('payments').select('*').eq('user_id', existing.user_id);
    var payRows = (payRes && payRes.data) || [];
    var nowIso = nowUtcIso();
    for (var i = 0; i < payRows.length; i++) {
      var p = payRows[i];
      var ids = Array.isArray(p.invoice_ids_json) ? p.invoice_ids_json : parseJsonSafe(p.invoice_ids_json, []);
      if (ids.indexOf(invId) === -1) continue;
      var remIds = ids.filter(function (x) { return x !== invId; });
      if (remIds.length === 0) {
        await sb.from('payments').delete().eq('payment_id', p.payment_id);
      } else {
        var nextTot = Math.max(100, Number(p.total_amount_satang || 0) - Number(existing.amount_satang || 0));
        await sb.from('payments').update({
          invoice_ids_json: remIds,
          total_amount_satang: nextTot,
          updated_at_utc: nowIso
        }).eq('payment_id', p.payment_id);
      }
    }

    throwIfPgErr(
      await sb.from('invoices').delete().eq('invoice_id', invId),
      'Delete student invoice'
    );

    await writeAuditEvent(ses.userId, ses.role, 'ADMIN_INVOICE_DELETED', 'Invoice', invId, {
      userId: existing.user_id,
      installmentLabel: existing.installment_label || '',
      amountSatang: Number(existing.amount_satang || 0)
    });

    var updated = await handleAdminListInvoices({}, sessionToken);
    updated.deletedInvoiceId = invId;
    return updated;
  }

  async function handleAdminListInvoices(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var sb = getSupabase();
    var req = payload || {};
    var all = await Promise.all([
      sb.from('invoices').select('*').order('created_at_utc', { ascending: false }),
      sb.from('courses').select('course_id,course_code,title,status'),
      sb.rpc('pb_admin_list_users', { p_session_token: sessionToken, p_limit: 200 })
    ]);
    var invRows = throwIfPgErr(all[0], 'List invoices') || [];
    var crsRows = throwIfPgErr(all[1]) || [];
    var usrData = unwrapRpcResult(all[2]);
    var usersList = (usrData && usrData.users) || [];
    var crsMap = {}, usrMap = {};
    crsRows.forEach(function (c) { crsMap[c.course_id] = c; });
    usersList.forEach(function (u) { usrMap[u.userId] = u; });
    var itemsByInvId = await loadInvoiceItemsMapForIds(sb, invRows.map(function (i) { return i.invoice_id; }));
    var recip = await buildRecipientDetailsFromSettings();

    var stFilter = String(req.statusFilter || req.status || 'ALL').toUpperCase();
    var uFilter = cleanSingleLine(req.userId || req.studentUserId, 64);
    var dtos = invRows
      .filter(function (inv) {
        if (stFilter !== 'ALL' && inv.status !== stFilter) return false;
        if (uFilter && uFilter !== 'ALL' && inv.user_id !== uFilter) return false;
        return true;
      })
      .map(function (inv) {
        var dto = mapInvoiceRowDto(inv, crsMap, itemsByInvId);
        var u = usrMap[inv.user_id];
        if (u) {
          dto.studentUsername = u.username;
          dto.studentFullName = u.fullName;
          dto.studentEmail = u.email;
          if (!dto.studentDisplayName) dto.studentDisplayName = u.fullName || u.username;
        }
        dto.billingSettings = recip;
        return dto;
      });

    var activeStudents = usersList.filter(function (u) { return u.role === 'STUDENT' && u.status !== 'ARCHIVED'; });
    var activeCourses = crsRows.filter(function (c) { return c.status !== 'ARCHIVED'; }).map(function (c) { return mapCourseRowToDto(c, 0, 0, 0); });
    var unpaidSatang = invRows
      .filter(function (x) { return x.status === 'UNPAID' || x.status === 'RESERVED' || x.status === 'REJECTED'; })
      .reduce(function (sum, x) { return sum + Number(x.amount_satang || 0); }, 0);
    var paidSatang = invRows
      .filter(function (x) { return x.status === 'PAID'; })
      .reduce(function (sum, x) { return sum + Number(x.amount_satang || 0); }, 0);

    return {
      invoices: dtos,
      billingSettings: recip,
      studentsList: activeStudents,
      students: activeStudents,
      coursesList: activeCourses,
      courses: activeCourses,
      summaryCounts: {
        totalInvoices: invRows.length,
        unpaidCount: invRows.filter(function (x) { return x.status === 'UNPAID'; }).length,
        reservedCount: invRows.filter(function (x) { return x.status === 'RESERVED'; }).length,
        rejectedCount: invRows.filter(function (x) { return x.status === 'REJECTED'; }).length,
        awaitingVerificationCount: invRows.filter(function (x) { return x.status === 'AWAITING_VERIFICATION'; }).length,
        approvingCount: invRows.filter(function (x) { return x.status === 'APPROVING'; }).length,
        paidCount: invRows.filter(function (x) { return x.status === 'PAID'; }).length,
        totalUnpaidSatang: unpaidSatang,
        totalUnpaidThbFormatted: formatSatangDisplay(unpaidSatang),
        totalPaidSatang: paidSatang,
        totalPaidThbFormatted: formatSatangDisplay(paidSatang)
      }
    };
  }

  async function handlePaymentVerifySlip(payload, sessionToken) {
    var req = payload || {};
    var paymentId = cleanSingleLine(req.paymentId, 64);
    if (!paymentId) {
      return { mode: 'MANUAL_FALLBACK', fallbackToManual: true, status: 'MANUAL_REVIEW', reason: 'MISSING_PAYMENT_ID' };
    }
    try {
      var res = await invokePortalEdgeFunction('verify-payment-slip', {
        sessionToken: sessionToken,
        paymentId: paymentId,
        fileId: req.fileId ? String(req.fileId) : (req.receiptFileId ? String(req.receiptFileId) : ''),
        fileSha256: req.fileSha256 ? String(req.fileSha256) : '',
        qrPayload: req.qrPayload ? String(req.qrPayload) : '',
        imageBase64: req.imageBase64 ? String(req.imageBase64) : '',
        mimeType: req.mimeType ? String(req.mimeType) : 'image/jpeg',
        filename: req.filename ? String(req.filename) : 'slip.jpg'
      }, 'ERR_SLIP_VERIFY');
      return res || { mode: 'MANUAL_FALLBACK', fallbackToManual: true, status: 'MANUAL_REVIEW', reason: 'EMPTY_RESPONSE' };
    } catch (err) {
      return {
        mode: 'MANUAL_FALLBACK',
        fallbackToManual: true,
        status: 'MANUAL_REVIEW',
        reason: 'EDGE_CALL_FAILED',
        rdcwMessage: (err && err.message) || 'Automatic verification unavailable; routed to manual review.'
      };
    }
  }

  async function handleAdminUpdateRdcwSettings(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    var nowIso = nowUtcIso();
    var rowsToUpsert = [];
    if (req.autoVerifyEnabled !== undefined) {
      rowsToUpsert.push({
        setting_key: 'RDCW_AUTO_VERIFY_ENABLED',
        setting_value: req.autoVerifyEnabled ? 'true' : 'false',
        updated_at_utc: nowIso
      });
    }
    if (req.autoApproveMatched !== undefined) {
      rowsToUpsert.push({
        setting_key: 'RDCW_AUTO_APPROVE_MATCHED',
        setting_value: req.autoApproveMatched ? 'true' : 'false',
        updated_at_utc: nowIso
      });
    }
    if (rowsToUpsert.length > 0) {
      throwIfPgErr(await sb.from('settings').upsert(rowsToUpsert, { onConflict: 'setting_key' }), 'Save RDCW settings');
    }
    var curRows = throwIfPgErr(
      await sb.from('settings')
        .select('setting_key,setting_value')
        .in('setting_key', ['RDCW_AUTO_VERIFY_ENABLED', 'RDCW_AUTO_APPROVE_MATCHED'])
    ) || [];
    var sMap = {};
    curRows.forEach(function (r) { sMap[r.setting_key] = String(r.setting_value || ''); });
    return {
      rdcwSettings: {
        autoVerifyEnabled: String(sMap.RDCW_AUTO_VERIFY_ENABLED || 'true').toLowerCase() !== 'false',
        autoApproveMatched: String(sMap.RDCW_AUTO_APPROVE_MATCHED || 'true').toLowerCase() !== 'false'
      }
    };
  }

  async function handleAdminListPendingPayments(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var sb = getSupabase();
    var all = await Promise.all([
      sb.from('payments').select('*').order('created_at_utc', { ascending: false }).limit(150),
      sb.from('invoices').select('*'),
      buildRecipientDetailsFromSettings(),
      sb.rpc('pb_admin_list_users', { p_session_token: sessionToken, p_limit: 200 }),
      sb.from('audit_events')
        .select('target_entity_id,summary_json,created_at_utc')
        .eq('event_type', 'RDCW_SLIP_VERIFY')
        .eq('target_entity_type', 'PAYMENT')
        .order('created_at_utc', { ascending: false })
        .limit(250),
      sb.from('settings')
        .select('setting_key,setting_value')
        .in('setting_key', ['RDCW_AUTO_VERIFY_ENABLED', 'RDCW_AUTO_APPROVE_MATCHED'])
    ]);
    var payRows = throwIfPgErr(all[0], 'List payments') || [];
    var invRows = throwIfPgErr(all[1]) || [];
    var recip = all[2];
    var usersList = (unwrapRpcResult(all[3]) || {}).users || [];
    var rdcwAudits = (all[4] && !all[4].error && Array.isArray(all[4].data)) ? all[4].data : [];
    var rdcwSetRows = (all[5] && !all[5].error && Array.isArray(all[5].data)) ? all[5].data : [];
    var rdcwByPaymentId = {};
    rdcwAudits.forEach(function (ev) {
      var pid = String(ev.target_entity_id || '');
      if (pid && !rdcwByPaymentId[pid] && ev.summary_json && typeof ev.summary_json === 'object') {
        rdcwByPaymentId[pid] = ev.summary_json;
      }
    });
    var rdcwSetMap = {};
    rdcwSetRows.forEach(function (r) { rdcwSetMap[r.setting_key] = String(r.setting_value || ''); });
    var invMap = {}, usrMap = {};
    invRows.forEach(function (i) { invMap[i.invoice_id] = i; });
    usersList.forEach(function (u) { usrMap[u.userId] = u; });
    var itemsByInvId = await loadInvoiceItemsMapForIds(sb, invRows.map(function (i) { return i.invoice_id; }));

    var reqStatus = String((payload && (payload.status || payload.statusFilter)) || 'ALL').toUpperCase();
    var items = payRows
      .filter(function (p) {
        if (reqStatus === 'ALL') return true;
        if (reqStatus === 'PAID') return p.status === 'PAID' || p.status === 'APPROVED';
        return p.status === reqStatus;
      })
      .map(function (p) {
        var d = mapPaymentRowDto(p, invMap, recip, null, itemsByInvId);
        var u = usrMap[p.user_id];
        if (u) { d.studentUsername = u.username; d.studentFullName = u.fullName; d.studentEmail = u.email; }
        d.rdcwVerification = rdcwByPaymentId[p.payment_id] || null;
        return d;
      });
    var awaitingCnt = payRows.filter(function (p) { return p.status === 'AWAITING_VERIFICATION'; }).length;
    var partialCnt = payRows.filter(function (p) { return p.status === 'PARTIAL_VERIFIED'; }).length;
    var approvingCnt = payRows.filter(function (p) { return p.status === 'APPROVING'; }).length;
    var paidCnt = payRows.filter(function (p) { return p.status === 'PAID' || p.status === 'APPROVED'; }).length;
    var rejectedCnt = payRows.filter(function (p) { return p.status === 'REJECTED'; }).length;

    return {
      payments: items,
      totalReturned: items.length,
      rdcwSettings: {
        autoVerifyEnabled: String(rdcwSetMap.RDCW_AUTO_VERIFY_ENABLED || 'true').toLowerCase() !== 'false',
        autoApproveMatched: String(rdcwSetMap.RDCW_AUTO_APPROVE_MATCHED || 'true').toLowerCase() !== 'false'
      },
      queueCounts: {
        totalPayments: payRows.length,
        awaitingVerification: awaitingCnt,
        awaitingVerificationCount: awaitingCnt,
        partialVerified: partialCnt,
        partialVerifiedCount: partialCnt,
        approving: approvingCnt,
        approvingCount: approvingCnt,
        paid: paidCnt,
        paidCount: paidCnt,
        rejected: rejectedCnt,
        rejectedCount: rejectedCnt
      },
      recoveredJournals: {
        haltedInconsistencies: []
      }
    };
  }

  async function handleAdminReviewPayment(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var payId = cleanSingleLine(req.paymentId, 64);
    var decision = String(req.decision || req.action || '').toUpperCase();
    var reason = cleanSingleLine(req.reason || req.rejectionReason, 500);
    var sb = getSupabase();
    var pRow = throwIfPgErr(await sb.from('payments').select('*').eq('payment_id', payId).maybeSingle());
    if (!pRow) throw pbError('ERR_NOT_FOUND', 'Payment session not found.');
    var invIds = Array.isArray(pRow.invoice_ids_json) ? pRow.invoice_ids_json : parseJsonSafe(pRow.invoice_ids_json, []);
    var nowIso = nowUtcIso();
    var approved = decision === 'APPROVE' || decision === 'APPROVED' || decision === 'PAID';

    throwIfPgErr(await sb.from('payments').update({
      status: approved ? 'PAID' : 'REJECTED',
      reviewed_by_user_id: ses.userId,
      reviewed_at_utc: nowIso,
      rejection_reason: approved ? '' : (reason || 'Rejected by administrator.'),
      updated_at_utc: nowIso
    }).eq('payment_id', payId));

    if (invIds.length > 0) {
      await sb.from('invoices').update({
        status: approved ? 'PAID' : 'REJECTED',
        paid_at_utc: approved ? nowIso : null,
        last_rejection_reason: approved ? '' : (reason || 'Rejected by administrator.'),
        updated_at_utc: nowIso
      }).in('invoice_id', invIds);
    }
    var emailNotificationWarning = '';
    if (approved) {
      try {
        await invokePortalEdgeFunction('send-payment-notification', {
          sessionToken: sessionToken,
          eventType: 'PAYMENT_APPROVED',
          paymentId: payId
        }, 'ERR_EMAIL_NOTIFY');
      } catch (mailErr) {
        emailNotificationWarning = (mailErr && mailErr.message) ? String(mailErr.message) : 'Student confirmation email could not be delivered.';
      }
    }
    var pendingListRes = await handleAdminListPendingPayments({}, sessionToken);
    if (emailNotificationWarning) pendingListRes.emailNotificationWarning = emailNotificationWarning;
    return pendingListRes;
  }

  // ==================== CLASS CALENDAR & UNAVAILABILITY ====================

  function computeBangkokCalendarMonthRange(opt_monthKey) {
    var raw = String(opt_monthKey || '').trim();
    var match = /^(\d{4})-(\d{2})$/.exec(raw);
    var year, monthNum;
    if (match) {
      year = parseInt(match[1], 10);
      monthNum = parseInt(match[2], 10);
    }
    if (!match || monthNum < 1 || monthNum > 12 || year < 2000 || year > 2100) {
      var bkkNow = new Date(Date.now() + 7 * 3600 * 1000);
      year = bkkNow.getUTCFullYear();
      monthNum = bkkNow.getUTCMonth() + 1;
    }
    var mmStr = monthNum < 10 ? '0' + String(monthNum) : String(monthNum);
    var monthKey = String(year) + '-' + mmStr;
    var daysInMonth = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
    var firstDayOfWeek = new Date(Date.UTC(year, monthNum - 1, 1)).getUTCDay();
    var prevDate = new Date(Date.UTC(year, monthNum - 2, 1));
    var nextDate = new Date(Date.UTC(year, monthNum, 1));
    var prevKey = String(prevDate.getUTCFullYear()) + '-' + String(prevDate.getUTCMonth() + 1).padStart(2, '0');
    var nextKey = String(nextDate.getUTCFullYear()) + '-' + String(nextDate.getUTCMonth() + 1).padStart(2, '0');
    var monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return {
      monthKey: monthKey,
      previousMonthKey: prevKey,
      nextMonthKey: nextKey,
      monthDisplayName: monthNames[monthNum - 1] + ' ' + String(year),
      startDateBkk: monthKey + '-01',
      endDateBkk: monthKey + '-' + (daysInMonth < 10 ? '0' + String(daysInMonth) : String(daysInMonth)),
      firstDayOfWeek: firstDayOfWeek,
      daysInMonth: daysInMonth
    };
  }

  function listDatesInRangeBkk(startYmd, endYmd) {
    var m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(startYmd || ''));
    var m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(endYmd || ''));
    if (!m1 || !m2) return [];
    var cur = Date.UTC(parseInt(m1[1], 10), parseInt(m1[2], 10) - 1, parseInt(m1[3], 10));
    var end = Date.UTC(parseInt(m2[1], 10), parseInt(m2[2], 10) - 1, parseInt(m2[3], 10));
    var out = [];
    for (var i = 0; i < 32 && cur <= end; i++, cur += 86400000) {
      var d = new Date(cur);
      var y = d.getUTCFullYear();
      var m = String(d.getUTCMonth() + 1).padStart(2, '0');
      var day = String(d.getUTCDate()).padStart(2, '0');
      out.push(y + '-' + m + '-' + day);
    }
    return out;
  }

  async function handleCalendarGetEvents(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['STUDENT', 'ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var sb = getSupabase();
    var range = computeBangkokCalendarMonthRange(req.month);

    var previewUid = ses.role === 'ADMIN' && req.previewAsUserId && req.previewAsUserId !== 'ADMIN_ALL'
      ? cleanSingleLine(req.previewAsUserId, 64)
      : '';
    var effectiveRole = previewUid ? 'STUDENT' : ses.role;
    var enrollmentTargetUid = previewUid || ses.userId;

    var all = await Promise.all([
      sb.from('calendar_events').select('*').eq('status', 'ACTIVE').order('start_date_bkk', { ascending: true }),
      sb.from('courses').select('course_id,course_code,title,calendar_tag,status,sort_order,created_at_utc,updated_at_utc,version'),
      sb.from('enrollments').select('course_id,status').eq('user_id', enrollmentTargetUid).eq('status', 'ACTIVE')
    ]);
    var evtRows = throwIfPgErr(all[0], 'Load calendar events') || [];
    var crsRows = throwIfPgErr(all[1]) || [];
    var enrRows = throwIfPgErr(all[2]) || [];
    var crsById = {}, enrSet = {};
    crsRows.forEach(function (c) { crsById[c.course_id] = c; });
    enrRows.forEach(function (e) { enrSet[e.course_id] = true; });

    var eventsByDateBkk = {};
    var monthEvents = [];
    var courseEventsReturned = 0;
    var schoolWideEventsReturned = 0;
    var withheldUnauthorizedCourseCount = 0;

    evtRows.forEach(function (ev) {
      var visScope = String(ev.scope || 'COURSE').toUpperCase() === 'SCHOOL_WIDE' ? 'SCHOOL_WIDE' : 'COURSE';
      var sDate = cleanSingleLine(ev.start_date_bkk, 16);
      var eDate = cleanSingleLine(ev.end_date_bkk || sDate, 16) || sDate;
      if (!sDate || eDate < range.startDateBkk || sDate > range.endDateBkk) return;

      var allowed = effectiveRole === 'ADMIN' || visScope === 'SCHOOL_WIDE' || Boolean(ev.course_id && enrSet[ev.course_id]);
      if (!allowed) {
        withheldUnauthorizedCourseCount++;
        return;
      }

      var clipStart = sDate > range.startDateBkk ? sDate : range.startDateBkk;
      var clipEnd = eDate < range.endDateBkk ? eDate : range.endDateBkk;
      var spannedDates = listDatesInRangeBkk(clipStart, clipEnd);
      if (spannedDates.length === 0) return;

      var c = ev.course_id ? crsById[ev.course_id] : null;
      var courseCode = c ? c.course_code : (ev.course_code || '');
      var isAllDay = Boolean(ev.all_day);
      var stHm = ev.start_time_bkk || '';
      var enHm = ev.end_time_bkk || '';
      var crossesMidnight = Boolean(!isAllDay && stHm && enHm && enHm < stHm);
      var timeLabelBkk = isAllDay
        ? 'All-day'
        : ((stHm || '') + (enHm ? ' - ' + enHm : '') + (stHm ? ' (BKK)' : '')).trim() || 'Timed Session';
      var dayTimeLabelBkk = isAllDay ? 'All-day' : ((stHm || '') + (enHm ? '-' + enHm : '')).trim();
      var dateRangeBkkLabel = eDate && eDate !== sDate ? (sDate + ' to ' + eDate) : sDate;

      var dto = {
        eventId: ev.event_id,
        title: ev.title,
        courseId: ev.course_id || '',
        courseCode: courseCode,
        courseTitle: c ? c.title : '',
        scope: visScope,
        visibilityScope: visScope,
        scopeBadgeLabel: visScope === 'SCHOOL_WIDE' ? 'School-Wide Event' : (courseCode ? '[' + courseCode + '] ' + (c ? c.title : '') : 'Course Session'),
        startDateBkk: sDate,
        endDateBkk: eDate,
        dateRangeBkkLabel: dateRangeBkkLabel,
        isMultiDay: Boolean(eDate && eDate > sDate),
        allDay: isAllDay,
        isAllDay: isAllDay,
        startTimeBkk: stHm,
        endTimeBkk: enHm,
        crossesMidnight: crossesMidnight,
        timeLabelBkk: timeLabelBkk,
        dayTimeLabelBkk: dayTimeLabelBkk,
        spannedDatesInMonth: spannedDates.map(function (dKey) { return { dateBkk: dKey }; }),
        location: ev.location || '',
        canDelete: ses.role === 'ADMIN'
      };

      monthEvents.push(dto);
      if (visScope === 'COURSE') courseEventsReturned++;
      else schoolWideEventsReturned++;

      spannedDates.forEach(function (dKey) {
        if (!eventsByDateBkk[dKey]) eventsByDateBkk[dKey] = [];
        eventsByDateBkk[dKey].push(dto);
      });
    });

    var enrolledCourseDtos = crsRows
      .filter(function (c) { return enrSet[c.course_id]; })
      .map(function (c) { return mapCourseRowToDto(c, 0, 0, 0); });
    var availableCourseDtos = crsRows
      .filter(function (c) { return ses.role === 'ADMIN' || enrSet[c.course_id]; })
      .map(function (c) { return mapCourseRowToDto(c, 0, 0, 0); });

    return {
      range: range,
      events: monthEvents,
      eventsByDateBkk: eventsByDateBkk,
      enrolledCourses: enrolledCourseDtos,
      courses: availableCourseDtos,
      viewerRole: ses.role,
      effectiveViewerMode: effectiveRole === 'ADMIN' ? 'ADMIN_ALL_COURSES' : 'STUDENT_ENROLLED_AND_SCHOOL_WIDE',
      stats: {
        authorizedEventsReturned: monthEvents.length,
        courseEventsReturned: courseEventsReturned,
        schoolWideEventsReturned: schoolWideEventsReturned,
        withheldUnmarkedCount: 0,
        withheldInvalidMarkerRefCount: 0,
        withheldUnauthorizedCourseCount: withheldUnauthorizedCourseCount
      },
      adminDiagnostics: ses.role === 'ADMIN'
        ? {
            coursesReferenceList: crsRows
              .filter(function (c) { return c.status !== 'ARCHIVED'; })
              .map(function (c) {
                return {
                  courseId: c.course_id,
                  courseCode: c.course_code,
                  title: c.title,
                  status: c.status,
                  calendarMarkerSyntax: c.calendar_tag || ('[' + c.course_code + ']')
                };
              })
          }
        : undefined,
      timezone: 'Asia/Bangkok',
      dataSourceLabel: 'SUPABASE_CALENDAR_EVENTS'
    };
  }

  async function handleAdminCreateCalendarEvent(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    var nowIso = nowUtcIso();
    var title = cleanSingleLine(req.title, 180);
    var startDateBkk = cleanSingleLine(req.startDateBkk, 16);
    var endDateBkk = cleanSingleLine(req.endDateBkk || startDateBkk, 16);
    if (!title) throw pbError('ERR_VALIDATION_FAILED', 'Event title is required.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDateBkk)) throw pbError('ERR_VALIDATION_FAILED', 'Valid startDateBkk (YYYY-MM-DD) is required.');
    var scopeVal = String(req.scopeType || req.scope || 'COURSE').toUpperCase() === 'SCHOOL_WIDE' ? 'SCHOOL_WIDE' : 'COURSE';
    var isAllDayVal = req.isAllDay !== undefined ? Boolean(req.isAllDay) : Boolean(req.allDay);
    var courseId = cleanSingleLine(req.courseId, 64);
    var courseCode = cleanSingleLine(req.courseCode, 40);
    if (scopeVal === 'COURSE' && courseId && !courseCode) {
      var cRow = throwIfPgErr(await sb.from('courses').select('course_code').eq('course_id', courseId).maybeSingle());
      if (cRow && cRow.course_code) courseCode = cRow.course_code;
    }

    var evRow = {
      event_id: genId('evt_'),
      title: title,
      course_id: scopeVal === 'COURSE' ? courseId : '',
      course_code: scopeVal === 'COURSE' ? courseCode : '',
      scope: scopeVal,
      start_date_bkk: startDateBkk,
      end_date_bkk: endDateBkk || startDateBkk,
      all_day: isAllDayVal,
      start_time_bkk: isAllDayVal ? '' : cleanSingleLine(req.startTimeHm || req.startTimeBkk, 10),
      end_time_bkk: isAllDayVal ? '' : cleanSingleLine(req.endTimeHm || req.endTimeBkk, 10),
      location: cleanSingleLine(req.location, 180),
      status: 'ACTIVE',
      created_by_user_id: ses.userId,
      created_at_utc: nowIso,
      updated_at_utc: nowIso
    };
    throwIfPgErr(await sb.from('calendar_events').insert(evRow), 'Create calendar event');
    var targetMonth = startDateBkk.slice(0, 7);
    var res = await handleCalendarGetEvents({ month: targetMonth }, sessionToken);
    res.monthKey = targetMonth;
    res.savedMessage = 'Added "' + title + '" on ' + startDateBkk + '.';
    return res;
  }

  async function handleAdminDeleteCalendarEvent(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var evtId = cleanSingleLine(payload && payload.eventId, 64);
    var sb = getSupabase();
    await sb.from('calendar_events').update({ status: 'DELETED', updated_at_utc: nowUtcIso() }).eq('event_id', evtId);
    return { deleted: true, eventId: evtId };
  }

  async function handleUnavailabilitySubmit(payload, sessionToken) {
    var ses = await requireSession(sessionToken, ['STUDENT', 'ADMIN']);
    var req = payload || {};
    var reason = cleanSingleLine(req.reason, 1000);
    if (reason.length < 5) throw pbError('ERR_VALIDATION_FAILED', 'Please provide at least 5 characters explaining your unavailability.');
    var sb = getSupabase();
    var row = {
      request_id: genId('unv_'),
      user_id: ses.userId,
      course_id: cleanSingleLine(req.courseId, 64),
      unavailable_start_date_bkk: cleanSingleLine(req.startDateBkk, 16),
      unavailable_end_date_bkk: cleanSingleLine(req.endDateBkk || req.startDateBkk, 16),
      reason: reason,
      email_delivery_status: 'RECIPIENT_NOT_CONFIGURED',
      email_error_detail: 'Saved successfully.',
      created_at_utc: nowUtcIso(),
      version: 1
    };
    throwIfPgErr(await sb.from('unavailability_requests').insert(row), 'Submit unavailability request');
    return await handleUnavailabilityList(payload, sessionToken, ses.role === 'ADMIN');
  }

  async function handleUnavailabilityList(payload, sessionToken, isAdminView) {
    var ses = await requireSession(sessionToken, isAdminView ? ['ADMIN'] : ['STUDENT', 'ADMIN']);
    var req = payload && typeof payload === 'object' ? payload : {};
    var sb = getSupabase();
    var q = sb.from('unavailability_requests').select('*').order('created_at_utc', { ascending: false });
    if (!isAdminView) q = q.eq('user_id', ses.userId);

    var queries = [
      q,
      sb.from('courses').select('course_id,course_code,title'),
      sb.from('settings').select('setting_key,setting_value').eq('setting_key', 'ADMIN_NOTIFICATION_EMAIL')
    ];
    if (isAdminView) {
      queries.push(sb.rpc('pb_admin_list_users', { p_session_token: sessionToken, p_limit: 200 }));
    }
    var all = await Promise.all(queries);
    var allRows = throwIfPgErr(all[0], 'List unavailability requests') || [];
    var crsRows = throwIfPgErr(all[1]) || [];
    var setRows = throwIfPgErr(all[2]) || [];
    var usersList = isAdminView ? ((unwrapRpcResult(all[3]) || {}).users || []) : [];

    var crsMap = {}, usrMap = {};
    crsRows.forEach(function (c) { crsMap[c.course_id] = c; });
    usersList.forEach(function (u) { usrMap[u.userId] = u; });
    var recipient = (setRows[0] && setRows[0].setting_value) || '';

    var uFilter = cleanSingleLine(req.userId, 64);
    var stFilter = String(req.emailStatusFilter || 'ALL').toUpperCase();
    var dtFilter = cleanSingleLine(req.dateFilter, 16);
    var kw = String(req.searchQuery || '').trim().toLowerCase();

    var filtered = allRows.filter(function (r) {
      if (isAdminView && uFilter && uFilter !== 'ALL' && r.user_id !== uFilter) return false;
      if (stFilter !== 'ALL' && String(r.email_delivery_status || '').toUpperCase() !== stFilter) return false;
      if (dtFilter && r.unavailable_start_date_bkk > dtFilter) return false;
      if (dtFilter && (r.unavailable_end_date_bkk || r.unavailable_start_date_bkk) < dtFilter) return false;
      if (kw) {
        var u = usrMap[r.user_id];
        var hay = [r.request_id, r.user_id, r.reason, r.admin_note, u ? u.username : '', u ? u.fullName : '', u ? u.email : ''].join(' ').toLowerCase();
        if (hay.indexOf(kw) === -1) return false;
      }
      return true;
    });

    var dtos = filtered.map(function (r) {
      var u = usrMap[r.user_id];
      var c = r.course_id ? crsMap[r.course_id] : null;
      var sDate = r.unavailable_start_date_bkk || '';
      var eDate = r.unavailable_end_date_bkk || sDate;
      return {
        requestId: r.request_id,
        userId: r.user_id,
        studentUsername: u ? u.username : (ses.userId === r.user_id ? ses.username : r.user_id),
        studentFullName: u ? u.fullName : '',
        studentEmail: u ? u.email : '',
        courseId: r.course_id || '',
        courseCode: c ? c.course_code : '',
        courseTitle: c ? c.title : '',
        unavailableStartDateBkk: sDate,
        unavailableEndDateBkk: eDate,
        dateRangeBkkLabel: eDate && eDate !== sDate ? (sDate + ' to ' + eDate) : sDate,
        reason: r.reason,
        emailDeliveryStatus: r.email_delivery_status,
        emailRecipient: recipient || 'UNCONFIGURED',
        emailErrorDetail: r.email_error_detail || '',
        emailAttemptedAtBangkok: r.email_attempted_at_utc ? formatBangkokTimestamp(r.email_attempted_at_utc) : '',
        adminNote: r.admin_note || '',
        createdAtUtc: r.created_at_utc,
        createdAtBangkok: formatBangkokTimestamp(r.created_at_utc),
        version: Number(r.version || 1)
      };
    });

    return {
      requests: dtos,
      studentsList: usersList.filter(function (u) { return u.role === 'STUDENT' && u.status !== 'ARCHIVED'; }),
      configuredNotificationRecipient: recipient || 'UNCONFIGURED',
      summaryCounts: {
        totalRequests: allRows.length,
        sentCount: allRows.filter(function (x) { return x.email_delivery_status === 'SENT'; }).length,
        failedCount: allRows.filter(function (x) { return x.email_delivery_status === 'FAILED'; }).length,
        quotaExceededCount: allRows.filter(function (x) { return x.email_delivery_status === 'QUOTA_EXCEEDED'; }).length,
        unconfiguredCount: allRows.filter(function (x) { return x.email_delivery_status === 'RECIPIENT_NOT_CONFIGURED'; }).length,
        uncertainCount: allRows.filter(function (x) { return x.email_delivery_status === 'UNCERTAIN'; }).length,
        pendingCount: allRows.filter(function (x) { return x.email_delivery_status === 'PENDING_ATTEMPT'; }).length
      }
    };
  }

  async function handleAdminUpdateUnavailabilityNote(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var req = payload || {};
    var sb = getSupabase();
    throwIfPgErr(await sb.from('unavailability_requests').update({ admin_note: cleanSingleLine(req.adminNote, 1000) }).eq('request_id', cleanSingleLine(req.requestId, 64)));
    return await handleUnavailabilityList({}, sessionToken, true);
  }

  // ==================== GOOGLE SHEET IMPORT HELPER FOR TABLES ====================

  async function handleParseGsheetUrl(payload, sessionToken) {
    await requireSession(sessionToken, ['ADMIN']);
    var rawUrl = String((payload && (payload.url || payload.gsheetUrl)) || '').trim();
    var idMatch = rawUrl.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/i) || rawUrl.match(/^([A-Za-z0-9_-]{20,})$/);
    if (!idMatch) throw pbError('ERR_VALIDATION_FAILED', 'Invalid Google Sheets link or Spreadsheet ID.');
    var sheetId = idMatch[1];
    // Try Google Drive / Sheets API v4 via OAuth token first so private sheets work!
    if (global.PB_DRIVE && global.PB_DRIVE.isConfigured()) {
      try {
        var token = await global.PB_DRIVE.fetchDriveOAuthToken(false);
        var metaRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(sheetId) + '?includeGridData=true', {
          headers: { Authorization: 'Bearer ' + token }
        });
        if (metaRes.ok) {
          var meta = await metaRes.json();
          var sheets = (meta.sheets || []).map(function (sh) {
            var title = (sh.properties && sh.properties.title) || 'Sheet';
            var gridRows = ((sh.data && sh.data[0] && sh.data[0].rowData) || []).map(function (r) {
              return (r.values || []).map(function (cell) { return cell.formattedValue || ''; });
            });
            return { sheetName: title, headers: gridRows[0] || [], rows: gridRows.slice(1) };
          });
          return { spreadsheetId: sheetId, sheets: sheets };
        }
      } catch (ignoreSheetsErr) {}
    }
    // Public fallback via Google Visualization CSV export
    var csvRes = await fetch('https://docs.google.com/spreadsheets/d/' + encodeURIComponent(sheetId) + '/gviz/tq?tqx=out:csv');
    if (!csvRes.ok) {
      throw pbError('ERR_RESOURCE_INACCESSIBLE', 'Could not read Google Sheet. Ensure it is shared ("Anyone with link can view") or upload .xlsx/.csv instead.');
    }
    var csvText = await csvRes.text();
    var lines = csvText.split(/\r?\n/).filter(Boolean).slice(0, 41).map(function (line) {
      return line.split(',').slice(0, 12).map(function (c) { return c.replace(/^"|"$/g, ''); });
    });
    return {
      spreadsheetId: sheetId,
      sheets: [{ sheetName: 'Sheet1', headers: lines[0] || [], rows: lines.slice(1) }]
    };
  }

  async function invokePortalEdgeFunction(slug, bodyPayload, fallbackCode, notDeployedMsg) {
    var cfg = getCfg();
    var sbBase = String(cfg.SUPABASE_URL || '')
      .trim()
      .replace(/\/rest\/v1\/?$/i, '')
      .replace(/\/+$/, '');
    var anonKey = String(cfg.SUPABASE_ANON_KEY || '').trim();
    if (!isConfiguredStr(sbBase) || !isConfiguredStr(anonKey)) {
      throw pbError('ERR_CONFIG_MISSING', 'Supabase URL / Anon Key are not configured in docs/js/config.js.');
    }
    var resp;
    try {
      resp = await fetch(sbBase + '/functions/v1/' + slug, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': anonKey
        },
        body: JSON.stringify(bodyPayload || {})
      });
    } catch (netErr) {
      throw pbError('ERR_NETWORK', 'Could not reach Edge Function ' + slug + ': ' + (netErr && netErr.message ? netErr.message : 'Network error'));
    }
    if (resp.status === 404) {
      throw pbError('ERR_FUNCTION_NOT_DEPLOYED', notDeployedMsg || ('Edge Function "' + slug + '" is not deployed on Supabase.'));
    }
    var json = await resp.json().catch(function () { return null; });
    if (!json || !json.ok) {
      var errObj = (json && json.error && typeof json.error === 'object') ? json.error : {};
      throw pbError(
        errObj.code || (json && json.code) || fallbackCode || 'ERR_INTERNAL',
        errObj.message || (json && json.message) || ('Edge Function failed (HTTP ' + resp.status + ').'),
        errObj.fieldErrors || (json && json.fieldErrors)
      );
    }
    return json.data || {};
  }

  // ==================== DISPATCH ROUTER ====================

  async function dispatch(envelope) {
    var safeReqId = (envelope && envelope.requestId) || genId('req_');
    var action = String((envelope && envelope.action) || '').trim();
    var payload = (envelope && envelope.payload) || {};
    var token = (envelope && (envelope.sessionToken || envelope.authToken)) || payload.sessionToken || '';
    if (token) {
      setActiveSessionToken(token);
    }

    try {
      var data = null;

      if (action === 'system.ping' || action === 'system.getShellStatus') {
        var sb = getSupabase();
        await sb.from('settings').select('setting_key').limit(1);
        data = { ok: true, databaseConnected: true, backend: 'SUPABASE_POSTGRES', serverTimeUtc: nowUtcIso(), serverTimeBangkok: formatBangkokTimestamp() };
      } else if (action === 'public.getBootstrap') {
        data = await handlePublicGetBootstrap(payload, token);
      } else if (action === 'auth.login') {
        clearSessionValidationCache();
        // Keep the deployed endpoint name for compatibility with cached clients.
        data = await invokePortalEdgeFunction(
          'auth-login-recaptcha',
          {
            username: payload.username || '',
            password: payload.password || '',
            rememberMe: Boolean(payload.rememberMe),
            deviceLabel: cleanSingleLine(payload.deviceLabel || '', 64)
          },
          'ERR_LOGIN_FAILED',
          'The sign-in service is unavailable. Please try again later.'
        );
        if (data && !data.challengeRequired && (data.sessionToken || data.authToken)) {
          setActiveSessionToken(data.sessionToken || data.authToken);
        }
      } else if (action === 'auth.logout') {
        clearSessionValidationCache();
        data = unwrapRpcResult(await getSupabase().rpc('pb_auth_logout', { p_session_token: token }));
        setActiveSessionToken('');
        if (global.PB_DRIVE && typeof global.PB_DRIVE.clearTokenCache === 'function') {
          global.PB_DRIVE.clearTokenCache();
        }
      } else if (action === 'auth.changeOwnPassword' || action === 'user.changeOwnPassword') {
        clearSessionValidationCache();
        data = unwrapRpcResult(await getSupabase().rpc('pb_user_change_own_password', {
          p_session_token: token,
          p_current_password: payload.currentPassword || '',
          p_new_password: payload.newPassword || ''
        }));
      } else if (action === 'auth.getSessionStatus') {
        clearSessionValidationCache();
        data = unwrapRpcResult(await getSupabase().rpc('pb_auth_get_session_status', { p_session_token: token }));
      } else if (action === 'auth.heartbeat') {
        var hbActState = cleanSingleLine(payload && payload.activityState, 40) || 'BROWSING';
        var hbCtx = (payload && payload.activityContext && typeof payload.activityContext === 'object' && !Array.isArray(payload.activityContext))
          ? payload.activityContext
          : {};
        var hbDev = cleanSingleLine(payload && payload.deviceLabel, 64);
        var hbRes = await getSupabase().rpc('pb_auth_heartbeat', {
          p_session_token: token,
          p_activity_state: hbActState,
          p_activity_context: hbCtx,
          p_device_label: hbDev
        });
        if (isMissingRpcError(hbRes, 'pb_auth_heartbeat')) {
          clearSessionValidationCache();
          var hbFallbackRes = await getSupabase().rpc('pb_auth_get_session_status', { p_session_token: token });
          var hbFallbackData = unwrapRpcResult(hbFallbackRes);
          data = {
            sessionId: (hbFallbackData && hbFallbackData.sessionId) || '',
            activityState: hbActState,
            pendingChallenge: null,
            blockedAlerts: [],
            fallback: true
          };
        } else {
          if (!hbRes || hbRes.error || (hbRes.data && hbRes.data.ok === false)) {
            clearSessionValidationCache();
          }
          data = unwrapRpcResult(hbRes);
        }
      } else if (action === 'auth.pollLoginChallenge') {
        clearSessionValidationCache();
        var pollRes = await getSupabase().rpc('pb_auth_poll_login_challenge', {
          p_challenge_id: cleanSingleLine(payload && payload.challengeId, 80),
          p_challenge_secret: cleanSingleLine(payload && payload.challengeSecret, 128)
        });
        if (isMissingRpcError(pollRes, 'pb_auth_poll_login_challenge')) {
          throw pbError('ERR_RPC_NOT_DEPLOYED', 'Smart session guard database migration is pending deployment.');
        }
        data = unwrapRpcResult(pollRes);
        if (data && data.challengeStatus === 'APPROVED' && (data.sessionToken || data.authToken)) {
          setActiveSessionToken(data.sessionToken || data.authToken);
        }
      } else if (action === 'auth.respondLoginChallenge') {
        clearSessionValidationCache();
        var respRes = await getSupabase().rpc('pb_auth_respond_login_challenge', {
          p_session_token: token,
          p_challenge_id: cleanSingleLine(payload && payload.challengeId, 80),
          p_decision: cleanSingleLine(payload && payload.decision, 24)
        });
        if (isMissingRpcError(respRes, 'pb_auth_respond_login_challenge')) {
          throw pbError('ERR_RPC_NOT_DEPLOYED', 'Smart session guard database migration is pending deployment.');
        }
        data = unwrapRpcResult(respRes);
        if (data && data.decision === 'APPROVED') {
          clearSessionValidationCache();
          setActiveSessionToken('');
          if (global.PB_DRIVE && typeof global.PB_DRIVE.clearTokenCache === 'function') {
            global.PB_DRIVE.clearTokenCache();
          }
        }
      } else if (action === 'auth.forceLoginChallenge') {
        clearSessionValidationCache();
        var forceRes = await getSupabase().rpc('pb_auth_force_login_challenge', {
          p_challenge_id: cleanSingleLine(payload && payload.challengeId, 80),
          p_challenge_secret: cleanSingleLine(payload && payload.challengeSecret, 128)
        });
        if (isMissingRpcError(forceRes, 'pb_auth_force_login_challenge')) {
          throw pbError('ERR_RPC_NOT_DEPLOYED', 'Smart session guard database migration is pending deployment.');
        }
        data = unwrapRpcResult(forceRes);
        if (data && (data.sessionToken || data.authToken)) {
          setActiveSessionToken(data.sessionToken || data.authToken);
        }
      } else if (action === 'auth.cancelLoginChallenge') {
        var cancelRes = await getSupabase().rpc('pb_auth_cancel_login_challenge', {
          p_challenge_id: cleanSingleLine(payload && payload.challengeId, 80),
          p_challenge_secret: cleanSingleLine(payload && payload.challengeSecret, 128)
        });
        if (isMissingRpcError(cancelRes, 'pb_auth_cancel_login_challenge')) {
          data = { cancelled: false, fallback: true };
        } else {
          data = unwrapRpcResult(cancelRes);
        }
      } else if (action === 'auth.getIntegrityLockStatus') {
        data = unwrapRpcResult(await getSupabase().rpc('pb_get_integrity_lock_status', {
          p_username: (payload && payload.username) || '',
          p_password: (payload && payload.password) || null,
          p_session_token: token || null
        }));
      } else if (action === 'privacy.acknowledge') {
        clearSessionValidationCache();
        data = unwrapRpcResult(await getSupabase().rpc('pb_privacy_acknowledge', {
          p_session_token: token,
          p_notice_version: payload.noticeVersion || '',
          p_acknowledged: Boolean(payload.acknowledged),
          p_marketing_opt_in: Boolean(payload.marketingOptIn)
        }));
      } else if (action === 'privacy.updateMarketing') {
        clearSessionValidationCache();
        data = unwrapRpcResult(await getSupabase().rpc('pb_privacy_update_marketing', {
          p_session_token: token,
          p_marketing_opt_in: Boolean(payload.marketingOptIn)
        }));
      } else if (action === 'admin.getDashboardSummary') {
        var dashAll = await Promise.all([
          getSupabase().rpc('pb_admin_get_dashboard_summary', { p_session_token: token }),
          getSupabase().from('settings').select('setting_key,setting_value').in('setting_key', ['CURRENT_PRIVACY_NOTICE_VERSION', 'LOGO_FILE_ID'])
        ]);
        var dashRaw = unwrapRpcResult(dashAll[0]) || {};
        var dashCounts = dashRaw.counts || {};
        var dashSetMap = {};
        (dashAll[1].data || []).forEach(function (s) { dashSetMap[s.setting_key] = s.setting_value; });
        var logoDiag = { available: false, detectedMimeType: 'default', adminMessage: 'Default embedded school logo active.' };
        if (dashSetMap.LOGO_FILE_ID) {
          var lDto = await resolvePublicMediaAssetDto(dashSetMap.LOGO_FILE_ID, 0);
          logoDiag = {
            available: Boolean(lDto && lDto.available),
            detectedMimeType: (lDto && lDto.mimeType) || 'image/png',
            adminMessage: lDto && lDto.available
              ? 'Custom school logo loaded from Google Drive (' + lDto.fileId + ').'
              : 'Configured LOGO_FILE_ID (' + dashSetMap.LOGO_FILE_ID + ') could not be resolved.'
          };
        }
        var totalUsersNum = Number(
          dashCounts.usersTotal !== undefined ? dashCounts.usersTotal : (dashCounts.totalUsers || dashRaw.totalUsersCount || 0)
        );
        var studentUsersNum = Number(
          dashCounts.studentsTotal !== undefined ? dashCounts.studentsTotal : (dashCounts.studentUsers || dashRaw.studentUsersCount || 0)
        );
        var adminUsersNum = Number(
          dashCounts.adminsTotal !== undefined
            ? dashCounts.adminsTotal
            : (dashCounts.adminUsers !== undefined ? dashCounts.adminUsers : Math.max(0, totalUsersNum - studentUsersNum))
        );
        var privacyChoicesNum = Number(
          dashCounts.privacyChoicesTotal !== undefined ? dashCounts.privacyChoicesTotal : (dashCounts.privacyChoices || dashRaw.privacyChoicesCount || 0)
        );
        data = Object.assign({}, dashRaw, {
          adminUser: dashRaw.currentUser || dashRaw.adminUser || null,
          totalUsersCount: totalUsersNum,
          studentUsersCount: studentUsersNum,
          adminUsersCount: adminUsersNum,
          activeSessionsCount: Number(dashCounts.activeSessions || dashRaw.activeSessionsCount || 0),
          privacyChoicesCount: privacyChoicesNum,
          coursesCount: Number(dashCounts.coursesTotal || 0),
          pendingPaymentsCount: Number(dashCounts.pendingPaymentsTotal || 0),
          unavailabilityCount: Number(dashCounts.unavailabilityTotal || 0),
          currentPrivacyNoticeVersion: dashSetMap.CURRENT_PRIVACY_NOTICE_VERSION || '2026-10-v1',
          logoDiagnostics: logoDiag
        });
      } else if (action === 'admin.listUsers') {
        var sbUsers = getSupabase();
        var uAll = await Promise.all([
          sbUsers.rpc('pb_admin_list_users', {
            p_session_token: token,
            p_search: '',
            p_role: 'ALL',
            p_status: 'ALL',
            p_limit: 500
          }),
          sbUsers.from('courses').select('course_id,course_code,title,status,sort_order,created_at_utc,updated_at_utc,version').order('sort_order', { ascending: true }),
          sbUsers.from('enrollments').select('user_id,course_id,status').eq('status', 'ACTIVE')
        ]);
        var uRes = unwrapRpcResult(uAll[0]) || {};
        var crsListRows = throwIfPgErr(uAll[1]) || [];
        var activeEnrRows = throwIfPgErr(uAll[2]) || [];
        var crsByIdMap = {};
        crsListRows.forEach(function (c) { crsByIdMap[c.course_id] = c; });

        var allUsers = Array.isArray(uRes.users) ? uRes.users : [];
        var usableAdminsCnt = allUsers.filter(function (x) { return x.role === 'ADMIN' && x.status === 'ACTIVE'; }).length;
        var activeStudentsCnt = allUsers.filter(function (x) { return x.role === 'STUDENT' && x.status === 'ACTIVE'; }).length;
        var inactiveStudentsCnt = allUsers.filter(function (x) { return x.role === 'STUDENT' && x.status !== 'ACTIVE'; }).length;

        var qKw = String(payload.searchQuery || '').trim().toLowerCase();
        var qRole = String(payload.roleFilter || 'ALL').trim().toUpperCase();
        var qStatus = String(payload.statusFilter || 'ALL').trim().toUpperCase();
        var pageOffset = Math.max(0, parseInt(payload.cursor || '0', 10) || 0);
        var pageLimit = Math.max(1, Math.min(500, parseInt(payload.limit || '50', 10) || 50));

        var matchedUsers = allUsers.filter(function (u) {
          if (qRole !== 'ALL' && String(u.role || '').toUpperCase() !== qRole) return false;
          if (qStatus !== 'ALL' && String(u.status || '').toUpperCase() !== qStatus) return false;
          if (qKw) {
            var hay = (String(u.username || '') + ' ' + String(u.fullName || '') + ' ' + String(u.email || '')).toLowerCase();
            if (hay.indexOf(qKw) === -1) return false;
          }
          return true;
        });

        var pageSlice = matchedUsers.slice(pageOffset, pageOffset + pageLimit);
        var nextCursorVal = (pageOffset + pageSlice.length) < matchedUsers.length ? String(pageOffset + pageSlice.length) : null;

        var mappedUsers = pageSlice.map(function (u) {
          var enrIds = Array.isArray(u.enrolledCourseIds) ? u.enrolledCourseIds : [];
          var enrDtos = enrIds.map(function (cid) {
            var c = crsByIdMap[cid];
            return {
              courseId: cid,
              courseCode: c ? c.course_code : cid,
              courseTitle: c ? c.title : cid
            };
          });
          return Object.assign({}, u, {
            activeEnrollments: enrDtos,
            financialReferences: {
              invoiceCount: Number(u.invoiceCount || 0),
              paymentCount: Number(u.paymentCount || 0)
            },
            isLastUsableAdmin: u.role === 'ADMIN' && u.status === 'ACTIVE' && usableAdminsCnt <= 1
          });
        });

        data = Object.assign({}, uRes, {
          items: mappedUsers,
          users: mappedUsers,
          totalMatched: matchedUsers.length,
          nextCursor: nextCursorVal,
          availableCourses: crsListRows.map(function (c) { return mapCourseRowToDto(c, 0, 0, 0); }),
          summaryCounts: {
            usableAdmins: usableAdminsCnt,
            activeStudents: activeStudentsCnt,
            inactiveStudents: inactiveStudentsCnt,
            totalActiveEnrollments: activeEnrRows.length
          }
        });
      } else if (action === 'admin.createUser' || action === 'admin.updateUser' || action === 'admin.saveUser' || action === 'admin.createStudentAccount') {
        clearSessionValidationCache();
        data = unwrapRpcResult(await getSupabase().rpc('pb_admin_save_user', { p_session_token: token, p_payload: payload }));
      } else if (action === 'admin.resetUserPassword') {
        clearSessionValidationCache();
        data = unwrapRpcResult(await getSupabase().rpc('pb_admin_reset_password', {
          p_session_token: token,
          p_user_id: payload.userId || '',
          p_new_password: payload.newPassword || '',
          p_expected_version: payload.expectedVersion !== undefined ? Number(payload.expectedVersion) : null
        }));
      } else if (action === 'admin.setUserEnrollments' || action === 'admin.assignEnrollment') {
        data = unwrapRpcResult(await getSupabase().rpc('pb_admin_set_user_enrollments', {
          p_session_token: token,
          p_user_id: payload.userId || '',
          p_course_ids: Array.isArray(payload.courseIds) ? payload.courseIds : []
        }));
      } else if (action === 'admin.setCourseEnrollments') {
        data = unwrapRpcResult(await getSupabase().rpc('pb_admin_set_course_enrollments', {
          p_session_token: token,
          p_course_id: payload.courseId || '',
          p_user_ids: Array.isArray(payload.userIds) ? payload.userIds : []
        }));
      } else if (action === 'admin.verifyActorPassword') {
        data = unwrapRpcResult(await getSupabase().rpc('pb_admin_verify_actor_password', {
          p_session_token: token,
          p_admin_password: payload.adminPassword || ''
        }));
      } else if (action === 'admin.requestEmailChangeOtp') {
        await requireSession(token, ['ADMIN']);
        data = await invokePortalEdgeFunction('send-admin-email-otp', {
          sessionToken: token,
          purpose: 'EMAIL_CHANGE',
          newEmail: cleanSingleLine(payload && payload.newEmail, 160),
          targetUserId: cleanSingleLine(payload && payload.targetUserId, 64)
        }, 'ERR_EMAIL_OTP_FAILED', 'SendGrid / Apps Script mailer is not deployed on Supabase yet.');
      } else if (action === 'portal.getReleaseAckStatus') {
        await requireSession(token, ['STUDENT', 'ADMIN']);
        var relVerCheck = cleanSingleLine(payload && payload.releaseVersion, 64);
        var ackCheckRes = await getSupabase().rpc('pb_portal_get_release_ack_status', {
          p_session_token: token,
          p_release_version: relVerCheck
        });
        if (ackCheckRes && ackCheckRes.error && (ackCheckRes.error.code === 'PGRST202' || String(ackCheckRes.error.message || '').indexOf('pb_portal_get_release_ack_status') !== -1)) {
          data = { releaseVersion: relVerCheck, acknowledged: false, fallback: true };
        } else {
          data = unwrapRpcResult(ackCheckRes) || { releaseVersion: relVerCheck, acknowledged: false };
        }
      } else if (action === 'portal.acknowledgeReleaseNotes') {
        var ackSes = await requireSession(token, ['STUDENT', 'ADMIN']);
        var relVerAck = cleanSingleLine(payload && payload.releaseVersion, 64);
        var ackSaveRes = await getSupabase().rpc('pb_portal_ack_release_notes', {
          p_session_token: token,
          p_release_version: relVerAck
        });
        if (ackSaveRes && ackSaveRes.error && (ackSaveRes.error.code === 'PGRST202' || String(ackSaveRes.error.message || '').indexOf('pb_portal_ack_release_notes') !== -1)) {
          await writeAuditEvent(ackSes.userId, ackSes.role, 'PORTAL_RELEASE_NOTES_ACK', 'ReleaseVersion', relVerAck, { releaseVersion: relVerAck });
          data = { releaseVersion: relVerAck, acknowledged: true, fallback: true };
        } else {
          data = unwrapRpcResult(ackSaveRes) || { releaseVersion: relVerAck, acknowledged: true };
        }
      } else if (action === 'portal.listAnnouncements') {
        await requireSession(token, ['STUDENT', 'ADMIN']);
        var listAnnRes = await getSupabase().rpc('pb_list_portal_announcements', {
          p_session_token: token,
          p_limit: Number(payload && payload.limit) || 40
        });
        if (listAnnRes && listAnnRes.error && (listAnnRes.error.code === 'PGRST202' || String(listAnnRes.error.message || '').indexOf('pb_list_portal_announcements') !== -1)) {
          throw pbError('ERR_RPC_NOT_DEPLOYED', 'Announcements database migration is pending deployment in Supabase SQL Editor.');
        }
        data = unwrapRpcResult(listAnnRes) || { announcements: [], unreadCount: 0 };
      } else if (action === 'portal.markAnnouncementRead') {
        await requireSession(token, ['STUDENT', 'ADMIN']);
        var markAnnRes = await getSupabase().rpc('pb_mark_announcement_read', {
          p_session_token: token,
          p_announcement_id: payload && payload.announcementId ? cleanSingleLine(payload.announcementId, 64) : null
        });
        data = unwrapRpcResult(markAnnRes) || { unreadCount: 0 };
      } else if (action === 'admin.createAnnouncement') {
        await requireSession(token, ['ADMIN']);
        var annPayload = payload && typeof payload === 'object' ? payload : {};
        var createAnnRes = await getSupabase().rpc('pb_admin_create_announcement', {
          p_session_token: token,
          p_payload: annPayload
        });
        if (createAnnRes && createAnnRes.error && (createAnnRes.error.code === 'PGRST202' || String(createAnnRes.error.message || '').indexOf('pb_admin_create_announcement') !== -1)) {
          throw pbError('ERR_RPC_NOT_DEPLOYED', 'Announcements SQL migration is pending deployment in Supabase SQL Editor.');
        }
        var createdAnnData = unwrapRpcResult(createAnnRes) || {};
        if (annPayload.sendEmail && createdAnnData.announcement && createdAnnData.announcement.announcementId) {
          var schoolNm = 'Pattanabhumi Biology';
          try {
            var schRow = await getSupabase().from('settings').select('setting_value').eq('setting_key', 'SCHOOL_NAME').maybeSingle();
            if (schRow && schRow.data && schRow.data.setting_value) {
              schoolNm = cleanSingleLine(schRow.data.setting_value, 100) || schoolNm;
            }
          } catch (_ignoreSchoolNm) {}
          var emailSummary;
          try {
            emailSummary = await invokePortalEdgeFunction('send-portal-announcement', {
              sessionToken: token,
              announcementId: createdAnnData.announcement.announcementId,
              recipientUserIds: createdAnnData.announcement.recipientUserIds || [],
              title: createdAnnData.announcement.title || '',
              category: createdAnnData.announcement.category || 'GENERAL',
              bodyText: createdAnnData.announcement.bodyText || '',
              linkUrl: createdAnnData.announcement.linkUrl || '',
              linkLabel: createdAnnData.announcement.linkLabel || '',
              schoolName: schoolNm
            }, 'ERR_ANNOUNCEMENT_EMAIL_FAILED', 'Edge Function send-portal-announcement unavailable.');
          } catch (mailEdgeErr) {
            emailSummary = {
              status: 'FAILED',
              sentCount: 0,
              failedCount: createdAnnData.announcement.recipientCount || 0,
              errorMessage: (mailEdgeErr && mailEdgeErr.message) || 'Email dispatch failed'
            };
          }
          createdAnnData.announcement.emailDeliverySummary = emailSummary;
          createdAnnData.emailDeliverySummary = emailSummary;
        }
        data = createdAnnData;
      } else if (action === 'admin.deleteAnnouncement') {
        await requireSession(token, ['ADMIN']);
        var delAnnRes = await getSupabase().rpc('pb_admin_delete_announcement', {
          p_session_token: token,
          p_announcement_id: cleanSingleLine(payload && payload.announcementId, 64)
        });
        data = unwrapRpcResult(delAnnRes) || { deleted: true };
      } else if (action === 'admin.deleteOrArchiveUser') {
        var delRpcRes = await getSupabase().rpc('pb_admin_delete_user', {
          p_session_token: token,
          p_user_id: payload.userId || '',
          p_hard_delete: Boolean(payload.hardDelete || payload.mode === 'HARD_DELETE'),
          p_expected_version: payload.expectedVersion !== undefined ? Number(payload.expectedVersion) : null,
          p_admin_password: payload.adminPassword || ''
        });
        if (delRpcRes && delRpcRes.error && (delRpcRes.error.code === 'PGRST202' || String(delRpcRes.error.message || '').indexOf('pb_admin_delete_user') !== -1)) {
          throw pbError('ERR_RPC_NOT_DEPLOYED', 'Please run supabase/manual_sql_patches.sql in Supabase Dashboard -> SQL Editor once to enable pb_admin_delete_user.');
        }
        data = unwrapRpcResult(delRpcRes);
      } else if (action === 'student.getProfile') {
        var sbProf = getSupabase();
        var pRes = unwrapRpcResult(await sbProf.rpc('pb_student_get_profile', {
          p_session_token: token,
          p_target_user_id: payload.targetUserId || payload.studentUserId || null
        })) || {};
        var profileUid = (pRes.user && pRes.user.userId) || payload.targetUserId || payload.studentUserId || '';
        var pCourses = Array.isArray(pRes.courses) ? pRes.courses : [];
        var pCourseIds = pCourses.map(function (c) { return c.courseId; }).filter(Boolean);

        var profAll = await Promise.all([
          pCourseIds.length > 0
            ? sbProf.from('sections').select('section_id,course_id').in('course_id', pCourseIds).eq('status', 'PUBLISHED')
            : Promise.resolve({ data: [] }),
          pCourseIds.length > 0
            ? sbProf.from('cards').select('card_id,course_id').in('course_id', pCourseIds).eq('status', 'PUBLISHED')
            : Promise.resolve({ data: [] }),
          pCourseIds.length > 0
            ? sbProf.rpc('pb_student_list_accessible_exam_sets', { p_session_token: token, p_exam_set_id: null, p_course_id: null })
            : Promise.resolve({ data: null }),
          profileUid
            ? sbProf.from('assessment_scores').select('*').eq('student_user_id', profileUid).eq('status', 'PUBLISHED').order('updated_at_utc', { ascending: false })
            : Promise.resolve({ data: [] }),
          sbProf.from('assessments').select('assessment_id,title')
        ]);

        var pubSecCnt = {}, pubCardCnt = {}, pubExamCnt = {}, pubScoreCnt = {}, profCrsMap = {}, profAsmMap = {};
        (profAll[0].data || []).forEach(function (s) { pubSecCnt[s.course_id] = (pubSecCnt[s.course_id] || 0) + 1; });
        (profAll[1].data || []).forEach(function (crd) { pubCardCnt[crd.course_id] = (pubCardCnt[crd.course_id] || 0) + 1; });
        var profExamSets = (profAll[2] && !profAll[2].error && profAll[2].data && profAll[2].data.ok && profAll[2].data.data && Array.isArray(profAll[2].data.data.examSets))
          ? profAll[2].data.data.examSets
          : [];
        profExamSets.forEach(function (ex) { pubExamCnt[ex.course_id] = (pubExamCnt[ex.course_id] || 0) + 1; });
        var profScoreRows = (profAll[3] && profAll[3].data) || [];
        profScoreRows.forEach(function (sc) { pubScoreCnt[sc.course_id] = (pubScoreCnt[sc.course_id] || 0) + 1; });
        (profAll[4].data || []).forEach(function (a) { profAsmMap[a.assessment_id] = a; });
        pCourses.forEach(function (c) {
          profCrsMap[c.courseId] = { course_id: c.courseId, course_code: c.courseCode, title: c.title };
        });

        var assignedCourses = pCourses.map(function (c) {
          return Object.assign({}, c, {
            publishedSectionCount: pubSecCnt[c.courseId] || 0,
            publishedCardCount: pubCardCnt[c.courseId] || 0,
            publishedExamCount: pubExamCnt[c.courseId] || 0,
            publishedScoreCount: pubScoreCnt[c.courseId] || 0
          });
        });

        data = Object.assign({}, pRes, {
          assignedCourses: assignedCourses,
          publishedScores: profScoreRows.map(function (r) { return mapAssessmentScoreRowDto(r, profCrsMap, profAsmMap); }),
          emptyStateMessage: 'No published biology courses are currently assigned to your account.'
        });
      } else if (action === 'admin.getFactoryResetPreview') {
        data = unwrapRpcResult(await getSupabase().rpc('pb_admin_factory_reset_preview', { p_session_token: token }));
      } else if (action === 'admin.requestFactoryResetOtp') {
        await requireSession(token, ['ADMIN']);
        data = await invokePortalEdgeFunction(
          'send-admin-email-otp',
          {
            sessionToken: token,
            purpose: 'FACTORY_RESET',
            designatedEmail: cleanSingleLine(payload && payload.designatedEmail, 160)
          },
          'ERR_EMAIL_OTP_FAILED',
          'Admin OTP email service is not deployed on Supabase yet.'
        );
      } else if (action === 'admin.executeFactoryReset') {
        var resetRpcRes = await getSupabase().rpc('pb_admin_execute_factory_reset', {
          p_session_token: token,
          p_mode: payload.resetMode || 'SELECTIVE',
          p_categories: Array.isArray(payload.selectedCategories) ? payload.selectedCategories : [],
          p_admin_password: payload.adminPassword || '',
          p_phrase: payload.confirmationPhrase || '',
          p_keep_current_admin: payload.keepCurrentAdmin !== false,
          p_otp_code: cleanSingleLine(payload && payload.otpCode, 16)
        });
        if (resetRpcRes && resetRpcRes.error && (resetRpcRes.error.code === 'PGRST202' || String(resetRpcRes.error.message || '').indexOf('pb_admin_execute_factory_reset') !== -1)) {
          throw pbError('ERR_RPC_NOT_DEPLOYED', 'Please run supabase/manual_sql_patches.sql in Supabase Dashboard -> SQL Editor once to enable pb_admin_execute_factory_reset.');
        }
        data = unwrapRpcResult(resetRpcRes);
      } else if (action === 'admin.getSettings') {
        data = await handleAdminGetSettings(token);
      } else if (action === 'admin.updateSettings' || action === 'admin.updateSchoolSettings') {
        data = await handleAdminUpdateSettings(payload, token);
      } else if (action === 'admin.savePublicWebsiteContent') {
        data = await handleAdminSavePublicWebsiteContent(payload, token);
      } else if (action === 'admin.uploadFile') {
        data = await handleDirectFileUpload(payload, token, true);
      } else if (action === 'payment.uploadReceipt') {
        data = await handleDirectFileUpload(Object.assign({}, payload || {}, { purpose: 'PAYMENT_RECEIPT', targetEntityType: '', targetEntityId: '' }), token, false);
      } else if (action === 'payment.verifySlip') {
        data = await handlePaymentVerifySlip(payload, token);
      } else if (action === 'admin.updateRdcwSettings') {
        data = await handleAdminUpdateRdcwSettings(payload, token);
      } else if (action === 'file.getContent') {
        data = await handleFileGetContent(payload, token);
      } else if (action === 'admin.listFiles') {
        data = await handleAdminListFiles(token);
      } else if (action === 'admin.removeFileReference') {
        data = await handleAdminRemoveFileReference(payload, token);
      } else if (action === 'admin.cleanupOrphanFiles') {
        data = await handleAdminCleanupOrphanFiles(payload, token);
      } else if (action === 'admin.organizeDriveFiles') {
        data = await handleAdminOrganizeDriveFiles(payload, token);
      } else if (action === 'admin.listCourses') {
        data = await handleAdminListCourses(payload, token);
      } else if (action === 'admin.getCourseEditorDetail') {
        data = await handleAdminGetCourseEditorDetail(payload, token);
      } else if (action === 'admin.saveCourse') {
        data = await handleAdminSaveCourse(payload, token);
      } else if (action === 'admin.deleteCourse') {
        data = await handleAdminDeleteCourse(payload, token);
      } else if (action === 'admin.saveSection') {
        data = await handleAdminSaveSection(payload, token);
      } else if (action === 'admin.reorderSections') {
        data = await handleAdminReorderSections(payload, token);
      } else if (action === 'admin.removeOrArchiveSection') {
        data = await handleAdminRemoveSection(payload, token);
      } else if (action === 'admin.saveCard') {
        data = await handleAdminSaveCard(payload, token);
      } else if (action === 'admin.reorderCards') {
        data = await handleAdminReorderCards(payload, token);
      } else if (action === 'admin.removeOrArchiveCard') {
        data = await handleAdminRemoveCard(payload, token);
      } else if (action === 'admin.listAssessments') {
        var ac = await handleAdminListCourses(payload, token);
        data = { assessments: ac.assessments, courses: ac.courses, gradingPolicyNotice: ac.gradingPolicyNotice };
      } else if (action === 'admin.saveAssessment') {
        data = await handleAdminSaveAssessment(payload, token);
      } else if (action === 'student.getCourseDetail') {
        data = await handleStudentGetCourseDetail(payload, token);
      } else if (action === 'student.listPublishedScores') {
        data = await handleListAssessmentScores(payload, token, false);
      } else if (action === 'admin.listAssessmentScores') {
        data = await handleListAssessmentScores(payload, token, true);
      } else if (action === 'admin.saveAssessmentScore') {
        data = await handleAdminSaveAssessmentScore(payload, token);
      } else if (action === 'payment.getStudentSummary') {
        data = await handlePaymentGetStudentSummary(payload, token);
      } else if (action === 'payment.createReservation') {
        data = await handlePaymentCreateReservation(payload, token);
      } else if (action === 'payment.cancelReservation') {
        data = await handlePaymentCancelReservation(payload, token);
      } else if (action === 'payment.confirmSubmission') {
        data = await handlePaymentConfirmSubmission(payload, token);
      } else if (action === 'admin.createInvoice') {
        data = await handleAdminCreateInvoice(payload, token);
      } else if (action === 'admin.editInvoice') {
        await requireSession(token, ['ADMIN']);
        throw pbError('ERR_IMMUTABLE_RECORD', 'Tuition invoices are accounting records and cannot be edited directly. Reject or cancel and create a corrected invoice instead.');
      } else if (action === 'admin.listInvoices') {
        data = await handleAdminListInvoices(payload, token);
      } else if (action === 'admin.deleteInvoice') {
        data = await handleAdminDeleteInvoice(payload, token);
      } else if (action === 'admin.listPendingPayments') {
        data = await handleAdminListPendingPayments(payload, token);
      } else if (action === 'admin.reviewPayment') {
        data = await handleAdminReviewPayment(payload, token);
      } else if (action === 'admin.runPaymentMaintenance' || action === 'admin.configureMaintenanceTrigger') {
        data = { ok: true, message: 'Maintenance checks run natively in PostgreSQL.' };
      } else if (action === 'calendar.getEvents') {
        data = await handleCalendarGetEvents(payload, token);
      } else if (action === 'admin.createCalendarEvent') {
        data = await handleAdminCreateCalendarEvent(payload, token);
      } else if (action === 'admin.deleteCalendarEvent') {
        data = await handleAdminDeleteCalendarEvent(payload, token);
      } else if (action === 'calendar.submitUnavailability') {
        data = await handleUnavailabilitySubmit(payload, token);
      } else if (action === 'calendar.listMyUnavailability') {
        data = await handleUnavailabilityList(payload, token, false);
      } else if (action === 'calendar.retryUnavailabilityEmail') {
        var rSes = await requireSession(token, ['STUDENT', 'ADMIN']);
        data = await handleUnavailabilityList(payload, token, rSes.role === 'ADMIN');
      } else if (action === 'admin.listUnavailabilityRequests') {
        data = await handleUnavailabilityList(payload, token, true);
      } else if (action === 'admin.updateUnavailabilityNote') {
        data = await handleAdminUpdateUnavailabilityNote(payload, token);
      } else if (action === 'admin.spreadsheet.parseGsheet') {
        data = await handleParseGsheetUrl(payload, token);
      } else if (action === 'video.progress.upsert') {
        var useKeepalive = Boolean(
          (envelope && envelope.keepalive) ||
          (envelope && envelope.options && envelope.options.keepalive) ||
          (payload && payload._keepalive)
        );
        var vpReq = payload || {};
        var vpSegs = Array.isArray(vpReq.newSegments) ? vpReq.newSegments : [];
        if (useKeepalive && vpSegs.length > 200) {
          vpSegs = vpSegs.slice(vpSegs.length - 200);
        }
        var vpRpcParams = {
          p_session_token: token,
          p_card_id: cleanSingleLine(vpReq.cardId, 64),
          p_course_id: cleanSingleLine(vpReq.courseId, 64),
          p_video_key: cleanSingleLine(vpReq.videoKey, 128),
          p_completion_mode: cleanSingleLine(vpReq.completionMode || 'EMBED_SEGMENTS', 32).toUpperCase(),
          p_duration_sec: Math.max(0, Number(vpReq.durationSec) || 0),
          p_new_segments: vpSegs,
          p_wall_delta_sec: Math.max(0, Number(vpReq.wallDeltaSec) || 0),
          p_playback_rate: Math.max(0.25, Math.min(4, Number(vpReq.playbackRate) || 1)),
          p_ended: Boolean(vpReq.ended),
          p_last_position_sec: (vpReq.lastPositionSec !== undefined && vpReq.lastPositionSec !== null && isFinite(Number(vpReq.lastPositionSec)))
            ? Math.max(0, Number(vpReq.lastPositionSec))
            : null
        };
        var vpRes;
        if (useKeepalive) {
          // pb_student_upsert_video_progress validates p_session_token server-side; skip async requireSession
          // so fetch(..., { keepalive: true }) fires synchronously on pagehide / visibilitychange.
          vpRes = await invokeRpcKeepalive('pb_student_upsert_video_progress', vpRpcParams, token);
        } else {
          await requireSession(token, ['STUDENT', 'ADMIN']);
          vpRes = await getSupabase().rpc('pb_student_upsert_video_progress', vpRpcParams);
        }
        if (vpRes && vpRes.error && (vpRes.error.code === 'PGRST202' || String(vpRes.error.message || '').indexOf('pb_student_upsert_video_progress') !== -1)) {
          throw pbError('ERR_RPC_NOT_DEPLOYED', 'Video progress tracking requires running supabase/migrations/20261224_video_prerequisites.sql in Supabase SQL Editor.');
        }
        data = unwrapRpcResult(vpRes);
      } else if (action === 'video.progress.list') {
        await requireSession(token, ['STUDENT', 'ADMIN']);
        var vlReq = payload || {};
        var vlCardIds = Array.isArray(vlReq.cardIds)
          ? vlReq.cardIds.map(function (c) { return cleanSingleLine(c, 64); }).filter(Boolean)
          : null;
        var vlRes = await getSupabase().rpc('pb_student_get_video_progress', {
          p_session_token: token,
          p_card_ids: vlCardIds && vlCardIds.length > 0 ? vlCardIds : null
        });
        if (vlRes && vlRes.error && (vlRes.error.code === 'PGRST202' || String(vlRes.error.message || '').indexOf('pb_student_get_video_progress') !== -1)) {
          data = { progress: [] };
        } else {
          data = unwrapRpcResult(vlRes) || { progress: [] };
        }
      } else if (action === 'admin.video.progress.list') {
        await requireSession(token, ['ADMIN']);
        var avlReq = payload || {};
        var avlCardIds = Array.isArray(avlReq.cardIds)
          ? avlReq.cardIds.map(function (c) { return cleanSingleLine(c, 64); }).filter(Boolean)
          : null;
        var avlRes = await getSupabase().rpc('pb_admin_list_student_video_progress', {
          p_session_token: token,
          p_target_user_id: cleanSingleLine(avlReq.targetUserId || avlReq.studentUserId, 64),
          p_card_ids: avlCardIds && avlCardIds.length > 0 ? avlCardIds : null
        });
        if (avlRes && avlRes.error && (avlRes.error.code === 'PGRST202' || String(avlRes.error.message || '').indexOf('pb_admin_list_student_video_progress') !== -1)) {
          data = { progress: [], migrationRequired: true };
        } else {
          data = unwrapRpcResult(avlRes) || { progress: [] };
        }
      } else if (action === 'admin.video.progress.override') {
        await requireSession(token, ['ADMIN']);
        var avoReq = payload || {};
        var avoRes = await getSupabase().rpc('pb_admin_override_video_progress', {
          p_session_token: token,
          p_target_user_id: cleanSingleLine(avoReq.targetUserId || avoReq.studentUserId, 64),
          p_card_id: cleanSingleLine(avoReq.cardId, 64),
          p_course_id: cleanSingleLine(avoReq.courseId, 64),
          p_video_key: cleanSingleLine(avoReq.videoKey, 128),
          p_is_completed: Boolean(avoReq.isCompleted),
          p_reason: cleanSingleLine(avoReq.reason || '', 240)
        });
        if (avoRes && avoRes.error && (avoRes.error.code === 'PGRST202' || String(avoRes.error.message || '').indexOf('pb_admin_override_video_progress') !== -1)) {
          throw pbError('ERR_RPC_NOT_DEPLOYED', 'Video prerequisite override requires running supabase/migrations/20261224_video_prerequisites.sql in Supabase SQL Editor.');
        }
        data = unwrapRpcResult(avoRes);
      } else if (
        DOMAIN_EXAM_ACTIONS_PREFIX.test(action) ||
        /^admin\.runStep\d+VerificationSuite$/.test(action)
      ) {
        if (!global.PBSupabaseExams || typeof global.PBSupabaseExams.dispatch !== 'function') {
          if (global.PBModuleLoader && typeof global.PBModuleLoader.ensureSupabaseExams === 'function') {
            await global.PBModuleLoader.ensureSupabaseExams();
          }
        }
        if (!global.PBSupabaseExams || typeof global.PBSupabaseExams.dispatch !== 'function') {
          throw pbError('ERR_MODULE_LOAD', 'Examination module failed to load. Please check your connection and try again.');
        }
        data = await global.PBSupabaseExams.dispatch(action, payload, token);
      } else {
        throw pbError('ERR_INVALID_ACTION', 'Action "' + action + '" is not implemented on the Supabase backend yet.');
      }

      return {
        ok: true,
        action: action,
        requestId: safeReqId,
        serverTimeUtc: nowUtcIso(),
        serverTimeBangkok: formatBangkokTimestamp(),
        data: data
      };
    } catch (err) {
      var rawCode = (err && (err.pbCode || err.code)) || 'ERR_INTERNAL';
      var rawMessage = (err && err.message) || String(err || 'Unexpected error.');
      var isNetErr = rawCode === 'ERR_NETWORK' || isTransientNetworkError(err) || isTransientNetworkError(rawMessage);
      return {
        ok: false,
        action: action,
        requestId: safeReqId,
        serverTimeUtc: nowUtcIso(),
        serverTimeBangkok: formatBangkokTimestamp(),
        error: {
          code: isNetErr ? 'ERR_NETWORK' : rawCode,
          message: isNetErr
            ? ('Connection interrupted while running "' + (action || 'request') + '". ' + (rawMessage ? ('Details: ' + rawMessage.slice(0, 220)) : 'Please check your internet connection and try again.'))
            : rawMessage,
          fieldErrors: (err && err.fieldErrors) || {}
        }
      };
    }
  }

  async function smartSearch({ query, candidates, signal }) {
    const cfg = getCfg();
    const token = getActiveSessionToken();
    if (!token) return { fallback: true };
    if (signal && signal.aborted) return { fallback: true, aborted: true, reason: 'aborted' };
    const safeCandidates = Array.isArray(candidates) ? candidates.slice(0, 120) : [];
    const controller = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => controller.abort();
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 9000);
    try {
      const res = await fetch(cfg.SUPABASE_URL.replace(/\/+$/, '') + '/functions/v1/smart-search', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, 'x-pb-session': token },
        body: JSON.stringify({ query, candidates: safeCandidates })
      });
      if (signal && signal.aborted) return { fallback: true, aborted: true, reason: 'aborted' };
      if (res.status === 404) return { fallback: true, reason: 'ai_unavailable' };
      return res.ok ? await res.json() : { fallback: true, reason: 'http_' + res.status };
    } catch (_err) {
      if (signal && signal.aborted) return { fallback: true, aborted: true, reason: 'aborted' };
      return { fallback: true, reason: timedOut ? 'timeout' : 'network_error' };
    } finally {
      clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  global.PBBackend = Object.assign(global.PBBackend || {}, { smartSearch });
  global.PBSupabaseBackend = {
    getSupabase: getSupabase,
    setActiveSessionToken: setActiveSessionToken,
    getActiveSessionToken: getActiveSessionToken,
    requireSession: requireSession,
    unwrapRpcResult: unwrapRpcResult,
    pbError: pbError,
    genId: genId,
    nowUtcIso: nowUtcIso,
    todayBangkokYmd: todayBangkokYmd,
    formatBangkokTimestamp: formatBangkokTimestamp,
    cleanSingleLine: cleanSingleLine,
    toArabicNumerals: toArabicNumerals,
    parseJsonSafe: parseJsonSafe,
    normalizeRichTextDoc: normalizeRichTextDoc,
    throwIfPgErr: throwIfPgErr,
    writeAuditEvent: writeAuditEvent,
    upsertSettingKeys: upsertSettingKeys,
    dispatch: dispatch
  };
})(window);
