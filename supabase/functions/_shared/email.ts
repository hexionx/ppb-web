export function escapeHtml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const gradient = "background-color: #0891B2; background-image: linear-gradient(90deg, #06B6D4 0%, #10B981 100%);";

const buttonGradient = "background-color:#0E7490;background-image:linear-gradient(90deg,#0E7490,#047857);";
const darkColors = {
  emerald: ["#34D399", "#07372C"],
  rose: ["#FDA4AF", "#401928"],
  amber: ["#FCD34D", "#452A0B"],
  indigo: ["#C7D2FE", "#312E81"],
  sky: ["#7DD3FC", "#0C354B"],
};

export function renderEmail(params: {
  preheader: string;
  fromEmail: string;
  bodyHtml: string;
  logoAlt?: string;
  lang?: "en" | "th";
  reset?: boolean;
  tone?: keyof typeof darkColors;
}): string {
  const { preheader, bodyHtml, reset } = params;
  const currentYear = new Date().getFullYear();
  const sender = escapeHtml(params.fromEmail);
  const [darkAccent, darkSurface] = darkColors[reset ? "rose" : params.tone ?? "emerald"];
  const darkStyles = (prefix: string) => `
    ${prefix}.pb-email-logo-wrap { background-color:#FFFFFF !important; }
    ${prefix}.pb-email-bg { background-color:#0B1120 !important; }
    ${prefix}.pb-email-card, ${prefix}.pb-email-header { background-color:#111827 !important; }
    ${prefix}.pb-email-text, ${prefix}.pb-email-meta { color:#F8FAFC !important; }
    ${prefix}.pb-email-muted, ${prefix}.pb-email-footer { color:#CBD5E1 !important; }
    ${prefix}.pb-email-meta, ${prefix}.pb-email-footer { background-color:#1E293B !important; }
    ${prefix}.pb-email-meta th, ${prefix}.pb-email-meta td { border-bottom-color:#334155 !important; }
    ${prefix}.pb-email-amount, ${prefix}.pb-email-title, ${prefix}.pb-otp-box, ${prefix}.pb-email-warning {
      background-color:${darkSurface} !important;
      border-color:${darkAccent} !important;
      color:${darkAccent} !important;
    }
    ${prefix}.pb-otp-code { color:${darkAccent} !important; }`;

  return `<!doctype html>
<html lang="${params.lang ?? "en"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
  <style>
    a[x-apple-data-detectors] { color:inherit !important; text-decoration:none !important; font-size:inherit !important; font-family:inherit !important; font-weight:inherit !important; line-height:inherit !important; }
    u + #body a { color:inherit !important; text-decoration:none !important; }
    u + #body a.pb-email-cta { color:#FFFFFF !important; }
    @media (prefers-color-scheme: dark) { ${darkStyles("")} }
    ${darkStyles("[data-ogsc] ")}
    @media only screen and (max-width: 480px) {
      .pb-email-footer a { display:block !important; padding:6px 0 !important; font-size:13px !important; }
      .pb-email-footer br, .pb-footer-separator { display:none !important; }
      .pb-email-footer { padding:8px 12px 14px !important; }
      .pb-email-meta td, .pb-email-meta th { padding-left:4px !important; padding-right:4px !important; }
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
        <tr><td height="4" style="height:4px;font-size:0;line-height:0;${reset ? "background-color:#E11D48;" : gradient}"></td></tr>
        <tr><td align="center" class="pb-email-header" style="padding:18px 24px 14px 24px;">
          <span class="pb-email-logo-wrap" style="display:inline-block;padding:2px 6px;border-radius:10px;background-color:transparent;">
            <img src="https://hexionx.github.io/ppb-web/assets/email-logo.png" alt="${escapeHtml(params.logoAlt || "Pattanabhumi Biology")}" width="176" style="display:block;width:176px;max-width:100%;height:auto;border:0;" />
          </span>
        </td></tr>
        <tr><td align="center" class="pb-email-body pb-email-text" style="padding:8px 26px 22px;color:#334155;font-size:15px;line-height:1.5;overflow-wrap:anywhere;word-break:break-word;">
          ${bodyHtml}
        </td></tr>
        <tr><td align="center" class="pb-email-footer" style="padding:16px;background-color:#F8FAFC;color:#475569;font-size:12px;line-height:1.6;overflow-wrap:anywhere;">
          <a href="https://hexionx.github.io/ppb-web/" style="color:inherit;font-weight:700;">Open Portal</a><span class="pb-footer-separator"> &middot; </span>
          <a href="mailto:${sender}" style="color:inherit;">${sender}</a><br />
          &copy; ${currentYear} Pattanabhumi Biology. All rights reserved.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export function renderNotification(params: {
  preheader: string;
  fromEmail: string;
  logoAlt?: string;
  lang?: "en" | "th";
  tone: keyof typeof darkColors;
  badge: { label: string; bg: string; fg: string };
  title: string;
  greeting: string;
  contentHtml: string;
  action: { url: string; label: string };
}): string {
  const { badge, action } = params;
  const url = /^https:\/\//i.test(action.url) ? action.url : "https://hexionx.github.io/ppb-web/";
  return renderEmail({
    ...params,
    bodyHtml: `
      <span class="pb-email-title" style="display:inline-block;padding:5px 12px;border-radius:24px;background-color:${escapeHtml(badge.bg)};color:${escapeHtml(badge.fg)};font-size:13px;font-weight:700;">${escapeHtml(badge.label)}</span>
      <h1 class="pb-email-text" style="margin:12px 0 16px;font-size:20px;line-height:1.4;color:#0F2419;">${escapeHtml(params.title)}</h1>
      <div align="left">
        <p style="margin:0 0 12px;font-weight:600;">${escapeHtml(params.greeting)},</p>
        ${params.contentHtml}
      </div>
      <a class="pb-email-cta" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;box-sizing:border-box;max-width:100%;padding:12px 22px;${buttonGradient} color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;border-radius:24px;">${escapeHtml(action.label)} &rarr;</a>`,
  });
}
