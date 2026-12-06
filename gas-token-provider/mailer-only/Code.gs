/**
 * gas-token-provider/mailer-only/Code.gs
 * Decoupled Server-to-Server Gmail OTP & Announcement Mailer (NO doGet token minting!)
 *
 * Security Principle:
 *   - NEVER exposes `ScriptApp.getOAuthToken()` via `doGet()`.
 *   - Accepts authenticated server-to-server `doPost()` calls ONLY from Supabase Edge Functions
 *     (`send-admin-email-otp`, `send-announcement-email`) using a dedicated `GAS_EMAIL_SECRET`.
 */

var DEFAULT_FALLBACK_SECRET_ = 'REPLACE_WITH_YOUR_RANDOM_SECRET_KEY';
var DEFAULT_FROM_GMAIL_ = 'pattanabhumi.biology@gmail.com';
var DEFAULT_SENDER_NAME_ = 'Pattanabhumi Biology';

function pbReadEmailSecret_() {
  var configured = '';
  try {
    var props = PropertiesService.getScriptProperties();
    if (props) {
      configured = String(props.getProperty('GAS_EMAIL_SECRET') || '').trim();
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

function doGet() {
  return pbJsonResponse_({
    ok: false,
    code: 'ERR_METHOD_NOT_ALLOWED',
    error: 'GET token minting is disabled on the Gmail mailer project.'
  });
}

function doPost(e) {
  var body = {};
  try {
    var rawText = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
    body = rawText ? JSON.parse(rawText) : {};
  } catch (_err) {
    return pbJsonResponse_({ ok: false, code: 'ERR_BAD_REQUEST', error: 'Invalid JSON body.' });
  }

  var providedSecret = typeof body.secret === 'string' ? body.secret.trim() : '';
  var expectedSecret = pbReadEmailSecret_();
  if (!expectedSecret || expectedSecret === DEFAULT_FALLBACK_SECRET_ || !pbConstantTimeEquals_(providedSecret, expectedSecret)) {
    return pbJsonResponse_({ ok: false, code: 'ERR_UNAUTHORIZED', error: 'Unauthorized: invalid or unconfigured GAS_EMAIL_SECRET.' });
  }

  var toEmail = String(body.toEmail || '').trim();
  var subject = String(body.subject || '').trim();
  if (!toEmail || !subject) {
    return pbJsonResponse_({ ok: false, code: 'ERR_VALIDATION_FAILED', error: 'toEmail and subject are required.' });
  }

  try {
    var opts = {
      name: String(body.senderName || DEFAULT_SENDER_NAME_).trim() || DEFAULT_SENDER_NAME_,
      htmlBody: String(body.htmlBody || '')
    };
    var fromEmail = String(body.fromEmail || DEFAULT_FROM_GMAIL_).trim().toLowerCase();
    var aliases = GmailApp.getAliases().map(function (a) { return String(a || '').toLowerCase(); });
    if (fromEmail && aliases.indexOf(fromEmail) !== -1) {
      opts.from = fromEmail;
    }
    GmailApp.sendEmail(toEmail, subject, String(body.textBody || subject), opts);
    return pbJsonResponse_({
      ok: true,
      sentTo: toEmail,
      sentFrom: opts.from || DEFAULT_FROM_GMAIL_
    });
  } catch (mailErr) {
    return pbJsonResponse_({ ok: false, code: 'ERR_MAIL_FAILED', error: String(mailErr && mailErr.message ? mailErr.message : mailErr) });
  }
}

function _authorizeMailerScopeOnce_() {
  GmailApp.getAliases();
}
