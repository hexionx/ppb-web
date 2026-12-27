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
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-pb-session, x-pb-session-token",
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
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-pb-session, x-pb-session-token",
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

function buildBillingEmailHtml(params: {
  badgeLabel: string;
  badgeBg: string;
  badgeFg: string;
  title: string;
  greetingName: string;
  rows: Array<{ label: string; value: string }>;
  ctaUrl: string;
  ctaLabel: string;
  noteText: string;
}): string {
  const logoUrl = "https://hexionx.github.io/ppb-web/assets/email-logo.png";
  const portalUrl = "https://hexionx.github.io/ppb-web/";
  const rowsHtml = params.rows
    .map(
      (r) => `
      <tr>
        <td style="padding: 7px 10px; font-size: 13.5px; color: #475569; font-weight: 600; border-bottom: 1px solid #E2E8F0; width: 38%;">${escapeHtml(r.label)}</td>
        <td style="padding: 7px 10px; font-size: 14px; color: #0F2419; font-weight: 700; border-bottom: 1px solid #E2E8F0;">${escapeHtml(r.value)}</td>
      </tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /></head>
<body style="margin:0;padding:0;background:#F4FAF7;font-family:'Sarabun',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0F2419;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#F4FAF7;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background:#FFFFFF;border:1.5px solid #B7E4C7;border-radius:18px;overflow:hidden;">
          <tr><td height="5" style="height:5px;background:linear-gradient(90deg,#06B6D4 0%,#10B981 100%);">&nbsp;</td></tr>
          <tr>
            <td align="center" style="padding:20px 24px 16px;background:#F0FDFA;border-bottom:1px solid #D1FAE5;">
              <div style="display:inline-block;background:#FFFFFF;border:1.5px solid #B7E4C7;border-radius:12px;padding:6px 14px;">
                <img src="${logoUrl}" alt="Pattanabhumi Biology" width="200" style="display:block;width:200px;max-width:100%;height:auto;border:0;" />
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 26px;">
              <div style="text-align:center;margin-bottom:10px;">
                <span style="display:inline-block;padding:4px 12px;border-radius:9999px;font-size:12px;font-weight:700;background:${params.badgeBg};color:${params.badgeFg};">${escapeHtml(params.badgeLabel)}</span>
              </div>
              <h1 style="margin:0 0 14px;font-size:20px;font-weight:800;color:#1B4332;text-align:center;">${escapeHtml(params.title)}</h1>
              <p style="margin:0 0 14px;font-size:14.5px;font-weight:600;">สวัสดี ${escapeHtml(params.greetingName)},</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#F8FAFC;border:1px solid #CBD5E1;border-radius:12px;overflow:hidden;margin-bottom:18px;">
                ${rowsHtml}
              </table>
              <p style="margin:0 0 20px;font-size:13.5px;line-height:1.6;color:#334155;">${escapeHtml(params.noteText)}</p>
              <div style="text-align:center;">
                <a href="${escapeHtml(params.ctaUrl || portalUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 26px;background:linear-gradient(90deg,#06B6D4 0%,#10B981 100%);color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;border-radius:9999px;">
                  ${escapeHtml(params.ctaLabel)} &rarr;
                </a>
              </div>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:14px 24px;background:#F6FBF8;border-top:1px solid #D5E2DA;font-size:12px;color:#526E5F;">
              Pattanabhumi Biology (พ.ภ.ช.) &mdash; <a href="${portalUrl}" style="color:#0F6E43;font-weight:700;text-decoration:none;">Open Portal</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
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
  return withCors(req, await handlePaymentNotification(req));
});

async function handlePaymentNotification(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: { code: "ERR_METHOD_NOT_ALLOWED", message: "POST required." } }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ ok: false, error: { code: "ERR_CONFIG_MISSING", message: "Missing Supabase env." } }, 500);
    }

    const body = await req.json().catch(() => ({}));
    const sessionToken = String(body.sessionToken || req.headers.get("x-pb-session") || "").trim();
    const eventType = String(body.eventType || "SLIP_SUBMITTED").trim().toUpperCase();
    const paymentId = String(body.paymentId || "").trim();

    if (!sessionToken || !paymentId) {
      return jsonResponse({ ok: false, error: { code: "ERR_VALIDATION_FAILED", message: "sessionToken and paymentId required." } }, 400);
    }

    const isServiceRoleCall = req.headers.get("authorization") === `Bearer ${serviceRoleKey}`;
    const allowedRoles =
      eventType === "PAYMENT_APPROVED" && !isServiceRoleCall
        ? ["ADMIN"]
        : ["STUDENT", "ADMIN"];
    if (eventType === "SLIP_OVERPAID" && !isServiceRoleCall && allowedRoles.includes("STUDENT")) {
      // Only internal server calls or admins may trigger overpayment admin emails
      allowedRoles.splice(0, allowedRoles.length, "ADMIN");
    }
    const authResp = await fetch(`${supabaseUrl}/rest/v1/rpc/pb_validate_session`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({ p_session_token: sessionToken, p_allowed_roles: allowedRoles }),
    });
    const authJson = await authResp.json().catch(() => ({}));
    if (!authResp.ok || !authJson?.ok || !authJson?.data?.userId) {
      return jsonResponse({ ok: false, error: { code: "ERR_FORBIDDEN", message: "Unauthorized session." } }, 403);
    }
    const actorUserId = String(authJson.data.userId || "").trim();
    const actorRole = String(authJson.data.role || authJson.data?.user?.role || "").trim().toUpperCase();

    let gasWebappUrl = (Deno.env.get("GAS_EMAIL_WEBAPP_URL") || "").trim();
    let gasSecret = (Deno.env.get("GAS_EMAIL_SECRET") || "").trim();
    const gasFromEmail = (Deno.env.get("GAS_FROM_EMAIL") || "pattanabhumi.biology@gmail.com").trim();

    if (!gasWebappUrl || !gasSecret) {
      const secResp = await fetch(
        `${supabaseUrl}/rest/v1/private_server_secrets?secret_key=in.(GAS_EMAIL_WEBAPP_URL,GAS_EMAIL_SECRET)&select=secret_key,secret_value`,
        { headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` } }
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
      return jsonResponse({ ok: true, data: { status: "SKIPPED_MAILER_UNCONFIGURED" } });
    }

    const payResp = await fetch(`${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}&select=*`, {
      headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` },
    });
    const payRows = payResp.ok ? await payResp.json().catch(() => []) : [];
    const pay = payRows[0];
    if (!pay) return jsonResponse({ ok: false, error: { code: "ERR_NOT_FOUND", message: "Payment not found." } }, 404);
    if (!isServiceRoleCall && actorRole !== "ADMIN" && String(pay.user_id || "") !== actorUserId) {
      return jsonResponse({ ok: false, error: { code: "ERR_FORBIDDEN_RESOURCE", message: "You are not authorized to trigger notifications for this payment." } }, 403);
    }

    const [usrResp, setResp] = await Promise.all([
      fetch(`${supabaseUrl}/rest/v1/users?user_id=eq.${encodeURIComponent(pay.user_id)}&select=user_id,username_display,full_name,email`, {
        headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` },
      }),
      fetch(`${supabaseUrl}/rest/v1/settings?setting_key=in.(ADMIN_NOTIFICATION_EMAIL,SCHOOL_NAME)&select=setting_key,setting_value`, {
        headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` },
      }),
    ]);
    const usr = (usrResp.ok ? await usrResp.json().catch(() => []) : [])[0] || {};
    const setRows = setResp.ok ? await setResp.json().catch(() => []) : [];
    const setMap: Record<string, string> = {};
    for (const s of Array.isArray(setRows) ? setRows : []) setMap[s.setting_key] = String(s.setting_value || "");

    const invIds: string[] = Array.isArray(pay.invoice_ids_json) ? pay.invoice_ids_json : [];
    let invRows: Array<Record<string, unknown>> = [];
    if (invIds.length > 0) {
      const inList = invIds.map((id) => `"${String(id).replace(/"/g, "")}"`).join(",");
      const invResp = await fetch(`${supabaseUrl}/rest/v1/invoices?invoice_id=in.(${encodeURIComponent(inList)})&select=*`, {
        headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` },
      });
      invRows = invResp.ok ? await invResp.json().catch(() => []) : [];
    }

    const totalThb = ((Number(pay.total_amount_satang) || 0) / 100).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) + " THB";
    const invSummary = invRows.length > 0
      ? invRows.map((iv) => `เลขที่ ${iv.invoice_no || "-"} / ${iv.invoice_year || 2569} (${iv.installment_label || iv.invoice_id})`).join(", ")
      : invIds.join(", ");
    const studentLabel = String(invRows[0]?.student_display_name || usr.full_name || usr.username_display || pay.user_id);
    const slipUrl = String(body.slipDriveUrl || invRows[0]?.slip_drive_url || "").trim();

    let toEmail = "";
    let subject = "";
    let htmlBody = "";
    let textBody = "";

    if (eventType === "SLIP_OVERPAID" || eventType === "OVERPAID_ALERT") {
      const expThb = Number(body.expectedAmountThb || ((Number(pay.total_amount_satang) || 0) / 100));
      const paidThb = Number(body.paidAmountThb || pay.paid_amount_thb || expThb);
      const overThb = Number(body.overpaidThb || pay.overpaid_amount_thb || Math.max(0, paidThb - expThb));
      const overTransRef = String(body.transRef || "").trim();
      const fmtThb = (n: number) =>
        n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " THB";
      toEmail = (setMap.ADMIN_NOTIFICATION_EMAIL || gasFromEmail).trim();
      subject = `[Pattanabhumi Biology — Overpayment Refund Alert] ${studentLabel} (+${fmtThb(overThb)})`;
      textBody = `Overpayment Alert (RDCW Verified)\nStudent: ${studentLabel}\nInvoice: ${invSummary}\nExpected Amount: ${fmtThb(expThb)}\nTotal Paid: ${fmtThb(paidThb)}\nOverpaid Difference: +${fmtThb(overThb)}\nVerified TransRef: ${overTransRef || "-"}\nPayment Ref: ${paymentId}\n\nPlease review and arrange a refund or balance adjustment for the student.`;
      htmlBody = buildBillingEmailHtml({
        badgeLabel: `Overpayment Alert (+${fmtThb(overThb)})`,
        badgeBg: "#FEF3C7",
        badgeFg: "#92400E",
        title: "Student Payment Overpaid — Refund / Adjustment Needed",
        greetingName: "Administrator",
        rows: [
          { label: "Student", value: studentLabel },
          { label: "Invoice", value: invSummary },
          { label: "Expected Amount", value: fmtThb(expThb) },
          { label: "Verified Paid Total", value: fmtThb(paidThb) },
          { label: "Overpaid Difference", value: `+${fmtThb(overThb)}` },
          { label: "Verified TransRef", value: overTransRef || "-" },
          { label: "Payment Ref", value: paymentId },
        ],
        ctaUrl: "https://hexionx.github.io/ppb-web/",
        ctaLabel: "Open Admin Billing Queue",
        noteText: "Cumulative verified slip(s) exceeded the invoice total. The invoice has been marked PAID automatically; please arrange a refund or credit adjustment for the overpaid difference.",
      });
    } else if (eventType === "SLIP_SUBMITTED") {
      toEmail = (setMap.ADMIN_NOTIFICATION_EMAIL || gasFromEmail).trim();
      subject = `[พ.ภ.ช. แจ้งเตือนสลิปค่าเรียน] ${studentLabel} — ${totalThb}`;
      textBody = `แจ้งเตือนการส่งสลิปค่าเรียน\nนักเรียน: ${studentLabel}\nใบแจ้งเก็บค่าเรียน: ${invSummary}\nยอดโอน: ${totalThb}\nPayment ID: ${paymentId}${slipUrl ? `\nลิงก์สลิป Drive: ${slipUrl}` : ""}`;
      htmlBody = buildBillingEmailHtml({
        badgeLabel: "Payment Slip Submitted",
        badgeBg: "#FEF3C7",
        badgeFg: "#92400E",
        title: "มีรายการแจ้งชำระค่าเรียนรอตรวจสอบ",
        greetingName: "ผู้ดูแลระบบ พ.ภ.ช.",
        rows: [
          { label: "ชื่อ-โรงเรียน", value: studentLabel },
          { label: "ใบแจ้งเก็บค่าเรียน", value: invSummary },
          { label: "ยอดเงินที่แจ้งโอน", value: totalThb },
          { label: "รหัสรายการ (Ref)", value: paymentId },
          ...(slipUrl ? [{ label: "ไฟล์สลิป (Drive)", value: slipUrl }] : []),
        ],
        ctaUrl: slipUrl || "https://hexionx.github.io/ppb-web/",
        ctaLabel: slipUrl ? "เปิดดูสลิปโอนเงิน" : "เปิดหน้าตรวจสอบการชำระเงิน",
        noteText: "กรุณาตรวจสอบยอดเงินเข้าบัญชีธนาคารและกดยืนยัน (Approve) ในระบบ Admin Billing Studio",
      });
    } else {
      toEmail = String(usr.email || "").trim();
      if (!toEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail) || /\.(example|invalid)$/i.test(toEmail)) {
        return jsonResponse({ ok: true, data: { status: "SKIPPED_NO_STUDENT_EMAIL" } });
      }
      subject = `[พ.ภ.ช. ยืนยันชำระค่าเรียนแล้ว] ${invSummary} — ${totalThb}`;
      textBody = `ยืนยันการชำระค่าเรียนเรียบร้อยแล้ว (PAID)\nชื่อ-โรงเรียน: ${studentLabel}\nใบแจ้งเก็บค่าเรียน: ${invSummary}\nยอดที่ชำระ: ${totalThb}\nสามารถเปิดพิมพ์ใบแจ้งเก็บค่าเรียนพร้อมตราประทับ PAID ได้ในระบบ`;
      htmlBody = buildBillingEmailHtml({
        badgeLabel: "Verified PAID (ชำระเงินแล้ว)",
        badgeBg: "#DCFCE7",
        badgeFg: "#166534",
        title: "ยืนยันการชำระค่าเรียนเรียบร้อยแล้ว",
        greetingName: studentLabel,
        rows: [
          { label: "ชื่อ-โรงเรียน", value: studentLabel },
          { label: "ใบแจ้งเก็บค่าเรียน", value: invSummary },
          { label: "ยอดชำระที่ยืนยันแล้ว", value: totalThb },
          { label: "สถานะ", value: "ชำระเงินแล้ว (PAID)" },
        ],
        ctaUrl: "https://hexionx.github.io/ppb-web/",
        ctaLabel: "ดู / พิมพ์ใบแจ้งเก็บค่าเรียน",
        noteText: "ขอบคุณสำหรับการชำระค่าเรียน ท่านสามารถเปิดดูหรือบันทึก PDF ใบแจ้งเก็บค่าเรียนที่มีตราประทับ PAID ได้จากเมนู Tuition Payments",
      });
    }

    const gasResp = await fetch(gasWebappUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      body: JSON.stringify({
        secret: gasSecret,
        action: "sendOtpEmail",
        toEmail,
        subject,
        htmlBody,
        textBody,
        fromEmail: gasFromEmail,
        senderName: setMap.SCHOOL_NAME || "Pattanabhumi Biology",
      }),
    });
    const gasJson = await gasResp.json().catch(() => null);
    if (!gasResp.ok || !gasJson || gasJson.ok !== true) {
      return jsonResponse({
        ok: false,
        error: {
          code: "ERR_EMAIL_SEND_FAILED",
          message: String(gasJson?.error || `Email delivery failed (HTTP ${gasResp.status}).`),
        },
        data: { status: "FAILED", eventType, reason: gasJson?.error || `HTTP ${gasResp.status}` },
      }, 502);
    }

    return jsonResponse({ ok: true, data: { status: "SENT", eventType } });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: { code: "ERR_INTERNAL", message: err instanceof Error ? err.message : "Notification error" },
    }, 500);
  }
}
