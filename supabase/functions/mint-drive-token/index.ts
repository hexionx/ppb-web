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

// Bounded retries only for token requests and downloads. Replaying uploads can duplicate files.
async function fetchDriveRead(url: string, init: RequestInit, stage: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
      if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 1) return response;
      await response.body?.cancel().catch(() => {});
    } catch {
      if (attempt === 1) {
        console.error('drive_upstream_unavailable', { stage });
        throw Object.assign(new Error("Drive is temporarily unavailable. Try again shortly."), {
          status: 503, code: "ERR_DRIVE_UNAVAILABLE",
        });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 450));
  }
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

  // Strictly POST JSON body so GAS_SECRET_KEY never travels in URL query strings.
  const tokenResp = await fetchDriveRead(cfg.gasTokenUrl, {
    method: "POST",
    redirect: "follow",
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
    body: JSON.stringify({ secret: cfg.gasSecretKey, action: "mintToken" }),
  }, "token");

  const tokenJson = await tokenResp.json().catch(() => null);

  if (!tokenResp.ok) {
    console.error("drive_token_http", { status: tokenResp.status });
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
    // Record only known response categories. Never log provider bodies or credentials.
    const problem = tokenJson?.code === "ERR_UNKNOWN_ACTION"
      ? ["ERR_DRIVE_PROVIDER_VERSION", "Deploy the Drive-only Apps Script with POST token support."]
      : tokenJson?.code === "ERR_UNAUTHORIZED"
      ? ["ERR_DRIVE_PROVIDER_CONFIG", "Check the Drive-only Apps Script and Supabase secret configuration."]
      : !tokenJson
      ? ["ERR_DRIVE_PROVIDER_RESPONSE", "Check the Apps Script deployment URL and web app access settings."]
      : ["ERR_DRIVE_TOKEN_INVALID", "Check the Drive-only Apps Script authorization."];
    throw Object.assign(new Error(problem[1]), { code: problem[0], status: 502 });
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

  // Enforce unified server-side file authorization (covers QUESTION_IMAGE, EXPLANATION_ATTACHMENT,
  // EXAM_PDF_ASSET, unbound PDF_ATTACHMENT, course materials, and payment receipts).
  let fileRow: Record<string, unknown> | null = null;
  const checkResp = await fetch(
    `${supabaseUrl}/rest/v1/rpc/pb_check_file_download_access`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({
        p_session_token: sessionToken,
        p_file_id: null,
        p_drive_file_id: cleanDriveId,
      }),
    },
  );
  const checkJson = await checkResp.json().catch(() => null);
  if (checkResp.ok && checkJson?.ok && checkJson?.data) {
    fileRow = (checkJson.data.file && typeof checkJson.data.file === "object")
      ? (checkJson.data.file as Record<string, unknown>)
      : null;
    if (auth.role !== "ADMIN" && checkJson.data.allowed !== true) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: "ERR_FORBIDDEN_RESOURCE",
            message: "You are not authorized to download this portal file.",
          },
        },
        403,
      );
    }
  } else if (auth.role !== "ADMIN") {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "ERR_FORBIDDEN_RESOURCE",
          message: "File authorization check failed.",
        },
      },
      403,
    );
  }

  const mediaUrl =
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanDriveId)}?alt=media&supportsAllDrives=true&acknowledgeAbuse=true`;

  const fetchMedia = async (forceRefresh: boolean) => {
    const tokInfo = await getServerDriveOAuthToken(
      supabaseUrl,
      serviceRoleKey,
      forceRefresh,
    );
    return fetchDriveRead(mediaUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${tokInfo.token}` },
    }, "download");
  };

  let mediaResp = await fetchMedia(false);
  if (mediaResp.status === 401 || mediaResp.status === 403) {
    await mediaResp.body?.cancel().catch(() => {});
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
            signal: AbortSignal.timeout(10000),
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
      console.error("drive_download_failed", { status: driveStatus });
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

async function handleSignPrivateStorageAssets(
  supabaseUrl: string,
  serviceRoleKey: string,
  sessionToken: string,
  bucketRaw: string,
  pathsRaw: unknown,
  listOnly: boolean,
): Promise<Response> {
  const bucket = String(bucketRaw || "").trim();
  if (bucket !== "private-fonts" && bucket !== "exam-pdf-assets") {
    return jsonResponse(
      { ok: false, error: { code: "ERR_VALIDATION_FAILED", message: "Unsupported storage bucket." } },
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
      { ok: false, error: { code: auth.errorCode || "ERR_AUTH_REQUIRED", message: auth.errorMessage || "Valid portal session required." } },
      403,
    );
  }

  const srvHeaders = {
    "apikey": serviceRoleKey,
    "Authorization": `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };

  if (bucket === "private-fonts" && listOnly) {
    const listResp = await fetch(
      `${supabaseUrl}/storage/v1/object/list/private-fonts`,
      {
        method: "POST",
        headers: srvHeaders,
        body: JSON.stringify({ prefix: "", limit: 60, offset: 0 }),
      },
    );
    const listRows = listResp.ok ? await listResp.json().catch(() => []) : [];
    const names = (Array.isArray(listRows) ? listRows : [])
      .map((obj: Record<string, unknown>) => String(obj?.name || "").trim())
      .filter(Boolean);
    return jsonResponse({ ok: true, data: { bucket, files: names } });
  }

  const rawList = Array.isArray(pathsRaw) ? pathsRaw : [];
  const cleanPaths: string[] = [];
  for (const item of rawList.slice(0, 24)) {
    const p = String(item || "").trim().replace(/^\/+/, "");
    if (!p || p.includes("..") || /[\r\n]/.test(p)) continue;
    cleanPaths.push(p);
  }
  if (cleanPaths.length === 0) {
    return jsonResponse({ ok: true, data: { bucket, signedUrls: {} } });
  }

  // For students requesting exam-pdf-assets, verify exam access for each object prefix
  const authorizedPaths: string[] = [];
  if (bucket === "exam-pdf-assets" && auth.role !== "ADMIN") {
    for (const p of cleanPaths) {
      const seg = p.split("/")[0] || "";
      if (seg === "shared") {
        authorizedPaths.push(p);
        continue;
      }
      if (!seg) continue;
      const exCheck = await fetch(`${supabaseUrl}/rest/v1/rpc/pb_student_can_access_exam`, {
        method: "POST",
        headers: srvHeaders,
        body: JSON.stringify({ p_user_id: auth.userId, p_exam_set_id: seg }),
      });
      const exAllowed = exCheck.ok ? await exCheck.json().catch(() => false) : false;
      if (exAllowed === true) {
        authorizedPaths.push(p);
      }
    }
  } else {
    authorizedPaths.push(...cleanPaths);
  }

  const signedUrls: Record<string, string> = {};
  for (const p of authorizedPaths) {
    const encodedPath = p.split("/").map((s) => encodeURIComponent(s)).join("/");
    const signResp = await fetch(
      `${supabaseUrl}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encodedPath}`,
      {
        method: "POST",
        headers: srvHeaders,
        body: JSON.stringify({ expiresIn: 3600 }),
      },
    );
    if (!signResp.ok) continue;
    const signJson = await signResp.json().catch(() => null);
    const relUrl = String(signJson?.signedURL || signJson?.signedUrl || "").trim();
    if (relUrl) {
      signedUrls[p] = relUrl.startsWith("http")
        ? relUrl
        : `${supabaseUrl}/storage/v1${relUrl.startsWith("/") ? relUrl : "/" + relUrl}`;
    }
  }

  return jsonResponse({ ok: true, data: { bucket, signedUrls } });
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
  const result = await handleMintDriveRequest(req);
  if (result.status >= 500) {
    const payload = await result.clone().json().catch(() => null);
    const code = String(payload?.error?.code || "");
    console.error("drive_request_failed", { status: result.status, code: /^ERR_[A-Z_]{1,64}$/.test(code) ? code : "UNKNOWN" });
  }
  return withCors(req, result);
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

    if (action === "signStorageAssets") {
      return await handleSignPrivateStorageAssets(
        supabaseUrl,
        serviceRoleKey,
        sessionToken,
        String(body.bucket || ""),
        body.paths,
        Boolean(body.listOnly),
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
