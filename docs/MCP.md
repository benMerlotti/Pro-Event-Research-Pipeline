# Druid pipeline MCP server

`/api/mcp` is a remote [MCP](https://modelcontextprotocol.io) server so Claude
(claude.ai, Claude Desktop, Claude Code) can work the pipeline directly instead of
exporting CSVs and flipping statuses by hand.

It runs as its own Vercel function (`api/mcp/index.ts` → `server/mcpApp.ts` →
`server/mcp.ts`), next to the Chrome extension API, using the same Firebase Admin
credentials (`GOOGLE_WIF_CONFIG` / `FIREBASE_SERVICE_ACCOUNT`) and the same
`TREG_TOKEN` (and `GEMINI_API_KEY`) the web app already has.

## Tools

| Tool | What it does |
| - | - |
| `list_projects` | Projects (usually one per show) with lead counts by status |
| `list_leads` | Leads in a project, filter by status, type, name, has email |
| `get_lead` | One lead with all contacts, every action note and its per-lead tracking links |
| `add_leads` | Add events/vendors (+ contacts) as Initial and claim them. Skips duplicates in the project and leads someone else has claimed or retired |
| `enrich_lead` | The Treg waterfall enricher, same as Waterfall Enrich in the app: many B2B providers, cheapest first, for email, phone and LinkedIn, with email verification. Only contacts missing an email are looked up. `find_more` first runs Treg people search for up to 3 new decision-makers. Saves to the lead |
| `update_contact` | Add, edit or remove a contact (e.g. an email found elsewhere) |
| `update_lead_status` | Initial / Contacted / Responded (+ outcome), optional note in the same call. Syncs `claimed_leads` and stamps `contactedAt` for the leaderboard, like the app |
| `add_note` | Add a dated action note (newest first, also sets the general notes field, like the app) |

Leads and projects can be passed by id or by name (`"ProMat"`, `"Acme Robotics"`).

**Cost:** `enrich_lead` spends Treg credits, capped per call by the same
`TREG_MAX_COST_PER_CALL` as the app; misses on email lookups are free. `find_more`
adds one Treg people search. Contacts that already have an email cost nothing.

## Auth: one key per rep

Each rep connects their own Claude with their own key, so everything their Claude
does (claims, status changes, notes, leaderboard credit) is attributed to their
own app login, and they only see their own projects.

- In the app: profile menu (top right) → **Connect Claude** → **Generate key**.
  The app calls `POST /api/mcp/key` with the rep's Firebase ID token.
- The server stores only the SHA-256 of the key in `mcp_keys/{hash}` → `{ uid }`.
  Firestore rules already deny all client access to that collection.
- The key is shown once. Generating a new one replaces the old one; **Disconnect**
  revokes it (`DELETE /api/mcp/key`).
- Claude sends the key as `x-api-key: <key>` (or `Authorization: Bearer <key>`).
  No key or a revoked key gets a 401.

No server env vars are needed beyond what the app already has. Optional:
`MCP_TIMEZONE` for the dates on notes written through Claude (default
America/Los_Angeles).

## Setup for each rep

1. Sign in to the app, open the profile menu (top right), click **Connect Claude**,
   then **Generate key**. Copy the server URL and the key.
2. In Claude: **Settings → Connectors → Add custom connector**. Name it
   "Druid Pipeline" and paste the server URL.
3. For sign-in choose **API key**, paste the key, and send it as `x-api-key`.
   (If there's no API key option: **Advanced → Request headers**, header
   `x-api-key`, value = the key.)
4. Save, and try "list my ProMat leads that have no email yet".

Claude Code: `claude mcp add --transport http druid https://<app-domain>/api/mcp --header "x-api-key: <key>"`

**Plan note:** this works when each rep has their own Claude plan (Pro, Max,
Free). On a Claude Team or Enterprise plan, custom-connector headers are set once
by an Owner and shared by everyone, so per-person keys don't fit; that setup would
need OAuth sign-in instead.

Smoke test:

```bash
curl -s https://<app-domain>/api/mcp \
  -H "x-api-key: $KEY" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_projects","arguments":{}}}'
```

## Local dev

`npm run dev` serves `/api/mcp` from the same process as the rest of the API
(as it does for `/api/extension`). Use `gcloud auth application-default login`
or the Firestore emulator (`FIRESTORE_EMULATOR_HOST`).
