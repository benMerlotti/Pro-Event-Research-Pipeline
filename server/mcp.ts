// MCP (Model Context Protocol) server for the Druid research pipeline, so Claude
// can drive the pipeline directly: list and add leads, run the waterfall email
// enricher, and record outreach (status changes + action notes).
//
// Transport: Streamable HTTP in stateless mode (one McpServer per request), which
// fits Vercel serverless functions. Auth: each rep generates their own key in the
// web app, so every call acts as that rep's own login (see docs/MCP.md).
import { createHash, randomBytes } from "node:crypto";
import type { Express, Request, Response } from "express";
import type { GoogleGenAI } from "@google/genai";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { Firestore, DocumentReference } from "firebase-admin/firestore";
import { getAdminDb } from "./firebaseAdmin.js";
import { verifyFirebaseIdToken } from "./verifyIdToken.js";
import { getTregConfig, waterfallEnrichContacts, discoverContactsViaTreg } from "./treg.js";
import {
  isEmailDomainValid,
  validDomainsFor,
  type Contact,
} from "./enrichment.js";
import { isLeadMatch, isClaimExpired, normalizeDomain, normalizeName } from "../src/lib/leadMatching.js";
import { leadTrackingLinks, repTag } from "../src/lib/trackingLinks.js";

const STATUSES = ["Initial", "Contacted", "Responded"] as const;
const OUTCOMES = ["Interested", "Maybe", "Not Interested"] as const;
type Status = (typeof STATUSES)[number];

// ---------------------------------------------------------------- auth
//
// One key per rep. A signed-in rep generates their key in the web app
// (Profile menu > Connect Claude), which calls POST /api/mcp/key with their
// Firebase ID token. Only the SHA-256 of the key is stored, in mcp_keys/{hash},
// mapped to their uid, so every MCP call acts as that rep: their projects,
// their claims, their leaderboard credit.

export interface McpIdentity {
  uid: string;
  displayName: string;
  // utm_content tag for this rep's tracking links, same as the web app's.
  rep: string;
}

const KEY_PREFIX = "dmcp_";

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

// Accept the key as `x-api-key: <key>`, `Authorization: Bearer <key>` or a bare
// `Authorization: <key>`, since Claude's connector dialog can send any of them.
function bearerFrom(req: Request): string {
  const apiKey = (req.header("x-api-key") ?? "").trim();
  if (apiKey) return apiKey;
  const header = (req.header("authorization") ?? "").trim();
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : header;
}

async function identityFor(db: Firestore, uid: string, fallbackName = ""): Promise<McpIdentity> {
  const user = await db.collection("users").doc(uid).get();
  const u = user.data() ?? {};
  return { uid, displayName: u.displayName || u.email || fallbackName, rep: repTag(u) || repTag({ displayName: fallbackName }) };
}

// Resolve the rep behind a presented key, or null if it isn't a live key.
export async function resolveMcpKey(db: Firestore, key: string): Promise<McpIdentity | null> {
  if (!key.startsWith(KEY_PREFIX) || key.length < 40 || key.length > 200) return null;
  const snap = await db.collection("mcp_keys").doc(hashKey(key)).get();
  const uid = snap.data()?.uid;
  if (!snap.exists || typeof uid !== "string" || !uid) return null;
  return identityFor(db, uid, snap.data()?.name ?? "");
}

// Issue a fresh key for a rep, revoking any key they had before (we only keep
// hashes, so an old key can't be shown again; generating a new one replaces it).
export async function issueMcpKey(db: Firestore, uid: string, name: string): Promise<string> {
  const key = KEY_PREFIX + randomBytes(32).toString("hex");
  const old = await db.collection("mcp_keys").where("uid", "==", uid).get();
  const batch = db.batch();
  old.docs.forEach((d) => batch.delete(d.ref));
  batch.set(db.collection("mcp_keys").doc(hashKey(key)), {
    uid,
    name,
    createdAt: new Date().toISOString(),
  });
  await batch.commit();
  return key;
}

export async function revokeMcpKeys(db: Firestore, uid: string): Promise<number> {
  const old = await db.collection("mcp_keys").where("uid", "==", uid).get();
  await Promise.all(old.docs.map((d) => d.ref.delete()));
  return old.size;
}

async function keyStatus(db: Firestore, uid: string) {
  const snap = await db.collection("mcp_keys").where("uid", "==", uid).get();
  const created = snap.docs.map((d) => d.data().createdAt as string).sort().pop();
  return { hasKey: !snap.empty, createdAt: created ?? null };
}

// ---------------------------------------------------------------- helpers

class ToolError extends Error {}

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});
const fail = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

// Wrap a tool body so expected errors come back as tool errors, not 500s.
function safe<A>(fn: (args: A) => Promise<ReturnType<typeof text>>) {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (e: any) {
      if (!(e instanceof ToolError)) console.error("[mcp] tool error:", e);
      return fail(e?.message ?? String(e));
    }
  };
}

function nowNoteStamp(): string {
  // Same format the web app's PipelineCard writes for action notes.
  return new Date().toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: process.env.MCP_TIMEZONE || "America/Los_Angeles",
  });
}

// firebase-admin is loaded lazily (see firebaseAdmin.ts), so FieldValue is too.
async function serverTimestamp() {
  const { FieldValue } = await import("firebase-admin/firestore");
  return FieldValue.serverTimestamp();
}

function randomId(len = 9): string {
  return Math.random().toString(36).substring(2, 2 + len);
}

interface Ctx {
  db: Firestore;
  me: McpIdentity;
  ai: GoogleGenAI;
}

const projectsRef = (ctx: Ctx) => ctx.db.collection("users").doc(ctx.me.uid).collection("projects");

// Find a project by id or name (exact, then partial, case-insensitive). With no
// project given, use the rep's only project.
async function resolveProject(ctx: Ctx, project?: string): Promise<{ id: string; name: string }> {
  const snap = await projectsRef(ctx).get();
  const all = snap.docs.map((d) => ({ id: d.id, name: (d.data().name as string) ?? "" }));
  const wanted = (project ?? "").trim();
  if (!wanted) {
    if (all.length === 1) return all[0];
    throw new ToolError(`Pass a project. Projects: ${all.map((p) => `"${p.name}" (${p.id})`).join(", ") || "none"}`);
  }
  const lower = wanted.toLowerCase();
  const hit =
    all.find((p) => p.id === wanted) ??
    all.find((p) => p.name.toLowerCase() === lower) ??
    (() => {
      const partial = all.filter((p) => p.name.toLowerCase().includes(lower));
      return partial.length === 1 ? partial[0] : undefined;
    })();
  if (!hit) {
    throw new ToolError(`No single project matches "${wanted}". Projects: ${all.map((p) => `"${p.name}" (${p.id})`).join(", ")}`);
  }
  return hit;
}

const eventsRef = (ctx: Ctx, projectId: string) => projectsRef(ctx).doc(projectId).collection("events");

// Find a lead by doc id or by name (exact, then the app's fuzzy lead matching).
async function resolveLead(ctx: Ctx, projectId: string, lead: string): Promise<{ ref: DocumentReference; data: any }> {
  const ref = eventsRef(ctx, projectId).doc(lead);
  const direct = /^[A-Za-z0-9_-]{1,128}$/.test(lead) ? await ref.get() : null;
  if (direct?.exists) return { ref, data: direct.data() };

  const snap = await eventsRef(ctx, projectId).get();
  const lower = lead.trim().toLowerCase();
  let matches = snap.docs.filter((d) => String(d.data().eventName ?? "").toLowerCase() === lower);
  if (matches.length === 0) {
    matches = snap.docs.filter((d) => isLeadMatch({ eventName: lead }, { eventName: d.data().eventName ?? "", website: d.data().website }));
  }
  if (matches.length === 1) return { ref: matches[0].ref, data: matches[0].data() };
  if (matches.length === 0) throw new ToolError(`No lead matches "${lead}" in this project.`);
  throw new ToolError(
    `"${lead}" matches ${matches.length} leads: ${matches.map((d) => `"${d.data().eventName}" (${d.id})`).join(", ")}. Pass the id.`
  );
}

function shapeLead(id: string, e: any, detail = false) {
  const isVendor = e.searchType === "vendor";
  const contacts = (Array.isArray(e.contacts) ? e.contacts : []).map((c: any, i: number) => ({
    index: i,
    name: c?.name ?? "",
    role: c?.role ?? "",
    email: c?.email ?? "",
    phone: c?.phone ?? "",
    social: c?.social ?? "",
  }));
  const notes = Array.isArray(e.actionNotes) ? e.actionNotes : [];
  return {
    id,
    name: e.eventName ?? "",
    type: isVendor ? "vendor" : "event",
    status: e.status ?? "Initial",
    responseOutcome: e.responseOutcome ?? null,
    contactMethod: e.contactMethod ?? null,
    website: e.website ?? "",
    ...(isVendor ? { productsServices: e.date ?? "", hq: e.location ?? "" } : { date: e.date ?? "", location: e.location ?? "" }),
    contacts,
    actionNotes: (detail ? notes : notes.slice(0, 3)).map((n: any) => ({ date: n.createdAt, text: n.text })),
    ...(detail ? { description: e.description ?? "", generalNotes: e.notes ?? "", yearFounded: e.yearFounded ?? "" } : {}),
  };
}

// Mirror of PipelineMode.syncClaimedLeadStatus: keep this user's claimed_leads
// records in step with the event, so the leaderboard and Browse claims agree.
async function syncClaims(ctx: Ctx, e: any, fields: Record<string, unknown>): Promise<number> {
  const claims = await ctx.db.collection("claimed_leads").where("claimedBy", "==", ctx.me.uid).get();
  const matches = claims.docs.filter((d) =>
    isLeadMatch({ eventName: e.eventName, website: e.website }, { eventName: d.data().eventName, website: d.data().website })
  );
  await Promise.all(matches.map((d) => d.ref.update(fields)));
  return matches.length;
}

async function addActionNote(ref: DocumentReference, existing: any, noteText: string) {
  const note = { id: randomId(), text: noteText.trim(), createdAt: nowNoteStamp() };
  const notes = Array.isArray(existing.actionNotes) ? existing.actionNotes : [];
  // Newest first, and the latest note doubles as the general notes field (as in the app).
  await ref.update({ actionNotes: [note, ...notes], notes: note.text });
  return note;
}

// ---------------------------------------------------------------- tools

const contactSchema = z.object({
  name: z.string().describe("Full name"),
  role: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  social: z.string().optional().describe("LinkedIn profile URL"),
});

export function buildMcpServer(ctx: Ctx): McpServer {
  const server = new McpServer(
    { name: "druid-pipeline", version: "1.0.0" },
    {
      instructions:
        "Druid Productions sales pipeline. Projects are usually one trade show each (e.g. ProMat). " +
        "Leads are events or vendors with up to a few contacts, a status (Initial = not started, Contacted, Responded) " +
        "and dated action notes. enrich_lead spends paid LinkUp credits (and Gemini for find_more), so enrich only leads you plan to contact. " +
        "After an email is actually sent, call update_lead_status with status Contacted and a note saying what was sent.",
    }
  );

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description: "List the pipeline projects (usually one per show) with lead counts by status.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    safe(async () => {
      const snap = await projectsRef(ctx).get();
      const projects = await Promise.all(
        snap.docs.map(async (p) => {
          const events = await p.ref.collection("events").get();
          const counts: Record<string, number> = { Initial: 0, Contacted: 0, Responded: 0 };
          for (const e of events.docs) {
            const s = e.data().status ?? "Initial";
            counts[s] = (counts[s] ?? 0) + 1;
          }
          return { id: p.id, name: p.data().name ?? "", leads: events.size, byStatus: counts };
        })
      );
      return text({ user: ctx.me.displayName, projects });
    })
  );

  server.registerTool(
    "list_leads",
    {
      title: "List leads",
      description:
        "List leads in a project, optionally filtered by status, type, a name search, or whether any contact has an email. Returns contacts and the 3 latest action notes per lead.",
      inputSchema: {
        project: z.string().optional().describe("Project id or name (e.g. \"ProMat\"). Optional when there is only one project."),
        status: z.enum(STATUSES).optional().describe("Initial = not started"),
        type: z.enum(["event", "vendor"]).optional(),
        search: z.string().optional().describe("Case-insensitive substring of the lead name"),
        has_email: z.boolean().optional().describe("true: only leads with at least one contact email; false: only leads with none"),
        limit: z.number().int().min(1).max(500).optional().describe("Default 100"),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ project, status, type, search, has_email, limit }) => {
      const p = await resolveProject(ctx, project);
      let q: FirebaseFirestore.Query = eventsRef(ctx, p.id);
      if (status) q = q.where("status", "==", status);
      const snap = await q.get();
      const needle = search?.toLowerCase();
      const leads = snap.docs
        .map((d) => shapeLead(d.id, d.data()))
        .filter((l) => !type || l.type === type)
        .filter((l) => !needle || l.name.toLowerCase().includes(needle))
        .filter((l) => has_email === undefined || l.contacts.some((c: any) => c.email) === has_email)
        .sort((a, b) => a.name.localeCompare(b.name));
      return text({ project: p, total: leads.length, leads: leads.slice(0, limit ?? 100) });
    })
  );

  server.registerTool(
    "get_lead",
    {
      title: "Get lead",
      description: "Get one lead with all contacts, description, every action note, and its outreach tracking links (tagged for this rep and lead; use them as-is in emails).",
      inputSchema: {
        project: z.string().optional(),
        lead: z.string().describe("Lead id, or its name"),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ project, lead }) => {
      const p = await resolveProject(ctx, project);
      const { ref, data } = await resolveLead(ctx, p.id, lead);
      const shaped = shapeLead(ref.id, data, true);
      // Same per-lead links as the lead's Tracking links section on Track Leads.
      const trackingLinks = ctx.me.rep && shaped.name ? leadTrackingLinks(ctx.me.rep, shaped.name) : [];
      return text({ ...shaped, trackingLinks });
    })
  );

  server.registerTool(
    "add_leads",
    {
      title: "Add leads",
      description:
        "Add new events or vendors (with any known contacts) to a project's pipeline as status Initial, and claim them for the user like the web app does. " +
        "Skips a lead that is already in the project or that someone else has an active claim on.",
      inputSchema: {
        project: z.string().optional(),
        leads: z
          .array(
            z.object({
              name: z.string().describe("Company or event name"),
              type: z.enum(["event", "vendor"]).optional().describe("Default vendor"),
              website: z.string().optional(),
              products_services: z.string().optional().describe("Vendors: what they make/sell"),
              hq: z.string().optional().describe("Vendors: HQ city, state"),
              date: z.string().optional().describe("Events: event dates"),
              location: z.string().optional().describe("Events: venue/city"),
              description: z.string().optional(),
              note: z.string().optional().describe("Optional first action note, e.g. where the lead came from"),
              contacts: z.array(contactSchema).optional(),
            })
          )
          .min(1)
          .max(50),
      },
    },
    safe(async ({ project, leads }) => {
      const p = await resolveProject(ctx, project);
      const [existing, claims] = await Promise.all([
        eventsRef(ctx, p.id).get(),
        ctx.db.collection("claimed_leads").get(),
      ]);
      const activeClaims = claims.docs
        .map((d) => d.data())
        .filter((c) => c.status === "Retired" || !isClaimExpired(c.claimedAt));
      const inProject = existing.docs.map((d) => ({ id: d.id, eventName: d.data().eventName ?? "", website: d.data().website ?? "" }));

      const added: any[] = [];
      const skipped: any[] = [];
      for (const l of leads) {
        const candidate = { eventName: l.name.trim(), website: (l.website ?? "").trim() };
        const dupe = inProject.find((e) => isLeadMatch(candidate, e));
        if (dupe) {
          skipped.push({ name: l.name, reason: `already in project as "${dupe.eventName}" (${dupe.id})` });
          continue;
        }
        const otherClaim = activeClaims.find((c) => c.claimedBy !== ctx.me.uid && isLeadMatch(candidate, c as any));
        if (otherClaim) {
          skipped.push({
            name: l.name,
            reason: `${otherClaim.status === "Retired" ? "retired" : "claimed by " + (otherClaim.claimedByName || "another rep")} as "${otherClaim.eventName}"`,
          });
          continue;
        }

        const type = l.type ?? "vendor";
        const isVendor = type === "vendor";
        const eventId = randomId();
        const contacts = (l.contacts ?? []).map((c) => ({
          role: c.role ?? "",
          name: c.name,
          email: c.email ?? "",
          phone: c.phone ?? "",
          social: c.social ?? "",
        }));
        const actionNotes = l.note ? [{ id: randomId(), text: l.note.trim(), createdAt: nowNoteStamp() }] : [];
        await eventsRef(ctx, p.id).doc(eventId).set({
          eventId,
          projectId: p.id,
          userId: ctx.me.uid,
          eventName: candidate.eventName,
          website: candidate.website,
          date: (isVendor ? l.products_services : l.date) ?? "",
          location: (isVendor ? l.hq : l.location) ?? "",
          description: l.description ?? "",
          contacts,
          actionNotes,
          notes: l.note?.trim() ?? "",
          searchType: type,
          isSandbox: false,
          status: "Initial",
          createdAt: await serverTimestamp(),
        });
        const alreadyMine = activeClaims.some((c) => c.claimedBy === ctx.me.uid && isLeadMatch(candidate, c as any));
        if (!alreadyMine) {
          await ctx.db.collection("claimed_leads").add({
            eventName: candidate.eventName,
            website: candidate.website,
            normalizedDomain: normalizeDomain(candidate.website),
            normalizedName: normalizeName(candidate.eventName),
            searchType: type,
            claimedBy: ctx.me.uid,
            claimedByName: ctx.me.displayName,
            claimedAt: await serverTimestamp(),
            status: "Initial",
          });
        }
        inProject.push({ id: eventId, ...candidate });
        added.push({ id: eventId, name: candidate.eventName, contacts: contacts.length });
      }
      return text({ project: p, added, skipped });
    })
  );

  server.registerTool(
    "enrich_lead",
    {
      title: "Enrich lead (Treg waterfall)",
      description:
        "Run the Treg waterfall enricher (the same one as Waterfall Enrich in the app) on a lead's contacts that are missing an email: " +
        "it tries many B2B data providers cheapest-first for email, phone and LinkedIn, and verifies emails it finds. " +
        "Contacts that already have an email are left alone. Saves results to the lead. Costs Treg credits. " +
        "With find_more, first runs Treg people search for up to 3 new decision-makers, adds them, and enriches those too.",
      inputSchema: {
        project: z.string().optional(),
        lead: z.string().describe("Lead id, or its name"),
        contact_indexes: z.array(z.number().int().min(0)).optional().describe("Only enrich these contacts (indexes from list_leads). Default: all missing an email"),
        find_more: z.boolean().optional().describe("Also look for up to 3 new contacts first. Default false"),
      },
    },
    safe(async ({ project, lead, contact_indexes, find_more }) => {
      if (!getTregConfig().configured) throw new ToolError("TREG_TOKEN is not set on the server, so enrichment can't run.");
      const p = await resolveProject(ctx, project);
      const { ref, data } = await resolveLead(ctx, p.id, lead);
      const company = data.eventName ?? "";
      const website = data.website ?? "";
      let contacts: Contact[] = Array.isArray(data.contacts) ? [...data.contacts] : [];
      const before = contacts.map((c) => ({ ...c }));
      const added: string[] = [];
      const warnings: string[] = [];
      const domains = validDomainsFor(data.website);

      if (find_more) {
        try {
          const found = await discoverContactsViaTreg({
            companyName: company,
            website,
            existingNames: contacts.map((c) => c.name ?? "").filter(Boolean),
            searchType: data.searchType === "vendor" ? "vendor" : "event",
            limit: 3,
          });
          warnings.push(...found.warnings);
          for (const nc of found.contacts) {
            if (!nc.name) continue;
            if (contacts.some((c) => (c.name ?? "").trim().toLowerCase() === nc.name.trim().toLowerCase())) continue;
            if (nc.email && domains.length && !isEmailDomainValid(nc.email, domains)) {
              warnings.push(`Dropped email ${nc.email} for ${nc.name} (domain doesn't match ${domains.join(", ")})`);
              nc.email = "";
            }
            contacts.push({ ...nc, manuallyAdded: false } as Contact);
            added.push(nc.name);
          }
        } catch (e: any) {
          warnings.push(`find_more failed, enriched existing contacts only: ${e?.message ?? e}`);
        }
      }

      const targets = new Set(
        contact_indexes ?? contacts.map((_, i) => i)
      );
      // New contacts from find_more are always enriched.
      for (let i = before.length; i < contacts.length; i++) targets.add(i);
      const toEnrich = contacts.map((c, i) => ({ c, i })).filter(({ c, i }) => targets.has(i) && c?.name && !c.email);

      if (toEnrich.length) {
        const result = await waterfallEnrichContacts(toEnrich.map((t) => t.c as any), {
          companyName: company,
          website,
          verifyEmails: true,
        });
        warnings.push(...result.warnings);
        if (result.summary.budgetStopped) warnings.push("Treg spend limit reached; some contacts weren't looked up.");
        toEnrich.forEach(({ i }, k) => {
          const n = result.contacts[k];
          if (!n) return;
          contacts[i] = { ...contacts[i], ...n } as Contact;
          const email = contacts[i].email as string;
          if (email && email !== before[i]?.email && domains.length && !isEmailDomainValid(email, domains)) {
            warnings.push(`${contacts[i].name}: found ${email}, which doesn't match ${domains.join(", ")}. Kept it; double-check before sending.`);
          }
        });
      }

      // Firestore rejects undefined fields; Treg results can carry some.
      contacts = JSON.parse(JSON.stringify(contacts));
      await ref.update({ contacts });

      const changes = contacts.map((c, i) => ({
        index: i,
        name: c.name,
        role: c.role ?? "",
        email: c.email ?? "",
        emailStatus: (c.emailStatus as string) ?? null,
        phone: c.phone ?? "",
        social: c.social ?? "",
        new: i >= before.length,
        foundEmail: !!c.email && c.email !== before[i]?.email,
        foundLinkedIn: !!c.social && c.social !== before[i]?.social,
      }));
      return text({
        lead: { id: ref.id, name: company },
        looked_up: toEnrich.length,
        new_contacts: added,
        emails_found: changes.filter((c) => c.foundEmail).length,
        contacts: changes,
        warnings,
      });
    })
  );

  server.registerTool(
    "update_contact",
    {
      title: "Add or edit a contact",
      description: "Add a contact to a lead, or edit one by index (only the fields you pass change). Use for an email found outside the enricher.",
      inputSchema: {
        project: z.string().optional(),
        lead: z.string(),
        index: z.number().int().min(0).optional().describe("Contact index to edit. Omit to add a new contact"),
        name: z.string().optional(),
        role: z.string().optional(),
        email: z.string().optional(),
        phone: z.string().optional(),
        social: z.string().optional(),
        remove: z.boolean().optional().describe("Remove the contact at index instead"),
      },
    },
    safe(async ({ project, lead, index, remove, ...fields }) => {
      const p = await resolveProject(ctx, project);
      const { ref, data } = await resolveLead(ctx, p.id, lead);
      const contacts: any[] = Array.isArray(data.contacts) ? [...data.contacts] : [];
      const patch = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
      if (index === undefined) {
        if (remove) throw new ToolError("Pass index to remove a contact.");
        if (!patch.name) throw new ToolError("A new contact needs a name.");
        contacts.push({ role: "", email: "", phone: "", social: "", ...patch, manuallyAdded: true });
      } else {
        if (index >= contacts.length) throw new ToolError(`No contact at index ${index}; the lead has ${contacts.length}.`);
        if (remove) contacts.splice(index, 1);
        else contacts[index] = { ...contacts[index], ...patch };
      }
      await ref.update({ contacts });
      return text(shapeLead(ref.id, { ...data, contacts }));
    })
  );

  server.registerTool(
    "update_lead_status",
    {
      title: "Update lead status",
      description:
        "Move a lead to Initial, Contacted or Responded (with an optional response outcome), optionally adding an action note in the same call. " +
        "Contacted stamps the time for the weekly leaderboard, as the web app does.",
      inputSchema: {
        project: z.string().optional(),
        lead: z.string().describe("Lead id, or its name"),
        status: z.enum(STATUSES),
        response_outcome: z.enum(OUTCOMES).optional().describe("Only with Responded"),
        contact_method: z.string().optional().describe("e.g. Email, LinkedIn, Phone. Defaults to Email for Contacted"),
        note: z.string().optional().describe("Action note, e.g. \"Emailed Jane (jane@x.com), subject: ...\""),
      },
    },
    safe(async ({ project, lead, status, response_outcome, contact_method, note }) => {
      if (response_outcome && status !== "Responded") throw new ToolError("response_outcome only applies to Responded.");
      const p = await resolveProject(ctx, project);
      const { ref, data } = await resolveLead(ctx, p.id, lead);

      const fields: Record<string, unknown> = { status };
      if (status !== "Responded") fields.responseOutcome = null;
      else if (response_outcome) fields.responseOutcome = response_outcome;
      if (contact_method) fields.contactMethod = contact_method;
      else if (status === "Contacted" && !data.contactMethod) fields.contactMethod = "Email";
      await ref.update(fields);

      const claimFields: Record<string, unknown> = {
        status,
        responseOutcome: status === "Responded" ? (response_outcome ?? data.responseOutcome ?? null) : null,
      };
      if (status === "Contacted" && data.status !== "Contacted") claimFields.contactedAt = await serverTimestamp();
      const claimsSynced = await syncClaims(ctx, data, claimFields);

      let addedNote = null;
      if (note?.trim()) addedNote = await addActionNote(ref, data, note);

      return text({
        lead: { id: ref.id, name: data.eventName },
        from: data.status ?? "Initial",
        to: status as Status,
        responseOutcome: fields.responseOutcome ?? data.responseOutcome ?? null,
        note: addedNote,
        claimsSynced,
      });
    })
  );

  server.registerTool(
    "add_note",
    {
      title: "Add action note",
      description: "Add a dated action note to a lead (newest first), e.g. \"Emailed on Dec 14, subject X\" or \"Replied, wants a call in Jan\".",
      inputSchema: {
        project: z.string().optional(),
        lead: z.string().describe("Lead id, or its name"),
        text: z.string().min(1),
      },
    },
    safe(async ({ project, lead, text: noteText }) => {
      const p = await resolveProject(ctx, project);
      const { ref, data } = await resolveLead(ctx, p.id, lead);
      const note = await addActionNote(ref, data, noteText);
      return text({ lead: { id: ref.id, name: data.eventName }, note });
    })
  );

  return server;
}

// ---------------------------------------------------------------- HTTP routes

export function mcpHandler(ai: GoogleGenAI) {
  return async (req: Request, res: Response) => {
    // Stateless mode only uses POST; reject GET (SSE stream) and DELETE (session end).
    if (req.method !== "POST") {
      return res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
    }
    try {
      const db = await getAdminDb();
      const me = await resolveMcpKey(db, bearerFrom(req));
      if (!me) {
        return res.status(401).json({
          jsonrpc: "2.0",
          error: { code: -32001, message: "Unauthorized: generate your key in the app (profile menu > Connect Claude)" },
          id: null,
        });
      }
      const server = buildMcpServer({ db, me, ai });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        transport.close();
        server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err: any) {
      console.error("[mcp]", err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: err?.message ?? "Internal error" }, id: null });
      }
    }
  };
}

// /api/mcp/key, called by the web app with the signed-in rep's Firebase ID token:
//   GET    -> { hasKey, createdAt }
//   POST   -> { key } (new key; replaces any previous one)
//   DELETE -> { revoked }
async function keyRoute(req: Request, res: Response) {
  try {
    const header = req.header("authorization") ?? "";
    const idToken = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!idToken) return res.status(401).json({ error: "Missing ID token" });
    let uid: string;
    let name = "";
    try {
      const decoded = await verifyFirebaseIdToken(idToken);
      uid = decoded.uid;
      name = decoded.name ?? "";
    } catch (e: any) {
      return res.status(401).json({ error: `Invalid ID token: ${e?.message ?? "verification failed"}` });
    }
    const db = await getAdminDb();
    if (req.method === "GET") return res.json(await keyStatus(db, uid));
    if (req.method === "POST") {
      const user = await db.collection("users").doc(uid).get();
      if (!user.exists) return res.status(403).json({ error: "No app profile for this login" });
      return res.json({ key: await issueMcpKey(db, uid, name) });
    }
    if (req.method === "DELETE") return res.json({ revoked: await revokeMcpKeys(db, uid) });
    return res.status(405).set("Allow", "GET, POST, DELETE").end();
  } catch (err: any) {
    console.error("[mcp/key]", err);
    res.status(500).json({ error: err?.message ?? "Failed" });
  }
}

export function registerMcpRoutes(app: Express, ai: GoogleGenAI) {
  app.all("/api/mcp/key", keyRoute);
  app.all(["/api/mcp", "/api/mcp/"], mcpHandler(ai));
}
