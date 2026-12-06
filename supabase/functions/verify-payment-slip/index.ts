import "jsr:@supabase/functions-js/edge-runtime.d.ts";

/**
 * verify-payment-slip
 *
 * Server-side Slip Verify integration using RDCW (`https://suba.rdcw.co.th/v2/inquiry`)
 * with strict 3-point validation (amount, receiver, anti-duplicate transRef) and
 * automatic graceful fallback to Manual Admin Review whenever the 40-slip monthly
 * quota is exceeded (code 1007), subscription expires (code 1008), secrets are
 * unconfigured, Admin disables auto-verify, or RDCW experiences a 5xx/timeout.
 *
 * Security:
 *   - Reads `RDCW_CLIENT_ID` and `RDCW_CLIENT_SECRET` strictly from `Deno.env.get(...)`.
 *   - Never exposes RDCW credentials or endpoint URLs to the browser.
 *   - Validates caller session via `pb_validate_session` and enforces student payment ownership.
 */

const RDCW_INQUIRY_URL = "https://suba.rdcw.co.th/v2/inquiry";
const RDCW_TIMEOUT_MS = 12000;

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-pb-session, x-pb-session-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

/**
 * Checks whether a masked Thai bank account or PromptPay ID from a slip
 * (e.g. "xxx-x-x8212-x", "XXX-XXX-0987", "5210828212") matches a configured
 * school receiving account / PromptPay number.
 */
function matchesMaskedAccount(slipVal: string, configuredRaw: string): boolean {
  const cfgDigits = digitsOnly(configuredRaw);
  if (!cfgDigits || cfgDigits.length < 4) return false;

  const slipClean = String(slipVal || "").replace(/[^0-9xX*]/g, "");
  const slipDigits = digitsOnly(slipClean);
  if (slipDigits.length < 4) return false;

  // Build candidate full digit strings (handle Thai mobile 0XXXXXXXXX <-> 66XXXXXXXXX)
  const candidates = new Set<string>([cfgDigits]);
  if (cfgDigits.length === 10 && cfgDigits.startsWith("0")) {
    candidates.add("66" + cfgDigits.slice(1));
  } else if (cfgDigits.length === 11 && cfgDigits.startsWith("66")) {
    candidates.add("0" + cfgDigits.slice(2));
  }

  for (const cand of candidates) {
    // 1. Exact full-digit match
    if (slipDigits === cand) return true;

    // 2. Exact positional wildcard match when lengths equal (e.g. "xxxxx8212x" vs "5210828212")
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
    }

    // 3. Contiguous visible digit runs (e.g. "xxx-x-xx8212-x" -> "8212", "xxx-xxx-0987" -> "0987")
    const runs = slipClean
      .split(/[xX*]+/)
      .filter((r) => r.length >= 4);
    if (runs.length > 0 && runs.every((r) => cand.includes(r))) {
      return true;
    }

    // 4. Tail suffix match (banks often expose last 4 digits with variable leading x's)
    if (slipDigits.length >= 4 && slipDigits.length < cand.length) {
      if (cand.endsWith(slipDigits) || cand.slice(0, -1).endsWith(slipDigits)) {
        return true;
      }
    }
  }
  return false;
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
      event_type: "RDCW_SLIP_VERIFY",
      target_entity_type: "PAYMENT",
      target_entity_id: paymentId,
      summary_json: record,
      created_at_utc: new Date().toISOString(),
    }),
  }).catch(() => {});
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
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

    // 2. Load payment record + school settings + billing settings in parallel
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

    const expectedAmountThb = Math.round((Number(payment.total_amount_satang) || 0)) / 100;
    const nowIso = new Date().toISOString();

    const makeFallback = async (reason: string, extra?: Record<string, unknown>) => {
      const rec: Record<string, unknown> = {
        provider: "RDCW",
        status: "MANUAL_REVIEW",
        reason,
        fallbackToManual: true,
        autoApproved: false,
        expectedAmountThb,
        verifiedAtUtc: nowIso,
        ...(extra || {}),
      };
      await persistAuditVerification(supabaseUrl, serviceRoleKey, actorUserId, actorRole, paymentId, rec);
      return jsonResponse({ ok: true, fallbackToManual: true, status: "MANUAL_REVIEW", reason, data: rec });
    };

    // 3. Check Admin toggle & Server Secrets (strictly Deno.env)
    const toggleRaw = String(settingsMap.RDCW_AUTO_VERIFY_ENABLED ?? "true").trim().toLowerCase();
    const autoVerifyEnabled = toggleRaw !== "false" && toggleRaw !== "0" && toggleRaw !== "off";
    const autoApproveMatched =
      String(settingsMap.RDCW_AUTO_APPROVE_MATCHED ?? "false").trim().toLowerCase() === "true";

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

    // 4. Validate input payload (QR string or raster image)
    const isPdf = mimeType === "application/pdf" || /\.pdf$/i.test(filename);
    if (!qrPayload && (!imageBase64 || isPdf)) {
      return await makeFallback(isPdf ? "PDF_MANUAL_REVIEW" : "NO_SLIP_INPUT", {
        rdcwMessage: isPdf
          ? "PDF slips are routed directly to manual administrator review."
          : "No slip image or QR payload was provided.",
      });
    }

    // 5. Call RDCW Slip Verify v2 API with Basic Auth & 12s timeout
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
      return await makeFallback(isAbort ? "UPSTREAM_TIMEOUT" : "UPSTREAM_ERROR", {
        rdcwMessage: isAbort ? "RDCW inquiry timed out." : String(netErr instanceof Error ? netErr.message : netErr),
      });
    }
    clearTimeout(timeoutId);

    const rdcwJson = await rdcwResp.json().catch(() => null);
    const rdcwCode = Number(rdcwJson?.code || 0);
    const rdcwMsg = String(rdcwJson?.message || "").trim();

    // 6. Graceful Quota / Subscription / Upstream Fallback
    if (!rdcwResp.ok) {
      if (rdcwCode === 1007 || /usage\s+exceeded|quota/i.test(rdcwMsg)) {
        return await makeFallback("QUOTA_EXCEEDED", {
          rdcwCode: rdcwCode || 1007,
          rdcwMessage: rdcwMsg || "Monthly RDCW slip verification quota exceeded.",
        });
      }
      if (rdcwCode === 1008 || /subscription\s+expired|expired/i.test(rdcwMsg)) {
        return await makeFallback("SUBSCRIPTION_EXPIRED", {
          rdcwCode: rdcwCode || 1008,
          rdcwMessage: rdcwMsg || "RDCW subscription expired.",
        });
      }
      if (rdcwResp.status >= 500 || rdcwResp.status === 429 || rdcwResp.status === 401 || rdcwResp.status === 403) {
        return await makeFallback("UPSTREAM_ERROR", {
          rdcwCode: rdcwCode || rdcwResp.status,
          rdcwMessage: rdcwMsg || `RDCW API returned HTTP ${rdcwResp.status}.`,
        });
      }
      return await makeFallback("SLIP_UNREADABLE", {
        rdcwCode: rdcwCode || rdcwResp.status,
        rdcwMessage: rdcwMsg || "Slip QR could not be verified automatically; routed to manual review.",
      });
    }

    const slipData = (rdcwJson && typeof rdcwJson.data === "object" && rdcwJson.data) || rdcwJson || {};
    const transRef = String(slipData.transRef || "").trim();
    const slipAmountRaw = Number(slipData.amount);
    const slipAmountThb = isFinite(slipAmountRaw) ? Math.round(slipAmountRaw * 100) / 100 : NaN;

    if (!transRef || !isFinite(slipAmountThb)) {
      return await makeFallback("SLIP_UNREADABLE", {
        rdcwCode: rdcwCode || 0,
        rdcwMessage: rdcwMsg || "RDCW returned incomplete slip details; routed to manual review.",
      });
    }

    // 7. Strict 3-Point Server-Side Validation
    const mismatchDetails: string[] = [];

    // Check 1: Amount match (±0.01 THB tolerance)
    const amountMatched = Math.abs(slipAmountThb - expectedAmountThb) <= 0.01;
    if (!amountMatched) {
      mismatchDetails.push(
        `Amount mismatch: slip shows ${slipAmountThb.toFixed(2)} THB vs expected ${expectedAmountThb.toFixed(2)} THB.`,
      );
    }

    // Check 2: Receiver account / PromptPay match
    const recvObj = slipData.receiver && typeof slipData.receiver === "object" ? slipData.receiver : {};
    const recvAccVal = String(recvObj?.account?.value || "").trim();
    const recvProxyVal = String(recvObj?.proxy?.value || "").trim();
    const recvName = String(recvObj?.displayName || recvObj?.name || "").trim();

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
    // Fallback name match ONLY when neither account nor proxy exposes >= 4 digits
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
    if (!receiverMatched) {
      mismatchDetails.push(
        `Receiver mismatch: slip recipient (${recvName || recvAccVal || recvProxyVal || "Unknown"}) does not match school account.`,
      );
    }

    // Check 3: Anti-duplicate transRef across all non-rejected/non-cancelled payments
    let duplicateDetected = false;
    let duplicatePaymentId = "";
    const dupResp = await fetch(
      `${supabaseUrl}/rest/v1/audit_events?event_type=eq.RDCW_SLIP_VERIFY&target_entity_type=eq.PAYMENT&summary_json->>transRef=eq.${encodeURIComponent(transRef)}&select=target_entity_id,summary_json&limit=20`,
      { headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` } },
    );
    if (dupResp.ok) {
      const dupEvents = await dupResp.json().catch(() => []);
      const otherPayIds = Array.from(
        new Set(
          (Array.isArray(dupEvents) ? dupEvents : [])
            .map((e: Record<string, unknown>) => String(e.target_entity_id || ""))
            .filter((pid: string) => pid && pid !== paymentId),
        ),
      );
      if (otherPayIds.length > 0) {
        const inList = otherPayIds.map((id) => `"${id.replace(/"/g, "")}"`).join(",");
        const otherPayResp = await fetch(
          `${supabaseUrl}/rest/v1/payments?payment_id=in.(${encodeURIComponent(inList)})&select=payment_id,status`,
          { headers: { "apikey": serviceRoleKey, "Authorization": `Bearer ${serviceRoleKey}` } },
        );
        if (otherPayResp.ok) {
          const otherPays = await otherPayResp.json().catch(() => []);
          for (const op of Array.isArray(otherPays) ? otherPays : []) {
            const st = String(op.status || "").toUpperCase();
            if (st && st !== "REJECTED" && st !== "CANCELLED" && st !== "EXPIRED") {
              duplicateDetected = true;
              duplicatePaymentId = String(op.payment_id || "");
              break;
            }
          }
        }
      }
    }
    if (duplicateDetected) {
      mismatchDetails.push(`Duplicate slip transRef (${transRef}) already used by payment ${duplicatePaymentId}.`);
    }

    const senderObj = slipData.sender && typeof slipData.sender === "object" ? slipData.sender : {};
    const senderName = String(senderObj?.displayName || senderObj?.name || "").trim();
    const transDate = String(slipData.transDate || "").trim();
    const transTime = String(slipData.transTime || "").trim();
    const sendingBank = String(slipData.sendingBank || senderObj?.account?.bank || "").trim();
    const receivingBank = String(slipData.receivingBank || recvObj?.account?.bank || "").trim();

    const allThreePassed = amountMatched && receiverMatched && !duplicateDetected;
    let finalStatus = allThreePassed ? "RDCW_VERIFIED" : "MISMATCH_WARNING";
    let finalReason = allThreePassed
      ? "MATCHED"
      : duplicateDetected
      ? "DUPLICATE_TRANS_REF"
      : !amountMatched
      ? "AMOUNT_MISMATCH"
      : "RECEIVER_MISMATCH";

    let autoApproved = false;
    if (allThreePassed && autoApproveMatched) {
      const curPayStatus = String(payment.status || "").toUpperCase();
      if (
        curPayStatus === "RECEIPT_UPLOADED" ||
        curPayStatus === "AWAITING_VERIFICATION" ||
        curPayStatus === "APPROVING"
      ) {
        const updPayResp = await fetch(
          `${supabaseUrl}/rest/v1/payments?payment_id=eq.${encodeURIComponent(paymentId)}`,
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "apikey": serviceRoleKey,
              "Authorization": `Bearer ${serviceRoleKey}`,
              "Prefer": "return=minimal",
            },
            body: JSON.stringify({
              status: "PAID",
              reviewed_by_user_id: "SYSTEM_RDCW",
              reviewed_at_utc: nowIso,
              rejection_reason: "",
              updated_at_utc: nowIso,
            }),
          },
        );
        if (updPayResp.ok) {
          const invIds: string[] = Array.isArray(payment.invoice_ids_json) ? payment.invoice_ids_json : [];
          if (invIds.length > 0) {
            const inList = invIds.map((id) => `"${String(id).replace(/"/g, "")}"`).join(",");
            await fetch(`${supabaseUrl}/rest/v1/invoices?invoice_id=in.(${encodeURIComponent(inList)})`, {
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
          autoApproved = true;
        }
      }
    }

    const record: Record<string, unknown> = {
      provider: "RDCW",
      status: finalStatus,
      reason: finalReason,
      fallbackToManual: !allThreePassed,
      autoApproved,
      rdcwCode: rdcwCode || 0,
      rdcwMessage: rdcwMsg || "Success",
      transRef,
      amountThb: slipAmountThb,
      expectedAmountThb,
      amountMatched,
      receiverMatched,
      duplicateDetected,
      duplicatePaymentId,
      senderName,
      receiverName: recvName,
      sendingBank,
      receivingBank,
      transDate,
      transTime,
      verifiedAtUtc: nowIso,
      mismatchDetails,
    };

    await persistAuditVerification(supabaseUrl, serviceRoleKey, actorUserId, actorRole, paymentId, record);

    return jsonResponse({
      ok: true,
      fallbackToManual: !allThreePassed,
      status: finalStatus,
      reason: finalReason,
      autoApproved,
      data: record,
    });
  } catch (err) {
    return jsonResponse(
      {
        ok: true,
        fallbackToManual: true,
        status: "MANUAL_REVIEW",
        reason: "INTERNAL_FALLBACK",
        data: {
          provider: "RDCW",
          status: "MANUAL_REVIEW",
          reason: "INTERNAL_FALLBACK",
          fallbackToManual: true,
          autoApproved: false,
          rdcwMessage: err instanceof Error ? err.message : "Unexpected verification error.",
        },
      },
      200,
    );
  }
});
