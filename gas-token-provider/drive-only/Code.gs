/**
 * gas-token-provider/drive-only/Code.gs
 * Decoupled Google Drive-ONLY OAuth Token Provider (ZERO Gmail scopes!)
 *
 * Security Principle:
 *   This Apps Script project ONLY requests `https://www.googleapis.com/auth/drive`
 *   (no `mail.google.com` scope). Tokens minted by `mint-drive-token` can NEVER
 *   read or send Gmail messages.
 *
 * Deployment:
 *   1. Create a dedicated Apps Script project for Drive tokens.
 *   2. Set Script Property `GAS_SECRET_KEY` to a freshly rotated 32+ char random secret.
 *   3. Match `GAS_SECRET_KEY` and `GAS_TOKEN_WEBAPP_URL` in Supabase Edge Function
 *      Secrets for `mint-drive-token`.
 */

var DEFAULT_FALLBACK_SECRET_ = 'REPLACE_WITH_YOUR_RANDOM_SECRET_KEY';

function pbReadConfiguredSecret_() {
  var configured = '';
  try {
    var props = PropertiesService.getScriptProperties();
    if (props) {
      configured = String(props.getProperty('GAS_SECRET_KEY') || '').trim();
    }
  } catch (_e) {}
  return configured || DEFAULT_FALLBACK_SECRET_;
}

function pbConstantTimeEquals_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (!sa || !sb || sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function pbJsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var body = {};
  try {
    var raw = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '{}';
    body = JSON.parse(raw || '{}') || {};
  } catch (_parseErr) {
    return pbJsonResponse_({
      ok: false,
      code: 'ERR_INVALID_JSON',
      error: 'Invalid JSON request body.'
    });
  }
  var providedSecret = typeof body.secret === 'string' ? body.secret.trim() : '';
  var expectedSecret = pbReadConfiguredSecret_();
  if (!expectedSecret || expectedSecret === DEFAULT_FALLBACK_SECRET_ || !pbConstantTimeEquals_(providedSecret, expectedSecret)) {
    return pbJsonResponse_({
      ok: false,
      code: 'ERR_UNAUTHORIZED',
      error: 'Unauthorized: invalid, missing, or unconfigured GAS secret.'
    });
  }
  try {
    var oauthToken = ScriptApp.getOAuthToken();
    return pbJsonResponse_({
      ok: true,
      token: oauthToken,
      expiresInSeconds: 3000
    });
  } catch (err) {
    return pbJsonResponse_({
      ok: false,
      error: 'Failed to retrieve Drive OAuth token: ' + String(err && err.message ? err.message : err)
    });
  }
}

function doGet(_e) {
  return pbJsonResponse_({
    ok: false,
    code: 'ERR_METHOD_NOT_ALLOWED',
    error: 'Deprecated: send secret via POST JSON body { "secret": "..." }.'
  });
}

function _authorizeDriveScopeOnce_() {
  DriveApp.getRootFolder().getName();
}
