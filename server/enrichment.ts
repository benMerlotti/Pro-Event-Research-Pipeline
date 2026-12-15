// Contact type and email-domain checks for the MCP server (server/mcp.ts).
// Enrichment itself runs through Treg (server/treg.ts), like the web app.

export interface Contact {
  role?: string;
  name?: string;
  email?: string;
  phone?: string;
  social?: string;
  [key: string]: unknown;
}

// ---- Email domain checks (also used by the Firecrawl scrape route) ----

export const ALLOWED_PUBLIC_DOMAINS = new Set([
  "gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com",
  "aol.com", "mail.com", "zoho.com", "protonmail.com", "proton.me", "live.com",
]);

export const SOCIAL_AND_PLATFORM_DOMAINS = new Set([
  "twitter.com", "x.com", "linkedin.com", "facebook.com", "instagram.com",
  "youtube.com", "pinterest.com", "tiktok.com", "github.com", "medium.com",
]);

export function getBaseDomain(urlStr: string): string {
  try {
    let parsedUrl = urlStr.trim();
    if (!parsedUrl) return "";
    if (!/^https?:\/\//i.test(parsedUrl)) parsedUrl = "http://" + parsedUrl;
    return new URL(parsedUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function isEmailDomainValid(email: string, validDomains: string[]): boolean {
  if (!email) return true;
  const parts = email.trim().toLowerCase().split("@");
  if (parts.length !== 2) return false;
  const emailDomain = parts[1];
  if (ALLOWED_PUBLIC_DOMAINS.has(emailDomain)) return true;
  return validDomains.some((d) => d && (emailDomain === d || emailDomain.endsWith("." + d)));
}

// Domains an email for this lead may legitimately use (the lead's website and,
// optionally, a scraped page's site), skipping social/platform hosts.
export function validDomainsFor(...urls: (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const u of urls) {
    const d = getBaseDomain(u || "");
    if (d && !SOCIAL_AND_PLATFORM_DOMAINS.has(d) && !out.includes(d)) out.push(d);
  }
  return out;
}
