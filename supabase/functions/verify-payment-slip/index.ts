import "jsr:@supabase/functions-js/edge-runtime.d.ts";

/**
 * verify-payment-slip (v2 — Full-Automated Multi-Slip Accumulation, Overpayment Alert & Auto-Fallback)
 *
 * Security:
 *   - Reads `RDCW_CLIENT_ID` and `RDCW_CLIENT_SECRET` strictly from `Deno.env.get(...)`.
 *   - Enforces session auth via `pb_validate_session` and payment ownership for students.
 *   - Enforces unique `trans_ref` via `public.verified_payment_slips` UNIQUE index (race-safe)
 *     and pre-checks `file_sha256` before calling RDCW to avoid wasting quota.
 *
 * Automatic Outcomes:
 *   - `AUTO_APPROVED` (full payment verified & auto-approved; includes `isOverpaid` / `overpaidThb` + Admin email alert)
 *   - `PARTIAL_VERIFIED` (partial payment verified; returns `paidAmountThb`, `remainingAmountThb`, `verifiedSlips`)
 *   - `RDCW_VERIFIED` (full payment verified when Admin turned off Auto-Approve)
 *   - `MISMATCH_WARNING` (receiver mismatch or duplicate `transRef` / `fileSha256`)
 *   - `MANUAL_FALLBACK` (quota 1007, expired 1008, auth 1001-1003, 5xx/timeout, disabled, or no QR)
 */

const RDCW_INQUIRY_URL = "https://suba.rdcw.co.th/v2/inquiry";
const RDCW_TIMEOUT_MS = 12000;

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
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-pb-session, x-pb-session-token",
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
const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-pb-session, x-pb-session-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function digitsOnly(val: unknown): string {
  return String(val || "").replace(/\D+/g, "");
}

function normalizeName(val: unknown): string {
  return String(val || "")
    .toLowerCase()
    .replace(/^(mr\.?|mrs\.?|ms\.?|miss|dr\.?|นาย|นางสาว|นาง|น\.ส\.)\s*/i, "")
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, "")
    .trim();
}

function matchesMaskedAccount(slipVal: string, configuredRaw: string): boolean {
  const cfgDigits = digitsOnly(configuredRaw);
  if (!cfgDigits || cfgDigits.length < 4) return false;

  const slipClean = String(slipVal || "").replace(/[^0-9xX*\u2022]/g, "");
  const slipDigits = digitsOnly(slipClean);
  if (slipDigits.length < 4) return false;

  const hasMaskChars = /[xX*\u2022]/.test(slipClean);
  const candidates = new Set<string>([cfgDigits]);
  if (cfgDigits.length === 10 && cfgDigits.startsWith("0")) {
    candidates.add("66" + cfgDigits.slice(1));
  } else if (cfgDigits.length === 11 && cfgDigits.startsWith("66")) {
    candidates.add("0" + cfgDigits.slice(2));
  }

  for (const cand of candidates) {
    // 1. Unmasked account/proxy value: require exact full digit equality
    if (!hasMaskChars) {
      if (slipDigits === cand) return true;
      continue;
    }

    // 2. Full-length positional masked match (e.g. xxx-x-x5678-9 -> xxxxx56789)
    if (slipClean.length === cand.length) {
      let allPosMatch = true;
      let visibleMatched = 0;
      for (let i = 0; i < slipClean.length; i++) {
        const ch = slipClean[i];
        if (ch >= "0" && ch <= "9") {
          if (ch !== cand[i]) {
            allPosMatch = false;
            break;
          }
          visibleMatched++;
        }
      }
      if (allPosMatch && visibleMatched >= 4) return true;
      continue;
    }

    // 3. Leading-masked truncated value (e.g. xxxx5678 for a 10-digit account):
    //    require right-aligned positional match across every visible digit (>= 4 matched).
    if (slipClean.length < cand.length && /^[xX*\u2022]/.test(slipClean)) {
      const offset = cand.length - slipClean.length;
      let allAlignedMatch = true;
      let visibleMatched = 0;
      for (let i = 0; i < slipClean.length; i++) {
        const ch = slipClean[i];
        if (ch >= "0" && ch <= "9") {
          if (ch !== cand[offset + i]) {
            allAlignedMatch = false;
            break;
          }
          visibleMatched++;
        }
      }
      if (allAlignedMatch && visibleMatched >= 4) return true;
    }
  }
  return false;
}

/**
 * Normalizes RDCW v2 slip amount strictly to THB without arbitrary satang division.
 * RDCW v2 returns `paidLocalAmount`, `amount.amount`, and scalar `amount` in THB.
 */
function extractSlipAmountThb(slipData: Record<string, unknown>, _expectedAmountThb: number): number {
  if (slipData.paidLocalAmount !== undefined && slipData.paidLocalAmount !== null && slipData.paidLocalAmount !== "") {
    const pLoc = Number(slipData.paidLocalAmount);
    if (isFinite(pLoc) && pLoc > 0) return round2(pLoc);
  }
  const rawAmt = slipData.amount;
  if (rawAmt && typeof rawAmt === "object" && (rawAmt as Record<string, unknown>).amount !== undefined) {
    const nested = Number((rawAmt as Record<string, unknown>).amount);
    if (isFinite(nested) && nested > 0) return round2(nested);
  }
  if (slipData.amountSatang !== undefined && slipData.amountSatang !== null && slipData.amountSatang !== "") {
    const sat = Number(slipData.amountSatang);
    if (isFinite(sat) && sat > 0) return round2(sat / 100);
  }
  if (rawAmt === undefined || rawAmt === null || rawAmt === "") return NaN;
  const rawStr = String(rawAmt).trim();
  const num = Number(rawStr);
  if (!isFinite(num) || num <= 0) return NaN;
  return round2(num);
}

function decodeBase64ToBytes(rawB64: string): Uint8Array {
  const clean = String(rawB64 || "")
    .replace(/^data:[^;]+;base64,/i, "")
    .replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function persistAuditVerification(
  supabaseUrl: string,
  serviceRoleKey: string,
  actorUserId: string,
  actorRole: string,
  paymentId: string,
  record: Record<string, unknown>,
  eventType = "RDCW_SLIP_VERIFY",
): Promise<void> {
  const auditId = `aud_rdcw_${crypto.randomUUID().replace(/-/g, "").slice(0, 18)}`;
  await fetch(`${supabaseUrl}/rest/v1/audit_events`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": serviceRoleKey,
      "Authorization": `Bearer ${serviceRoleKey}`,
      "Prefer": "return=minimal",
    },
    body: JSON.stringify({
      audit_id: auditId,
      actor_user_id: actorUserId,
      actor_role: actorRole === "ADMIN" ? "ADMIN" : "STUDENT",
      event_type: eventType,
      target_entity_type: "PAYMENT",
      target_entity_id: paymentId,
      summary_json: record,
      created_at_utc: new Date().toISOString(),
    }),
  }).catch(() => {});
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
    return withCors(
      req,
      jsonResponse(
        { ok: false, error: { code: "ERR_ORIGIN_FORBIDDEN", message: "Origin not allowed." } },
        403,
      ),
    );
  }
  return withCors(req, await handleVerifyPaymentSlip(req));
});

async function handleVerifyPaymentSlip(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse(
      { ok: false, error: { code: "ERR_METHOD_NOT_ALLOWED", message: "POST required." } },
      405,
    );
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse(
        { ok: false, error: { code: "ERR_CONFIG_MISSING", message: "Missing Supabase server environment." } },
        500,
      );
    }

    const body = await req.json().catch(() => ({}));
    const sessionToken = String(
      body.sessionToken || req.headers.get("x-pb-session") || req.headers.get("x-pb-session-token") || "",
    ).trim();
    const paymentId = String(body.paymentId || "").trim();
    const qrPayload = String(body.qrPayload || "").trim();
    const fileId = String(body.fileId || body.receiptFileId || "").trim();
    const fileSha256 = String(body.fileSha256 || "").trim().toLowerCase();
    const imageBase64 = String(body.imageBase64 || "").trim();
    const mimeType = String(body.mimeType || "image/jpeg").trim().toLowerCase();
    const filename = String(body.filename || "slip.jpg").trim();

    if (!sessionToken || !paymentId) {
      return jsonResponse(
        { ok: false, error: { code: "ERR_VALIDATION_FAILED", message: "sessionToken and paymentId are required." } },
        400,
      );
    }

    // 1. Validate caller session
    const authResp = await fetch(`${supabaseUrl}/rest/v1/rpc/pb_validate_session`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({
        p_session_token: sessionToken,
        p_allowed_roles: ["STUDENT", "ADMIN"],
      }),
    });
    const authJson = await authResp.json().catch(() => ({}));
    if (!authResp.ok || !authJson?.ok || !authJson?.data?.userId) {
      return jsonResponse(
        { ok: false, error: { code: "ERR_UNAUTHORIZED", message: "Valid portal session required." } },
        401,
      );
    }
    const actorUserId = String(authJson.data.userId);
    const actorRole = String(authJson.data.role || authJson.data?.user?.role || "STUDENT").toUpperCase();

    // 2. Load payment + settings + billing_settings
    const [payResp, setResp, billResp] = await Promise.all([
      fetch(`${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}&select=*`, {
        headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` },
      }),
      fetch(
        `${supabaseUrl}/rest/v1/settings?setting_key=in.(RDCW_AUTO_VERIFY_ENABLED,RDCW_AUTO_APPROVE_MATCHED,BANK_ACCOUNT_NUMBER,BANK_ACCOUNT_NAME,BANK_NAME,PROMPTPAY_ID_DISPLAY)&select=setting_key,setting_value`,
        { headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` } },
      ),
      fetch(`${supabaseUrl}/rest/v1/billing_settings?select=*&limit=1`, {
        headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` },
      }),
    ]);

    const payRows = payResp.ok ? await payResp.json().catch(() => []) : [];
    const payment = Array.isArray(payRows) ? payRows[0] : null;
    if (!payment) {
      return jsonResponse(
        { ok: false, error: { code: "ERR_NOT_FOUND", message: "Payment record not found." } },
        404,
      );
    }
    if (actorRole !== "ADMIN" && String(payment.user_id || "") !== actorUserId) {
      return jsonResponse(
        { ok: false, error: { code: "ERR_FORBIDDEN", message: "Payment belongs to another account." } },
        403,
      );
    }

    const setRows = setResp.ok ? await setResp.json().catch(() => []) : [];
    const settingsMap: Record<string, string> = {};
    for (const s of Array.isArray(setRows) ? setRows : []) {
      settingsMap[String(s.setting_key || "")] = String(s.setting_value || "");
    }
    const billRows = billResp.ok ? await billResp.json().catch(() => []) : [];
    const billingRow = Array.isArray(billRows) ? billRows[0] : null;

    const expectedAmountThb = round2((Number(payment.total_amount_satang) || 0) / 100);
    const existingPaidThb = round2(Number(payment.paid_amount_thb) || 0);
    const existingOverpaidThb = round2(Number(payment.overpaid_amount_thb) || 0);
    const existingSlips = Array.isArray(payment.verified_slips_json) ? payment.verified_slips_json : [];
    const nowIso = new Date().toISOString();

    const currentPayStatus = String(payment.status || "").toUpperCase();
    if (currentPayStatus === "APPROVED" || currentPayStatus === "PAID") {
      return jsonResponse({
        ok: true,
        mode: "AUTO_APPROVED",
        status: "RDCW_VERIFIED",
        reason: existingOverpaidThb > 0.01 ? "OVERPAID" : "ALREADY_APPROVED",
        fallbackToManual: false,
        autoApproved: true,
        paidAmountThb: existingPaidThb || expectedAmountThb,
        expectedAmountThb,
        remainingAmountThb: 0,
        isOverpaid: existingOverpaidThb > 0.01,
        overpaidThb: existingOverpaidThb,
        verifiedSlips: existingSlips,
        data: {
          provider: "RDCW",
          mode: "AUTO_APPROVED",
          status: "RDCW_VERIFIED",
          reason: existingOverpaidThb > 0.01 ? "OVERPAID" : "ALREADY_APPROVED",
          autoApproved: true,
          expectedAmountThb,
          paidAmountThb: existingPaidThb || expectedAmountThb,
          remainingAmountThb: 0,
          isOverpaid: existingOverpaidThb > 0.01,
          overpaidThb: existingOverpaidThb,
          verifiedSlips: existingSlips,
        },
      });
    }

    const verifiableStatuses = new Set([
      "PENDING_TRANSFER",
      "RECEIPT_UPLOADED",
      "PARTIAL_VERIFIED",
      "AWAITING_VERIFICATION",
    ]);
    if (!verifiableStatuses.has(currentPayStatus)) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ERR_PAYMENT_NOT_PAYABLE",
            message: `Payment session status is ${currentPayStatus || "INVALID"} and cannot be verified or auto-approved.`,
          },
        },
        409,
      );
    }

    const makeFallback = async (reason: string, extra?: Record<string, unknown>) => {
      const rec: Record<string, unknown> = {
        provider: "RDCW",
        mode: "MANUAL_FALLBACK",
        status: "MANUAL_REVIEW",
        reason,
        fallbackToManual: true,
        autoApproved: false,
        expectedAmountThb,
        paidAmountThb: existingPaidThb,
        remainingAmountThb: round2(Math.max(0, expectedAmountThb - existingPaidThb)),
        verifiedSlips: existingSlips,
        verifiedAtUtc: nowIso,
        ...(extra || {}),
      };
      await Promise.all([
        fetch(`${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
            "Prefer": "return=minimal",
          },
          body: JSON.stringify({
            rdcw_last_status: "MANUAL_FALLBACK",
            rdcw_last_reason: reason,
            updated_at_utc: nowIso,
          }),
        }).catch(() => {}),
        persistAuditVerification(supabaseUrl, serviceRoleKey, actorUserId, actorRole, paymentId, rec),
      ]);
      return jsonResponse({
        ok: true,
        mode: "MANUAL_FALLBACK",
        status: "MANUAL_REVIEW",
        fallbackToManual: true,
        reason,
        paidAmountThb: existingPaidThb,
        expectedAmountThb,
        remainingAmountThb: round2(Math.max(0, expectedAmountThb - existingPaidThb)),
        verifiedSlips: existingSlips,
        data: rec,
      });
    };

    // 3. Check Admin toggle & Server Secrets (strictly Deno.env)
    const toggleRaw = String(settingsMap.RDCW_AUTO_VERIFY_ENABLED ?? "true").trim().toLowerCase();
    const autoVerifyEnabled = toggleRaw !== "false" && toggleRaw !== "0" && toggleRaw !== "off";
    const autoApproveRaw = String(settingsMap.RDCW_AUTO_APPROVE_MATCHED ?? "true").trim().toLowerCase();
    const autoApproveMatched = autoApproveRaw !== "false" && autoApproveRaw !== "0" && autoApproveRaw !== "off";

    if (!autoVerifyEnabled) {
      return await makeFallback("DISABLED_BY_ADMIN", {
        rdcwMessage: "Automatic slip verification is disabled by administrator settings.",
      });
    }

    const clientId = (Deno.env.get("RDCW_CLIENT_ID") || "").trim();
    const clientSecret = (Deno.env.get("RDCW_CLIENT_SECRET") || "").trim();
    if (!clientId || !clientSecret) {
      return await makeFallback("NOT_CONFIGURED", {
        rdcwMessage: "RDCW credentials are not configured on the server.",
      });
    }

    // 4. FREE Anti-Duplicate fileSha256 pre-check (before calling RDCW to save quota!)
    if (fileSha256 && /^[a-f0-9]{64}$/.test(fileSha256)) {
      const shaResp = await fetch(
        `${supabaseUrl}/rest/v1/verified_payment_slips?file_sha256=eq.${encodeURIComponent(fileSha256)}&select=slip_id,payment_id,trans_ref,amount_thb&limit=1`,
        { headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` } },
      );
      if (shaResp.ok) {
        const shaRows = await shaResp.json().catch(() => []);
        if (Array.isArray(shaRows) && shaRows.length > 0) {
          const dupRow = shaRows[0];
          const isAdminCaller = actorRole === "ADMIN";
          const dupAuditRec: Record<string, unknown> = {
            provider: "RDCW",
            mode: "MISMATCH_WARNING",
            status: "MISMATCH_WARNING",
            code: "ERR_DUPLICATE_SLIP",
            reason: "DUPLICATE_FILE_HASH",
            fallbackToManual: true,
            autoApproved: false,
            duplicateDetected: true,
            duplicatePaymentId: String(dupRow.payment_id || ""),
            transRef: String(dupRow.trans_ref || ""),
            expectedAmountThb,
            paidAmountThb: existingPaidThb,
            remainingAmountThb: round2(Math.max(0, expectedAmountThb - existingPaidThb)),
            verifiedSlips: existingSlips,
            mismatchDetails: [
              `This exact slip image was already verified on payment ${dupRow.payment_id} (Ref: ${dupRow.trans_ref}).`,
            ],
            verifiedAtUtc: nowIso,
          };
          const dupClientRec: Record<string, unknown> = isAdminCaller
            ? dupAuditRec
            : {
                ...dupAuditRec,
                duplicatePaymentId: undefined,
                mismatchDetails: [
                  "This exact transfer slip has already been submitted and verified. If you believe this is an error, please contact the school administrator.",
                ],
              };
          await Promise.all([
            fetch(`${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "apikey": serviceRoleKey,
                "Authorization": `Bearer ${serviceRoleKey}`,
                "Prefer": "return=minimal",
              },
              body: JSON.stringify({
                rdcw_last_status: "MISMATCH_WARNING",
                rdcw_last_reason: "DUPLICATE_FILE_HASH",
                updated_at_utc: nowIso,
              }),
            }).catch(() => {}),
            persistAuditVerification(supabaseUrl, serviceRoleKey, actorUserId, actorRole, paymentId, dupAuditRec),
          ]);
          return jsonResponse({
            ok: true,
            mode: "MISMATCH_WARNING",
            status: "MISMATCH_WARNING",
            code: "ERR_DUPLICATE_SLIP",
            reason: "DUPLICATE_FILE_HASH",
            fallbackToManual: true,
            paidAmountThb: existingPaidThb,
            expectedAmountThb,
            remainingAmountThb: round2(Math.max(0, expectedAmountThb - existingPaidThb)),
            verifiedSlips: existingSlips,
            data: dupClientRec,
          });
        }
      }
    }

    // 5. Validate input (prefer lightweight QR payload; fallback to raster image only if provided)
    const isPdf = mimeType === "application/pdf" || /\.pdf$/i.test(filename);
    if (!qrPayload && (!imageBase64 || isPdf)) {
      return await makeFallback(isPdf ? "PDF_MANUAL_REVIEW" : "NO_QR_FOUND", {
        rdcwMessage: isPdf
          ? "PDF slips are routed directly to manual administrator review."
          : "No Thai bank QR code detected in this image; routed to manual administrator review.",
      });
    }

    // 6. Call RDCW Slip Verify v2 API (Basic Auth + 12s timeout)
    const basicAuth = "Basic " + btoa(`${clientId}:${clientSecret}`);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), RDCW_TIMEOUT_MS);

    let rdcwResp: Response;
    try {
      if (qrPayload) {
        rdcwResp = await fetch(RDCW_INQUIRY_URL, {
          method: "POST",
          headers: {
            "Authorization": basicAuth,
            "Content-Type": "application/json",
            "Accept": "application/json",
          },
          body: JSON.stringify({ payload: qrPayload }),
          signal: controller.signal,
        });
      } else {
        const bytes = decodeBase64ToBytes(imageBase64);
        const safeMime =
          mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/jpg"
            ? (mimeType === "image/jpg" ? "image/jpeg" : mimeType)
            : "image/jpeg";
        const ext = safeMime === "image/png" ? "png" : "jpg";
        const formData = new FormData();
        formData.append("file", new Blob([bytes], { type: safeMime }), `slip.${ext}`);
        rdcwResp = await fetch(RDCW_INQUIRY_URL, {
          method: "POST",
          headers: {
            "Authorization": basicAuth,
            "Accept": "application/json",
          },
          body: formData,
          signal: controller.signal,
        });
      }
    } catch (netErr) {
      clearTimeout(timeoutId);
      const isAbort = netErr instanceof Error && netErr.name === "AbortError";
      return await makeFallback("PROVIDER_UNAVAILABLE", {
        rdcwMessage: isAbort ? "RDCW inquiry timed out." : String(netErr instanceof Error ? netErr.message : netErr),
      });
    }
    clearTimeout(timeoutId);

    const rdcwJson = await rdcwResp.json().catch(() => null);
    const rdcwCode = Number(rdcwJson?.code || 0);
    const rdcwMsg = String(rdcwJson?.message || "").trim();

    // 7. Quota / Subscription / Auth / Outage Automatic Fallback
    if (!rdcwResp.ok) {
      if (rdcwCode === 1007 || /usage\s+exceeded|quota/i.test(rdcwMsg)) {
        return await makeFallback("QUOTA_EXCEEDED", {
          rdcwCode: rdcwCode || 1007,
          rdcwMessage: rdcwMsg || "Monthly RDCW slip verification quota exceeded (40/40).",
        });
      }
      if (rdcwCode === 1008 || /subscription\s+expired|expired/i.test(rdcwMsg)) {
        return await makeFallback("SUBSCRIPTION_EXPIRED", {
          rdcwCode: rdcwCode || 1008,
          rdcwMessage: rdcwMsg || "RDCW subscription expired.",
        });
      }
      if (
        (rdcwCode >= 1001 && rdcwCode <= 1003) ||
        rdcwResp.status >= 500 ||
        rdcwResp.status === 429 ||
        rdcwResp.status === 401 ||
        rdcwResp.status === 403
      ) {
        return await makeFallback("PROVIDER_UNAVAILABLE", {
          rdcwCode: rdcwCode || rdcwResp.status,
          rdcwMessage: rdcwMsg || `RDCW API unavailable (HTTP ${rdcwResp.status}).`,
        });
      }
      return await makeFallback("SLIP_UNREADABLE", {
        rdcwCode: rdcwCode || rdcwResp.status,
        rdcwMessage: rdcwMsg || "Slip QR could not be verified automatically; routed to manual review.",
      });
    }

    const rawDataObj =
      rdcwJson?.data?.transRef
        ? rdcwJson.data
        : rdcwJson?.data?.data?.transRef
        ? rdcwJson.data.data
        : rdcwJson?.data || rdcwJson || {};
    const slipData = rawDataObj as Record<string, unknown>;
    const transRef = String(slipData.transRef || "").trim();
    const slipAmountThb = extractSlipAmountThb(slipData, expectedAmountThb);

    if (!transRef || !isFinite(slipAmountThb) || slipAmountThb <= 0) {
      return await makeFallback("SLIP_UNREADABLE", {
        rdcwCode: rdcwCode || 0,
        rdcwMessage: rdcwMsg || "RDCW returned incomplete slip details; routed to manual review.",
      });
    }

    // 8. Receiver Match Validation
    const recvObj = (slipData.receiver && typeof slipData.receiver === "object"
      ? slipData.receiver
      : {}) as Record<string, unknown>;
    const recvAccObj = (recvObj.account && typeof recvObj.account === "object"
      ? recvObj.account
      : {}) as Record<string, unknown>;
    const recvProxyObj = (recvObj.proxy && typeof recvObj.proxy === "object"
      ? recvObj.proxy
      : {}) as Record<string, unknown>;
    const recvAccVal = String(recvAccObj.value || "").trim();
    const recvProxyVal = String(recvProxyObj.value || "").trim();
    const recvName = String(recvObj.displayName || recvObj.name || "").trim();

    const configuredAccounts = [
      settingsMap.BANK_ACCOUNT_NUMBER || "",
      settingsMap.PROMPTPAY_ID_DISPLAY || "",
      billingRow?.account_no || "",
      billingRow?.promptpay_id || "",
    ].filter((v) => digitsOnly(v).length >= 4);

    const configuredNames = [
      settingsMap.BANK_ACCOUNT_NAME || "",
      billingRow?.account_name || "",
    ].filter((v) => normalizeName(v).length >= 3);

    let receiverMatched = false;
    for (const cfgAcc of configuredAccounts) {
      if ((recvAccVal && matchesMaskedAccount(recvAccVal, cfgAcc)) || (recvProxyVal && matchesMaskedAccount(recvProxyVal, cfgAcc))) {
        receiverMatched = true;
        break;
      }
    }
    if (!receiverMatched && digitsOnly(recvAccVal).length < 4 && digitsOnly(recvProxyVal).length < 4 && recvName) {
      const normRecv = normalizeName(recvName);
      for (const cfgName of configuredNames) {
        const normCfg = normalizeName(cfgName);
        if (normRecv && normCfg && (normRecv.includes(normCfg) || normCfg.includes(normRecv))) {
          receiverMatched = true;
          break;
        }
      }
    }

    const senderObj = (slipData.sender && typeof slipData.sender === "object"
      ? slipData.sender
      : {}) as Record<string, unknown>;
    const senderAccObj = (senderObj.account && typeof senderObj.account === "object"
      ? senderObj.account
      : {}) as Record<string, unknown>;
    const senderName = String(senderObj.displayName || senderObj.name || "").trim();
    const transDate = String(slipData.transDate || "").trim();
    const transTime = String(slipData.transTime || "").trim();
    const sendingBank = String(slipData.sendingBank || senderAccObj.bank || "").trim();
    const receivingBank = String(slipData.receivingBank || recvAccObj.bank || "").trim();

    if (!receiverMatched) {
      const mmRec: Record<string, unknown> = {
        provider: "RDCW",
        mode: "MISMATCH_WARNING",
        status: "MISMATCH_WARNING",
        reason: "RECEIVER_MISMATCH",
        fallbackToManual: true,
        autoApproved: false,
        transRef,
        amountThb: slipAmountThb,
        expectedAmountThb,
        paidAmountThb: existingPaidThb,
        remainingAmountThb: round2(Math.max(0, expectedAmountThb - existingPaidThb)),
        receiverMatched: false,
        duplicateDetected: false,
        senderName,
        receiverName: recvName,
        sendingBank,
        receivingBank,
        transDate,
        transTime,
        verifiedSlips: existingSlips,
        mismatchDetails: [
          `Receiver mismatch: slip recipient (${recvName || recvAccVal || recvProxyVal || "Unknown"}) does not match the school account.`,
        ],
        verifiedAtUtc: nowIso,
      };
      await Promise.all([
        fetch(`${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
            "Prefer": "return=minimal",
          },
          body: JSON.stringify({
            rdcw_last_status: "MISMATCH_WARNING",
            rdcw_last_reason: "RECEIVER_MISMATCH",
            updated_at_utc: nowIso,
          }),
        }).catch(() => {}),
        persistAuditVerification(supabaseUrl, serviceRoleKey, actorUserId, actorRole, paymentId, mmRec),
      ]);
      return jsonResponse({
        ok: true,
        mode: "MISMATCH_WARNING",
        status: "MISMATCH_WARNING",
        reason: "RECEIVER_MISMATCH",
        fallbackToManual: true,
        paidAmountThb: existingPaidThb,
        expectedAmountThb,
        remainingAmountThb: round2(Math.max(0, expectedAmountThb - existingPaidThb)),
        verifiedSlips: existingSlips,
        data: mmRec,
      });
    }

    // 9. Atomic Anti-Duplicate transRef Insert into `public.verified_payment_slips`
    const slipId = `vsl_${crypto.randomUUID().replace(/-/g, "").slice(0, 18)}`;
    const insSlipResp = await fetch(`${supabaseUrl}/rest/v1/verified_payment_slips`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Prefer": "return=representation",
      },
      body: JSON.stringify({
        slip_id: slipId,
        payment_id: paymentId,
        user_id: String(payment.user_id || actorUserId),
        trans_ref: transRef,
        file_id: fileId || String(payment.receipt_file_id || ""),
        file_sha256: fileSha256 || null,
        amount_thb: slipAmountThb,
        sender_name: senderName,
        receiver_name: recvName,
        sending_bank: sendingBank,
        receiving_bank: receivingBank,
        trans_date: transDate,
        trans_time: transTime,
        raw_provider: "RDCW",
        verified_at_utc: nowIso,
      }),
    });

    if (!insSlipResp.ok) {
      const insErrTxt = await insSlipResp.text().catch(() => "");
      const isUniqueDup = insSlipResp.status === 409 || /23505|duplicate key|unique constraint/i.test(insErrTxt);
      if (isUniqueDup) {
        let dupPayId = "";
        const lookupDup = await fetch(
          `${supabaseUrl}/rest/v1/verified_payment_slips?trans_ref=eq.${encodeURIComponent(transRef)}&select=payment_id&limit=1`,
          { headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` } },
        );
        if (lookupDup.ok) {
          const lRows = await lookupDup.json().catch(() => []);
          if (Array.isArray(lRows) && lRows[0]) dupPayId = String(lRows[0].payment_id || "");
        }
        const isAdminCaller = actorRole === "ADMIN";
        const dupRefAuditRec: Record<string, unknown> = {
          provider: "RDCW",
          mode: "MISMATCH_WARNING",
          status: "MISMATCH_WARNING",
          code: "ERR_DUPLICATE_SLIP",
          reason: "DUPLICATE_TRANS_REF",
          fallbackToManual: true,
          autoApproved: false,
          duplicateDetected: true,
          duplicatePaymentId: dupPayId,
          transRef,
          amountThb: slipAmountThb,
          expectedAmountThb,
          paidAmountThb: existingPaidThb,
          remainingAmountThb: round2(Math.max(0, expectedAmountThb - existingPaidThb)),
          senderName,
          receiverName: recvName,
          transDate,
          transTime,
          verifiedSlips: existingSlips,
          mismatchDetails: [
            `Duplicate slip transRef (${transRef}) already recorded on payment ${dupPayId || "another payment"}.`,
          ],
          verifiedAtUtc: nowIso,
        };
        const dupRefClientRec: Record<string, unknown> = isAdminCaller
          ? dupRefAuditRec
          : {
              ...dupRefAuditRec,
              duplicatePaymentId: undefined,
              mismatchDetails: [
                "This transfer reference has already been submitted and verified. If you believe this is an error, please contact the school administrator.",
              ],
            };
        await Promise.all([
          fetch(`${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "apikey": serviceRoleKey,
              "Authorization": `Bearer ${serviceRoleKey}`,
              "Prefer": "return=minimal",
            },
            body: JSON.stringify({
              rdcw_last_status: "MISMATCH_WARNING",
              rdcw_last_reason: "DUPLICATE_TRANS_REF",
              updated_at_utc: nowIso,
            }),
          }).catch(() => {}),
          persistAuditVerification(supabaseUrl, serviceRoleKey, actorUserId, actorRole, paymentId, dupRefAuditRec),
        ]);
        return jsonResponse({
          ok: true,
          mode: "MISMATCH_WARNING",
          status: "MISMATCH_WARNING",
          code: "ERR_DUPLICATE_SLIP",
          reason: "DUPLICATE_TRANS_REF",
          fallbackToManual: true,
          paidAmountThb: existingPaidThb,
          expectedAmountThb,
          remainingAmountThb: round2(Math.max(0, expectedAmountThb - existingPaidThb)),
          verifiedSlips: existingSlips,
          data: dupRefClientRec,
        });
      }
      return await makeFallback("PROVIDER_UNAVAILABLE", {
        rdcwMessage: "Could not record verified slip ledger; routed to manual review.",
      });
    }

    // 10. Multi-Slip Accumulation from `public.verified_payment_slips`
    const allSlipsResp = await fetch(
      `${supabaseUrl}/rest/v1/verified_payment_slips?payment_id=eq.${encodeURIComponent(paymentId)}&order=verified_at_utc.asc&select=*`,
      { headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` } },
    );
    const allSlipRows = allSlipsResp.ok ? await allSlipsResp.json().catch(() => []) : [];
    const verifiedSlips = (Array.isArray(allSlipRows) ? allSlipRows : []).map((sr: Record<string, unknown>) => ({
      slipId: String(sr.slip_id || ""),
      transRef: String(sr.trans_ref || ""),
      amountThb: round2(Number(sr.amount_thb) || 0),
      fileId: String(sr.file_id || ""),
      fileSha256: String(sr.file_sha256 || ""),
      senderName: String(sr.sender_name || ""),
      receiverName: String(sr.receiver_name || ""),
      sendingBank: String(sr.sending_bank || ""),
      receivingBank: String(sr.receiving_bank || ""),
      transDate: String(sr.trans_date || ""),
      transTime: String(sr.trans_time || ""),
      verifiedAtUtc: String(sr.verified_at_utc || nowIso),
    }));

    const paidAmountThb = round2(verifiedSlips.reduce((acc, s) => acc + (Number(s.amountThb) || 0), 0));
    const remainingAmountThb = round2(Math.max(0, expectedAmountThb - paidAmountThb));
    const isPaidInFull = paidAmountThb >= expectedAmountThb - 0.01;
    const isOverpaid = paidAmountThb > expectedAmountThb + 0.01;
    const overpaidThb = isOverpaid ? round2(paidAmountThb - expectedAmountThb) : 0;

    const invIds: string[] = Array.isArray(payment.invoice_ids_json) ? payment.invoice_ids_json : [];
    const invInList = invIds.map((id) => `"${String(id).replace(/"/g, "")}"`).join(",");

    // 11. Automatic Outcomes
    let finalMode = "PARTIAL_VERIFIED";
    let finalStatus = "PARTIAL_VERIFIED";
    let finalReason = "PARTIAL_PAYMENT";
    let autoApproved = false;
    let auditEventType = "RDCW_SLIP_VERIFY";

    if (isPaidInFull) {
      if (autoApproveMatched) {
        finalMode = "AUTO_APPROVED";
        finalStatus = "RDCW_VERIFIED";
        finalReason = isOverpaid ? "OVERPAID" : "MATCHED";
        autoApproved = true;
        auditEventType = isOverpaid ? "RDCW_AUTO_APPROVED_OVERPAID" : "RDCW_AUTO_APPROVED";

        await fetch(`${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
            "Prefer": "return=minimal",
          },
          body: JSON.stringify({
            status: "APPROVED",
            paid_amount_thb: paidAmountThb,
            overpaid_amount_thb: overpaidThb,
            verified_slips_json: verifiedSlips,
            rdcw_last_status: isOverpaid ? "RDCW_AUTO_APPROVED_OVERPAID" : "RDCW_AUTO_APPROVED",
            rdcw_last_reason: finalReason,
            reviewed_by_user_id: "SYSTEM_RDCW",
            reviewed_at_utc: nowIso,
            submitted_at_utc: payment.submitted_at_utc || nowIso,
            rejection_reason: "",
            updated_at_utc: nowIso,
          }),
        });

        if (invIds.length > 0) {
          await fetch(`${supabaseUrl}/rest/v1/invoices?invoice_id=in.(${encodeURIComponent(invInList)})`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "apikey": serviceRoleKey,
              "Authorization": `Bearer ${serviceRoleKey}`,
              "Prefer": "return=minimal",
            },
            body: JSON.stringify({
              status: "PAID",
              paid_at_utc: nowIso,
              last_rejection_reason: "",
              updated_at_utc: nowIso,
            }),
          }).catch(() => {});
        }
      } else {
        finalMode = "RDCW_VERIFIED";
        finalStatus = "RDCW_VERIFIED";
        finalReason = isOverpaid ? "OVERPAID" : "MATCHED";
        await fetch(`${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
            "Prefer": "return=minimal",
          },
          body: JSON.stringify({
            paid_amount_thb: paidAmountThb,
            overpaid_amount_thb: overpaidThb,
            verified_slips_json: verifiedSlips,
            rdcw_last_status: isOverpaid ? "RDCW_VERIFIED_OVERPAID" : "RDCW_VERIFIED",
            rdcw_last_reason: finalReason,
            updated_at_utc: nowIso,
          }),
        });
      }
    } else {
      // Partial / Underpaid: accumulate balance, extend reservation 30 mins, let student pay remaining
      const extendedExpiryIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      await fetch(`${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceRoleKey,
          "Authorization": `Bearer ${serviceRoleKey}`,
          "Prefer": "return=minimal",
        },
        body: JSON.stringify({
          status: "PARTIAL_VERIFIED",
          paid_amount_thb: paidAmountThb,
          overpaid_amount_thb: 0,
          verified_slips_json: verifiedSlips,
          rdcw_last_status: "PARTIAL_VERIFIED",
          rdcw_last_reason: "PARTIAL_PAYMENT",
          expires_at_utc: extendedExpiryIso,
          updated_at_utc: nowIso,
        }),
      });
      if (invIds.length > 0) {
        await fetch(`${supabaseUrl}/rest/v1/invoices?invoice_id=in.(${encodeURIComponent(invInList)})`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
            "Prefer": "return=minimal",
          },
          body: JSON.stringify({
            status: "PARTIAL_PAID",
            updated_at_utc: nowIso,
          }),
        }).catch(() => {});
      }
    }

    const record: Record<string, unknown> = {
      provider: "RDCW",
      mode: finalMode,
      status: finalStatus,
      reason: finalReason,
      auditTag: auditEventType,
      fallbackToManual: false,
      autoApproved,
      rdcwCode: rdcwCode || 0,
      rdcwMessage: rdcwMsg || "Success",
      transRef,
      amountThb: slipAmountThb,
      expectedAmountThb,
      paidAmountThb,
      remainingAmountThb,
      isOverpaid,
      overpaidThb,
      amountMatched: isPaidInFull && !isOverpaid,
      receiverMatched: true,
      duplicateDetected: false,
      senderName,
      receiverName: recvName,
      sendingBank,
      receivingBank,
      transDate,
      transTime,
      verifiedSlips,
      verifiedAtUtc: nowIso,
    };

    // Always write primary RDCW_SLIP_VERIFY audit record (+ dedicated overpayment audit if overpaid)
    await persistAuditVerification(supabaseUrl, serviceRoleKey, actorUserId, actorRole, paymentId, record, "RDCW_SLIP_VERIFY");
    if (isOverpaid) {
      await persistAuditVerification(
        supabaseUrl,
        serviceRoleKey,
        actorUserId,
        actorRole,
        paymentId,
        record,
        "RDCW_AUTO_APPROVED_OVERPAID",
      );
      // Mandatory non-blocking Admin Overpayment Email Alert
      fetch(`${supabaseUrl}/functions/v1/send-payment-notification`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceRoleKey,
          "Authorization": `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({
          sessionToken,
          eventType: "SLIP_OVERPAID",
          paymentId,
          expectedAmountThb,
          paidAmountThb,
          overpaidThb,
          transRef,
          senderName,
        }),
      }).catch(() => {});
    }
    if (autoApproved) {
      // Non-blocking PAID confirmation email to student
      fetch(`${supabaseUrl}/functions/v1/send-payment-notification`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceRoleKey,
          "Authorization": `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({
          sessionToken,
          eventType: "PAYMENT_APPROVED",
          paymentId,
          internalAutoApproved: true,
        }),
      }).catch(() => {});
    }

    return jsonResponse({
      ok: true,
      mode: finalMode,
      status: finalStatus,
      reason: finalReason,
      fallbackToManual: false,
      autoApproved,
      paidAmountThb,
      expectedAmountThb,
      remainingAmountThb,
      isOverpaid,
      overpaidThb,
      verifiedSlips,
      data: record,
    });
  } catch (err) {
    return jsonResponse(
      {
        ok: true,
        mode: "MANUAL_FALLBACK",
        status: "MANUAL_REVIEW",
        fallbackToManual: true,
        reason: "PROVIDER_UNAVAILABLE",
        data: {
          provider: "RDCW",
          mode: "MANUAL_FALLBACK",
          status: "MANUAL_REVIEW",
          reason: "PROVIDER_UNAVAILABLE",
          fallbackToManual: true,
          autoApproved: false,
          rdcwMessage: err instanceof Error ? err.message : "Unexpected verification error.",
        },
      },
      200,
    );
  }
}
