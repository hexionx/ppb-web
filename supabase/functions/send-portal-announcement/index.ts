import { escapeHtml, renderNotification } from "../_shared/email.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const ALLOWED_ORIGIN_EXACT = new Set<string>(["https://hexionx.github.io"]);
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

function formatCategoryBadge(cat: string): { label: string; bg: string; fg: string; tone: "emerald" | "sky" | "indigo" | "amber" } {
  const key = String(cat || "GENERAL").toUpperCase();
  if (key === "GRADES") return { label: "Scores & Grades Update", bg: "#E6F6EC", fg: "#0D6832", tone: "emerald" };
  if (key === "NEW_COURSE") return { label: "New Course & Content", bg: "#ECFEFF", fg: "#0E7490", tone: "sky" };
  if (key === "STUDY_LINK") return { label: "Study Resource Link", bg: "#EEF2FF", fg: "#4338CA", tone: "indigo" };
  if (key === "BILLING") return { label: "Tuition & Billing Update", bg: "#FEF4E6", fg: "#8A4B08", tone: "amber" };
  return { label: "School Announcement", bg: "#ECFDF5", fg: "#0F6E43", tone: "sky" };
}

function resolveAnnouncementActionLink(linkUrl: string, linkLabel: string): { url: string; label: string } {
  const portalUrl = "https://hexionx.github.io/ppb-web/";
  const raw = String(linkUrl || "").trim();
  const isHttps = /^https:\/\//i.test(raw);
  const isPortalHash = /^#\/[a-z0-9/_-]+$/i.test(raw);
  const url = isHttps ? raw : isPortalHash ? `${portalUrl}${raw}` : portalUrl;
  const label = isHttps || isPortalHash
    ? String(linkLabel || "").trim() || (isPortalHash ? "Open Section in Portal" : "Open Resource Link")
    : "Open Student Portal";
  return { url, label };
}

function buildAnnouncementEmailHtml(params: {
  recipientName: string;
  title: string;
  category: string;
  bodyText: string;
  linkUrl: string;
  linkLabel: string;
  fromEmail: string;
  schoolName: string;
}): string {
  const summary = params.bodyText.trim().replace(/\s+/g, " ");
  let preheader = summary;
  if (summary.length > 110) {
    const words = new Intl.Segmenter("th", { granularity: "word" });
    let end = 0;
    for (const { segment, index } of words.segment(summary)) {
      if (index + segment.length > 109) break;
      end = index + segment.length;
    }
    preheader = (end ? summary.slice(0, end).trimEnd() : Array.from(summary).slice(0, 109).join("")) + "…";
  }
  const badge = formatCategoryBadge(params.category);
  const message = escapeHtml(params.bodyText.trim()).replace(/\r?\n(?:[ \t]*\r?\n)+/g, '<div style="height:10px;"></div>').replace(/\r?\n/g, "<br />");
  return renderNotification({
    preheader,
    fromEmail: params.fromEmail,
    logoAlt: params.schoolName,
    badge,
    tone: badge.tone,
    title: params.title,
    greeting: `Hello ${params.recipientName || "Student"}`,
    contentHtml: `<div class="pb-email-meta" style="margin:0 0 20px;padding:14px 16px;background-color:#F8FAFC;border-radius:12px;line-height:1.65;overflow-wrap:anywhere;">${message}</div>`,
    action: resolveAnnouncementActionLink(params.linkUrl, params.linkLabel),
  });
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
  return withCors(req, await handleAnnouncementRequest(req));
});

async function handleAnnouncementRequest(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: { code: "ERR_METHOD_NOT_ALLOWED", message: "POST required." } }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({
        ok: false,
        error: { code: "ERR_CONFIG_MISSING", message: "Supabase environment variables are missing." },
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
    if (!gasWebappUrl || !gasSecret) {
      return jsonResponse({
        ok: false,
        error: {
          code: "ERR_MAILER_NOT_CONFIGURED",
          message: "Apps Script Gmail secrets (GAS_EMAIL_WEBAPP_URL / GAS_EMAIL_SECRET) are not configured.",
        },
      }, 400);
    }

    const body = await req.json().catch(() => ({}));
    const sessionToken = String(body.sessionToken || req.headers.get("x-pb-session") || "").trim();
    if (!sessionToken) {
      return jsonResponse({
        ok: false,
        error: { code: "ERR_AUTH_REQUIRED", message: "Administrator session token is required." },
      }, 401);
    }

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

    const announcementId = String(body.announcementId || "").trim();
    const title = String(body.title || "").trim();
    const category = String(body.category || "GENERAL").trim().toUpperCase();
    const bodyText = String(body.bodyText || "").trim();
    const linkUrl = String(body.linkUrl || "").trim();
    const linkLabel = String(body.linkLabel || "").trim();
    const schoolName = String(body.schoolName || "Pattanabhumi Biology").trim() || "Pattanabhumi Biology";
    const recipientUserIds: string[] = Array.isArray(body.recipientUserIds)
      ? Array.from(new Set(body.recipientUserIds.map((x: unknown) => String(x || "").trim()).filter(Boolean)))
      : [];

    if (!title || !bodyText || recipientUserIds.length === 0) {
      return jsonResponse({
        ok: false,
        error: { code: "ERR_VALIDATION_FAILED", message: "Title, message body, and recipientUserIds are required." },
      }, 400);
    }

    const inList = recipientUserIds.map((id) => `"${id.replace(/"/g, "")}"`).join(",");
    const usersResp = await fetch(
      `${supabaseUrl}/rest/v1/users?select=user_id,full_name,username_display,email,status&user_id=in.(${encodeURIComponent(inList)})`,
      {
        headers: {
          "apikey": serviceRoleKey,
          "Authorization": `Bearer ${serviceRoleKey}`,
        },
      },
    );
    const userRows: Array<Record<string, unknown>> = usersResp.ok ? await usersResp.json().catch(() => []) : [];
    const badge = formatCategoryBadge(category);
    const subject = `[${schoolName}] ${badge.label}: ${title}`.slice(0, 180);

    let sentCount = 0;
    let skippedNoEmailCount = 0;
    let failedCount = 0;
    const failures: Array<{ userId: string; email: string; reason: string }> = [];
    let actualSentFrom = gasFromEmail;

    const sendTargets: Array<{ userId: string; fullName: string; email: string }> = [];
    for (const u of userRows) {
      if (String(u.status || "") !== "ACTIVE") continue;
      const uid = String(u.user_id || "");
      const email = String(u.email || "").trim();
      const fullName = String(u.full_name || u.username_display || "Student").trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /\.(example|invalid)$/i.test(email)) {
        skippedNoEmailCount += 1;
        continue;
      }
      sendTargets.push({ userId: uid, fullName, email });
    }

    const chunkSize = 4;
    for (let i = 0; i < sendTargets.length; i += chunkSize) {
      const chunk = sendTargets.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map(async (target) => {
          const resolvedLink = resolveAnnouncementActionLink(linkUrl, linkLabel);
          const textBody = `${schoolName} (${badge.label})\n\n${title}\n\nHello ${target.fullName},\n\n${bodyText}\n\n${resolvedLink.label}: ${resolvedLink.url}`;
          const htmlBody = buildAnnouncementEmailHtml({
            recipientName: target.fullName,
            title,
            category,
            bodyText,
            linkUrl,
            linkLabel,
            fromEmail: gasFromEmail,
            schoolName,
          });
          try {
            const gasResp = await fetch(gasWebappUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              redirect: "follow",
              body: JSON.stringify({
                secret: gasSecret,
                action: "sendOtpEmail",
                toEmail: target.email,
                subject,
                htmlBody,
                textBody,
                fromEmail: gasFromEmail,
                senderName: schoolName,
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
              failedCount += 1;
              failures.push({
                userId: target.userId,
                email: target.email,
                reason: (gasJson && typeof gasJson.error === "string" && gasJson.error) || `HTTP ${gasResp.status}`,
              });
            } else {
              sentCount += 1;
              if (typeof gasJson.sentFrom === "string" && gasJson.sentFrom) {
                actualSentFrom = gasJson.sentFrom;
              }
            }
          } catch (sendErr) {
            failedCount += 1;
            failures.push({
              userId: target.userId,
              email: target.email,
              reason: sendErr instanceof Error ? sendErr.message : "Network error",
            });
          }
        }),
      );
    }

    const summary = {
      status: sentCount > 0 && failedCount === 0
        ? "SENT"
        : sentCount > 0 && failedCount > 0
        ? "PARTIAL"
        : sendTargets.length === 0
        ? "SKIPPED_NO_VALID_EMAIL"
        : "FAILED",
      sentFrom: actualSentFrom,
      provider: "gmail_apps_script",
      totalSelected: recipientUserIds.length,
      targetedWithEmail: sendTargets.length,
      sentCount,
      skippedNoEmailCount,
      failedCount,
      failures: failures.slice(0, 10),
    };

    if (announcementId) {
      await fetch(
        `${supabaseUrl}/rest/v1/portal_announcements?announcement_id=eq.${encodeURIComponent(announcementId)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
            "Prefer": "return=minimal",
          },
          body: JSON.stringify({ email_delivery_summary_json: summary }),
        },
      ).catch(() => {});
    }

    return jsonResponse({ ok: true, data: summary });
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
