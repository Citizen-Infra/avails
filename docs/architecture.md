# Avails Architecture Reference

Read this file when working on avails internals. Not loaded every session — referenced from CLAUDE.md.

## Two services, one repo

- **Server** (`server/`): Express 4, ES modules. Handles ATProto OAuth, XRPC calls to PDSes, email via Resend, session persistence to Railway volume.
- **Client** (`client/`): React 19 SPA. Vite builds to `client/dist/`, served as static files by Express in production.

## Data model — no database

There is no database. ATProto PDS is the data store:
- **Polls**: `chat.avails.scheduling.poll` records in creator's PDS
- **Responses**: `chat.avails.scheduling.response` records. New responses are written to avails' **own service repo** (see [Service identity](#service-identity)); pre-#42 responses remain in the creator's PDS. Reads merge both. When the service identity is unconfigured, writes fall back to the creator's PDS via the creator's OAuth session (the legacy behavior).
- **Standing availability**: `chat.avails.scheduling.availability` records in the **participant's own PDS** — the one record type that isn't creator-hosted. See [Standing availability](#standing-availability) below.
- **Poll index**: Map (`lib/pollIndex.js`) for community-based discovery. Persisted to Railway volume via `persistence.js` (auto-save every 30s, restored on startup).
- **Sessions**: persisted to Railway volume as JSON (`/data/oauth-sessions.json`, `/data/app-sessions.json`). Loaded on startup, then pruned locally; the live OAuth session is rebuilt lazily on the first request that needs it, never at boot (#117).

## ATProto OAuth flow

1. User enters Bluesky handle → server redirects to ATProto auth server
2. Auth server redirects back to `/api/auth/callback`
3. Server stores OAuth session (keyed by DID) + app session (keyed by cookie)
4. Creator's OAuth session is used for the creator's own PDS writes (poll create/finalize/unschedule). Participant **responses** no longer ride the creator's session — they go to avails' service repo (see [Service identity](#service-identity)); only the legacy fallback path still uses the creator's session for responses.
5. Private key for `private_key_jwt` auth stored as base64-encoded JWK in `ATPROTO_PRIVATE_KEY` env var

Website login ties each SDK state to an HttpOnly browser cookie for ten minutes.
The callback checks that cookie before exchanging a code, leaving the original
sign-in usable if another browser presents the callback. MCP consent uses its
own flow cookie. Both flows use the same protected OAuth transport.

Each MCP step has a separate ten-minute deadline. Opening consent, proceeding
to the handle form and redirecting to Bluesky set the same browser nonce with
a fresh ten-minute cookie lifetime. Renewing the cookie in another tab cannot
extend an existing server-side deadline. Production and HTTPS deployments
use `__Host-avails_mcp_flow` (Secure, HttpOnly, SameSite=Lax, Path=/, no Domain).
Local HTTP development uses `avails_mcp_flow`. Changing names requires a fresh
sign-in for flows already in progress. Existing connections keep their tokens.

### OAuth/DID response budgets

`lib/budgetedOAuthClient.js` injects a bounded transport for remote OAuth metadata,
DID documents, PAR, token exchange and refresh responses. Before SDK JSON parsing
and Zod validation, `lib/oauthInputBudget.js` limits each response to 512 KiB of
decoded body bytes, 32 container levels, 1024 entries per array/object, and 8192
lexical JSON tokens (including member names). A ten-second network/body deadline
and caller cancellation cover pending reads. The byte ceiling follows the SDK's
existing safe-fetch default; the structural ceilings are conservative application
policy, not protocol maxima. Unusually large valid control-plane documents are
intentionally rejected rather than truncated. Missing or inaccurate Content-Length
does not bypass streamed byte counting.

`lib/publicOAuthFetch.js` checks IP literals and DNS answers at connection time,
including new connections made while following redirects. The SDK's HTTPS
handle lookup uses its own single-use dispatcher with a public address check
and forbids redirects. Keep the offline transport tests when upgrading Undici.

The SDK's session-construction hook supplies the original transport to PDS record
requests; no URL-path guessing is used to exempt data traffic. Token refreshes
triggered by those requests still use the bounded server factory. Preserve this
split, existing DPoP/PKCE, nonce retries, scopes, session stores and lazy restore
when updating the SDK. The lexical preflight is not a JSON grammar parser; the SDK
still parses syntax and validates schemas. These are per-response mitigations, not
a global concurrency/CPU budget or a patched Zod dependency. They do not apply to
unrelated public PDS fetches, service-account transport or calendar integrations.

## Service identity

avails has its own ATProto account (a `did:plc`, app-password auth — **not** OAuth; #77 investigated did:web and deferred it). `lib/serviceSession.js` logs in via `com.atproto.server.createSession` and refreshes on expiry, exposing authenticated `serviceCreateRecord`/`servicePutRecord`/`serviceDeleteRecord`/`serviceGetRecord`.

**The account (activated + verified in prod 2026-08-02):** handle `avails.bsky.social`, DID `did:plc:3ym2jg7sqlncwowz33rmevjh`, PDS `fibercap.us-west.host.bsky.network`. `AVAILS_SERVICE_IDENTIFIER` (the handle or DID) + `AVAILS_SERVICE_APP_PASSWORD` (an **app password**, not the login password) are set on Railway; `AVAILS_SERVICE_PDS` is left unset (defaults to `https://bsky.social` for login; the real PDS is resolved from the DID). Real-PDS smoke: an unauthenticated response POST returned 201 and the record landed in the service repo (not the creator's), DELETE routed to the service repo, cleanup confirmed.

- **Why:** a poll response used to be written with the *creator's* OAuth session into the creator's PDS, so a signed-out creator meant participants got a 503 (#72, #117). Responses now write to avails' own repo, decoupled from any user session.
- **Feature-flagged (`isServiceConfigured()`):** true iff `AVAILS_SERVICE_IDENTIFIER` + `AVAILS_SERVICE_APP_PASSWORD` are set. Unset → every response route falls back to the legacy creator-session path unchanged, so the code deploys as a no-op until the env vars activate it.
- **Reads** (`lib/responseReads.js`) merge two public `listRecords` — creator repo (legacy) + service repo (new), paged and filtered by `pollUri`, each tagged `home: 'creator' | 'service'`. Public/unauthenticated; a read never depends on the service *login*, only on resolving the service DID.
- **Edit/delete** disambiguate with a service `getRecord`: a record present in the service repo is edited there; otherwise the creator-session legacy path handles it (pre-migration records only).
- **Scope note (Stage 1):** Stage 2 — authenticated respondents writing to *their own* PDS — and private-scope responses are out of scope (avails#42).

## Server infrastructure

- **Request logging** — all `/api` requests logged with method, path, status, duration
- **JSON error middleware** — all API errors return `{ error: "message" }` with proper status codes, not HTML
- **Rate limiting** — per IP: auth 20/hr, poll creation 30/hr, responses 60/hr. `trust proxy` enabled for Railway.
- **Input validation** — `middleware/validate.js` whitelists fields and validates types/ranges for poll creation, update, and response submission. Routes use `req.validatedBody` (not `req.body`) to prevent field injection.
- **Env var validation** — required vars checked at startup, exits with clear message if missing
- **ErrorBoundary** — React ErrorBoundary wraps entire app + extra wrapper around PollView. Shows fallback UI instead of white screen.
- **Unhandled rejection handler** — catches ATProto OAuth SDK's async TokenRefreshError to prevent crash loops

## Key gotchas (full context)

- **Never restore OAuth sessions at boot** (#117) — `client.restore(did)` refreshes the token against the user's PDS authorization server, and *that server* fetches our `client_id` URL to validate the `private_key_jwt` we send. The fetch is made by bsky.social, not by us, so it needs our **public host** to be reachable — and Railway's edge does not route to a fresh container until its health check passes. Boot lost that race on roughly half of deploys. This was long described here as "the OAuth client fetches client-metadata from itself, so restore must run after `app.listen()`"; the ordering advice was right by accident, the mechanism was wrong, and it implied a local fix existed. None does: the fetcher is remote. Restores belong on the request paths (`requireAuth`, `findOauthSessionByDid`, `mcp/handler.js`), which by definition run only once the edge is routing.
- **Responses write to avails' service repo, not the creator's session** (#42) — see [Service identity](#service-identity). The creator's session is off the response path when the service identity is configured; the legacy fallback (creator-session write, which can 503 if the creator is signed out) applies only when it isn't.
- **Old polls use different field names** — `earliestTime`/`latestTime`/`slotDuration` vs `timeRange`/`slotMinutes`. PollView has fallback handling for both formats.
- **React render loops and hooks** — AvailGrid is sensitive to unstable object references in props. Never pass `new Set()` or `{}` inline as prop defaults. Use module-level constants (`const EMPTY_SET = new Set()`) and assign fallbacks in the function body, not destructuring. The SchedulingGrid was created as a separate component (instead of adding props to AvailGrid) specifically to avoid this. Also: never place hooks (`useMemo`, `useEffect`, etc.) after early returns — React error #310 ("Rendered more hooks than during the previous render").
- **Document-level event handlers and stale closures** — AvailGrid attaches `pointerup`/`pointermove` to `document`. These handlers must use refs (not state) to read mutable values, or the `useCallback` dependency array causes constant listener teardown/re-add. Pattern: `activeSlotRef` mirrors `activeSlot` state; handler reads ref, state is only for rendering.
- **CabbageMeet-style mode separation in grid** — viewing mode shows heatmap only, editing mode shows my slots only. Never mix the two (causes visual double-counting).
- **`@atproto/lex` generated TypeScript** — server is plain JS, so generated TS in `server/src/lexicons/` is for type reference only. Server uses raw XRPC fetch calls.
- **Google Calendar** — queries all owner/writer calendars (not just primary). Skips holidays/birthdays by name. Filters out transparent (show as available) and declined events.
- **Poll edit strips old field names** — when editing a poll created with `earliestTime`/`latestTime`/`slotDuration`, the PUT handler removes these before writing to PDS (lexicon rejects unknown fields).
- **Grid clocks and conflicts** — Format viewer-local wall times with the browser locale only at display time. Keep slot keys in `HH:mm`. Google Calendar supplies timed intervals, filtered for blocking events. Both dated grids intersect these with the visible slots using an exclusive end. Event titles stay in client memory and never enter poll responses.
- **Timezone conversion** — slot keys are stored in the creator's timezone (not UTC — see #33 for future migration). `client/src/lib/timezone.js` converts between creator's TZ and viewer's local TZ using **Luxon** (`DateTime.fromObject` with zone). Grid shows viewer's local times. Responses converted back to creator's TZ on save. Per-slot conversion handles DST correctly (better than CabbageMeet's first-date-only approach).
- **PDS data can be corrupted** — `normalizeResponses()` in PollView.jsx ensures every response has `slots: []` and `name: 'Unknown'` before entering React state. Never access `r.slots` or `r.name` without this normalization layer. All `setResponses` calls MUST go through `normalizeResponses`.
- **.ics timezone handling** — `ical-generator` with a `timezone` property stamps TZID on DTSTART but doesn't convert the Date from UTC. Don't pass `timezone` — use UTC times and let calendar apps convert. The `location` field is intentionally empty — Avails doesn't know where people meet (Zoom, Meet, offline). Needs integration with conferencing tools to fill it.
- **The .ics UID namespace is frozen and must never track the host.** `icsUidFor()` ends `@avails.citizeninfra.org`, and that is a namespace, not a deployment address. A `METHOD:CANCEL` only removes an event from a calendar when its UID matches the REQUEST already imported (RFC 5545 §3.8.4.7), so changing the right-hand side orphans every outstanding invite — silently, since nothing errors. It *was* derived from `CLIENT_URL` until 2026-08-04, so the `avails.zhgnv.com` move did exactly that; it was frozen at that moment because every event invited under the old host had already happened, making the exposure zero. **Residual gap:** an invite issued before 2026-08-04 carries `@avails.zhgnv.com` and cannot be cancelled by UID. All such events are in the past, so this is closed in practice rather than outstanding.
- **Poll invitations** — REST and MCP use the same [private contact lookup](#private-poll-contacts).
- **Date formatting must use local time** — never use `toISOString().slice(0, 10)` for dates. It converts to UTC which shifts dates for UTC+ timezones. Use `getFullYear()`/`getMonth()`/`getDate()` or the `formatDateLocal()` helper.

## Legacy OpenMeet compatibility

OpenMeet was frozen and hidden in #186. It is not a supported dependency or
product surface:

- the browser does not query OpenMeet calendars or offer event publishing;
- MCP does not advertise `publish_to_openmeet`, and direct calls fail with
  `OPENMEET_RETIRED` before authentication or network work;
- `/api/openmeet/*` returns HTTP 410 before reaching the retained handlers;
- new browser and MCP authorizations do not request an OpenMeet RPC scope; and
- unscheduling clears an old `openmeetEventSlug` but does not contact OpenMeet.

The legacy route implementation, service-auth helper, tenant setting, and
`openmeetEventSlug` schema field remain temporarily for old-record read
compatibility and low-risk rollback. Existing poll records containing the field
continue to load. Removal requires a separate approved change after #186 has
run through a release cycle without a rollback request.

The OAuth client ID stays on the existing versioned metadata URL when dropping
the scope. Removing a requested scope does not require users to consent again;
existing grants may retain the old permission until they expire or are revoked,
but no Avails path uses it, while all new authorization requests use the smaller
shared scope list.

## Standing availability

Phase 1 (Bluesky-list scope only) of the "publish availability once, let an agent book from it" feature. A participant tells avails when they're generally free for a specific group's calls — once — and `schedule_call` books a call from everyone's records. No poll, no per-invite grid-painting.

### Record: `chat.avails.scheduling.availability`

A deliberate break from `chat.avails.scheduling.response`: this record lives in the **participant's own PDS** (`repo = participant DID`), not the creator's. The participant owns it and can revoke it directly — nobody else can write into it.

Fields:
- `scope: { type: 'atproto-list' | 'ca-community' | 'ca-event', value }` — the single group or event this offer is for. `atproto-list` takes an `at://…/app.bsky.graph.list/…` URI; `ca-community` takes a community-admin community id; `ca-event` takes the stable event DID. Scope semantics — normalize, validate, compare — live in one module, `server/src/mcp/scope.js`, shared by writers, resolvers, and tools. List and community writes retain their existing behavior. Every `ca-event` create or replacement calls Community Admin's event-participant introspection online using the authenticated participant DID and `publish-standing-availability`; inactive decisions return 403, while producer outages or missing consumer configuration return 503 without a write. Avails never falls back to a Bluesky graph or list query for event authorization.
- `pattern: { weekly: [{ day: 0-6, startTime: 'HH:MM', endTime: 'HH:MM' }], dateRanges?: [] }` — `day` follows JS `getDay()` (0 = Sunday). `dateRanges` is reserved: accepted and stored by the lexicon, not yet surfaced in the UI or the overlap solver.
- `timezone` — IANA zone; weekly windows are interpreted in it.
- `trust: 'confirm' | 'auto'` — `confirm` (default) means an agent must ask before booking into this person's windows; `auto` means it may book without asking.
- `validUntil` — expiry, default 8 weeks from publish, so a stale pattern-of-life record decays instead of lingering permanently on the firehose (list-scope records are public and un-retractable once published).
- `createdAt` / `updatedAt`.

One record per `(scope.type, scope.value)` — publishing again for the same scope replaces the deterministic-key record rather than creating a duplicate.

### REST: `/api/availability` (`server/src/routes/availability.js`)

- `POST /` — create-or-replace the caller's record for a scope. Auth required; writes to the caller's own PDS via `req.oauthSession`. Validated by `server/src/lib/availabilityValidate.js` (field whitelist, `HH:MM` regex + start<end, day 0-6, `trust` enum, ISO `validUntil`) — the route reads `req.validatedBody`, never `req.body`, per the project's write-endpoint convention.
- `GET /mine` — list the caller's own records (public PDS read).
- `DELETE /:rkey` — delete one of the caller's own records. No `:did` param: the collection always lives in the caller's own PDS, so there's no cross-user delete surface to guard.

`ca-event` inspection and deletion remain available after grant loss. Only a new or replacement write is gated. Event records remain public participant-owned PDS records; grant loss does not delete them, and expired records are filtered from overlap reads.

Client page: `/availability` route → `client/src/pages/StandingAvailability.jsx` (scope picker that resolves a Bluesky list via `app.bsky.graph.getList` before enabling publish, `WeeklyPatternGrid.jsx` for painting recurring windows, timezone/trust/validUntil controls, publish/edit/delete). `WeeklyPatternGrid` paints rectangles across visible weekdays. The first slot determines whether the drag adds or removes time. Pointer capture and hit testing support touch, and the desktop frame scrolls at its edges. Arrow keys move focus, Space toggles a slot and Shift+Up/Down extends within one day. Separate windows on the same day are preserved.

### Discovery + booking (MCP-only, no REST surface)

- **`server/src/mcp/listMembers.js`** — `resolveListAvailability(listUri)`: pages `app.bsky.graph.getList` on the public AppView for member DIDs, then for each member resolves their PDS and lists their availability records, keeping the latest one scoped to *this* list whose `validUntil` hasn't passed. All PDS calls are timeout-guarded (`fetchWithTimeout`, 10s) and per-member failures are non-fatal (`Promise.allSettled` — a hung or erroring member's PDS skips that member instead of failing the whole resolution).
- **`server/src/mcp/availabilityOverlap.js`** — `bestCallSlots({ members, window, durationMinutes })`: expands each member's `pattern.weekly` into duration-aligned candidate slots across the requested date window, converting every candidate to a common **UTC grid** (Luxon `DateTime.fromObject` in the member's own timezone, then `.toUTC()`) before handing the flattened per-member slot lists to the existing `computeBestSlots` (`overlap.js`). Necessary because `computeBestSlots` only matches slot-key strings and has no timezone awareness of its own — two members "free at 14:00" in different zones are free at different absolute instants unless converted first. New server dependency: **luxon** (DST-safe timezone math).
- **`schedule_call` MCP tool** (`server/src/mcp/tools.js`) — no-auth-required booking flow: resolve `scope` → `resolveListAvailability` → `bestCallSlots` → coverage check → trust split → book. Coverage floor (`MIN_CALL_COVERAGE = 2`): fewer than 2 members with a record, or a top slot with fewer than 2 people free, returns `{ booked: false, fallback: 'create_poll', reason }` instead of booking — it signals the fallback, it does not create the poll itself. On a bookable slot, members with `trust: 'auto'` are auto-booked; everyone else (including any unrecognized or missing trust value) lands in `needsConfirm`, never silently committed. Reuses `generateIcs` (object-form, like every other call site) and best-effort `sendEmail` to any member record carrying an email (rare — email isn't a lexicon field). **No poll record is created anywhere on the success path** — that's the Phase-1 done criterion.

**Retrying `schedule_call` is safe only with an `idempotencyKey` (#166).** The tool books a real call and mails real people, and a request that succeeds here but whose response is lost — a timeout at 15s while the booking completed at 16s, a dropped connection, a container replaced mid-reply — is indistinguishable, from the caller's side, from one that never arrived. community-admin's `fire()` deliberately retries that case rather than recording it as "avails declined", which is right (a network failure recorded as a refusal would tell a community nobody could meet when nobody was asked) and which is exactly why no caller-side lock can fix it: the caller genuinely does not know. Only the callee can answer, by remembering. So a caller supplies a stable key (CA derives it from the proposal id), avails records the booking under it in `server/src/mcp/bookingLedger.js`, and a repeat returns that booking with `alreadyBooked: true` — a third answer, distinct from both "avails declined" and "we could not ask". Three details are load-bearing: the key is **caller-supplied, not derived from the request's shape**, because two genuinely different calls for the same group in the same window are legitimate and a natural key would silently collapse them; only **successful** bookings are remembered, since a `booked: false` coverage answer is a legitimate "ask again later"; and the ledger is written **before the invitations go out and awaited, not left to the 30-second flush**, so the one sliver no ledger closes (a crash between booking and recording) falls on the side of a missed invitation rather than a duplicate one. Without a key the old behaviour stands — a lost response books again — which is fine for a person asking once and not for anything automated. An in-process claim also refuses two overlapping calls on the same key; that guard stops at the process boundary, the durable ledger does not.

**`ca-community` scope has no whole-group path and cannot have one.** avails can enumerate a Bluesky list from the AppView; a community's roster is not in ATProto at all. So `schedule_call` requires `voterDids` for a `ca-community` scope and fails naming that argument rather than resolving zero members — which would be reported as "nobody has published availability" and send an organizer chasing a coverage problem that does not exist. It also requires the service credential, because there is no owner DID in a community id to compare a caller against; without that branch the list-owner check happens to reject too, but with a message about a list that isn't one. community-admin's call-proposal trigger already supplies the DIDs, since it counts the likers of the proposal post. Whole-community scheduling would need CA's `GET /api/members` (community-admin#55), which is not wired here.

**`ca-event` is readiness-only.** The service-authenticated `evaluate_availability_overlap` MCP operation accepts an exact event DID, eligible supporter DIDs, date window, duration, and threshold. It reads only matching, unexpired participant-owned records and returns aggregate record coverage, maximum shared overlap, and the top candidate slot. It imports no booking, email, ICS, poll, or list-enumeration code. `schedule_call` rejects `ca-event` explicitly because an event-participant grant does not authorize booking or invitations.

### Known Phase-1 limitations

- **DST spring-forward gap** — `availabilityOverlap.js`'s slot expander builds each candidate with Luxon `DateTime.fromObject` in the member's timezone. Luxon resolves a non-existent wall-clock time inside a spring-forward gap (e.g. 02:30 on a US DST-transition date) to `isValid: true` using the pre-transition offset, so a slot starting inside that ~1h gap gets a UTC key off by an hour. Narrow in practice (only the transition date, in a DST-observing zone, for a window straddling the gap) and same-zone overlap detection stays sound regardless. A real fix (explicit UTC-offset comparison) is a fast-follow, not done in Phase 1.
- **One-record-per-scope isn't atomic** — `POST /api/availability` lists the caller's existing records for the scope, then writes the replacement. Under concurrent POSTs for the same scope this list-then-write is a race; a rare duplicate record can result.
- **"Valid until" display uses the browser's local timezone** — the published-record list in `StandingAvailability.jsx` formats `validUntil` with `toLocaleDateString()`, but the write path anchors it at UTC midnight (`${date}T00:00:00Z`). A user in a UTC-negative offset (most of the Americas) can see a date one day earlier than the record's actual intent.
- ~~**Pre-existing, unrelated bug surfaced while building this feature — the MCP `schedule` tool's finalize path calls `generateIcs` positionally.**~~ **FIXED** (#105, `test/mcp-schedule-ics.test.js`). `generateIcs` (`server/src/lib/ical.js`) takes a single destructured options object; the MCP `schedule` tool passed it positionally, so `poll` destructured to `undefined` and the call threw on every finalize through that tool — after the record had already been written, leaving the poll finalized but the tool errored. All four call sites now use the object form. Left here rather than deleted because the shape of the failure is worth remembering: a positional call to a destructuring function fails at the first property read, not at the call, so it looked like bad data rather than a bad call.

## Meeting links (#19)

A finalized poll can carry a `meetingUrl` — a video call link, on the poll record beside `finalTime`. v1 is the manual half: paste any http(s) URL (Jitsi, Meet, Zoom). A Jitsi room needs no account and can simply be named, so `https://meet.jit.si/avails-<rkey>` works as a generated default. Zoom OAuth and Google Meet stay deferred; **Meet comes nearly free** once #7's server-side insert lands, as a `conferenceData` request on the same call.

**`normalizeMeetingUrl` (`server/src/lib/meetingUrl.js`) is a security boundary, not a formatter.** The value is user-supplied, stored in a world-readable record, rendered as an `href`, and written into an `.ics` — three consumers, each with its own way to be hurt by a hostile string, so the check lives in one place and every writer goes through it (the REST middleware and the MCP `schedule` tool both call it).

- **Scheme allowlist.** `javascript:` and `data:` parse perfectly well as URLs; without the allowlist each is a working XSS the moment the banner renders one. There is no sanitiser downstream.
- **CRLF rejected *before* parsing.** iCalendar is line-oriented and built on CRLF, so a newline in a property value can forge further properties. The order is load-bearing: WHATWG URL silently strips tabs and newlines, so checking the parsed `href` would launder a hostile string and report success.

**Three-way write semantics.** Omitted means "leave alone", a URL sets, an empty string clears (deleting the key rather than storing `''`). Collapsing omitted-and-cleared would let any client that predates the feature wipe the link on every finalize.

**In the `.ics`**, the link goes in `LOCATION` *and* the description. `LOCATION` is where Google, Outlook and Apple look for a join affordance; the description is what survives a client that renders none. `URL` stays the poll — that is the durable record of the decision, and it is what should still be useful after the meeting has passed. A `METHOD:CANCEL` carries no join link at all: a room on a meeting that is not happening invites someone to sit in it alone.

**Unfinalize clears it**, alongside `finalTime`/`finalDuration`/`openmeetEventSlug`/`googleEventId`. The link belongs to the meeting, not to the poll; leaving it behind would hand the next finalize a stale room from a decision that was reversed.

**Two places set it, and they are different routes on purpose.** At schedule time the link rides along on `PUT /:did/:rkey/finalize`, so the first invite already carries it. Afterwards it goes through **`PUT /:did/:rkey/meeting-link`** (`validateMeetingLink`, creator-only, 400 on a poll with no `finalTime`). Reusing finalize for the second case would work mechanically — it re-sends, and the frozen UID means calendars update in place — but would mail everyone an announcement of a scheduling they already received. "The meeting moved online" is a different message from "the meeting is booked", so it gets different copy, a different subject, and a body that leads with *the time has not changed*.

That route re-issues the invite rather than only writing the record, because a calendar entry is exactly where the link needs to land and an email carrying an `.ics` is the only channel to it. **An unchanged value writes nothing and sends nothing** — without that guard, opening the editor and closing it again would mail the whole group.

**Client:** `components/MeetingLinkField.jsx` is shared by both surfaces so validation, affordances and copy cannot drift. The Jitsi room (`https://meet.jit.si/avails-<rkey>`, deterministic from the rkey) is **offered, never pre-filled** — a room needs no account so suggesting one is nearly free, but assuming one presumes the meeting is online, and plenty of community meetings are in a room with chairs. On the finalized card, Join sits directly under the time in Confirmed Green (teal there would be a second brand voice inside a green card), with the host shown as a quiet non-underlined suffix and the full URL on the anchor. The field renders *below* the teal scheduling bar rather than inside it: white on Gather Teal measures 3.75:1, fine for that bar's large text and buttons, under AA for a field label and an error message.

## Client architecture

### Pages
- `Landing.jsx` — hero (unauthenticated) or My Polls + PollCreator (authenticated)
- `PollView.jsx` — main poll page: grid + responses + scheduling
- `StandingAvailability.jsx` — **`/standing`** — publish when you are generally free for a group, once, independent of any poll. Was `/availability` until 2026-08-06: every part of this product is availability (the grid, a response, the heatmap), so that path named the page with the one word that distinguished it from nothing, while saying nothing about what is actually different — that it outlives any single poll. Renamed before the feature was announced, so no shared link could break. `/availability` still redirects. Note the REST API `/api/availability` is unaffected and keeps its name.
- `About.jsx` — Citizen Infra ecosystem info
- `Privacy.jsx`, `Terms.jsx` — legal pages (required for Google OAuth consent screen)

### Key components
- `AvailGrid.jsx` — drag-to-paint availability grid. Rectangle selection, commit-on-pointerup, document-level listener. Heatmap from responses, hover tooltips, busy slots overlay. **Paginated** — max 7 dates visible with left/right arrows. Touch drag uses `pointermove` + `elementFromPoint()` (not `pointerenter`, which doesn't fire during touch). Tap-to-highlight in read-only mode uses `activeSlot` state + `activeSlotRef` ref (ref avoids stale closures in document listeners).
- `Logo.jsx` — shared 4x4 heatmap grid icon representing overlapping availability. Used in all page headers.
- `SchedulingGrid.jsx` — separate grid for creator scheduling mode. Shares the date page and participant filter with AvailGrid. Each vertical drag replaces one meeting block within a single day. The response draft stays in PollView while scheduling.
- `GuestModal.jsx` — "Continue as guest" dialog: name + optional email. Shown when anonymous user clicks Save after painting.
- `PollCreator.jsx` — single-page poll creation form
- `ResponsePanel.jsx` — sidebar with participant list, bidirectional hover/tap sync with grid. Available names get green checkmark, unavailable dimmed on slot hover/tap.

### Design system
- Warm off-white background: `#faf9f6`
- Teal accent: `#0d9488` (buttons, links, interactive elements)
- Text hierarchy: `#1a1a1a` (headings), `#6b6560` (body), `#a09a94` (muted)
- Borders: `#e8e5df`
- Font: Geist Variable (via @fontsource-variable/geist)
- shadcn/ui components in `client/src/components/ui/`

## MCP endpoint

Embedded `POST /mcp` JSON-RPC endpoint with ATProto OAuth (Smoke Signal pattern).

`GET /mcp` returns **405** with `Allow: POST, DELETE`. A client may GET the endpoint to open a server-to-client SSE stream, and the Streamable HTTP spec allows only two answers: `Content-Type: text/event-stream`, or 405 to say there is no stream here. Avails never initiates messages, so 405 is the accurate one. Without that route the request fell through to the SPA fallback and returned `200 text/html`, which is neither — a client reads that as a stream that opened and closed instantly, and reconnects forever (#164).

Twelve tools:

| Tool | Auth | Description |
|------|------|-------------|
| `get_poll` | No | Poll details + responses + best slots ranked by overlap |
| `list_polls` | No | List by community and/or status |
| `list_communities` | No | All communities with named topics |
| `create_poll` | Yes | Create scheduling poll |
| `list_my_polls` | Yes | User's polls from PDS |
| `update_poll` | Yes | Update one of the user's open polls |
| `delete_poll` | Yes | Delete one of the user's polls |
| `schedule` | Yes | Set time, close poll, send invites |
| `share_poll` | Yes | Post to Telegram channel or group topic |
| `publish_to_community_feed` | Yes | Publish or unpublish a poll on its community dashboard |
| `evaluate_availability_overlap` | Service | Read-only event-scoped overlap evaluation |
| `schedule_call` | Yes (owner or service) | Book a call from members' standing availability — no poll. Resolves a Bluesky-list scope → members' records → best UTC overlap; coverage fallback to a poll + trust split. Takes an optional `idempotencyKey` so a retry returns the first booking rather than making a second. |

### OAuth

Website logout ends only the browser session. The Account dialog lists the
signed-in user's assistant links via `GET /api/auth/assistants`. Disconnecting
one with `DELETE /api/auth/assistants/:id` keeps its registration and removes
its account link and refresh verifier. The server changes the grant generation
under the same lock used for exchange and renewal, then saves the client map
before confirming. Earlier consent flows, codes and access tokens cannot
restore access after a reconnect. This relies on one server process owning
the persisted map.

Standard OAuth 2.0 discovery (RFC 9728 + 8414) with PKCE S256 — Claude Code handles auth automatically. Granular ATProto scopes: `repo:chat.avails.scheduling.poll`, `repo:chat.avails.scheduling.response`, and `repo:chat.avails.scheduling.availability`.

MCP OAuth flow piggybacks on the web UI's ATProto OAuth — `/api/auth/callback` detects MCP flows via `beginMcpCallback()`, then `tryMcpCallback()` (both exported from `mcp/oauth.js`) issues the code and the route redirects to the MCP client instead of the homepage. **The `state` in the callback URL is not ours:** the ATProto SDK generates it and stores the state we passed as `appState` under it. Detection must use that `appState`, and MCP ones start with `mcp:` so an expired flow never becomes a web sign-in. Test this route with the real SDK (`test/mcp-callback-route.test.js`); a mocked client that echoes our state back hides the difference.

The client-metadata route is versioned — `repo:chat.avails.scheduling.availability` bumped it from `/api/auth/client-metadata-v3.json` to `-v4.json` — because ATProto caches OAuth grants per `client_id` and never re-prompts an existing user for an upgraded scope set (#49); rotating the URL is the only way to force fresh consent for added access. Removing the OpenMeet scope in #186 kept v4 because new requests can safely ask for less access without re-consent or an identity rotation.

**DEPLOY-ORDERING caveat:** Railway redeploys on a push **and** on an env-var change, so a naive rotation deploys twice and breaks sign-in in the gap — either direction. Env pointing at a `-v4.json` route the old code doesn't serve yet, or new code that's dropped `-v3.json` while env still points there: both are a real outage for the length of a build, not a blip. Note the env var can't literally travel "in the same push" — it isn't in the repo.

**Use `skip_deploys`.** Stage the env var *without* triggering a redeploy, then let the merge's build be the only deploy. A running container keeps the env it started with, so production stays on self-consistent old-code + old-env until the new container comes up with new-code + new-env **together**. There's no gap because there's no intermediate deploy.

```
1. Stage the env — explicitly no redeploy:
     MCP: set_variables({ATPROTO_CLIENT_ID: "https://<host>/api/auth/client-metadata-vN.json"}, skip_deploys: true)
     CLI: railway variables --set ATPROTO_CLIENT_ID=<...>-vN.json --skip-deploys
2. Confirm nothing deployed — list_deployments, newest entry must be unchanged.
   (If skip_deploys silently didn't hold, prod is now old-code + new-env = sign-in down. Check, don't assume.)
3. Merge the PR that renames the route. That build is the only deploy.
4. Verify: the -vN.json route 200s AND its client_id field equals the env var exactly
   (ATProto requires client_id == the URL it's served from).
5. POST /api/admin/clear-sessions?key=SESSION_SECRET
```

Verified on the v3→v4 rotation (2026-07-17): **zero sign-in downtime**. Step 5 clears existing users' cached pre-upgrade grants so they re-consent on next sign-in (#49) — the rotation only forces re-consent for *new* sign-ins, while stored server-side sessions keep old grants that lack the new scope.

Boots used to log `Failed to restore OAuth session … invalid_client_metadata` about half the time after a rotation, which read as the rotation having failed when it hadn't. That was the startup race, and the startup restore is gone (#117), so the line should no longer appear at all. If it does, it is coming from a request path and is worth investigating rather than dismissing.

### Admin endpoint

`POST /api/admin/clear-sessions?key=SESSION_SECRET` — clears all OAuth + app sessions. Needed when scopes change (ATProto doesn't re-prompt for upgraded scopes on an existing grant).

### share_poll — topic resolution

`share_poll` posts to a community's Telegram channel or group topic. The `topic` param resolves in order:
1. **Named topic from community config** — use topic names from `groups.json` (e.g., `topic: "events"`, `topic: "links"`)
2. **Numeric thread ID** — pass raw Telegram thread ID (e.g., `topic: "902"`)
3. **Omitted** — posts to the community's output channel

**Always prefer named topics over numeric IDs.** The community config has these topics:

| Community | Topics |
|-----------|--------|
| scenius | links, memes, events, ai-tools-library |
| cibc | news, resources, events |
| nsrt | links, events |

## Poll sharing

The poll index stores the slug alongside the DID and record key. Startup rebuilds the reverse lookup and assigns missing slugs to older entries. These aliases depend on the same persisted volume and periodic flush as the rest of the index. The slug survives title edits and is removed with the index entry. It is public, never an authorization credential.

Both poll paths serve the same HTML metadata. The client resolves `/p/:slug` through `GET /api/polls/by-slug/:slug` and uses the existing record routes for reads and writes. MCP creation and sharing prefer the alias. Email and ICS links retain the record path.

The metadata handler coalesces public record reads for 60 seconds. Indexed records with a CID receive a versioned `/p/:slug/og.png` link. Rendering runs on image requests only, with up to 64 rendered PNGs cached by slug and CID. The static homepage artwork also serves as the fallback.

## Known architectural debts

- ~~**Response storage coupled to creator session** (#42)~~ — RESOLVED (Stage 1) by the service identity: new responses write to avails' own repo, reads merge creator+service (see [Service identity](#service-identity)). Remaining: Stage 2 (authenticated respondents own their responses in their own PDS) and private-scope responses.
- **OAuth scope upgrades don't re-prompt** (#49) — ATProto OAuth caches grants, so adding a future scope may require a versioned client metadata URL. Scope removal for #186 deliberately kept the existing client ID: no re-consent is needed to request less access.
- ~~**No persistent availability** (#47)~~ — RESOLVED by the standing-availability feature (`chat.avails.scheduling.availability` — see [Standing availability](#standing-availability)). Participants publish availability once per group; `schedule_call` books from it directly. Both scope kinds resolve; `ca-community` requires the caller to supply `voterDids`.
- **Self-service community connection** (#44) — users can't connect their own Telegram groups; blocked by community-admin.

## Related Projects

- **my-community** (`../my-community/`) — has avails poll banners in participation feed (store/avails.js + AvailsBanner.jsx)
- **navidrome-jam** (`../navidrome-jam/`) — reference for Express + Railway + volume persistence patterns
- **community-admin** (`../community-admin/`) — parent ecosystem


## Private poll contacts

The server accepts optional email at poll or response creation. Public writes and public projections strip email fields, including on ordinary record rewrites. The public poll key is the creator DID plus record key. Response contact references add the repository role (creator or service) and response key. Notification lookup requires an exact poll URI and a current response. It ignores browser-supplied recipient lists and prefers the private entry over legacy email. Slot edits cannot replace a stored address. Service edits and deletions must match the poll URI.

`lib/pollContacts.js` uses a SHA-256 filename over the poll identity and AES-256-GCM with a fresh nonce per write. Authenticated data binds the format version and poll identity. The store serializes changes per poll in a single process. It syncs a mode-0600 staging file, renames it and syncs the containing directory. It never overwrites an unreadable file with an empty map. There is no distributed transaction with the PDS. Contacts are saved after the public write succeeds. If storage fails, keep the vote and tell the user, without a public fallback.

Open poll files expire 180 days after the first stored contact. Finalizing sets expiry to 30 days after the meeting or finalization, whichever is later. Reopening resets the 180-day window. Reads check expiry, and startup and daily sweeps remove expired files. A guest deletion removes its contact after the response deletion. Deleting a poll removes its contact file after the record deletion. Copies in backups and already published legacy records have separate lifecycles.

An organizer notification uses a durable claim before sending. This favors at most one attempt over retrying an ambiguous delivery. Claiming clears the private organizer address. Calendar invites, meeting-link changes and cancellations resolve participant addresses only on the server. Mail provider acceptance does not establish inbox delivery. These rules apply to scheduling polls. Standing availability and direct bookings have separate flows.

A release requires the dedicated secret and mounted volume before enabling private mail. For a restore, use the matching key and volume snapshot, verify expiry and deletion state, and test with synthetic contacts before enabling delivery. A rollback must keep email collection disabled on builds that write addresses publicly. Never log addresses, keys, decrypted files or raw provider errors.
