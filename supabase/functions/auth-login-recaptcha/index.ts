import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const ALLOWED_ORIGIN_EXACT = new Set<string>(["https://hexionx.github.io"]);
const ALLOWED_RECAPTCHA_HOSTNAMES = new Set<string>([
  "hexionx.github.io",
  "localhost",
  "127.0.0.1",
]);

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
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: outHeaders,
  });
}

const corsHeaders = {
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-pb-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function recaptchaFailedResponse(): Response {
  const msg = "Please complete the reCAPTCHA verification and try again.";
  return jsonResponse(
    {
      ok: false,
      code: "ERR_RECAPTCHA_FAILED",
      message: msg,
      error: {
        code: "ERR_RECAPTCHA_FAILED",
        message: msg,
      },
    },
    400,
  );
}

function isMissingRpcError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  const msg = String(err.message || "");
  if (code === "PGRST202" || code === "42883") return true;
  if (msg.includes("Could not find the function")) return true;
  if (msg.includes("pb_auth_login") && msg.includes("schema cache")) return true;
  return false;
}

Deno.serve(async (req: Request) => {
  const origin = (req.headers.get("origin") || "").trim();
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const isInternalSrv = Boolean(
    serviceRoleKey && req.headers.get("authorization") === `Bearer ${serviceRoleKey}`,
  );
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
        {
          ok: false,
          code: "ERR_ORIGIN_FORBIDDEN",
          message: "Origin not allowed.",
          error: { code: "ERR_ORIGIN_FORBIDDEN", message: "Origin not allowed." },
        },
        403,
      ),
    );
  }
  return withCors(req, await handleRecaptchaLogin(req));
});

async function handleRecaptchaLogin(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return jsonResponse(
      {
        ok: false,
        code: "ERR_METHOD_NOT_ALLOWED",
        message: "POST required.",
        error: { code: "ERR_METHOD_NOT_ALLOWED", message: "POST required." },
      },
      405,
    );
  }

  try {
    const recaptchaSecret = (Deno.env.get("RECAPTCHA_SECRET_KEY") || "").trim();
    const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").trim();
    const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();

    if (!recaptchaSecret || !supabaseUrl || !serviceRoleKey) {
      const msg = "Login verification service environment variables are not configured.";
      return jsonResponse(
        {
          ok: false,
          code: "ERR_CONFIG_MISSING",
          message: msg,
          error: { code: "ERR_CONFIG_MISSING", message: msg },
        },
        500,
      );
    }

    const body = await req.json().catch(() => ({}));
    const username = typeof body?.username === "string" ? body.username : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const rememberMe = Boolean(body?.rememberMe);
    const deviceLabel = typeof body?.deviceLabel === "string"
      ? body.deviceLabel.replace(/[\r\n\t]+/g, " ").trim().slice(0, 64)
      : "";
    const recaptchaToken = typeof body?.recaptchaToken === "string"
      ? body.recaptchaToken.trim()
      : "";

    if (!recaptchaToken) {
      return recaptchaFailedResponse();
    }

    const formBody = new URLSearchParams();
    formBody.set("secret", recaptchaSecret);
    formBody.set("response", recaptchaToken);
    const xff = (req.headers.get("x-forwarded-for") || "").trim();
    if (xff) {
      const clientIp = xff.split(",")[0].trim();
      if (clientIp) formBody.set("remoteip", clientIp);
    }

    let verifyResp: Response;
    try {
      verifyResp = await fetch("https://www.google.com/recaptcha/api/siteverify", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: formBody.toString(),
      });
    } catch (_netErr) {
      return recaptchaFailedResponse();
    }

    const verifyJson = await verifyResp.json().catch(() => null);
    const verifiedHostname = String(verifyJson?.hostname || "").trim().toLowerCase();
    if (
      !verifyResp.ok ||
      !verifyJson ||
      verifyJson.success !== true ||
      !ALLOWED_RECAPTCHA_HOSTNAMES.has(verifiedHostname)
    ) {
      return recaptchaFailedResponse();
    }

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });

    let rpcRes = await serviceClient.rpc("pb_auth_login", {
      p_username: username,
      p_password: password,
      p_remember_me: rememberMe,
      p_device_label: deviceLabel,
    });

    if (rpcRes.error && isMissingRpcError(rpcRes.error)) {
      rpcRes = await serviceClient.rpc("pb_auth_login", {
        p_username: username,
        p_password: password,
        p_remember_me: rememberMe,
      });
    }

    if (rpcRes.error) {
      const msg = rpcRes.error.message || "Authentication RPC failed.";
      return jsonResponse(
        {
          ok: false,
          code: "ERR_INTERNAL",
          message: msg,
          error: { code: "ERR_INTERNAL", message: msg },
        },
        500,
      );
    }

    const payload = rpcRes.data && typeof rpcRes.data === "object"
      ? (rpcRes.data as Record<string, unknown>)
      : {
          ok: false,
          code: "ERR_INTERNAL",
          message: "Empty authentication response.",
          error: { code: "ERR_INTERNAL", message: "Empty authentication response." },
        };

    return jsonResponse(payload, 200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unexpected Edge Function error.";
    return jsonResponse(
      {
        ok: false,
        code: "ERR_INTERNAL",
        message: msg,
        error: { code: "ERR_INTERNAL", message: msg },
      },
      500,
    );
  }
}
