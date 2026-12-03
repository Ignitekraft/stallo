// Shared Resend helpers for tenant + Ignitekraft sending.
// Direct integration with Resend API.

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const RESEND_API_URL = "https://api.resend.com";

export const EMAIL_PRIMARY = "#6d28d9";
export const EMAIL_TINT = "#f5f3ff";
export const EMAIL_BORDER = "#e9e3f3";

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtFrom(name: string | null | undefined, email: string) {
  const e = (email || "").trim();
  // Validate email shape; if invalid, caller should not be using this
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return e;
  if (!name) return e;
  // Strip control chars and quotes/angle brackets, collapse whitespace
  const cleaned = name
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[<>"\\]/g, "")
    .trim();
  if (!cleaned) return e;
  // Format as "Name <email@example.com>" - Resend requires this exact format
  return `${cleaned} <${e}>`;
}

export interface SendArgs {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  tags?: { name: string; value: string }[];
  headers?: Record<string, string>;
  // Optional per-tenant Resend API key. If provided, this key is used for the
  // outbound request instead of the global `RESEND_API_KEY` env var. Keys MUST
  // not be echoed or returned from the function.
  apiKey?: string;
}

export async function sendEmail(args: SendArgs): Promise<{ id: string }> {
  const RESEND_API_KEY = args.apiKey || Deno.env.get("RESEND_API_KEY");
  if (!RESEND_API_KEY) throw new Error("RESEND_API_KEY not configured");

  const body: Record<string, unknown> = {
    from: args.from,
    to: Array.isArray(args.to) ? args.to : [args.to],
    subject: args.subject,
    html: args.html,
  };
  if (args.text) body.text = args.text;
  if (args.replyTo) body.reply_to = args.replyTo;
  if (args.tags) body.tags = args.tags;
  if (args.headers) body.headers = args.headers;

  const res = await fetch(`${RESEND_API_URL}/emails`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${RESEND_API_KEY}`,
    },
    body: JSON.stringify(body),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      `Resend ${res.status}: ${json?.message || JSON.stringify(json)}`,
    );
  }
  return { id: json.id ?? "unknown" };
}

// ---- Sender resolution ----
export interface TenantSender {
  from: string;
  replyTo?: string;
  source: "tenant" | "fallback";
}

export function resolveTenantSender(
  settings: {
    business_name: string | null;
    sender_email: string | null;
    sender_name: string | null;
    sender_domain_verified: boolean;
    reply_to_email: string | null;
    email: string | null;
  } | null,
): TenantSender {
  const fallbackEmail = Deno.env.get("TENANT_FALLBACK_FROM_EMAIL") ||
    Deno.env.get("IGNITEKRAFT_FROM_EMAIL") || "noreply@tapkobo.ignitekraft.com";
  const fallbackName = Deno.env.get("IGNITEKRAFT_FROM_NAME") || "Stallo";
  const businessName = settings?.business_name || "Your business";

  if (settings?.sender_domain_verified && settings?.sender_email) {
    const displayName = settings.sender_name || businessName || fallbackName;
    return {
      from: fmtFrom(displayName, settings.sender_email),
      replyTo: settings.reply_to_email || settings.email || undefined,
      source: "tenant",
    };
  }

  return {
    from: fmtFrom(fallbackName, fallbackEmail),
    replyTo: settings?.reply_to_email || settings?.email || undefined,
    source: "fallback",
  };
}

export function ignitekraftSender(): string {
  const email = Deno.env.get("IGNITEKRAFT_FROM_EMAIL") ||
    "noreply@tapkobo.ignitekraft.com";
  const name = Deno.env.get("IGNITEKRAFT_FROM_NAME") || "Stallo";
  return fmtFrom(name, email);
}

export function appUrl(path = ""): string {
  const configuredBase = Deno.env.get("APP_PUBLIC_URL")?.trim();
  const base = (configuredBase || "https://dashpos.ignitekraft.com").replace(/\/+$/, "");
  let parsedBase: URL;
  try {
    parsedBase = new URL(base);
  } catch {
    throw new Error("APP_PUBLIC_URL must be an absolute HTTP(S) URL");
  }
  if ((parsedBase.protocol !== "http:" && parsedBase.protocol !== "https:") || !parsedBase.host) {
    throw new Error("APP_PUBLIC_URL must be an absolute HTTP(S) URL");
  }
  return path ? `${base}${path.startsWith("/") ? path : `/${path}`}` : base;
}

// ---- Layout helpers ----
export function emailHeaderHtml(businessName: string, eyebrow: string, brandColor = EMAIL_PRIMARY) {
  return `<tr><td style="background:${brandColor};padding:24px 28px;color:#fff;">
    <div style="font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;opacity:.82;">Stallo</div>
    <div style="margin-top:14px;font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;opacity:.78;">${escapeHtml(eyebrow)}</div>
    <div style="margin-top:5px;font-size:20px;line-height:1.3;font-weight:700;">${escapeHtml(businessName)}</div>
  </td></tr>`;
}

export function emailButtonHtml(url: string, label: string, brandColor = EMAIL_PRIMARY) {
  const safeUrl = escapeHtml(url);
  const safeLabel = escapeHtml(label);
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0;">
    <tr><td bgcolor="${brandColor}" style="border-radius:8px;background:${brandColor};">
      <a href="${safeUrl}" style="display:inline-block;padding:12px 18px;border:1px solid ${brandColor};border-radius:8px;color:#fff;font-size:14px;line-height:1.2;font-weight:700;text-decoration:none;">${safeLabel}</a>
    </td></tr>
  </table>`;
}

export function emailMetricCard(label: string, value: string, detail?: string, valueColor = "#201a2b") {
  return `<td width="50%" valign="top" style="padding:6px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${EMAIL_BORDER};border-radius:10px;background:#fff;">
      <tr><td style="padding:14px 16px;">
        <div style="color:#716b7d;font-size:11px;line-height:1.4;font-weight:700;letter-spacing:.08em;text-transform:uppercase;">${escapeHtml(label)}</div>
        <div style="margin-top:6px;color:${valueColor};font-size:21px;line-height:1.3;font-weight:700;font-variant-numeric:tabular-nums;">${value}</div>
        ${detail ? `<div style="margin-top:4px;color:#777183;font-size:12px;line-height:1.5;">${escapeHtml(detail)}</div>` : ""}
      </td></tr>
    </table>
  </td>`;
}

export function emailShell(opts: {
  preheader?: string;
  headerHtml?: string;
  bodyHtml: string;
  footerHtml?: string;
  brandColor?: string;
}) {
  const brand = opts.brandColor || EMAIL_PRIMARY;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title></title>
</head>
<body style="margin:0;padding:0;background:#f6f4fa;font-family:Arial,Helvetica,sans-serif;color:#201a2b;">
${opts.preheader ? `<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(opts.preheader)}</div>` : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f4fa;">
  <tr><td align="center" style="padding:28px 12px;">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid ${EMAIL_BORDER};border-radius:12px;overflow:hidden;">
      ${opts.headerHtml ?? emailHeaderHtml("Your Stallo workspace", "Business update", brand)}
      <tr><td style="padding:26px 28px;color:#302a3b;font-size:14px;line-height:1.6;">${opts.bodyHtml}</td></tr>
      ${opts.footerHtml ?? `<tr><td style="padding:16px 28px;border-top:1px solid ${EMAIL_BORDER};color:#777183;font-size:12px;line-height:1.5;">Sent with Stallo.</td></tr>`}
    </table>
  </td></tr>
</table>
</body></html>`;
}

export function money(n: number, currency = "NGN") {
  try {
    return new Intl.NumberFormat("en-NG", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(Number(n) || 0);
  } catch {
    return `${currency} ${(Number(n) || 0).toFixed(2)}`;
  }
}

export { escapeHtml };
