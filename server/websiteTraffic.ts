import type { Express, Request, Response } from "express";
import { getAdminDb } from "./firebaseAdmin.js";
import { verifyFirebaseIdToken } from "./verifyIdToken.js";

// GET /api/admin/website-traffic — weekly druid-productions.com traffic from the
// GA4 Data API, so admins can see what each outreach push did to the site.
//
// Config (server env only):
//   GA4_PROPERTY_ID        numeric GA4 property id (Admin → Property details),
//                          NOT the G-XXXX measurement id.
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
const DIMENSIONS = ["isoYearIsoWeek", "sessionSourceMedium", "sessionCampaignName", "sessionManualAdContent"];
const LEAD_EVENT = "generate_lead";
const CACHE_MS = 10 * 60 * 1000;

type Row = { week: string; sourceMedium: string; campaign: string; rep: string; sessions: number; engaged: number; leads: number };

let cache: { key: string; at: number; body: unknown } | null = null;

// Which credential path produced the GA token, shown in errors for debugging.
let authMode = "unknown";

async function getAccessToken(): Promise<string> {
  const { GoogleAuth, Impersonated, BaseExternalAccountClient } = await import("google-auth-library");

  // 1. A dedicated GA key, if one was provided.
  if (process.env.GA4_SERVICE_ACCOUNT) {
    const creds = JSON.parse(process.env.GA4_SERVICE_ACCOUNT);
    authMode = `GA4_SERVICE_ACCOUNT (${creds.type ?? "?"}${creds.client_email ? `, ${creds.client_email}` : ""})`;
    const auth = new GoogleAuth({ credentials: creds, scopes: [SCOPE] });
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
    authMode = `impersonating ${impersonate} from ${firebaseKey ? "FIREBASE_SERVICE_ACCOUNT" : "ADC/WIF"}`;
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
  authMode = `direct ${firebaseKey ? "FIREBASE_SERVICE_ACCOUNT" : `ADC (${client.constructor.name})`}`;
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
  const db = await getAdminDb();
  const profile = await db.collection("users").doc(uid).get();
  return profile.data()?.role === "admin" ? null : "Admins only";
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
    const msg = data?.error?.message ?? `GA4 Data API returned HTTP ${res.status}`;
    throw new Error(`${msg} [auth: ${authMode}]`);
  }

  const byKey = new Map<string, Row>();
  const rowFor = (dims: string[]) => {
    const key = dims.join("\u0000");
    let row = byKey.get(key);
    if (!row) {
      const [week, sourceMedium, campaign, rep] = dims;
      row = { week, sourceMedium, campaign, rep, sessions: 0, engaged: 0, leads: 0 };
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

      const propertyId = process.env.GA4_PROPERTY_ID;
      if (!propertyId) {
        return res.status(503).json({ error: "GA4_PROPERTY_ID is not set on the server", code: "not_configured" });
      }
      const outreachCampaign = (process.env.GA4_OUTREACH_CAMPAIGN || "sales-outreach").toLowerCase();
      const weeks = Math.min(Math.max(Number(req.query.weeks) || 12, 1), 52);

      const cacheKey = `${propertyId}:${weeks}:${outreachCampaign}`;
      if (cache && cache.key === cacheKey && Date.now() - cache.at < CACHE_MS) {
        return res.json(cache.body);
      }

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
        propertyId,
        outreachCampaign,
        startDate,
        generatedAt: new Date().toISOString(),
        weekly,
        bySourceMedium: group(rows, (r) => r.sourceMedium, "sourceMedium"),
        byCampaign: group(rows, (r) => r.campaign, "campaign"),
        // utm_content on outreach links carries the rep's name.
        byRep: group(rows, (r) => (isOutreach(r) ? r.rep : null), "rep"),
      };
      cache = { key: cacheKey, at: Date.now(), body };
      res.json(body);
    } catch (e: any) {
      console.error("[admin/website-traffic]", e?.message ?? e);
      res.status(502).json({ error: e?.message ?? "Failed to load website traffic" });
    }
  });
}
