import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const ALLOWED_ORIGIN_EXACT = new Set<string>(["https://hexionx.github.io"]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isAllowedOrigin(origin: string, allowEmpty = false): boolean {
  const o = String(origin || "").trim();
  if (!o) return allowEmpty;
  if (ALLOWED_ORIGIN_EXACT.has(o)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(o);
}

function getCorsHeaders(req?: Request): Record<string, string> {
  const origin = (req?.headers.get("origin") || "").trim();
  const h: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-pb-session",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (origin && isAllowedOrigin(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
  }
  return h;
}

function withCors(req: Request, resp: Response): Response {
  const cors = getCorsHeaders(req);
  const outHeaders = new Headers(resp.headers);
  for (const [k, v] of Object.entries(cors)) outHeaders.set(k, v);
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: outHeaders });
}

const corsHeaders = {
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-pb-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function escapeHtml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBangkokTimestamp(dateInput: Date): string {
  const bkkDate = new Date(dateInput.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${bkkDate.getUTCFullYear()}-${pad(bkkDate.getUTCMonth() + 1)}-${pad(bkkDate.getUTCDate())} ${pad(bkkDate.getUTCHours())}:${pad(bkkDate.getUTCMinutes())}:${pad(bkkDate.getUTCSeconds())} ICT (UTC+07:00)`;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function buildEmailChangeTemplate(
  actorUsername: string,
  recipientEmail: string,
  otpDisplay: string,
  expiresAtBangkok: string,
  gasFromEmail: string,
) {
  return renderOtpEmail("email", actorUsername, recipientEmail, otpDisplay, expiresAtBangkok, gasFromEmail);
}

function buildFactoryResetTemplate(
  actorUsername: string,
  recipientEmail: string,
  otpDisplay: string,
  expiresAtBangkok: string,
  gasFromEmail: string,
) {
  return renderOtpEmail("reset", actorUsername, recipientEmail, otpDisplay, expiresAtBangkok, gasFromEmail);
}

function renderOtpEmail(
  kind: "email" | "reset",
  actorUsername: string,
  recipientEmail: string,
  otpDisplay: string,
  expiresAtBangkok: string,
  gasFromEmail: string,
) {
  const reset = kind === "reset";
  const subject = `[${otpDisplay}] Pattanabhumi Biology — ${reset ? "System Reset" : "Admin Email"} Verification Code`;
  const preheader = reset
    ? `CRITICAL: Use code ${otpDisplay} within 10 minutes to authorize Database Factory Reset.`
    : `Use code ${otpDisplay} within 10 minutes to verify ${recipientEmail}.`;
  const title = reset ? "Critical · Database Factory Reset" : "Administrator Email Verification";
  const intro = reset
    ? "Enter this code only if you intend to permanently delete portal data."
    : "Enter this code in the browser where you started your email change.";
  const target = reset ? "Database Factory Reset / Selective Deletion" : `Verify ${recipientEmail}`;
  const helper = "Expires in 10 minutes · Do not share this code";
  const warning = "Confirming with this code, your administrator password and “FACTORY RESET” permanently deletes the selected records. This cannot be undone.";
  const notice = reset
    ? "If you did not request this reset, ignore this email and review your administrator account security."
    : "If you did not request this change, ignore this email.";
  const text = [
    `Pattanabhumi Biology — ${title}`,
    `Verification Code: ${otpDisplay}`,
    "",
    `Requested by: ${actorUsername}`,
    `Target: ${target}`,
    `Expires: ${expiresAtBangkok}`,
    ...(reset ? [`Recipient: ${recipientEmail}`] : []),
    "",
    helper,
    ...(reset ? [`WARNING: ${warning}`] : []),
    notice,
  ].join("\n");

  const accent = reset ? "#9F1239" : "#047857";
  const tint = reset ? "#FFF1F2" : "#F0FDF4";
  const darkAccent = reset ? "#FDA4AF" : "#34D399";
  const sender = escapeHtml(gasFromEmail);
  const rows = [
    ["Requested by", actorUsername],
    ["Action / Target", target],
    ["Valid until", expiresAtBangkok],
  ].map(([label, value]) => `
    <tr>
      <th scope="row" align="left" valign="top" class="pb-email-muted" style="width:40%;padding:3px 6px 3px 0;color:#475569;font-weight:600;">${label}</th>
      <td valign="top" style="padding:3px 0;word-break:break-word;overflow-wrap:anywhere;">${escapeHtml(value)}</td>
    </tr>`).join("");

  const darkStyles = (prefix: string) => `
    ${prefix}.pb-email-bg { background-color:#0B1120 !important; }
    ${prefix}.pb-email-card, ${prefix}.pb-email-header { background-color:#111827 !important; }
    ${prefix}.pb-email-text, ${prefix}.pb-email-meta { color:#F8FAFC !important; }
    ${prefix}.pb-email-muted, ${prefix}.pb-email-footer { color:#CBD5E1 !important; }
    ${prefix}.pb-email-meta, ${prefix}.pb-email-footer { background-color:#1E293B !important; }
    ${prefix}.pb-email-title, ${prefix}.pb-otp-box, ${prefix}.pb-email-warning {
      background-color:${reset ? "#401928" : "#07372C"} !important;
      border-color:${darkAccent} !important;
      color:${darkAccent} !important;
    }
    ${prefix}.pb-otp-code { color:${darkAccent} !important; }`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
  <style>
    a[x-apple-data-detectors] { color:inherit !important; text-decoration:none !important; font-size:inherit !important; font-family:inherit !important; font-weight:inherit !important; line-height:inherit !important; }
    u + #body a { color:inherit !important; text-decoration:none !important; }
    @media (prefers-color-scheme: dark) { ${darkStyles("")} }
    ${darkStyles("[data-ogsc] ")}
    @media only screen and (max-width: 480px) {
      .pb-email-outer { padding:12px 8px !important; }
      .pb-email-body { padding:20px 18px !important; }
      .pb-otp-code { font-size:28px !important; letter-spacing:3px !important; }
    }
  </style>
</head>
<body id="body" class="pb-email-bg" style="margin:0;padding:0;background-color:#F1F5F9;font-family:Arial,sans-serif;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader)}</div>
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${"&zwnj;&nbsp;".repeat(64)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="pb-email-bg" style="background-color:#F1F5F9;table-layout:fixed;">
    <tr><td align="center" class="pb-email-outer" style="padding:28px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="pb-email-card" style="max-width:520px;table-layout:fixed;background-color:#FFFFFF;border-radius:16px;overflow:hidden;">
        <tr><td height="4" style="height:4px;font-size:0;line-height:0;background-color:${reset ? "#E11D48" : "#059669;background-image:linear-gradient(90deg,#06B6D4,#059669)"};"></td></tr>
        <tr><td align="center" class="pb-email-header" style="padding:18px 24px 14px 24px;">
          <img src="https://hexionx.github.io/ppb-web/assets/email-logo.png" alt="Pattanabhumi Biology" width="176" style="display:block;width:176px;max-width:100%;height:auto;border:0;" />
        </td></tr>
        <tr><td align="center" class="pb-email-body pb-email-text" style="padding:8px 26px 22px;color:#334155;font-size:14px;line-height:1.5;">
          <span class="pb-email-title" style="display:inline-block;padding:5px 12px;border-radius:24px;background-color:${tint};color:${accent};font-size:13px;font-weight:700;">${title}</span>
          <p style="margin:12px 0 16px;">${intro}</p>
          <div class="pb-otp-box" style="padding:20px 18px;border-radius:14px;background-color:${tint};border:1px solid ${reset ? "#FECDD3" : "#A7F3D0"};text-align:center;">
            <span class="pb-otp-code" style="display:block;color:${reset ? "#9F1239" : "#0F2419"};font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:32px;font-weight:800;letter-spacing:4px;line-height:1.2;white-space:nowrap;user-select:all;-webkit-user-select:all;">${escapeHtml(otpDisplay)}</span>
            <p class="pb-email-muted" style="margin:8px 0 0;font-size:12px;color:#475569;">${helper}</p>
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" class="pb-email-meta" style="margin-top:14px;table-layout:fixed;background-color:#F8FAFC;border-radius:12px;padding:12px 16px;font-size:12.5px;line-height:1.5;color:#334155;text-align:left;">
            ${rows}
          </table>
          ${reset ? `<div class="pb-email-warning" style="margin-top:12px;padding:12px 16px;border-radius:12px;text-align:left;background-color:#FFF1F2;color:#9F1239;font-size:13px;"><strong>Irreversible deletion.</strong> ${warning}</div>` : ""}
          <p class="pb-email-muted" style="margin:16px 0 0;color:#475569;font-size:13px;">${notice}</p>
        </td></tr>
        <tr><td align="center" class="pb-email-footer" style="padding:16px;background-color:#F8FAFC;color:#475569;font-size:12px;line-height:1.6;overflow-wrap:anywhere;">
          <a href="https://hexionx.github.io/ppb-web/" style="color:inherit;font-weight:700;">Open Portal</a> &middot;
          <a href="mailto:${sender}" style="color:inherit;">${sender}</a><br />
          &copy; 2026 Pattanabhumi Biology. All rights reserved.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  return { subject, text, html };
}

Deno.serve(async (req: Request) => {
  const origin = (req.headers.get("origin") || "").trim();
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const isInternalSrv = Boolean(serviceRoleKey && req.headers.get("authorization") === `Bearer ${serviceRoleKey}`);
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      status: isAllowedOrigin(origin, isInternalSrv) ? 200 : 403,
      headers: getCorsHeaders(req),
    });
  }
  if (!isAllowedOrigin(origin, isInternalSrv)) {
    return withCors(req, jsonResponse({ ok: false, error: { code: "ERR_ORIGIN_FORBIDDEN", message: "Origin not allowed." } }, 403));
  }
  return withCors(req, await handleAdminOtpRequest(req));
});

async function handleAdminOtpRequest(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: { code: "ERR_METHOD_NOT_ALLOWED", message: "POST required." } }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({
        ok: false,
        error: { code: "ERR_CONFIG_MISSING", message: "Supabase function environment variables are missing." },
      }, 500);
    }

    let gasWebappUrl = (Deno.env.get("GAS_EMAIL_WEBAPP_URL") || "").trim();
    let gasSecret = (Deno.env.get("GAS_EMAIL_SECRET") || "").trim();
    const gasFromEmail = (Deno.env.get("GAS_FROM_EMAIL") || "pattanabhumi.biology@gmail.com").trim();
    if (!gasWebappUrl || !gasSecret) {
      const secResp = await fetch(
        `${supabaseUrl}/rest/v1/private_server_secrets?secret_key=in.(GAS_EMAIL_WEBAPP_URL,GAS_EMAIL_SECRET)&select=secret_key,secret_value`,
        {
          headers: {
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
          },
        },
      );
      if (secResp.ok) {
        const rows = await secResp.json().catch(() => []);
        for (const r of Array.isArray(rows) ? rows : []) {
          if (r.secret_key === "GAS_EMAIL_WEBAPP_URL" && !gasWebappUrl) {
            gasWebappUrl = String(r.secret_value || "").trim();
          }
          if (r.secret_key === "GAS_EMAIL_SECRET" && !gasSecret) {
            gasSecret = String(r.secret_value || "").trim();
          }
        }
      }
    }
    const useGasMailer = Boolean(gasWebappUrl && gasSecret);

    const resendApiKey = (Deno.env.get("RESEND_API_KEY") || "").trim();
    if (!useGasMailer && !resendApiKey) {
      return jsonResponse({
        ok: false,
        error: {
          code: "ERR_MAILER_NOT_CONFIGURED",
          message: "No email delivery provider is configured. Set GAS_EMAIL_WEBAPP_URL and GAS_EMAIL_SECRET (recommended for Gmail) or RESEND_API_KEY in Supabase Dashboard -> Edge Functions -> Secrets.",
        },
      }, 400);
    }

    const body = await req.json().catch(() => ({}));
    const sessionToken = String(body.sessionToken || req.headers.get("x-pb-session") || "").trim();
    const rawPurpose = String(body.purpose || "EMAIL_CHANGE").trim().toUpperCase();

    if (rawPurpose !== "EMAIL_CHANGE" && rawPurpose !== "FACTORY_RESET") {
      return jsonResponse({
        ok: false,
        error: { code: "ERR_VALIDATION_FAILED", message: "Unsupported verification code purpose." },
      }, 400);
    }
    const purpose = rawPurpose;

    if (!sessionToken) {
      return jsonResponse({
        ok: false,
        error: { code: "ERR_AUTH_REQUIRED", message: "Administrator session token is required." },
      }, 401);
    }

    // Validate caller session via SECURITY DEFINER RPC
    const authResp = await fetch(`${supabaseUrl}/rest/v1/rpc/pb_validate_session`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({
        p_session_token: sessionToken,
        p_allowed_roles: ["ADMIN"],
      }),
    });

    const authJson = await authResp.json().catch(() => ({}));
    if (!authResp.ok || !authJson?.ok || !authJson?.data?.userId) {
      return jsonResponse({
        ok: false,
        error: {
          code: authJson?.error?.code || "ERR_FORBIDDEN_ROLE",
          message: authJson?.error?.message || "Valid administrator session required.",
        },
      }, 403);
    }

    const actorUserId = String(authJson.data.userId);
    const actorUsername = String(authJson.data?.user?.username || actorUserId);

    // Resolve recipient email & domain-separated target_email storage key
    let recipientEmail = "";
    let storedTargetEmail = "";

    if (purpose === "FACTORY_RESET") {
      // Strictly resolve locked recipient email server-side from public.users for actorUserId
      // (fallback to configured ADMIN_NOTIFICATION_EMAIL / CONTACT_EMAIL only if admin user email is empty/invalid).
      const userResp = await fetch(
        `${supabaseUrl}/rest/v1/users?user_id=eq.${encodeURIComponent(actorUserId)}&select=email&limit=1`,
        {
          headers: {
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
          },
        },
      );
      if (userResp.ok) {
        const userRows = await userResp.json().catch(() => []);
        const candidate = Array.isArray(userRows) && userRows[0] ? String(userRows[0].email || "").trim() : "";
        if (candidate && EMAIL_REGEX.test(candidate)) {
          recipientEmail = candidate;
        }
      }

      if (!recipientEmail) {
        const settingsResp = await fetch(
          `${supabaseUrl}/rest/v1/settings?setting_key=in.(ADMIN_NOTIFICATION_EMAIL,CONTACT_EMAIL)&select=setting_key,setting_value`,
          {
            headers: {
              "apikey": serviceRoleKey,
              "Authorization": `Bearer ${serviceRoleKey}`,
            },
          },
        );
        if (settingsResp.ok) {
          const settingsRows = await settingsResp.json().catch(() => []);
          const byKey: Record<string, string> = {};
          for (const row of Array.isArray(settingsRows) ? settingsRows : []) {
            if (row && typeof row.setting_key === "string") {
              byKey[row.setting_key] = String(row.setting_value || "").trim();
            }
          }
          const fallbackCandidate = byKey["ADMIN_NOTIFICATION_EMAIL"] || byKey["CONTACT_EMAIL"] || "";
          if (fallbackCandidate && EMAIL_REGEX.test(fallbackCandidate)) {
            recipientEmail = fallbackCandidate;
          }
        }
      }

      if (!recipientEmail || !EMAIL_REGEX.test(recipientEmail)) {
        return jsonResponse({
          ok: false,
          error: {
            code: "ERR_VALIDATION_FAILED",
            message: "No valid administrator email address is configured for your account. Set an administrator email first before requesting a Factory Reset verification code.",
          },
        }, 400);
      }

      storedTargetEmail = `factory_reset:${recipientEmail.toLowerCase()}`;
    } else {
      const newEmail = String(body.newEmail || "").trim();
      if (!newEmail || !EMAIL_REGEX.test(newEmail)) {
        return jsonResponse({
          ok: false,
          error: { code: "ERR_VALIDATION_FAILED", message: "Please provide a valid target email address." },
        }, 400);
      }
      recipientEmail = newEmail;
      storedTargetEmail = newEmail.toLowerCase();
    }

    // Rate-limit OTP generation: max 1 per 45s per admin+target_email, max 5 per 10m per admin
    const tenMinAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const recentResp = await fetch(
      `${supabaseUrl}/rest/v1/admin_email_otps?actor_user_id=eq.${encodeURIComponent(actorUserId)}&created_at_utc=gte.${encodeURIComponent(tenMinAgoIso)}&select=otp_id,target_email,created_at_utc&order=created_at_utc.desc&limit=10`,
      {
        headers: {
          "apikey": serviceRoleKey,
          "Authorization": `Bearer ${serviceRoleKey}`,
        },
      },
    );
    if (recentResp.ok) {
      const recentRows: Array<Record<string, unknown>> = await recentResp.json().catch(() => []);
      if (recentRows.length >= 5) {
        return jsonResponse({
          ok: false,
          error: {
            code: "ERR_RATE_LIMITED",
            message: "Too many verification codes requested recently. Please wait 10 minutes before requesting another code.",
          },
        }, 429);
      }
      const sameTarget = recentRows.find(
        (r) => String(r.target_email || "").trim().toLowerCase() === storedTargetEmail.toLowerCase(),
      );
      if (sameTarget && sameTarget.created_at_utc) {
        const ageSec = (Date.now() - Date.parse(String(sameTarget.created_at_utc))) / 1000;
        if (isFinite(ageSec) && ageSec < 45) {
          const waitSec = Math.max(1, Math.ceil(45 - ageSec));
          return jsonResponse({
            ok: false,
            error: {
              code: "ERR_RATE_LIMITED",
              message: `Please wait ${waitSec} seconds before requesting another verification code.`,
            },
          }, 429);
        }
      }
    }

    // Cryptographically random 8-character alphanumeric OTP (2 uppercase letters + 6 digits)
    const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const randBuf = new Uint32Array(3);
    crypto.getRandomValues(randBuf);
    const prefix = LETTERS[randBuf[0] % 26] + LETTERS[randBuf[1] % 26];
    const digits = String(randBuf[2] % 1000000).padStart(6, "0");
    const otpCode = `${prefix}${digits}`; // Canonical 8-char code stored/hashed: e.g. "AB482910"
    const otpDisplay = `${prefix}-${digits}`; // Readable email display: e.g. "AB-482910"
    const otpHashHex = await sha256Hex(otpCode);
    const otpId = `otp_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const expiresDate = new Date(Date.now() + 10 * 60 * 1000);
    const expiresAtUtc = expiresDate.toISOString();
    const expiresAtBangkok = formatBangkokTimestamp(expiresDate);

    const insertResp = await fetch(`${supabaseUrl}/rest/v1/admin_email_otps`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Prefer": "return=minimal",
      },
      body: JSON.stringify({
        otp_id: otpId,
        actor_user_id: actorUserId,
        target_email: storedTargetEmail,
        otp_sha256_hex: otpHashHex,
        attempt_count: 0,
        expires_at_utc: expiresAtUtc,
      }),
    });

    if (!insertResp.ok) {
      const errTxt = await insertResp.text();
      return jsonResponse({
        ok: false,
        error: { code: "ERR_INTERNAL", message: `Failed to store verification code: ${errTxt}` },
      }, 500);
    }

    const cleanupStoredOtp = async () => {
      await fetch(`${supabaseUrl}/rest/v1/admin_email_otps?otp_id=eq.${encodeURIComponent(otpId)}`, {
        method: "DELETE",
        headers: {
          "apikey": serviceRoleKey,
          "Authorization": `Bearer ${serviceRoleKey}`,
        },
      }).catch(() => {});
    };

    const emailPayload = purpose === "FACTORY_RESET"
      ? buildFactoryResetTemplate(actorUsername, recipientEmail, otpDisplay, expiresAtBangkok, gasFromEmail)
      : buildEmailChangeTemplate(actorUsername, recipientEmail, otpDisplay, expiresAtBangkok, gasFromEmail);

    let sentFrom = "";
    let providerUsed = "";

    if (useGasMailer) {
      const gasResp = await fetch(gasWebappUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "follow",
        body: JSON.stringify({
          secret: gasSecret,
          action: "sendOtpEmail",
          toEmail: recipientEmail,
          subject: emailPayload.subject,
          htmlBody: emailPayload.html,
          textBody: emailPayload.text,
          fromEmail: gasFromEmail,
          senderName: "Pattanabhumi Biology",
        }),
      });

      const gasRaw = await gasResp.text();
      let gasJson: Record<string, unknown> | null = null;
      try {
        gasJson = JSON.parse(gasRaw);
      } catch (_) {
        gasJson = null;
      }

      if (!gasResp.ok || !gasJson || gasJson.ok !== true) {
        await cleanupStoredOtp();
        const gasErrMsg =
          (gasJson && typeof gasJson.error === "string" && gasJson.error) ||
          (gasRaw && gasRaw.trim().startsWith("<")
            ? "Google Apps Script returned an HTML login or authorization page instead of JSON. Confirm the Apps Script Web App has latest code deployed, Execute as: Me, and Who has access: Anyone."
            : `Apps Script Gmail relay failed (HTTP ${gasResp.status}).`);
        return jsonResponse({
          ok: false,
          error: {
            code: "ERR_EMAIL_OTP_FAILED",
            message: gasErrMsg,
          },
        }, 502);
      }

      sentFrom = typeof gasJson.sentFrom === "string" ? gasJson.sentFrom : gasFromEmail;
      providerUsed = "gmail_apps_script";
    } else {
      const fromEmail = (Deno.env.get("RESEND_FROM_EMAIL") || "Pattanabhumi Biology <onboarding@resend.dev>").trim();
      const resendResp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [recipientEmail],
          subject: emailPayload.subject,
          html: emailPayload.html,
        }),
      });

      if (!resendResp.ok) {
        await cleanupStoredOtp();
        const resendErr = await resendResp.json().catch(() => ({}));
        return jsonResponse({
          ok: false,
          error: {
            code: "ERR_EMAIL_OTP_FAILED",
            message: `Resend failed to send verification email: ${resendErr?.message || resendResp.statusText}`,
          },
        }, 502);
      }

      sentFrom = fromEmail;
      providerUsed = "resend";
    }

    if (purpose === "FACTORY_RESET") {
      return jsonResponse({
        ok: true,
        data: {
          requiresEmailOtp: true,
          purpose: "FACTORY_RESET",
          sentTo: recipientEmail,
          recipientEmail,
          sentFrom,
          provider: providerUsed,
          expiresAtUtc,
          expiresAtBangkok,
          expiresInMinutes: 10,
          message: `8-character verification code sent to ${recipientEmail}`,
        },
      });
    }

    return jsonResponse({
      ok: true,
      data: {
        sentTo: recipientEmail,
        sentFrom,
        provider: providerUsed,
        expiresAtUtc,
        expiresAtBangkok,
        expiresInMinutes: 10,
      },
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: {
        code: "ERR_INTERNAL",
        message: err instanceof Error ? err.message : "Unexpected Edge Function error.",
      },
    }, 500);
  }
}
