import "jsr:@supabase/functions-js/edge-runtime.d.ts";

/**
 * mint-drive-token (Hardened)
 *
 * Security Model:
 *   1. `action: "mint"` (default): STRICTLY verified `ADMIN` sessions ONLY.
 *      Students NEVER receive a Google OAuth `ya29...` token in the browser.
 *   2. `action: "uploadPaymentSlip"` (multipart/form-data or JSON):
 *      Verified `STUDENT` or `ADMIN` session. Uploads payment slips server-side
 *      into `Payment_Slips/<subFolder>` under the school's Drive folder so no
 *      OAuth token ever leaves the server.
 *   3. `action: "downloadFile"` (JSON):
 *      Verified `STUDENT` or `ADMIN` session. Verifies the file is an ACTIVE
 *      portal file in `public.files` (and enforces receipt ownership / course
 *      enrollment for students), then streams file bytes from Google Drive
 *      server-side with zero OAuth token exposed to the browser.
 */

const ALLOWED_ORIGIN_EXACT = new Set<string>(["https://hexionx.github.io"]);
function isAllowedOrigin(origin: string): boolean {
  const o = String(origin || "").trim();
  if (!o) return true;
  if (ALLOWED_ORIGIN_EXACT.has(o)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(o);
}
function getCorsHeaders(req?: Request): Record<string, string> {
  const origin = (req?.headers.get("origin") || "").trim();
  const h: Record<string, string> = {
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-pb-session, x-pb-session-token",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Expose-Headers":
      "Content-Type, Content-Disposition, X-PB-Drive-File-Id",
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
  "Access-Control-Expose-Headers":
    "Content-Type, Content-Disposition, X-PB-Drive-File-Id",
  "Vary": "Origin",
};

const DEFAULT_ROOT_FOLDER_ID = "1vtFBqT_vHTBTscK8KQXNZmCU_tf31PZ6";
const MAX_SLIP_BYTES = 15 * 1024 * 1024; // 15 MB hard cap for payment slips
const ALLOWED_SLIP_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

let cachedToken = "";
let cachedExpiresAtMs = 0;
const cachedSubfolderIds = new Map<string, string>();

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

interface ExamAssetAccessResult {
  isExamAsset: boolean;
  allowed: boolean;
  restrictedSolution?: boolean;
}

function isOnlySolutionPdfRef(
  exam: Record<string, unknown>,
  fileId: string,
  cleanDriveId: string,
): boolean {
  const coverId = String(exam?.cover_image_file_id || "").trim();
  if (coverId && (coverId === fileId || coverId === cleanDriveId)) {
    return false;
  }
  const pdfCfg =
    exam?.pdf_config && typeof exam.pdf_config === "object"
      ? (exam.pdf_config as Record<string, unknown>)
      : null;
  if (!pdfCfg) return false;

  const solutionKeys = [
    "solutionPdfFileId",
    "answerKeyPdfFileId",
    "solutionFileId",
    "solution_pdf_file_id",
  ];
  let matchedSolution = false;
  for (const k of solutionKeys) {
    const v = String(pdfCfg[k] || "").trim();
    if (v && (v === fileId || v === cleanDriveId)) {
      matchedSolution = true;
    }
  }
  if (!matchedSolution) return false;

  const clone: Record<string, unknown> = { ...pdfCfg };
  for (const k of solutionKeys) delete clone[k];
  const restJson = JSON.stringify(clone);
  if (
    (fileId && restJson.includes(fileId)) ||
    (cleanDriveId && restJson.includes(cleanDriveId))
  ) {
    return false;
  }
  return true;
}

function isSolutionPdfRestrictedByPolicy(exam: Record<string, unknown>): boolean {
  const pdfCfg =
    exam?.pdf_config && typeof exam.pdf_config === "object"
      ? (exam.pdf_config as Record<string, unknown>)
      : null;
  const pol =
    pdfCfg?.solutionAccessPolicy &&
      typeof pdfCfg.solutionAccessPolicy === "object"
      ? (pdfCfg.solutionAccessPolicy as Record<string, unknown>)
      : null;
  if (!pol) return false;
  if (pol.enableSolutions === false) return true;
  if (pol.allowSolutionPdfDownload === false) return true;
  return false;
}

/**
 * Mirrors evaluateStudentExamCatalogEntry (docs/js/supabase-exams.js) with 100% revocation parity:
 * - Never grants access solely from historical exam_attempts rows.
 * - Explicit STUDENT REVOKED assignment immediately denies access for that exam.
 * - Honors SELECTED_STUDENTS and COURSE_ENROLLED scopes + active enrollments in exam.course_id.
 * - Enforces pdf_config.solutionAccessPolicy when the asset is exclusively a Solution PDF.
 */
async function hasExamAssetAccess(
  supabaseUrl: string,
  serviceRoleKey: string,
  userId: string,
  fileId: string,
  cleanDriveId: string,
): Promise<ExamAssetAccessResult> {
  const headers = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
  };
  const examsResp = await fetch(
    `${supabaseUrl}/rest/v1/exam_sets?status=in.(DRAFT,PUBLISHED,CLOSED)&select=exam_set_id,status,course_id,assignment_scope,cover_image_file_id,pdf_config`,
    { headers },
  );
  if (!examsResp.ok) return { isExamAsset: false, allowed: false };
  const allExams = await examsResp.json().catch(() => []);
  if (!Array.isArray(allExams) || allExams.length === 0) {
    return { isExamAsset: false, allowed: false };
  }

  const matchedExams = allExams.filter((ex: Record<string, unknown>) => {
    const coverId = String(ex?.cover_image_file_id || "").trim();
    if (
      coverId &&
      ((fileId && coverId === fileId) ||
        (cleanDriveId && coverId === cleanDriveId))
    ) {
      return true;
    }
    if (ex?.pdf_config) {
      const serialized =
        typeof ex.pdf_config === "string"
          ? ex.pdf_config
          : JSON.stringify(ex.pdf_config);
      if (
        (fileId && serialized.includes(fileId)) ||
        (cleanDriveId && serialized.includes(cleanDriveId))
      ) {
        return true;
      }
    }
    return false;
  });

  if (matchedExams.length === 0) return { isExamAsset: false, allowed: false };

  const matchedIds = matchedExams
    .map((ex: Record<string, unknown>) => String(ex.exam_set_id || "").trim())
    .filter(Boolean);
  if (matchedIds.length === 0) return { isExamAsset: false, allowed: false };

  const inFilter = matchedIds.map((id) => encodeURIComponent(id)).join(",");
  const [assignResp, activeEnrResp] = await Promise.all([
    fetch(
      `${supabaseUrl}/rest/v1/exam_assignments?exam_set_id=in.(${inFilter})&select=exam_set_id,target_type,course_id,student_user_id,assignment_status`,
      { headers },
    ),
    fetch(
      `${supabaseUrl}/rest/v1/enrollments?user_id=eq.${encodeURIComponent(userId)}&status=eq.ACTIVE&select=course_id`,
      { headers },
    ),
  ]);

  const assignRows = assignResp.ok ? await assignResp.json().catch(() => []) : [];
  const activeEnrRows = activeEnrResp.ok
    ? await activeEnrResp.json().catch(() => [])
    : [];

  const activeCourseIds = new Set<string>(
    (Array.isArray(activeEnrRows) ? activeEnrRows : [])
      .map((r: Record<string, unknown>) => String(r?.course_id || "").trim())
      .filter(Boolean),
  );

  const assignsByExam = new Map<string, Array<Record<string, unknown>>>();
  if (Array.isArray(assignRows)) {
    for (const a of assignRows) {
      const eid = String((a as Record<string, unknown>)?.exam_set_id || "").trim();
      if (!eid) continue;
      if (!assignsByExam.has(eid)) assignsByExam.set(eid, []);
      assignsByExam.get(eid)!.push(a as Record<string, unknown>);
    }
  }

  let sawRestrictedSolution = false;

  for (const exam of matchedExams as Array<Record<string, unknown>>) {
    const exStatus = String(exam.status || "").toUpperCase();
    if (exStatus !== "PUBLISHED" && exStatus !== "CLOSED") {
      continue;
    }
    const eid = String(exam.exam_set_id || "").trim();
    const exCourseId = String(exam.course_id || "").trim();
    const scope = String(exam.assignment_scope || "COURSE_ENROLLED").toUpperCase();
    const exAssigns = assignsByExam.get(eid) || [];

    let stuAsg: Record<string, unknown> | null = null;
    let crsAsgRevoked = false;
    for (const a of exAssigns) {
      const tType = String(a.target_type || "").toUpperCase();
      if (tType === "STUDENT" && String(a.student_user_id || "") === userId) {
        stuAsg = a;
      }
      if (
        tType === "COURSE" &&
        exCourseId &&
        String(a.course_id || "") === exCourseId &&
        String(a.assignment_status || "").toUpperCase() === "REVOKED"
      ) {
        crsAsgRevoked = true;
      }
    }

    if (
      stuAsg &&
      String(stuAsg.assignment_status || "").toUpperCase() === "REVOKED"
    ) {
      continue;
    }

    const hasStudentAllow = Boolean(
      stuAsg &&
        String(stuAsg.assignment_status || "").toUpperCase() === "ASSIGNED",
    );

    let authorized = false;
    if (scope === "SELECTED_STUDENTS") {
      authorized = hasStudentAllow;
    } else {
      authorized =
        hasStudentAllow ||
        (Boolean(exCourseId) &&
          activeCourseIds.has(exCourseId) &&
          !crsAsgRevoked);
    }

    if (!authorized) continue;

    if (
      isOnlySolutionPdfRef(exam, fileId, cleanDriveId) &&
      isSolutionPdfRestrictedByPolicy(exam)
    ) {
      sawRestrictedSolution = true;
      continue;
    }

    return { isExamAsset: true, allowed: true };
  }

  return {
    isExamAsset: true,
    allowed: false,
    restrictedSolution: sawRestrictedSolution,
  };
}

function sanitizeSegment(name: string, maxLen = 80): string {
  return String(name || "")
    .replace(/[\\/:*?"<>|\r\n]+/g, "_")
    .replace(/\.{2,}/g, "_")
    .trim()
    .slice(0, maxLen);
}

function decodeBase64Bytes(rawB64: string): Uint8Array {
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

async function validatePortalSession(
  supabaseUrl: string,
  serviceRoleKey: string,
  sessionToken: string,
  allowedRoles: string[],
): Promise<{
  ok: boolean;
  userId?: string;
  role?: string;
  errorCode?: string;
  errorMessage?: string;
}> {
  const authResp = await fetch(
    `${supabaseUrl}/rest/v1/rpc/pb_validate_session`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({
        p_session_token: sessionToken,
        p_allowed_roles: allowedRoles,
      }),
    },
  );

  const authJson = await authResp.json().catch(() => ({}));
  if (!authResp.ok || !authJson?.ok || !authJson?.data?.userId) {
    return {
      ok: false,
      errorCode: String(authJson?.error?.code || "ERR_FORBIDDEN_ROLE"),
      errorMessage: String(
        authJson?.error?.message ||
          "Valid portal session with required permissions is needed.",
      ),
    };
  }

  return {
    ok: true,
    userId: String(authJson.data.userId),
    role: String(
      authJson.data.role || authJson.data?.user?.role || "",
    ).toUpperCase(),
  };
}

async function loadDriveServerConfig(
  supabaseUrl: string,
  serviceRoleKey: string,
): Promise<{
  gasTokenUrl: string;
  gasSecretKey: string;
  rootFolderId: string;
}> {
  let gasTokenUrl = (Deno.env.get("GAS_TOKEN_WEBAPP_URL") || "").trim();
  let gasSecretKey = (Deno.env.get("GAS_SECRET_KEY") || "").trim();
  let rootFolderId = (Deno.env.get("GOOGLE_DRIVE_FOLDER_ID") || "").trim();

  if (!gasTokenUrl || !gasSecretKey || !rootFolderId) {
    const secResp = await fetch(
      `${supabaseUrl}/rest/v1/private_server_secrets?secret_key=in.(GAS_TOKEN_WEBAPP_URL,GAS_SECRET_KEY,GOOGLE_DRIVE_FOLDER_ID)&select=secret_key,secret_value`,
      {
        headers: {
          "apikey": serviceRoleKey,
          "Authorization": `Bearer ${serviceRoleKey}`,
        },
      },
    );
    if (secResp.ok) {
      const rows = await secResp.json().catch(() => []);
      if (Array.isArray(rows)) {
        for (const r of rows) {
          if (r.secret_key === "GAS_TOKEN_WEBAPP_URL" && !gasTokenUrl) {
            gasTokenUrl = String(r.secret_value || "").trim();
          }
          if (r.secret_key === "GAS_SECRET_KEY" && !gasSecretKey) {
            gasSecretKey = String(r.secret_value || "").trim();
          }
          if (r.secret_key === "GOOGLE_DRIVE_FOLDER_ID" && !rootFolderId) {
            rootFolderId = String(r.secret_value || "").trim();
          }
        }
      }
    }
  }

  return {
    gasTokenUrl,
    gasSecretKey,
    rootFolderId: rootFolderId || DEFAULT_ROOT_FOLDER_ID,
  };
}

async function getServerDriveOAuthToken(
  supabaseUrl: string,
  serviceRoleKey: string,
  forceRefresh = false,
): Promise<{ token: string; expiresInSeconds: number; cached: boolean; rootFolderId: string }> {
  const cfg = await loadDriveServerConfig(supabaseUrl, serviceRoleKey);

  if (!forceRefresh && cachedToken && Date.now() < cachedExpiresAtMs) {
    const remSec = Math.max(
      60,
      Math.floor((cachedExpiresAtMs - Date.now()) / 1000),
    );
    return {
      token: cachedToken,
      expiresInSeconds: remSec,
      cached: true,
      rootFolderId: cfg.rootFolderId,
    };
  }

  if (!cfg.gasTokenUrl || !cfg.gasSecretKey) {
    throw Object.assign(
      new Error("Google Drive token provider is not configured on the server."),
      { code: "ERR_DRIVE_TOKEN_UNCONFIGURED", status: 500 },
    );
  }

  // Prefer POST JSON body so GAS_SECRET_KEY never travels in URL query strings.
  let tokenResp = await fetch(cfg.gasTokenUrl, {
    method: "POST",
    redirect: "follow",
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify({ secret: cfg.gasSecretKey, action: "mintToken" }),
  });

  // Safe transition fallback only if Apps Script web app has not yet been redeployed with doPost(e).
  let tokenJson = await tokenResp.json().catch(() => null);
  const legacyGetAllowed = Deno.env.get("DISABLE_LEGACY_GAS_GET") !== "true";
  if (
    legacyGetAllowed &&
    (!tokenResp.ok || !tokenJson || typeof tokenJson.token !== "string")
  ) {
    console.warn("GAS POST token mint failed; attempting legacy GET transition fallback. Redeploy drive-only/Code.gs with doPost(e).");
    const sep = cfg.gasTokenUrl.includes("?") ? "&" : "?";
    const fullUrl = `${cfg.gasTokenUrl}${sep}secret=${encodeURIComponent(cfg.gasSecretKey)}`;
    tokenResp = await fetch(fullUrl, {
      method: "GET",
      redirect: "follow",
      headers: { "Cache-Control": "no-store" },
    });
    tokenJson = await tokenResp.json().catch(() => null);
  }

  if (!tokenResp.ok) {
    throw Object.assign(
      new Error(`Drive token provider responded with HTTP ${tokenResp.status}.`),
      { code: "ERR_DRIVE_TOKEN_HTTP", status: 502 },
    );
  }

  if (
    !tokenJson ||
    typeof tokenJson.token !== "string" ||
    !tokenJson.token.trim()
  ) {
    throw Object.assign(
      new Error(
        String(tokenJson?.error || "Drive token provider returned no token."),
      ),
      { code: "ERR_DRIVE_TOKEN_INVALID", status: 502 },
    );
  }

  cachedToken = tokenJson.token.trim();
  const ttlSec = Math.max(
    300,
    Math.min(3000, Number(tokenJson.expiresInSeconds || 2400)),
  );
  cachedExpiresAtMs = Date.now() + ttlSec * 1000;

  return {
    token: cachedToken,
    expiresInSeconds: ttlSec,
    cached: false,
    rootFolderId: cfg.rootFolderId,
  };
}

async function getOrCreateSubfolder(
  token: string,
  parentFolderId: string,
  folderName: string,
): Promise<string> {
  const cleanName = sanitizeSegment(folderName, 80);
  if (!cleanName) return parentFolderId;
  const cacheKey = `${parentFolderId}::${cleanName}`;
  const hit = cachedSubfolderIds.get(cacheKey);
  if (hit) return hit;

  const escapedName = cleanName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const escapedParent = parentFolderId.replace(/'/g, "\\'");
  const q =
    `mimeType='application/vnd.google-apps.folder' and trashed=false and '${escapedParent}' in parents and name='${escapedName}'`;

  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (searchRes.ok) {
    const sj = await searchRes.json().catch(() => null);
    if (sj && Array.isArray(sj.files) && sj.files[0]?.id) {
      cachedSubfolderIds.set(cacheKey, String(sj.files[0].id));
      return String(sj.files[0].id);
    }
  }

  const createRes = await fetch(
    "https://www.googleapis.com/drive/v3/files?fields=id,name&supportsAllDrives=true",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: cleanName,
        mimeType: "application/vnd.google-apps.folder",
        parents: [parentFolderId],
      }),
    },
  );
  if (createRes.ok) {
    const created = await createRes.json().catch(() => null);
    if (created?.id) {
      cachedSubfolderIds.set(cacheKey, String(created.id));
      return String(created.id);
    }
  }
  return parentFolderId;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function handleProxiedPaymentSlipUpload(
  supabaseUrl: string,
  serviceRoleKey: string,
  sessionToken: string,
  fileBytes: Uint8Array,
  storageFilename: string,
  mimeType: string,
  subFolder: string,
): Promise<Response> {
  const auth = await validatePortalSession(
    supabaseUrl,
    serviceRoleKey,
    sessionToken,
    ["ADMIN", "STUDENT"],
  );
  if (!auth.ok) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: auth.errorCode || "ERR_AUTH_REQUIRED",
          message: auth.errorMessage || "Valid portal session required.",
        },
      },
      403,
    );
  }

  const cleanMime = String(mimeType || "").trim().toLowerCase() === "image/jpg"
    ? "image/jpeg"
    : String(mimeType || "").trim().toLowerCase();
  if (!ALLOWED_SLIP_MIMES.has(cleanMime)) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "ERR_VALIDATION_FAILED",
          message:
            "Unsupported slip file type. Please upload a JPG, PNG, WebP, GIF, or PDF receipt.",
        },
      },
      400,
    );
  }

  if (!fileBytes || fileBytes.byteLength === 0) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "ERR_VALIDATION_FAILED",
          message: "Payment slip file is empty.",
        },
      },
      400,
    );
  }
  if (fileBytes.byteLength > MAX_SLIP_BYTES) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "ERR_VALIDATION_FAILED",
          message: "Payment slip exceeds the 15 MB upload limit.",
        },
      },
      413,
    );
  }

  const safeFileName = sanitizeSegment(storageFilename, 140) ||
    `payment_slip_${Date.now()}.jpg`;
  const safeSubFolder = sanitizeSegment(subFolder, 32);

  const performUpload = async (forceRefresh: boolean) => {
    const tokInfo = await getServerDriveOAuthToken(
      supabaseUrl,
      serviceRoleKey,
      forceRefresh,
    );
    let targetFolderId = await getOrCreateSubfolder(
      tokInfo.token,
      tokInfo.rootFolderId,
      "Payment_Slips",
    );
    const folderSegments = ["Payment_Slips"];
    if (safeSubFolder) {
      targetFolderId = await getOrCreateSubfolder(
        tokInfo.token,
        targetFolderId,
        safeSubFolder,
      );
      folderSegments.push(safeSubFolder);
    }

    const boundary = `pb_srv_slip_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const encoder = new TextEncoder();
    const metadataJson = JSON.stringify({
      name: safeFileName,
      mimeType: cleanMime,
      parents: [targetFolderId],
    });
    const preamble = encoder.encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n--${boundary}\r\nContent-Type: ${cleanMime}\r\n\r\n`,
    );
    const epilogue = encoder.encode(`\r\n--${boundary}--\r\n`);
    const multipartBody = concatUint8Arrays([preamble, fileBytes, epilogue]);

    const res = await fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink,webContentLink&supportsAllDrives=true",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokInfo.token}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
      },
    );

    return { res, token: tokInfo.token, folderName: folderSegments.join("/") };
  };

  let attempt = await performUpload(false);
  if (attempt.res.status === 401) {
    cachedSubfolderIds.clear();
    attempt = await performUpload(true);
  }

  if (!attempt.res.ok) {
    const errTxt = await attempt.res.text().catch(() => "");
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "ERR_DRIVE_UPLOAD_FAILED",
          message: `Google Drive slip upload failed (HTTP ${attempt.res.status}): ${errTxt.slice(0, 240)}`,
        },
      },
      502,
    );
  }

  const driveFile = await attempt.res.json().catch(() => null);
  if (!driveFile || !driveFile.id) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "ERR_DRIVE_UPLOAD_FAILED",
          message: "Google Drive upload returned no file ID.",
        },
      },
      502,
    );
  }

  const driveId = String(driveFile.id);
  // Security: Payment slips remain strictly private in Google Drive (no ANYONE_WITH_LINK permission).
  // All reads stream via session-verified `downloadFile` action on this Edge Function.

  const viewUrl = String(
    driveFile.webViewLink ||
      `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/view`,
  );

  return jsonResponse({
    ok: true,
    data: {
      driveFileId: driveId,
      fileId: driveId,
      fileUrl: viewUrl,
      webViewLink: viewUrl,
      webContentLink: String(driveFile.webContentLink || ""),
      folderName: attempt.folderName,
      name: String(driveFile.name || safeFileName),
      mimeType: String(driveFile.mimeType || cleanMime),
      sizeBytes: Number(driveFile.size || fileBytes.byteLength),
      directImageUrl: `https://lh3.googleusercontent.com/d/${encodeURIComponent(driveId)}`,
    },
  });
}

async function handleProxiedDriveDownload(
  supabaseUrl: string,
  serviceRoleKey: string,
  sessionToken: string,
  driveFileId: string,
): Promise<Response> {
  const cleanDriveId = String(driveFileId || "").trim();
  if (!/^[A-Za-z0-9_-]{10,120}$/.test(cleanDriveId)) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "ERR_VALIDATION_FAILED",
          message: "Valid Google Drive file ID is required.",
        },
      },
      400,
    );
  }

  const auth = await validatePortalSession(
    supabaseUrl,
    serviceRoleKey,
    sessionToken,
    ["ADMIN", "STUDENT"],
  );
  if (!auth.ok || !auth.userId) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: auth.errorCode || "ERR_AUTH_REQUIRED",
          message: auth.errorMessage || "Valid portal session required.",
        },
      },
      403,
    );
  }

  // Enforce portal file registry authorization for non-admin sessions
  const fileResp = await fetch(
    `${supabaseUrl}/rest/v1/files?drive_file_id=eq.${encodeURIComponent(cleanDriveId)}&status=eq.ACTIVE&select=file_id,purpose,course_id,owner_user_id,mime_type,original_filename&limit=1`,
    {
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
      },
    },
  );
  const fileRows = fileResp.ok ? await fileResp.json().catch(() => []) : [];
  const fileRow = Array.isArray(fileRows) ? fileRows[0] : null;

  if (auth.role !== "ADMIN") {
    if (!fileRow) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ERR_FORBIDDEN_RESOURCE",
            message: "Requested file is not an authorized portal asset.",
          },
        },
        403,
      );
    }

    const purpose = String(fileRow.purpose || "").toUpperCase();
    if (
      purpose === "PAYMENT_RECEIPT" &&
      fileRow.owner_user_id &&
      String(fileRow.owner_user_id) !== auth.userId
    ) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ERR_FORBIDDEN_RESOURCE",
            message:
              "Payment receipts may only be accessed by their owner or an administrator.",
          },
        },
        403,
      );
    }

    const courseId = String(fileRow.course_id || "").trim();
    const courseBoundPurposes = new Set([
      "COURSE_COVER",
      "COURSE_IMAGE",
      "COURSE_PDF",
      "CARD_IMAGE",
      "RICHTEXT_IMAGE",
      "PDF_ATTACHMENT",
    ]);
    if (courseBoundPurposes.has(purpose)) {
      const examAccess = await hasExamAssetAccess(
        supabaseUrl,
        serviceRoleKey,
        auth.userId,
        String(fileRow.file_id || "").trim(),
        cleanDriveId,
      );
      if (examAccess.isExamAsset) {
        if (!examAccess.allowed) {
          return jsonResponse(
            {
              ok: false,
              error: {
                code: "ERR_FORBIDDEN_RESOURCE",
                message: examAccess.restrictedSolution
                  ? "Solution PDF access is currently restricted for this exam."
                  : "Active enrollment or exam assignment is required to download this exam material.",
              },
            },
            403,
          );
        }
      } else if (courseId) {
        const enrResp = await fetch(
          `${supabaseUrl}/rest/v1/enrollments?user_id=eq.${encodeURIComponent(auth.userId)}&course_id=eq.${encodeURIComponent(courseId)}&status=eq.ACTIVE&select=enrollment_id&limit=1`,
          {
            headers: {
              "apikey": serviceRoleKey,
              "Authorization": `Bearer ${serviceRoleKey}`,
            },
          },
        );
        const enrRows = enrResp.ok ? await enrResp.json().catch(() => []) : [];
        if (!Array.isArray(enrRows) || enrRows.length === 0) {
          return jsonResponse(
            {
              ok: false,
              error: {
                code: "ERR_FORBIDDEN_RESOURCE",
                message:
                  "Active enrollment is required to download materials in this course.",
              },
            },
            403,
          );
        }
      }
    }
  }

  const mediaUrl =
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanDriveId)}?alt=media&supportsAllDrives=true&acknowledgeAbuse=true`;

  const fetchMedia = async (forceRefresh: boolean) => {
    const tokInfo = await getServerDriveOAuthToken(
      supabaseUrl,
      serviceRoleKey,
      forceRefresh,
    );
    return fetch(mediaUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${tokInfo.token}` },
    });
  };

  let mediaResp = await fetchMedia(false);
  if (mediaResp.status === 401 || mediaResp.status === 403) {
    mediaResp = await fetchMedia(true);
  }

  let finalBody: BodyInit | null = null;
  let finalContentType = "";

  if (mediaResp.ok) {
    finalBody = mediaResp.body;
    finalContentType = String(
      fileRow?.mime_type ||
        mediaResp.headers.get("Content-Type") ||
        "application/octet-stream",
    );
  } else {
    // Capture Google Drive's actual error reason/message for clear diagnostics
    const driveStatus = mediaResp.status;
    let driveErrDetail = "";
    try {
      const errRaw = await mediaResp.text();
      const errJson = JSON.parse(errRaw);
      const gErr = errJson?.error || {};
      const gReason = String(gErr?.errors?.[0]?.reason || "").trim();
      const gMsg = String(gErr?.message || "").trim();
      driveErrDetail = [gReason ? `[${gReason}]` : "", gMsg]
        .filter(Boolean)
        .join(" ");
    } catch (_ignoreParseErr) {}

    // Server-side public download fallback on 403 (files shared anyone:reader; Deno has no browser CORS restriction)
    if (driveStatus === 403) {
      const publicCandidates = [
        `https://drive.google.com/uc?export=download&confirm=t&id=${encodeURIComponent(cleanDriveId)}`,
        `https://drive.usercontent.google.com/download?id=${encodeURIComponent(cleanDriveId)}&export=download&confirm=t`,
      ];
      for (const pubUrl of publicCandidates) {
        try {
          const pubResp = await fetch(pubUrl, {
            method: "GET",
            redirect: "follow",
            headers: {
              "Accept": "*/*",
              "User-Agent": "Mozilla/5.0 (compatible; PPBLearningProxy/1.0)",
            },
          });
          if (!pubResp.ok) continue;
          const pubCt = String(pubResp.headers.get("Content-Type") || "").toLowerCase();
          if (pubCt.includes("text/html") || pubCt.includes("application/xhtml")) {
            continue;
          }
          const buf = new Uint8Array(await pubResp.arrayBuffer());
          if (buf.byteLength === 0) continue;
          // Guard against HTML login/error pages served with generic Content-Type
          const headProbe = new TextDecoder().decode(buf.slice(0, 64)).trimStart().toLowerCase();
          if (headProbe.startsWith("<!doctype") || headProbe.startsWith("<html")) {
            continue;
          }
          finalBody = buf;
          finalContentType = String(
            fileRow?.mime_type ||
              pubResp.headers.get("Content-Type") ||
              "application/octet-stream",
          );
          break;
        } catch (_ignorePubErr) {}
      }
    }

    if (!finalBody) {
      const detailSuffix = driveErrDetail ? ` — ${driveErrDetail}` : "";
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ERR_DRIVE_DOWNLOAD_FAILED",
            message: `Failed to fetch file from Google Drive (HTTP ${driveStatus})${detailSuffix}.`,
          },
        },
        502,
      );
    }
  }

  return new Response(finalBody, {
    status: 200,
    headers: {
      ...corsHeaders,
      "Content-Type": finalContentType || "application/octet-stream",
      "Cache-Control": "private, max-age=300",
      "X-PB-Drive-File-Id": cleanDriveId,
    },
  });
}

Deno.serve(async (req: Request) => {
  const origin = (req.headers.get("origin") || "").trim();
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      status: isAllowedOrigin(origin) ? 200 : 403,
      headers: getCorsHeaders(req),
    });
  }
  if (origin && !isAllowedOrigin(origin)) {
    return withCors(
      req,
      jsonResponse(
        { ok: false, error: { code: "ERR_ORIGIN_FORBIDDEN", message: "Origin not allowed." } },
        403,
      ),
    );
  }
  return withCors(req, await handleMintDriveRequest(req));
});

async function handleMintDriveRequest(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse(
      {
        ok: false,
        error: { code: "ERR_METHOD_NOT_ALLOWED", message: "POST required." },
      },
      405,
    );
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ERR_CONFIG_MISSING",
            message: "Supabase function environment variables are missing.",
          },
        },
        500,
      );
    }

    const headerSessionToken = String(
      req.headers.get("x-pb-session") ||
        req.headers.get("x-pb-session-token") ||
        "",
    ).trim();
    const ct = String(req.headers.get("content-type") || "").toLowerCase();

    // 1. Multipart form upload -> Server-side Payment Slip Proxy (STUDENT or ADMIN)
    if (ct.includes("multipart/form-data")) {
      const form = await req.formData();
      const action = String(form.get("action") || "uploadPaymentSlip").trim();
      const sessionToken = String(
        form.get("sessionToken") || headerSessionToken || "",
      ).trim();

      if (!sessionToken) {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: "ERR_AUTH_REQUIRED",
              message: "Valid portal session token is required.",
            },
          },
          401,
        );
      }

      if (action !== "uploadPaymentSlip") {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: "ERR_UNSUPPORTED_ACTION",
              message: "Unsupported multipart action.",
            },
          },
          400,
        );
      }

      const fileEntry = form.get("file");
      if (!(fileEntry instanceof File)) {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: "ERR_VALIDATION_FAILED",
              message: "Payment slip file field is required.",
            },
          },
          400,
        );
      }

      const fileBytes = new Uint8Array(await fileEntry.arrayBuffer());
      const storageFilename = String(
        form.get("storageFilename") || fileEntry.name || "payment_slip.jpg",
      ).trim();
      const mimeType = String(
        form.get("mimeType") || fileEntry.type || "application/octet-stream",
      ).trim();
      const subFolder = String(form.get("subFolder") || "").trim();

      return await handleProxiedPaymentSlipUpload(
        supabaseUrl,
        serviceRoleKey,
        sessionToken,
        fileBytes,
        storageFilename,
        mimeType,
        subFolder,
      );
    }

    // 2. JSON requests -> uploadPaymentSlip | downloadFile | mint (ADMIN-only)
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "mint").trim();
    const sessionToken = String(
      body.sessionToken || headerSessionToken || "",
    ).trim();

    if (!sessionToken) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ERR_AUTH_REQUIRED",
            message: "Valid portal session token is required.",
          },
        },
        401,
      );
    }

    if (action === "uploadPaymentSlip") {
      const b64 = String(body.dataBase64 || "").trim();
      if (!b64) {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: "ERR_VALIDATION_FAILED",
              message: "Payment slip file content is required.",
            },
          },
          400,
        );
      }
      const fileBytes = decodeBase64Bytes(b64);
      return await handleProxiedPaymentSlipUpload(
        supabaseUrl,
        serviceRoleKey,
        sessionToken,
        fileBytes,
        String(body.storageFilename || body.originalFilename || "payment_slip.jpg"),
        String(body.mimeType || "image/jpeg"),
        String(body.subFolder || ""),
      );
    }

    if (action === "downloadFile") {
      return await handleProxiedDriveDownload(
        supabaseUrl,
        serviceRoleKey,
        sessionToken,
        String(body.driveFileId || ""),
      );
    }

    // Default: `action === "mint"` -> STRICTLY ADMIN ONLY
    const adminAuth = await validatePortalSession(
      supabaseUrl,
      serviceRoleKey,
      sessionToken,
      ["ADMIN"],
    );
    if (!adminAuth.ok) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: adminAuth.errorCode || "ERR_FORBIDDEN_ROLE",
            message:
              "Administrator session is required to mint Google Drive OAuth tokens.",
          },
        },
        403,
      );
    }

    const forceRefresh = Boolean(body.forceRefresh);
    const minted = await getServerDriveOAuthToken(
      supabaseUrl,
      serviceRoleKey,
      forceRefresh,
    );

    return jsonResponse({
      ok: true,
      data: {
        token: minted.token,
        expiresInSeconds: minted.expiresInSeconds,
        cached: minted.cached,
      },
    });
  } catch (err) {
    const status =
      typeof (err as { status?: number })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    const code =
      typeof (err as { code?: string })?.code === "string"
        ? (err as { code: string }).code
        : "ERR_INTERNAL";
    return jsonResponse(
      {
        ok: false,
        error: {
          code,
          message:
            err instanceof Error
              ? err.message
              : "Unexpected Drive token proxy error.",
        },
      },
      status,
    );
  }
}
