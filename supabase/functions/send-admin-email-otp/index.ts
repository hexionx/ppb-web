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
  gasFromEmail: string,
): { subject: string; text: string; html: string } {
  const subject = "Pattanabhumi Biology — Administrator Email Verification Code";
  const text = `Pattanabhumi Biology\n\nVerify your administrator email change\n\nWe received a request from ${actorUsername} to verify ${recipientEmail}. Please enter the 8-character verification code below in the browser window where you started this update:\n\n${otpDisplay}\n\nIf you did not request this verification code, please disregard it. The code will remain active for 10 minutes.\n\n© 2026 Pattanabhumi Biology. All rights reserved.`;
  const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      </head>
      <body style="margin: 0; padding: 0; background-color: #F4FAF7; font-family: 'Sarabun', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0F2419;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #F4FAF7; padding: 28px 14px;">
          <tr>
            <td align="center">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 560px; background-color: #FFFFFF; border: 1.5px solid #B7E4C7; border-radius: 20px; overflow: hidden; box-shadow: 0 16px 36px -14px rgba(15, 36, 25, 0.10);">
                <!-- Website Signature Cyan-to-Emerald Top Accent Bar -->
                <tr>
                  <td height="5" style="height: 5px; line-height: 5px; font-size: 0; background-color: #0891B2; background-image: linear-gradient(90deg, #06B6D4 0%, #10B981 100%);">&nbsp;</td>
                </tr>

                <!-- Brand Masthead Header -->
                <tr>
                  <td align="center" style="padding: 24px 28px 18px 28px; background-color: #F0FDFA; background-image: linear-gradient(135deg, #F0FDFA 0%, #ECFDF5 100%); border-bottom: 1px solid #D1FAE5;">
                    <div style="display: inline-block; background-color: #FFFFFF; border: 1.5px solid #B7E4C7; border-radius: 14px; padding: 6px 14px; box-shadow: 0 6px 16px -8px rgba(15, 110, 67, 0.16);">
                      <img src="https://hexionx.github.io/ppb-web/assets/email-logo.png" alt="Pattanabhumi Biology" width="220" height="66" style="display: block; width: 220px; max-width: 100%; height: auto; border: 0;" />
                    </div>
                    <div style="margin-top: 12px;">
                      <span style="display: inline-block; padding: 4px 12px; border-radius: 9999px; background-color: #FFFFFF; border: 1px solid #A5F3FC; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; color: #0E7490; text-transform: uppercase;">
                        <span style="color: #10B981;">&#9679;&nbsp;</span>Private Student &amp; Examination Portal
                      </span>
                    </div>
                  </td>
                </tr>

                <!-- OTP Body -->
                <tr>
                  <td align="center" style="padding: 28px 32px 26px 32px;">
                    <div style="margin-bottom: 12px;">
                      <span style="display: inline-block; padding: 5px 14px; border-radius: 9999px; font-size: 12px; font-weight: 700; background-color: #ECFEFF; color: #0E7490; border: 1px solid #A5F3FC;">
                        Administrator Verification
                      </span>
                    </div>

                    <h1 style="margin: 0 0 12px 0; font-size: 22px; line-height: 1.35; font-weight: 800; color: #1B4332; text-align: center;">
                      Verify your administrator email
                    </h1>

                    <p style="margin: 0 0 22px 0; font-size: 14.5px; line-height: 1.6; color: #355243; text-align: center;">
                      We have received a request from <strong style="color: #0F2419;">${escapeHtml(actorUsername)}</strong> to verify <strong style="color: #0F2419;">${escapeHtml(recipientEmail)}</strong> with the following 8-character verification code. Please enter it in the browser window where you started editing the administrator account.
                    </p>

                    <div style="margin: 0 auto 22px auto; padding: 22px 20px; background-color: #F7FCFA; border: 1.5px solid #B7E4C7; border-radius: 14px; text-align: center;">
                      <span style="font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 30px; font-weight: 800; letter-spacing: 4px; color: #0F2419; line-height: 1.2; white-space: nowrap;">${otpDisplay}</span>
                    </div>

                    <p style="margin: 0; font-size: 13px; line-height: 1.55; color: #526E5F; text-align: center;">
                      If you did not request this email verification but received this message, please disregard it. The code will remain active for 10 minutes.
                    </p>
                  </td>
                </tr>

                <!-- Website-Matched Footer Strip -->
                <tr>
                  <td align="center" style="padding: 18px 28px 20px 28px; background-color: #F6FBF8; border-top: 1px solid #D5E2DA;">
                    <p style="margin: 0 0 6px 0; font-size: 12.5px; font-weight: 600; color: #355243; text-align: center;">
                      Pattanabhumi Biology &mdash; Biology Tutoring &amp; Learning Portal
                    </p>
                    <p style="margin: 0 0 6px 0; font-size: 12px; color: #526E5F; text-align: center;">
                      <a href="https://hexionx.github.io/ppb-web/" style="color: #0F6E43; font-weight: 700; text-decoration: none;">Open Portal</a>
                      &nbsp;&nbsp;&bull;&nbsp;&nbsp;
                      <a href="mailto:${escapeHtml(gasFromEmail)}" style="color: #0E7490; font-weight: 600; text-decoration: none;">${escapeHtml(gasFromEmail)}</a>
                    </p>
                    <p style="margin: 0; font-size: 11.5px; color: #64748B; text-align: center;">
                      &copy; 2026 Pattanabhumi Biology. All rights reserved.
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
      </html>
    `;
  return { subject, text, html };
}

function buildFactoryResetTemplate(
  actorUsername: string,
  recipientEmail: string,
  otpDisplay: string,
  expiresAtBangkok: string,
  gasFromEmail: string,
): { subject: string; text: string; html: string } {
  const subject = `Pattanabhumi Biology — System Reset Verification Code (${otpDisplay})`;
  const text = `Pattanabhumi Biology — CRITICAL SECURITY VERIFICATION\n\nDatabase Factory Reset / Selective Data Deletion\n\nAdministrator account "${actorUsername}" requested an 8-character verification code to authorize irreversible portal data deletion.\n\nVerification Code:\n${otpDisplay}\n\nRecipient: ${recipientEmail}\nExpires: ${expiresAtBangkok} (10 minutes)\n\nWARNING: Entering this code along with your Administrator Password and the phrase "FACTORY RESET" will permanently delete the selected portal records. If you did not initiate a System Reset, ignore this email immediately and review your administrator account security.\n\n© 2026 Pattanabhumi Biology. All rights reserved.`;
  const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      </head>
      <body style="margin: 0; padding: 0; background-color: #FFF5F6; font-family: 'Sarabun', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #0F172A;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #FFF5F6; padding: 28px 14px;">
          <tr>
            <td align="center">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 560px; background-color: #FFFFFF; border: 1.5px solid #FECDD3; border-radius: 20px; overflow: hidden; box-shadow: 0 16px 36px -14px rgba(159, 18, 57, 0.14);">
                <!-- Danger Rose Top Accent Bar -->
                <tr>
                  <td height="5" style="height: 5px; line-height: 5px; font-size: 0; background-color: #E11D48; background-image: linear-gradient(90deg, #BE123C 0%, #F43F5E 100%);">&nbsp;</td>
                </tr>

                <!-- Brand Masthead Header -->
                <tr>
                  <td align="center" style="padding: 24px 28px 18px 28px; background-color: #FFF1F2; background-image: linear-gradient(135deg, #FFF1F2 0%, #FFE4E6 100%); border-bottom: 1px solid #FECDD3;">
                    <div style="display: inline-block; background-color: #FFFFFF; border: 1.5px solid #FECDD3; border-radius: 14px; padding: 6px 14px; box-shadow: 0 6px 16px -8px rgba(159, 18, 57, 0.18);">
                      <img src="https://hexionx.github.io/ppb-web/assets/email-logo.png" alt="Pattanabhumi Biology" width="220" height="66" style="display: block; width: 220px; max-width: 100%; height: auto; border: 0;" />
                    </div>
                    <div style="margin-top: 12px;">
                      <span style="display: inline-block; padding: 4px 12px; border-radius: 9999px; background-color: #FFFFFF; border: 1px solid #FDA4AF; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; color: #9F1239; text-transform: uppercase;">
                        <span style="color: #E11D48;">&#9679;&nbsp;</span>Critical Administrator Action
                      </span>
                    </div>
                  </td>
                </tr>

                <!-- OTP Body -->
                <tr>
                  <td align="center" style="padding: 28px 32px 26px 32px;">
                    <div style="margin-bottom: 12px;">
                      <span style="display: inline-block; padding: 5px 14px; border-radius: 9999px; font-size: 12px; font-weight: 700; background-color: #FFE4E6; color: #9F1239; border: 1px solid #FDA4AF;">
                        Database Factory Reset Verification
                      </span>
                    </div>

                    <h1 style="margin: 0 0 12px 0; font-size: 22px; line-height: 1.35; font-weight: 800; color: #991B1B; text-align: center;">
                      Authorize System Reset
                    </h1>

                    <p style="margin: 0 0 18px 0; font-size: 14.5px; line-height: 1.6; color: #334155; text-align: center;">
                      Administrator <strong style="color: #0F172A;">${escapeHtml(actorUsername)}</strong> requested an 8-character verification code for <strong style="color: #991B1B;">Database Factory Reset / Selective Data Deletion</strong>. Enter this code on Step 2 to continue:
                    </p>

                    <div style="margin: 0 auto 20px auto; padding: 22px 20px; background-color: #FFF1F2; border: 1.5px solid #FDA4AF; border-radius: 14px; text-align: center;">
                      <span style="font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 30px; font-weight: 800; letter-spacing: 4px; color: #9F1239; line-height: 1.2; white-space: nowrap;">${otpDisplay}</span>
                    </div>

                    <div style="margin: 0 auto 18px auto; padding: 12px 16px; background-color: #FEF2F2; border: 1px solid #FECACA; border-radius: 12px; text-align: left;">
                      <p style="margin: 0; font-size: 12.5px; line-height: 1.55; color: #7F1D1D;">
                        <strong>Irreversible Data Deletion Warning:</strong> This 8-character verification code authorizes permanent removal of selected or all portal records. It expires in <strong>10 minutes</strong> (${escapeHtml(expiresAtBangkok)}).
                      </p>
                    </div>

                    <p style="margin: 0; font-size: 13px; line-height: 1.55; color: #64748B; text-align: center;">
                      If you did not request a Database Factory Reset, ignore this message immediately &mdash; no data will be deleted without this code, your administrator password, and the confirmation phrase.
                    </p>
                  </td>
                </tr>

                <!-- Footer Strip -->
                <tr>
                  <td align="center" style="padding: 18px 28px 20px 28px; background-color: #F8FAFC; border-top: 1px solid #E2E8F0;">
                    <p style="margin: 0 0 6px 0; font-size: 12.5px; font-weight: 600; color: #334155; text-align: center;">
                      Pattanabhumi Biology &mdash; Biology Tutoring &amp; Learning Portal
                    </p>
                    <p style="margin: 0 0 6px 0; font-size: 12px; color: #64748B; text-align: center;">
                      <a href="https://hexionx.github.io/ppb-web/" style="color: #0F6E43; font-weight: 700; text-decoration: none;">Open Portal</a>
                      &nbsp;&nbsp;&bull;&nbsp;&nbsp;
                      <a href="mailto:${escapeHtml(gasFromEmail)}" style="color: #0E7490; font-weight: 600; text-decoration: none;">${escapeHtml(gasFromEmail)}</a>
                    </p>
                    <p style="margin: 0; font-size: 11.5px; color: #64748B; text-align: center;">
                      &copy; 2026 Pattanabhumi Biology. All rights reserved.
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
      </html>
    `;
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
      : buildEmailChangeTemplate(actorUsername, recipientEmail, otpDisplay, gasFromEmail);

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
