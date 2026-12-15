import type { Express, Request, Response } from "express";
import { getAdminDb } from "./firebaseAdmin.js";
import { verifyFirebaseIdToken } from "./verifyIdToken.js";

// GET /api/admin/website-traffic?site=druid|cliptrade — weekly traffic from the
// GA4 Data API, so admins can see what each outreach push did to the site.
//
// Config (server env only):
//   GA4_PROPERTY_ID        numeric GA4 property id for druid-productions.com
//                          (Admin → Property details), NOT the G-XXXX measurement id.
//   GA4_CLIPTRADE_PROPERTY_ID  same, for cliptrade.io. The same Google identity
//                          below reads both, so it needs Viewer on both properties.
//   GA4_SERVICE_ACCOUNT    optional service-account JSON on one line. If unset we
//                          reuse the Firebase Admin credential (FIREBASE_SERVICE_ACCOUNT
//                          or the Vercel WIF / ADC identity), so the only setup is
//                          giving that service account Viewer on the GA4 property.
//   GA4_IMPERSONATE_SERVICE_ACCOUNT  optional service-account email to impersonate.
//                          Required when Vercel WIF uses direct resource access
//                          (no service account in GOOGLE_WIF_CONFIG): that SA needs
//                          Viewer on the GA4 property, and the Vercel WIF principal
//                          needs Service Account Token Creator on that SA.
//   GA4_OUTREACH_CAMPAIGN  utm_campaign that marks sales outreach (default
//                          "sales-outreach").

const SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const DIMENSIONS = ["isoYearIsoWeek", "sessionSourceMedium", "sessionCampaignName", "sessionManualAdContent", "sessionManualTerm"];
const LEAD_EVENT = "generate_lead";
// Weekly numbers barely move within an hour, and every GA4 report spends
// property quota tokens, so keep results for an hour. If GA4 then fails (for
// example because the quota is used up) we keep serving the last good copy.
const CACHE_MS = 60 * 60 * 1000;
// Admin role lookups cost a Firestore read each; cache them per user.
const ADMIN_CACHE_MS = 10 * 60 * 1000;

type Row = { week: string; sourceMedium: string; campaign: string; rep: string; lead: string; sessions: number; engaged: number; leads: number };

const SITES = {
  druid: { label: "druid-productions.com", envVar: "GA4_PROPERTY_ID" },
  cliptrade: { label: "cliptrade.io", envVar: "GA4_CLIPTRADE_PROPERTY_ID" },
} as const;
type Site = keyof typeof SITES;

const cache = new Map<string, { at: number; body: Record<string, unknown> }>();
// Requests for the same report that arrive while one is in flight share it.
const inFlight = new Map<string, Promise<Record<string, unknown>>>();
const adminCache = new Map<string, { at: number; isAdmin: boolean }>();

// Both Firestore (via firebase-admin's gRPC client, "8 RESOURCE_EXHAUSTED: Quota
// exceeded.") and the GA4 Data API (HTTP 429) report quota errors. Tell them
// apart so the message points at the right service.
function isQuotaError(e: any): boolean {
  const msg = String(e?.message ?? e ?? "");
  return e?.code === 8 || e?.status === 429 || /RESOURCE_EXHAUSTED|quota|exhausted/i.test(msg);
}

class FirestoreError extends Error {}

async function getAccessToken(): Promise<string> {
  const { GoogleAuth, Impersonated, BaseExternalAccountClient } = await import("google-auth-library");

  // 1. A dedicated GA key, if one was provided.
  if (process.env.GA4_SERVICE_ACCOUNT) {
    const auth = new GoogleAuth({ credentials: JSON.parse(process.env.GA4_SERVICE_ACCOUNT), scopes: [SCOPE] });
    return requireToken(await auth.getAccessToken());
  }

  // getAdminDb() has already run, so on Vercel WIF GOOGLE_APPLICATION_CREDENTIALS
  // points at the materialised external-account config and ADC picks it up.
  const firebaseKey = process.env.FIREBASE_SERVICE_ACCOUNT;
  const impersonate = process.env.GA4_IMPERSONATE_SERVICE_ACCOUNT;

  // 2. Impersonate a service account that has Viewer on the GA4 property. Needed
  //    for keyless Vercel WIF set up with direct resource access: those federated
  //    tokens are always cloud-platform scoped, and the GA4 Data API rejects them
  //    with "insufficient authentication scopes". cloud-platform is enough to call
  //    IAM generateAccessToken, which mints a token with the analytics scope.
  if (impersonate) {
    const source = new GoogleAuth({
      ...(firebaseKey ? { credentials: JSON.parse(firebaseKey) } : {}),
      scopes: ["https://www.googleapis.com/auth/cloud-platform"],
    });
    const client = new Impersonated({
      sourceClient: await source.getClient(),
      targetPrincipal: impersonate,
      targetScopes: [SCOPE],
      lifetime: 3600,
    });
    return requireToken((await client.getAccessToken()).token);
  }

  // 3. Reuse the Firebase Admin identity directly.
  const auth = firebaseKey
    ? new GoogleAuth({ credentials: JSON.parse(firebaseKey), scopes: [SCOPE] })
    : new GoogleAuth({ scopes: [SCOPE] });
  const client = await auth.getClient();
  if (client instanceof BaseExternalAccountClient && !client.getServiceAccountEmail()) {
    throw new Error(
      "The app signs in to Google with Vercel Workload Identity Federation without a service account, " +
        "and those tokens can't carry the Google Analytics scope. Set GA4_IMPERSONATE_SERVICE_ACCOUNT to a " +
        "service account that has Viewer on the GA4 property, and give the Vercel identity the " +
        "Service Account Token Creator role on it."
    );
  }
  return requireToken((await client.getAccessToken()).token);
}

function requireToken(token: string | null | undefined): string {
  if (!token) throw new Error("Could not obtain a Google access token for GA4");
  return token;
}

async function requireAdmin(req: Request): Promise<string | null> {
  const header = req.header("authorization") ?? "";
  const idToken = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!idToken) return "Missing ID token";
  let uid: string;
  try {
    uid = (await verifyFirebaseIdToken(idToken)).uid;
  } catch (e: any) {
    return `Invalid ID token — ${e?.message ?? "verification failed"}`;
  }
  const cached = adminCache.get(uid);
  if (cached && Date.now() - cached.at < ADMIN_CACHE_MS) return cached.isAdmin ? null : "Admins only";
  let isAdmin: boolean;
  try {
    const db = await getAdminDb();
    const profile = await db.collection("users").doc(uid).get();
    isAdmin = profile.data()?.role === "admin";
  } catch (e: any) {
    // Fall back to a recent answer rather than failing outright.
    if (cached) return cached.isAdmin ? null : "Admins only";
    throw new FirestoreError(
      isQuotaError(e)
        ? "The app's Firebase database (Firestore) has used up its daily read quota, so your admin access " +
          "couldn't be checked. This is not a Google Analytics limit. It resets at midnight Pacific time, " +
          "or upgrade the Firebase project to the Blaze plan to remove the cap."
        : `Couldn't check admin access in Firestore: ${e?.message ?? e}`
    );
  }
  adminCache.set(uid, { at: Date.now(), isAdmin });
  return isAdmin ? null : "Admins only";
}

// Monday of an ISO year-week like "202649".
function isoWeekStart(yw: string): string {
  const year = Number(yw.slice(0, 4));
  const week = Number(yw.slice(4));
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (week - 1) * 7);
  return monday.toISOString().slice(0, 10);
}

function isoDate(d: Date) {
  return d.toISOString().slice(0, 10);
}

async function fetchRows(propertyId: string, weeks: number): Promise<{ rows: Row[]; startDate: string }> {
  // Start on a Monday so the first week is complete.
  const start = new Date();
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7) - (weeks - 1) * 7);
  const startDate = isoDate(start);
  const dateRanges = [{ startDate, endDate: "today" }];
  const dimensions = DIMENSIONS.map((name) => ({ name }));

  const token = await getAccessToken();
  const res = await fetch(
    `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:batchRunReports`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        requests: [
          {
            dateRanges,
            dimensions,
            metrics: [{ name: "sessions" }, { name: "engagedSessions" }],
            limit: 10000,
          },
          {
            // Contact-form submissions. Counted as events (not the key-event
            // metric) so this works whether or not generate_lead is marked key.
            dateRanges,
            dimensions,
            metrics: [{ name: "eventCount" }],
            dimensionFilter: { filter: { fieldName: "eventName", stringFilter: { value: LEAD_EVENT } } },
            limit: 10000,
          },
        ],
      }),
    }
  );
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error?.message ?? `GA4 Data API returned HTTP ${res.status}`;
    if (res.status === 429 || data?.error?.status === "RESOURCE_EXHAUSTED") {
      throw new Error(
        `Google Analytics API quota for this property is used up for now (${message}). ` +
          "Hourly limits clear within the hour, daily ones the next day."
      );
    }
    throw new Error(message);
  }

  const byKey = new Map<string, Row>();
  const rowFor = (dims: string[]) => {
    const key = dims.join("\u0000");
    let row = byKey.get(key);
    if (!row) {
      const [week, sourceMedium, campaign, rep, lead] = dims;
      row = { week, sourceMedium, campaign, rep, lead: lead ?? "", sessions: 0, engaged: 0, leads: 0 };
      byKey.set(key, row);
    }
    return row;
  };
  const [traffic, leads] = data.reports ?? [];
  for (const r of traffic?.rows ?? []) {
    const row = rowFor(r.dimensionValues.map((d: any) => d.value));
    row.sessions += Number(r.metricValues[0].value) || 0;
    row.engaged += Number(r.metricValues[1].value) || 0;
  }
  for (const r of leads?.rows ?? []) {
    rowFor(r.dimensionValues.map((d: any) => d.value)).leads += Number(r.metricValues[0].value) || 0;
  }
  return { rows: [...byKey.values()], startDate };
}

type Totals = { sessions: number; engaged: number; leads: number };
const isSet = (v: string) => Boolean(v) && v !== "(not set)" && v !== "(not provided)";

function group<K extends string>(rows: Row[], keyOf: (r: Row) => string | null, label: K) {
  const map = new Map<string, Totals>();
  for (const r of rows) {
    const k = keyOf(r);
    if (k == null) continue;
    const t = map.get(k) ?? { sessions: 0, engaged: 0, leads: 0 };
    t.sessions += r.sessions;
    t.engaged += r.engaged;
    t.leads += r.leads;
    map.set(k, t);
  }
  return [...map.entries()]
    .map(([k, t]) => ({ [label]: k, ...t }) as { [P in K]: string } & Totals)
    .sort((a, b) => b.sessions - a.sessions || b.leads - a.leads);
}

export function registerWebsiteTrafficRoutes(app: Express) {
  app.get("/api/admin/website-traffic", async (req: Request, res: Response) => {
    try {
      const denied = await requireAdmin(req);
      if (denied) return res.status(denied === "Admins only" ? 403 : 401).json({ error: denied });

      const site: Site = req.query.site === "cliptrade" ? "cliptrade" : "druid";
      const { label, envVar } = SITES[site];
      const propertyId = process.env[envVar];
      if (!propertyId) {
        return res
          .status(503)
          .json({ error: `${envVar} is not set on the server, so ${label} traffic can't be shown yet`, code: "not_configured" });
      }
      const outreachCampaign = (process.env.GA4_OUTREACH_CAMPAIGN || "sales-outreach").toLowerCase();
      const weeks = Math.min(Math.max(Number(req.query.weeks) || 12, 1), 52);

      const cacheKey = `${propertyId}:${weeks}:${outreachCampaign}`;
      const hit = cache.get(cacheKey);
      if (hit && Date.now() - hit.at < CACHE_MS) {
        return res.json(hit.body);
      }

      let pending = inFlight.get(cacheKey);
      if (!pending) {
        pending = (async () => {
          const { rows, startDate } = await fetchRows(propertyId, weeks);
          const isOutreach = (r: Row) => r.campaign.toLowerCase() === outreachCampaign;
          const isEmail = (r: Row) => r.sourceMedium.toLowerCase().endsWith("/ email");

          const weekly = group(rows, (r) => r.week, "week")
            .map((w) => {
              const inWeek = rows.filter((r) => r.week === w.week);
              const sum = (f: (r: Row) => boolean, m: keyof Totals) =>
                inWeek.filter(f).reduce((n, r) => n + r[m], 0);
              return {
                ...w,
                weekStart: isoWeekStart(w.week),
                outreachSessions: sum(isOutreach, "sessions"),
                outreachLeads: sum(isOutreach, "leads"),
                emailSessions: sum(isEmail, "sessions"),
              };
            })
            .sort((a, b) => a.week.localeCompare(b.week));

          const body = {
            site,
            siteLabel: label,
            propertyId,
            outreachCampaign,
            startDate,
            generatedAt: new Date().toISOString(),
            weekly,
            bySourceMedium: group(rows, (r) => r.sourceMedium, "sourceMedium"),
            byCampaign: group(rows, (r) => r.campaign, "campaign"),
            // utm_content on outreach links carries the rep's name.
            byRep: group(rows, (r) => (isOutreach(r) ? r.rep : null), "rep"),
            // utm_term on per-lead links (Pipeline dropdown) carries the lead's tag.
            byLead: group(rows, (r) => (isOutreach(r) && isSet(r.lead) ? r.lead : null), "lead"),
          };
          return body;
        })().finally(() => inFlight.delete(cacheKey));
        inFlight.set(cacheKey, pending);
      }

      try {
        const body = await pending;
        cache.set(cacheKey, { at: Date.now(), body });
        res.json(body);
      } catch (e: any) {
        // GA4 failed (often quota): show the last good numbers, flagged as stale.
        if (hit) {
          console.warn("[admin/website-traffic] serving cached data:", e?.message ?? e);
          return res.json({ ...hit.body, stale: true, staleReason: e?.message ?? String(e) });
        }
        throw e;
      }
    } catch (e: any) {
      console.error("[admin/website-traffic]", e?.message ?? e);
      res.status(e instanceof FirestoreError || isQuotaError(e) ? 503 : 502).json({ error: e?.message ?? "Failed to load website traffic" });
    }
  });
}
