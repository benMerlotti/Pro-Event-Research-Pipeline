/**
 * Treg ("OpenRouter for agent & data tools") Native Waterfall Enrichment Client
 *
 * Uses Treg's native routed waterfall endpoints (`https://treg.to/call/treg.*`):
 *   - `treg.companies.enrich`     (best of 33 providers, cheapest first)
 *   - `treg.people.enrich`        (best of 35 providers, cheapest first)
 *   - `treg.people.email.find`    (best of 33 providers, misses are free, optional X-Treg-Route-Verify)
 *   - `treg.people.phone.find`    (best of 22 providers, misses are free)
 *   - `treg.people.email.verify`  (best of 20 providers, SMTP/MX deliverability)
 *   - `treg.people.search`        (best of 26 providers, structured people discovery)
 *
 * Existing LinkUp (`/api/contacts-enrich`), Gemini (`/api/find-more-contacts`),
 * and Firecrawl (`/api/firecrawl-scrape`) routes remain untouched.
 */

export interface TregContactInput {
  role?: string;
  name: string;
  email?: string;
  phone?: string;
  social?: string;
  contactInfo?: string;
  manuallyAdded?: boolean;
  emailVerified?: boolean;
  emailStatus?: "valid" | "accept_all" | "invalid" | "unknown";
  enrichedBy?: string[];
}

export interface TregCallResult<T = any> {
  ok: boolean;
  status: number;
  data?: T;
  servedBy?: string;
  error?: string;
  budgetExceeded?: boolean;
}

export interface WaterfallSummary {
  totalProcessed: number;
  skippedComplete: number;
  emailsAdded: number;
  phonesAdded: number;
  socialsAdded: number;
  emailsVerified: number;
  providersUsed: string[];
  budgetStopped: boolean;
  resolvedDomain: string;
}

export interface WaterfallEnrichResponse {
  contacts: TregContactInput[];
  summary: WaterfallSummary;
  warnings: string[];
}

export interface DiscoverContactsResponse {
  contacts: TregContactInput[];
  providersUsed: string[];
  resolvedDomain: string;
  warnings: string[];
}

const DEFAULT_TREG_BASE_URL = "https://treg.to";
const DEFAULT_MAX_COST_PER_CALL = "0.08";
const REQUEST_TIMEOUT_MS = 25000;

export const TREG_ENDPOINTS = {
  companyEnrich: process.env.TREG_EP_COMPANY_ENRICH || "treg.companies.enrich",
  peopleEnrich: process.env.TREG_EP_PEOPLE_ENRICH || "treg.people.enrich",
  emailFind: process.env.TREG_EP_EMAIL_FIND || "treg.people.email.find",
  phoneFind: process.env.TREG_EP_PHONE_FIND || "treg.people.phone.find",
  emailVerify: process.env.TREG_EP_EMAIL_VERIFY || "treg.people.email.verify",
  hunterEmailVerify: process.env.TREG_EP_HUNTER_VERIFY || "hunter.people.email.verify",
  peopleSearch: process.env.TREG_EP_PEOPLE_SEARCH || "treg.people.search",
} as const;

const SOCIAL_DOMAINS = new Set([
  "linkedin.com",
  "twitter.com",
  "x.com",
  "facebook.com",
  "instagram.com",
  "youtube.com",
  "tiktok.com",
  "github.com",
  "medium.com",
]);

export function getTregConfig() {
  const token = (process.env.TREG_TOKEN || process.env.Treg_Token || "").trim();
  const baseUrl = (process.env.TREG_BASE_URL || DEFAULT_TREG_BASE_URL).replace(/\/+$/, "");
  const maxCostPerCall = (process.env.TREG_MAX_COST_PER_CALL || DEFAULT_MAX_COST_PER_CALL).trim();
  return {
    configured: Boolean(token),
    token,
    baseUrl,
    maxCostPerCall,
  };
}

export function extractBaseDomain(urlStr?: string): string {
  if (!urlStr) return "";
  try {
    let normalized = urlStr.trim();
    if (!normalized || /^n\/?a$/i.test(normalized)) return "";
    if (!/^https?:\/\//i.test(normalized)) {
      normalized = `https://${normalized}`;
    }
    const hostname = new URL(normalized).hostname.toLowerCase().replace(/^www\./, "");
    if (!hostname || !hostname.includes(".") || SOCIAL_DOMAINS.has(hostname)) return "";
    return hostname;
  } catch {
    return "";
  }
}

/**
 * Treg strictly rejects non-URL strings (e.g. "N/A") with HTTP 422 invalid_identity.
 * Only return a valid LinkedIn URL or undefined.
 */
function validLinkedInUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  let s = raw.trim();
  if (!s || /^n\/?a$/i.test(s)) return undefined;
  if (!/^https?:\/\//i.test(s)) {
    if (s.toLowerCase().includes("linkedin.com/")) {
      s = `https://${s}`;
    } else {
      return undefined;
    }
  }
  try {
    const u = new URL(s);
    if (!u.hostname.toLowerCase().includes("linkedin.com")) return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

function validEmail(raw?: string): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (!s || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return undefined;
  return s;
}

function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const parts = (fullName || "").trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] || "",
    lastName: parts.slice(1).join(" ") || "",
  };
}

function cleanPhone(raw: any): string {
  if (!raw) return "";
  if (typeof raw === "string") {
    const s = raw.trim();
    return /^n\/?a$/i.test(s) ? "" : s;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const p = cleanPhone(item);
      if (p) return p;
    }
    return "";
  }
  if (typeof raw === "object") {
    return cleanPhone(
      raw.e164 ||
        raw.phone ||
        raw.number ||
        raw.sanitized_number ||
        raw.raw_number ||
        raw.internationalNumber ||
        raw.localNumber
    );
  }
  return "";
}

function addProviderTag(list: string[] | undefined, provider: string): string[] {
  if (!provider) return list || [];
  const set = new Set(list || []);
  set.add(provider);
  return Array.from(set);
}

function stripUndefined(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null && v !== "") {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Low-level HTTP call to Treg's `/call/{endpoint}` routed proxy.
 */
export async function tregCall<T = any>(
  endpoint: string,
  options: {
    method?: "GET" | "POST";
    query?: Record<string, string | number | boolean | undefined>;
    body?: Record<string, any>;
    maxCost?: string;
    extraHeaders?: Record<string, string>;
  } = {}
): Promise<TregCallResult<T>> {
  const { token, baseUrl, maxCostPerCall } = getTregConfig();
  if (!token) {
    return { ok: false, status: 503, error: "TREG_TOKEN is not configured" };
  }

  const method = options.method || (options.body ? "POST" : "GET");
  let url = `${baseUrl}/call/${endpoint}`;
  if (options.query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== null && String(v).trim() !== "") {
        params.set(k, String(v).trim());
      }
    }
    const qs = params.toString();
    if (qs) url += `?${qs}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const headers: Record<string, string> = {
      "X-Treg-Token": token,
      "X-Treg-Route-Max-Cost": options.maxCost || maxCostPerCall,
      Accept: "application/json",
      ...(options.extraHeaders || {}),
    };

    const fetchInit: RequestInit = {
      method,
      headers,
      signal: controller.signal,
    };

    if (method === "POST" && options.body) {
      headers["Content-Type"] = "application/json";
      fetchInit.body = JSON.stringify(stripUndefined(options.body));
    }

    const res = await fetch(url, fetchInit);
    const servedBy = res.headers.get("x-treg-served-by") || undefined;
    const text = await res.text();
    let parsed: any = undefined;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = { raw: text };
    }

    const providerFromBody =
      servedBy ||
      parsed?._treg?.provider ||
      parsed?._treg?.served_by ||
      parsed?._treg?.endpoint?.split?.(".")?.[0];

    if (res.status === 402) {
      return {
        ok: false,
        status: 402,
        budgetExceeded: true,
        error: parsed?.detail?.error || parsed?.error || parsed?.message || "Treg balance or max-cost limit reached",
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: parsed,
        servedBy: providerFromBody,
        error:
          parsed?.detail?.error ||
          (typeof parsed?.detail === "string" ? parsed.detail : undefined) ||
          parsed?.error ||
          parsed?.message ||
          `HTTP ${res.status} ${res.statusText}`,
      };
    }

    return { ok: true, status: res.status, data: parsed as T, servedBy: providerFromBody };
  } catch (err: any) {
    const isAbort = err?.name === "AbortError";
    return {
      ok: false,
      status: isAbort ? 408 : 500,
      error: isAbort ? `Treg request to ${endpoint} timed out` : err?.message || "Network error",
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves the corporate / parent organizer domain via `treg.companies.enrich` (33 providers).
 * Prevents the common "event microsite vs. parent organizer domain" mismatch.
 */
async function resolveOrganizationContext(
  companyName: string,
  website?: string,
  maxCost?: string
): Promise<{ domain: string; orgName: string; providerUsed?: string; budgetExceeded?: boolean }> {
  const baseDomain = extractBaseDomain(website);
  let resolvedDomain = baseDomain;
  let resolvedOrgName = companyName || "";

  if (!baseDomain && !resolvedOrgName) {
    return { domain: "", orgName: "" };
  }

  const orgRes = await tregCall<any>(TREG_ENDPOINTS.companyEnrich, {
    method: "POST",
    maxCost: maxCost || "0.03",
    body: baseDomain ? { domain: baseDomain } : { name: resolvedOrgName },
  });

  if (orgRes.budgetExceeded) {
    return { domain: baseDomain, orgName: resolvedOrgName, budgetExceeded: true };
  }

  if (orgRes.ok && orgRes.data) {
    const out = orgRes.data.output || orgRes.data;
    const primaryDomain = extractBaseDomain(out?.domain || out?.website || "");
    if (primaryDomain) {
      resolvedDomain = primaryDomain;
    }
    if (out?.name && typeof out.name === "string") {
      resolvedOrgName = out.name.trim();
    }
    return {
      domain: resolvedDomain,
      orgName: resolvedOrgName,
      providerUsed: orgRes.servedBy || "treg.companies",
    };
  }

  return { domain: baseDomain, orgName: resolvedOrgName };
}

function mapVerificationStatus(rawStatus: any): {
  emailVerified?: boolean;
  emailStatus?: "valid" | "accept_all" | "invalid" | "unknown";
} {
  const s = String(rawStatus || "").toLowerCase().trim();
  if (!s) return {};
  if (s === "valid" || s === "deliverable" || s === "ok" || s === "safe") {
    return { emailVerified: true, emailStatus: "valid" };
  }
  if (s === "accept_all" || s === "catch_all" || s === "catch-all" || s === "risky" || s === "webmail") {
    return { emailVerified: true, emailStatus: "accept_all" };
  }
  if (s === "invalid" || s === "undeliverable" || s === "disposable" || s === "bounced") {
    return { emailVerified: false, emailStatus: "invalid" };
  }
  return { emailStatus: "unknown" };
}

/**
 * Runs a single contact through Treg's native multi-provider routed waterfalls:
 *   1. `treg.people.enrich`        (35 providers — LinkedIn, title, email, phone)
 *   2. `treg.people.email.find`    (33 providers, misses free — with X-Treg-Route-Verify if enabled)
 *   3. `treg.people.phone.find`    (22 providers, misses free — direct dial / mobile)
 *   4. `treg.people.email.verify`  (20 providers — only if email wasn't already verified in step 2)
 */
async function enrichSingleContact(
  contact: TregContactInput,
  ctx: {
    companyName: string;
    domain: string;
    verifyEmails: boolean;
    maxCost?: string;
  }
): Promise<{
  contact: TregContactInput;
  skipped: boolean;
  added: { email: boolean; phone: boolean; social: boolean; verified: boolean };
  providers: string[];
  budgetExceeded: boolean;
  warnings: string[];
}> {
  const warnings: string[] = [];
  const providers: string[] = [];
  const added = { email: false, phone: false, social: false, verified: false };

  if (!contact?.name?.trim()) {
    return { contact, skipped: true, added, providers, budgetExceeded: false, warnings };
  }

  let email = validEmail(contact.email) || "";
  let phone = cleanPhone(contact.phone);
  let social = validLinkedInUrl(contact.social) || (contact.social || "").trim();
  let linkedinUrl = validLinkedInUrl(contact.social);
  let role = (contact.role || "").trim();
  let emailVerified = contact.emailVerified;
  let emailStatus = contact.emailStatus;
  let enrichedBy = contact.enrichedBy ? [...contact.enrichedBy] : [];
  let budgetExceeded = false;

  const needsEmail = !email;
  const needsPhone = !phone;
  const needsSocial = !linkedinUrl;
  const needsVerify = ctx.verifyEmails && !emailVerified && Boolean(email);

  if (!needsEmail && !needsPhone && !needsSocial && !needsVerify) {
    return { contact, skipped: true, added, providers, budgetExceeded: false, warnings };
  }

  const { firstName, lastName } = splitFullName(contact.name);

  // Stage 1: People Enrich (35 providers) when we have email, LinkedIn, or (domain + name)
  if ((needsEmail || needsPhone || needsSocial) && (email || linkedinUrl || (ctx.domain && firstName))) {
    const enrichRes = await tregCall<any>(TREG_ENDPOINTS.peopleEnrich, {
      method: "POST",
      maxCost: ctx.maxCost,
      body: {
        email: email || undefined,
        linkedin_url: linkedinUrl,
        domain: ctx.domain || undefined,
        full_name: contact.name.trim(),
        first_name: firstName || undefined,
        last_name: lastName || undefined,
      },
    });

    if (enrichRes.budgetExceeded) {
      budgetExceeded = true;
      warnings.push(`Budget cap reached during people enrichment for ${contact.name}.`);
    } else if (enrichRes.ok && enrichRes.data) {
      const out = enrichRes.data.output || enrichRes.data;
      let contributed = false;

      const foundEmail = validEmail(out?.email || out?.work_email || out?.emails?.[0]);
      if (!email && foundEmail) {
        email = foundEmail;
        added.email = true;
        contributed = true;
      }

      const foundLi = validLinkedInUrl(out?.linkedin_url || out?.profile_url);
      if (!linkedinUrl && foundLi) {
        linkedinUrl = foundLi;
        social = foundLi;
        added.social = true;
        contributed = true;
      }

      const foundPhone = cleanPhone(out?.phone || out?.phone_number || out?.mobile_phone || out?.phones);
      if (!phone && foundPhone) {
        phone = foundPhone;
        added.phone = true;
        contributed = true;
      }

      if (!role && typeof out?.title === "string" && out.title.trim()) {
        role = out.title.trim();
      }

      if (contributed) {
        const prov = enrichRes.servedBy || "treg.people.enrich";
        providers.push(prov);
        enrichedBy = addProviderTag(enrichedBy, prov);
      }
    }
  }

  // Stage 2: Email Finder (33 providers, misses are free) — with inline verification if enabled
  if (!budgetExceeded && !email && (linkedinUrl || (ctx.domain && firstName))) {
    const emailRes = await tregCall<any>(TREG_ENDPOINTS.emailFind, {
      method: "POST",
      maxCost: ctx.maxCost,
      extraHeaders: ctx.verifyEmails ? { "X-Treg-Route-Verify": "true" } : undefined,
      body: {
        linkedin_url: linkedinUrl,
        domain: ctx.domain || undefined,
        full_name: contact.name.trim(),
        first_name: firstName || undefined,
        last_name: lastName || undefined,
      },
    });

    if (emailRes.budgetExceeded) {
      budgetExceeded = true;
      warnings.push(`Budget cap reached during email search for ${contact.name}.`);
    } else if (emailRes.ok && emailRes.data) {
      const out = emailRes.data.output || emailRes.data;
      const foundEmail = validEmail(out?.email || out?.work_email);
      if (foundEmail) {
        email = foundEmail;
        added.email = true;
        const prov = emailRes.servedBy || "treg.email.find";
        providers.push(prov);
        enrichedBy = addProviderTag(enrichedBy, prov);

        // Capture inline verification if Treg ran X-Treg-Route-Verify
        const inlineVer =
          emailRes.data?._treg?.verification?.output?.status ||
          emailRes.data?._treg?.verification?.status ||
          out?.status;
        if (inlineVer) {
          const mapped = mapVerificationStatus(inlineVer);
          if (mapped.emailVerified !== undefined) {
            emailVerified = mapped.emailVerified;
            emailStatus = mapped.emailStatus;
            if (mapped.emailVerified) added.verified = true;
          }
        }
      }
    }
  }

  // Stage 3: Phone Finder (22 providers, misses are free)
  if (!budgetExceeded && !phone && (linkedinUrl || email || (ctx.domain && firstName))) {
    const phoneRes = await tregCall<any>(TREG_ENDPOINTS.phoneFind, {
      method: "POST",
      maxCost: ctx.maxCost,
      body: {
        linkedin_url: linkedinUrl,
        email: email || undefined,
        domain: ctx.domain || undefined,
        full_name: contact.name.trim(),
        first_name: firstName || undefined,
        last_name: lastName || undefined,
      },
    });

    if (phoneRes.budgetExceeded) {
      budgetExceeded = true;
      warnings.push(`Budget cap reached during phone lookup for ${contact.name}.`);
    } else if (phoneRes.ok && phoneRes.data) {
      const out = phoneRes.data.output || phoneRes.data;
      const foundPhone = cleanPhone(out?.phone || out?.phone_number || out?.phones || out?.mobile);
      if (foundPhone) {
        phone = foundPhone;
        added.phone = true;
        const prov = phoneRes.servedBy || "treg.phone.find";
        providers.push(prov);
        enrichedBy = addProviderTag(enrichedBy, prov);
      }
    }
  }

  // Stage 4: Email Deliverability Verification (20 providers) if still unverified
  if (!budgetExceeded && ctx.verifyEmails && email && emailVerified === undefined) {
    const verifyRes = await tregCall<any>(TREG_ENDPOINTS.emailVerify, {
      method: "POST",
      maxCost: ctx.maxCost || "0.03",
      body: { email },
    });

    if (verifyRes.budgetExceeded) {
      budgetExceeded = true;
      warnings.push(`Budget cap reached during email verification for ${contact.name}.`);
    } else if (verifyRes.ok && verifyRes.data) {
      const out = verifyRes.data.output || verifyRes.data;
      const mapped = mapVerificationStatus(out?.status || out?.verdict || out?.result);
      if (mapped.emailVerified !== undefined) {
        emailVerified = mapped.emailVerified;
        emailStatus = mapped.emailStatus;
        if (mapped.emailVerified) {
          added.verified = true;
        } else if (mapped.emailStatus === "invalid") {
          warnings.push(`Email '${email}' for ${contact.name} failed deliverability verification.`);
        }
        const prov = verifyRes.servedBy || "treg.email.verify";
        providers.push(prov);
      }
    }
  }

  const finalEmail = email || contact.email || "";
  const finalPhone = phone || contact.phone || "";
  const finalSocial = social || contact.social || "";

  const updated: TregContactInput = {
    ...contact,
    role: role || contact.role || "",
    email: finalEmail,
    phone: finalPhone,
    social: finalSocial,
    contactInfo: [finalEmail, finalPhone, finalSocial].filter(Boolean).join(" | "),
    ...(emailVerified !== undefined ? { emailVerified } : {}),
    ...(emailStatus ? { emailStatus } : {}),
    ...(enrichedBy.length > 0 ? { enrichedBy } : {}),
  };

  return { contact: updated, skipped: false, added, providers, budgetExceeded, warnings };
}

/**
 * Enriches an array of contacts in controlled batches using Treg's native routed waterfalls.
 */
export async function waterfallEnrichContacts(
  contacts: TregContactInput[],
  options: {
    companyName?: string;
    website?: string;
    verifyEmails?: boolean;
    maxCostPerCall?: string;
  } = {}
): Promise<WaterfallEnrichResponse> {
  const warnings: string[] = [];
  const providersSet = new Set<string>();
  const companyName = (options.companyName || "").trim();
  const verifyEmails = options.verifyEmails !== false;

  const orgCtx = await resolveOrganizationContext(
    companyName,
    options.website,
    options.maxCostPerCall
  );
  if (orgCtx.providerUsed) providersSet.add(orgCtx.providerUsed);

  const summary: WaterfallSummary = {
    totalProcessed: contacts.length,
    skippedComplete: 0,
    emailsAdded: 0,
    phonesAdded: 0,
    socialsAdded: 0,
    emailsVerified: 0,
    providersUsed: [],
    budgetStopped: Boolean(orgCtx.budgetExceeded),
    resolvedDomain: orgCtx.domain,
  };

  if (orgCtx.budgetExceeded) {
    warnings.push("Treg spend limit reached during organization domain lookup.");
    summary.providersUsed = Array.from(providersSet);
    return { contacts, summary, warnings };
  }

  const enrichedContacts: TregContactInput[] = new Array(contacts.length);
  const BATCH_SIZE = 3;

  for (let i = 0; i < contacts.length; i += BATCH_SIZE) {
    if (summary.budgetStopped) {
      for (let j = i; j < contacts.length; j++) {
        enrichedContacts[j] = contacts[j];
      }
      break;
    }

    const batch = contacts.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      batch.map((c) =>
        enrichSingleContact(c, {
          companyName: orgCtx.orgName || companyName,
          domain: orgCtx.domain,
          verifyEmails,
          maxCost: options.maxCostPerCall,
        })
      )
    );

    results.forEach((res, offset) => {
      enrichedContacts[i + offset] = res.contact;
      if (res.skipped) summary.skippedComplete++;
      if (res.added.email) summary.emailsAdded++;
      if (res.added.phone) summary.phonesAdded++;
      if (res.added.social) summary.socialsAdded++;
      if (res.added.verified) summary.emailsVerified++;
      res.providers.forEach((p) => providersSet.add(p));
      if (res.warnings.length > 0) warnings.push(...res.warnings);
      if (res.budgetExceeded) summary.budgetStopped = true;
    });
  }

  summary.providersUsed = Array.from(providersSet);
  return { contacts: enrichedContacts, summary, warnings };
}

/**
 * Discovers additional structured decision-makers at an event organizer or vendor
 * via Treg's native `treg.people.search` (best of 26 providers).
 */
export async function discoverContactsViaTreg(options: {
  companyName: string;
  website?: string;
  existingNames?: string[];
  searchType?: "event" | "vendor";
  limit?: number;
  maxCostPerCall?: string;
}): Promise<DiscoverContactsResponse> {
  const warnings: string[] = [];
  const providersSet = new Set<string>();
  const limit = Math.min(Math.max(options.limit || 6, 1), 15);
  const existingSet = new Set(
    (options.existingNames || []).map((n) => n.toLowerCase().trim()).filter(Boolean)
  );

  const orgCtx = await resolveOrganizationContext(
    options.companyName,
    options.website,
    options.maxCostPerCall
  );
  if (orgCtx.providerUsed) providersSet.add(orgCtx.providerUsed);

  const discovered: TregContactInput[] = [];
  const seenNames = new Set<string>(existingSet);

  const pushUnique = (c: TregContactInput) => {
    const key = (c.name || "").toLowerCase().trim();
    if (!key || seenNames.has(key)) return;
    seenNames.add(key);
    discovered.push(c);
  };

  const titleQuery =
    options.searchType === "vendor"
      ? "Director OR VP OR Sales OR Operations"
      : "Director";

  // 1. Targeted title search at company domain (or semantic q if no domain)
  const searchBody: Record<string, any> = orgCtx.domain
    ? {
        company_domain: orgCtx.domain,
        title: titleQuery,
        limit: limit + 4,
      }
    : {
        q:
          options.searchType === "vendor"
            ? `VP of Sales, Operations Director, or Account Executive at ${orgCtx.orgName || options.companyName}`
            : `Event Director, Trade Show Manager, or Marketing Director at ${orgCtx.orgName || options.companyName}`,
        limit: limit + 4,
      };

  const searchRes = await tregCall<any>(TREG_ENDPOINTS.peopleSearch, {
    method: "POST",
    maxCost: options.maxCostPerCall,
    body: searchBody,
  });

  if (searchRes.budgetExceeded) {
    warnings.push("Treg spend limit reached during people discovery.");
  } else if (searchRes.ok && searchRes.data) {
    const out = searchRes.data.output || searchRes.data;
    const people = Array.isArray(out?.people)
      ? out.people
      : Array.isArray(out?.results)
        ? out.results
        : [];
    const prov = searchRes.servedBy || "treg.people.search";
    if (people.length > 0) providersSet.add(prov);

    for (const p of people) {
      if (discovered.length >= limit) break;
      const name = String(
        p.name || p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" ") || ""
      ).trim();
      if (!name) continue;
      pushUnique({
        name,
        role: String(p.title || p.role || p.headline || "").trim() || "Key Contact",
        email: validEmail(p.email || p.work_email) || "",
        phone: cleanPhone(p.phone || p.phone_number || p.phones),
        social: validLinkedInUrl(p.profile_url || p.linkedin_url) || "",
        enrichedBy: [prov],
      });
    }
  } else if (searchRes.error) {
    warnings.push(`People discovery error: ${searchRes.error}`);
  }

  // 2. If a title-filtered domain search came up short, try broader domain-only search
  if (!searchRes.budgetExceeded && discovered.length < Math.min(3, limit) && orgCtx.domain) {
    const broadRes = await tregCall<any>(TREG_ENDPOINTS.peopleSearch, {
      method: "POST",
      maxCost: options.maxCostPerCall,
      body: {
        company_domain: orgCtx.domain,
        limit: limit + 4,
      },
    });

    if (broadRes.ok && broadRes.data) {
      const out = broadRes.data.output || broadRes.data;
      const people = Array.isArray(out?.people) ? out.people : [];
      const prov = broadRes.servedBy || "treg.people.search";
      if (people.length > 0) providersSet.add(prov);

      for (const p of people) {
        if (discovered.length >= limit) break;
        const name = String(
          p.name || p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" ") || ""
        ).trim();
        if (!name) continue;
        pushUnique({
          name,
          role: String(p.title || p.role || p.headline || "").trim() || "Team Contact",
          email: validEmail(p.email || p.work_email) || "",
          phone: cleanPhone(p.phone || p.phone_number || p.phones),
          social: validLinkedInUrl(p.profile_url || p.linkedin_url) || "",
          enrichedBy: [prov],
        });
      }
    }
  }

  return {
    contacts: discovered.slice(0, limit),
    providersUsed: Array.from(providersSet),
    resolvedDomain: orgCtx.domain,
    warnings,
  };
}

export interface EmailVerificationResult {
  email: string;
  passed: boolean;
  status: "valid" | "accept_all" | "invalid" | "disposable" | "unknown" | "skipped_internal";
  score?: number;
  reason: string;
  provider: string;
}

const EXCLUDED_INTERNAL_DOMAINS = new Set([
  "druid-events.com",
  "druid-productions.com",
]);

function isExcludedInternalEmail(email: string): boolean {
  const domain = (email.trim().toLowerCase().split("@")[1] || "").trim();
  if (!domain) return false;
  for (const d of EXCLUDED_INTERNAL_DOMAINS) {
    if (domain === d || domain.endsWith(`.${d}`)) return true;
  }
  return false;
}

/**
 * Verifies a single email address for outreach safety (catch-all, disposable, MX & SMTP).
 *
 * Strategy (most cost-effective + accurate):
 *   1. Uses `treg.people.email.verify` with `X-Treg-Route-Decisive: true` ($0.00075+ across
 *      20 providers including catch-all resolvers & Hunter, escalating up to 3 providers
 *      when ambiguous until a decisive valid/invalid verdict is reached).
 *   2. Falls back directly to `hunter.people.email.verify` (handling HTTP 202 async polling)
 *      if the routed call is inconclusive or unavailable.
 */
export async function verifySingleEmailViaTreg(
  rawEmail: string,
  options: { maxCost?: string } = {}
): Promise<EmailVerificationResult> {
  const trimmed = (rawEmail || "").trim();
  const normalized = validEmail(trimmed);

  if (!normalized) {
    return {
      email: trimmed,
      passed: false,
      status: "invalid",
      reason: "Invalid email format",
      provider: "syntax",
    };
  }

  if (isExcludedInternalEmail(normalized)) {
    return {
      email: normalized,
      passed: true,
      status: "skipped_internal",
      reason: "Internal Druid domain (skipped)",
      provider: "internal",
    };
  }

  const maxCost = options.maxCost || "0.04";

  // 1. Primary: Treg Decisive Routed Verifier (20 providers, $0.00075+, decisive consensus)
  const routedRes = await tregCall<any>(TREG_ENDPOINTS.emailVerify, {
    method: "POST",
    maxCost,
    extraHeaders: { "X-Treg-Route-Decisive": "true" },
    body: { email: normalized },
  });

  if (routedRes.ok && routedRes.data) {
    const out = routedRes.data.output || routedRes.data;
    const raw = routedRes.data.raw || {};
    const provider = routedRes.servedBy || "treg.email.verify";
    const rawVerdict = String(out?.status || raw?.result || raw?.status || "").toLowerCase().trim();
    const score = typeof out?.score === "number" ? out.score : typeof raw?.score === "number" ? raw.score : undefined;

    if (rawVerdict === "disposable" || raw?.disposable === true) {
      return {
        email: normalized,
        passed: false,
        status: "disposable",
        score,
        reason: "Disposable / temporary email address",
        provider,
      };
    }

    if (out?.valid === true || rawVerdict === "valid" || rawVerdict === "deliverable" || rawVerdict === "safe") {
      return {
        email: normalized,
        passed: true,
        status: rawVerdict === "accept_all" || rawVerdict === "catch_all" ? "accept_all" : "valid",
        score,
        reason:
          rawVerdict === "accept_all" || rawVerdict === "catch_all"
            ? "Verified mailbox (catch-all server)"
            : "Verified deliverable mailbox",
        provider,
      };
    }

    if (out?.valid === false || rawVerdict === "invalid" || rawVerdict === "undeliverable" || rawVerdict === "bounced") {
      return {
        email: normalized,
        passed: false,
        status: "invalid",
        score,
        reason: "Mailbox rejected by mail server (undeliverable)",
        provider,
      };
    }
    // If inconclusive ("unknown" / undecided), fall through to explicit Hunter verifier below
  } else if (routedRes.budgetExceeded) {
    throw new Error(routedRes.error || "Treg verification budget limit reached");
  }

  // 2. Fallback: Explicit `hunter.people.email.verify` (SMTP, MX, catch-all & disposable checks)
  // Hunter may return HTTP 202 while SMTP check is still settling; poll up to 3 times.
  for (let attempt = 0; attempt < 3; attempt++) {
    const hunterRes = await tregCall<any>(TREG_ENDPOINTS.hunterEmailVerify, {
      method: "GET",
      maxCost,
      query: { email: normalized },
    });

    if (hunterRes.status === 202 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }

    if (hunterRes.budgetExceeded) {
      throw new Error(hunterRes.error || "Treg verification budget limit reached");
    }

    if (hunterRes.ok && hunterRes.data) {
      const h = hunterRes.data?.data || hunterRes.data?.output || hunterRes.data;
      const status = String(h?.status || h?.result || "unknown").toLowerCase().trim();
      const score = typeof h?.score === "number" ? h.score : undefined;

      if (status === "disposable" || h?.disposable === true) {
        return {
          email: normalized,
          passed: false,
          status: "disposable",
          score,
          reason: "Disposable email address detected by Hunter",
          provider: "hunter.people.email.verify",
        };
      }

      if (status === "valid" || status === "webmail") {
        const mxOk = h?.mx_records !== false;
        return {
          email: normalized,
          passed: mxOk,
          status: mxOk ? "valid" : "invalid",
          score,
          reason: mxOk ? "Verified via Hunter SMTP & MX check" : "Domain has no valid MX mail records",
          provider: "hunter.people.email.verify",
        };
      }

      if (status === "accept_all") {
        const acceptable = h?.mx_records !== false && h?.smtp_server !== false && (score === undefined || score >= 65);
        return {
          email: normalized,
          passed: acceptable,
          status: "accept_all",
          score,
          reason: acceptable
            ? "Active corporate catch-all server (MX & SMTP verified)"
            : "Low-confidence catch-all address",
          provider: "hunter.people.email.verify",
        };
      }

      if (status === "invalid") {
        return {
          email: normalized,
          passed: false,
          status: "invalid",
          score,
          reason: h?.mx_records === false ? "No valid MX records on domain" : "Mailbox rejected by SMTP check",
          provider: "hunter.people.email.verify",
        };
      }

      return {
        email: normalized,
        passed: false,
        status: "unknown",
        score,
        reason: "Could not confirm mailbox deliverability",
        provider: "hunter.people.email.verify",
      };
    }
    break;
  }

  return {
    email: normalized,
    passed: false,
    status: "unknown",
    reason: routedRes.error || "Unable to verify email deliverability",
    provider: "treg",
  };
}

