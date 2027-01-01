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

function buildBillingEmailHtml(params: {
  tone: "amber" | "emerald";
  difference?: string;
  badgeLabel: string;
  badgeBg: string;
  badgeFg: string;
  title: string;
  preheader: string;
  fromEmail: string;
  greetingPrefix?: string;
  greetingName: string;
  rows: Array<{ label: string; value: string }>;
  ctaUrl: string;
  ctaLabel: string;
  noteText: string;
}): string {
  const rowsHtml = params.rows.map((row, idx) => {
    const border = idx < params.rows.length - 1 ? "border-bottom:1px solid #CBD5E1;" : "";
    return `<tr>
      <th scope="row" align="left" valign="top" class="pb-email-muted" style="width:38%;padding:6px 8px;color:#475569;${border}">${escapeHtml(row.label)}</th>
      <td valign="top" style="padding:6px 8px;font-weight:600;word-break:break-word;overflow-wrap:anywhere;${border}">${escapeHtml(row.value)}</td>
    </tr>`;
  }).join("");
  return renderNotification({
    preheader: params.preheader,
    fromEmail: params.fromEmail,
    lang: params.greetingPrefix === "Hello" ? "en" : "th",
    tone: params.tone,
    badge: { label: params.badgeLabel, bg: params.badgeBg, fg: params.badgeFg },
    title: params.title,
    greeting: `${params.greetingPrefix ?? "สวัสดี"} ${params.greetingName}`,
    contentHtml: `
      ${params.difference ? `<div class="pb-email-amount" style="margin-bottom:10px;padding:8px 12px;border-radius:10px;background-color:#FEF3C7;color:#92400E;text-align:center;">Overpaid by <strong>${escapeHtml(params.difference)}</strong></div>` : ""}
      <table width="100%" cellspacing="0" cellpadding="0" class="pb-email-meta" style="table-layout:fixed;background-color:#F8FAFC;border-radius:12px;font-size:14px;text-align:left;">
        ${rowsHtml}
      </table>
      <p style="margin:16px 0 20px;line-height:1.6;">${escapeHtml(params.noteText)}</p>`,
    action: { url: params.ctaUrl, label: params.ctaLabel },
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
      ? invRows.map((iv) => `เลขที่ ${iv.invoice_no || "-"} / ${iv.invoice_year || (new Date().getFullYear() + 543)} (${iv.installment_label || iv.invoice_id})`).join(", ")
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
        tone: "amber",
        difference: fmtThb(overThb),
        badgeLabel: "Refund or credit required",
        badgeBg: "#FEF3C7",
        badgeFg: "#92400E",
        title: "Payment Overpaid",
        fromEmail: gasFromEmail,
        preheader: `Overpayment of +${fmtThb(overThb)} detected for ${studentLabel}. Refund or credit adjustment required.`,
        greetingPrefix: "Hello",
        greetingName: "Administrator",
        rows: [
          { label: "Student", value: studentLabel },
          { label: "Invoice", value: invSummary },
          { label: "Invoice total", value: fmtThb(expThb) },
          { label: "Total paid", value: fmtThb(paidThb) },
          { label: "TransRef", value: overTransRef || "-" },
          { label: "Payment Ref", value: paymentId },
        ],
        ctaUrl: "https://hexionx.github.io/ppb-web/",
        ctaLabel: "Open Admin Billing Queue",
        noteText: "The invoice was marked PAID automatically. Refund the excess or credit the student’s balance.",
      });
    } else if (eventType === "SLIP_SUBMITTED") {
      toEmail = (setMap.ADMIN_NOTIFICATION_EMAIL || gasFromEmail).trim();
      subject = `[พ.ภ.ช. แจ้งเตือนสลิปค่าเรียน] ${studentLabel} — ${totalThb}`;
      textBody = `แจ้งเตือนการส่งสลิปค่าเรียน\nนักเรียน: ${studentLabel}\nใบแจ้งเก็บค่าเรียน: ${invSummary}\nยอดโอน: ${totalThb}\nPayment ID: ${paymentId}${slipUrl ? `\nลิงก์สลิป Drive: ${slipUrl}` : ""}`;
      htmlBody = buildBillingEmailHtml({
        tone: "amber",
        badgeLabel: "Payment Slip Submitted",
        badgeBg: "#FEF3C7",
        badgeFg: "#92400E",
        title: "มีรายการแจ้งชำระค่าเรียนรอตรวจสอบ",
        fromEmail: gasFromEmail,
        preheader: `${studentLabel} ส่งสลิปชำระค่าเรียนยอด ${totalThb} รอตรวจสอบในระบบ`,
        greetingName: "ผู้ดูแลระบบ พ.ภ.ช.",
        rows: [
          { label: "ชื่อ-โรงเรียน", value: studentLabel },
          { label: "ใบแจ้งหนี้", value: invSummary },
          { label: "ยอดแจ้งโอน", value: totalThb },
          { label: "รหัสรายการ", value: paymentId },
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
        tone: "emerald",
        badgeLabel: "Verified PAID (ชำระเงินแล้ว)",
        badgeBg: "#DCFCE7",
        badgeFg: "#166534",
        title: "ยืนยันการชำระค่าเรียนเรียบร้อยแล้ว",
        fromEmail: gasFromEmail,
        preheader: `ยืนยันการชำระค่าเรียนยอด ${totalThb} เรียบร้อยแล้ว สามารถดูใบแจ้งเก็บค่าเรียนพร้อมตรา PAID ได้ในระบบ`,
        greetingName: studentLabel,
        rows: [
          { label: "ชื่อ-โรงเรียน", value: studentLabel },
          { label: "ใบแจ้งหนี้", value: invSummary },
          { label: "ยอดชำระ", value: totalThb },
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
