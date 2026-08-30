# MagentiQA - Verification Management Platform

MagentiQA is a lightweight, self-hosted verification (test) management system designed
around **ISO 13485 / FDA 21 CFR Part 820** design-control workflows. It tracks
verification definitions, runs them against product versions, records electronically
signed executions with evidence, and produces audit-ready PDF reports.

Everything runs locally with **zero external services** - fonts included are
self-hosted, the only storage is a single SQLite file on disk plus regular
folders for uploaded files, and the browser never calls out to a CDN.

## Demo

![Recording step results and signing off an execution in MagentiQA](docs/img/demo-preview.gif)

*Recording a verification step by step, then applying an electronic signature - the
version's coverage updates the moment the execution is signed.*

The full five-minute walkthrough - no narration, so the map below is where to jump:

<video src="https://github.com/user-attachments/assets/3a83fcd6-22cd-47c8-abe7-8521025cb64f" controls></video>

▶ No player above? **[Watch it on GitHub instead](https://github.com/AmitShirazi1/MagentiQA/blob/main/magentiqa_demo.mp4)**
(the original 1080p file, 49 MB).

| Time | What you're looking at |
|------|------------------------|
| ~0:00 | **Dashboard** - release-readiness gauge, "continue where you left off", and every verification with its live status |
| ~0:40 | **Projects → versions** - a version card with its unit counts and one-click PDF / Google Drive actions |
| ~1:00 | **The report** - the generated PDF: summary statistics, every test's steps, and "Verified By" signature blocks |
| ~1:40 | **Executing a verification** - per-step Pass / Fail / Blocked, evidence upload, then *Review & Sign*; the version's tiles update the moment it is signed |
| ~2:00 | **Verification library** - 170 definitions with search and per-column filters, plus a new definition linked straight to a version |
| ~3:05 | **Compare** - two verifications, or two whole versions, side by side with word-level diffs you can edit in place |
| ~3:50 | **Import** - pulling verifications in from Google Drive, `.docx` or `.md` |
| ~4:00 | **Governance** - approvals, the immutable audit trail, the PDF archive, users & roles, one-click backups |

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Create the demo user + sample data (safe to re-run; skips existing records)
npm run seed

# 3. Start the server
npm start
```

Open **http://localhost:3000** and log in with:
- Username: `sysadmin`
- Password: `admin123`

> **New to the app?** See **[USER_GUIDE.md](USER_GUIDE.md)** for a step-by-step,
> feature-by-feature walkthrough written for first-time users. This README is the
> technical/operator reference.

## Docker deployment (share it on your network)

Run MagentiQA in a container so anyone on the same LAN can use it while the host
PC is on - no Node install needed on the client machines. The image bundles Node 20
and Chromium (for PDF reports); the database, evidence/PDFs, backups and `.env`
stay on the host via bind-mounts, so nothing is lost across rebuilds.

```bash
# 1. First run only, if there's no database yet: create the demo user + sample data
docker compose run --rm magentiqa node scripts/seed.js

# 2. Build and start in the background
docker compose up -d --build

# 3. Follow logs / stop
docker compose logs -f
docker compose down
```

The container publishes host port **80**, the default HTTP port, so no port number
is needed in the URL. Open **http://magentiqa.local** (see
[Friendly name](#friendly-name-magentiqalocal) below) or **http://172.16.16.60**
(this host's LAN IP - confirm anytime with `hostname -I`). Log in with
`sysadmin` / `admin123`.

Notes:
- **Port already in use?** If something else on the host serves port `80`, or you
  are also running `npm start` (which listens on `3000`), stop it first or remap
  the host side of the compose mapping (e.g. `"8080:3000"`).
- **Firewall.** Other machines can connect only if the host firewall allows
  inbound HTTP and mDNS (e.g. `sudo ufw allow 80/tcp && sudo ufw allow 5353/udp`).
- **Secrets.** Keep `SIGNATURE_SECRET` in `.env` stable - changing it invalidates
  every existing electronic signature. `.env` is mounted read-only.
- **After code changes**, re-run `docker compose up -d --build` to rebuild.
- **Changing the port?** Adjust the host side of the compose mapping (e.g.
  `"8080:3000"`) rather than `PORT` in `.env` - the right-hand side is the
  container's listen port and must agree with `PORT`.
- **Keep it private to the host** instead of the LAN by changing the port mapping
  to `"127.0.0.1:80:3000"`.

### Friendly name (magentiqa.local)

So users don't have to remember an IP, the host advertises itself on the local
network as **`magentiqa.local`** over mDNS. Run once on the host (needs root):

```bash
sudo sh scripts/setup-dns.sh              # or: sudo NAME=qa sh scripts/setup-dns.sh
```

The script sets the published name in `/etc/avahi/avahi-daemon.conf`
(`[server] host-name=`) and restarts `avahi-daemon`. It is idempotent, and re-running
it with a different `NAME` retargets the name. Also set `PUBLIC_URL=http://magentiqa.local`
in `.env` so invite links use the name.

- **No client setup.** Windows 10+, macOS and Linux resolve `.local` names
  natively; nothing is installed on the users' PCs.
- **Survives IP changes.** avahi answers with the host's current address, so DHCP
  renewals or switching between Ethernet and Wi-Fi don't break the name.
- **Same subnet only.** mDNS is not routed between VLANs/subnets. For a name that
  works network-wide, add an `A` record for `172.16.16.60` on the router or
  internal DNS server instead, and point `PUBLIC_URL` at that name.
- The system hostname is unchanged - only the mDNS-published name. Note this
  replaces the machine's previous `.local` name (`magentiq.local`).
- Users should type `http://magentiqa.local`; some browsers otherwise treat a bare
  `.local` name as a search term.

## Core Concepts & Data Model

```
Project ──< Version ──< VersionTest >── TestDefinition ──< TestStep
                            │                   └──< Setup   (setup-tracked tests only)
                            ├──< Execution ──< StepResult
                            │        ├──< Signature   (HMAC-signed e-signature)
                            │        └──< Evidence    (uploaded files)
                            ├──< Approval
                            └──< PdfArchive  (permanent history of generated/exported PDF reports)
User ──< Invite   (admin-issued, single-use, expiring sign-up token)
AuditLog  (immutable trail of every CREATE/UPDATE/DELETE/RESET/EXECUTE/APPROVE/SIGN/IMPORT/EXPORT)
```

| Entity | Meaning |
|--------|---------|
| **Project** | A product under verification (e.g. "Main Product"). Has a type (`US_SOFTWARE`, `EU_SOFTWARE`, `IMAGE_VERSION`, `INTERNAL_TOOL`). |
| **Version** | A release of a project (e.g. `v1.0.0`). New versions automatically inherit the previous version's test list (reset to `NOT_STARTED`) and its `defaultSetup` - a free-text description of the standard test environment/configuration (Markdown-style `#`…`######` headings are rendered in the app panel and the report), editable per version and printed as the opening page of the verification report. The first version of a project falls back to a standard setup template. |
| **TestDefinition** | A reusable verification ("Verifications Library"): title, auto-assigned ID (`VT-0001`…), tags, description, preconditions, configuration, and ordered steps. **Identity is the Test ID alone** - it is unique by construction and never changes, so two definitions may freely share a title, a tag set, or both; nothing is deduplicated by name. A definition belongs to **at most one project**, and may be linked to any number of that project's versions - linking it to a version of a second project is rejected (409). Has a `type`: **`STANDARD`** (the default) or **`SETUP_TRACKED`** (additionally owns a dynamic setups table - see Setup). For standard verifications it also accrues a rolling **average execution time** (`avgExecutionMs`, over `execTimeSamples` signed runs) - background data for a future "estimated time remaining" metric. Because it lives on the shared definition, the average is inherited automatically by every version that reuses the verification. |
| **Setup** | One condition/configuration a **setup-tracked** verification must be performed under (e.g. a hardware wiring combination). Carries a serial id (`TEST-HW-001`) and its descriptive columns (Setup Details + any extra columns) as `data`. Its `status` (the pass/fail verdict) and `testerName` (who signed it) are recorded outcomes, **not** part of `data` - set when a setup is run & signed (or seeded from the imported spreadsheet) and re-created as the `Status` / `Tester Name` columns on export. Each setup also keeps its **own** rolling average execution time (`avgExecutionMs` / `execTimeSamples`, likewise excluded from `data`), so a setup-tracked verification tracks a separate average per setup. Coverage ("7/10 setups passed") is shown per definition (baseline) and per version (from executions tagged with a `setupId`). Because a report falls back to the baseline for a setup with no run in that version, **duplicating** a verification copies each setup's identity and `data` but never its `status`/`testerName` - the copy has been run nowhere, and inheriting the original's verdicts would present them as the new version's results. |
| **VersionTest** | Links a test definition to a version - only ever to versions of the definition's single project (see TestDefinition). Its stored `status` is the last **signed** outcome (`NOT_STARTED`, `PASSED`, `FAILED`, or - for setup-tracked - `IN_PROGRESS`/`PARTIAL` rolled up across setups); its rolled-up badge can read `BLOCKED`/`IN_PROGRESS` from an active shared draft (see ExecutionDraft). Also carries the workflow state (`DRAFT`, `IN_REVIEW`, `APPROVED`). **Version-view statistics count *units*, not verifications**: a standard verification is one unit and **each setup of a setup-tracked verification is a unit** (`lib/rollup.js` → `versionTestUnits`/`versionUnitStats`), so the KPI cards, Execution Progress bar and coverage all count setups individually and agree on their totals. Unit buckets are Passed / Failed / Blocked / In Progress / N/A / Not Started - there is no `PARTIAL` at the unit level, and `NOT_APPLICABLE` is a terminal verdict that counts toward coverage. |
| **Execution** | One run of a version-test: overall result, per-step results, SW version/build, environment, summary, deviations, and `durationMs` - the wall-clock on-screen time the run took (banked across leave/continue, this setup only), folded into the unit's average execution time on sign. Automatically e-signed as `EXECUTED` by the executor. |
| **ExecutionDraft** | Autosaved, **unsigned** working state for a run (step results + summary/deviations, plus `accumulatedMs` - the on-screen time banked so far) before Review & Sign. **Shared** per `(versionTest, setup)`: any user can open and continue one, and whoever signs becomes the recorded performer - the row's `userId` is only the last editor. Drafts never become part of the signed record (no execution, no PDF report entry, no audit log), but the live version view and coverage read them to show `IN_PROGRESS`/`BLOCKED`. Cleared automatically once the run is signed. |
| **Signature** | FDA 21 CFR Part 11-style electronic signature (`EXECUTED` / `REVIEWED` / `APPROVED`). **Scheme v2** (current): HMAC-SHA256 over `userId:entityId:timestamp:meaning` **plus a SHA-256 digest of the signed content** (the execution's result fields and step results), so editing a signed record after the fact is detected by verify - not just edits to the signature row. Signs an **execution** (the per-verification "Verified By", auto-created on Review & Sign) or a **version** (the report's "Approved By"; version signatures carry no content digest since version state legitimately evolves after sign-off). Legacy scheme-1 rows still verify. |
| **Evidence** | Files (screenshots, logs, videos, PDFs) attached to an execution; stored under `storage/evidence/<executionId>/`. Paths are persisted **relative to `storage/`**, so the installation can move (backup restore, native ↔ Docker) without orphaning files; legacy absolute paths are migrated at startup. |
| **PdfArchive** | A permanent record of one generated/exported PDF verification report - unlike `storage/pdfs/`, which is overwritten by the next regeneration, every archived copy is kept forever, browsable on the **Verifications Archive** page by project, version and date. Created automatically (`source: 'export'`) when a report is uploaded to Google Drive, or manually (`source: 'manual'`) via the page's **Create PDF**, without involving Drive. Any entry can later be pushed to Drive via **Export to Drive** (same replace-the-destination-folder behavior as a normal Drive export). Deleting an entry is restricted to ADMIN/APPROVER. |
| **Approval** | A **version-level** sign-off request (`scope: 'VERSION'`). Requested manually, or automatically once the version reaches 100% **unit** coverage (every execution unit has a terminal verdict - Passed/Failed/N&#8288;/&#8288;A - so every setup of a setup-tracked verification must have a verdict). An ADMIN/APPROVER resolving it as `APPROVED` writes the version's `APPROVED` signature (the report's "Approved By"); regressing below 100% withdraws an auto-request. Coverage is re-evaluated after **every** change that can move it - signing, resetting or deleting a run, and adding or removing a verification (link, unlink, definition delete, import) - so a pending auto-request never outlives the scope it was raised for. A manually requested approval is never auto-touched. (Legacy per-version-test approvals are still supported.) |
| **User** | An account: `name`, `username`, bcrypt `passwordHash`, `role` (ADMIN/APPROVER/QA_ENGINEER), and `active` (deactivated accounts can't log in but keep their signatures & history). |
| **Invite** | An admin-issued, single-use, 7-day-expiring token carrying the new account's name/username/role. The invitee opens the link and sets a password to activate it. |
| **AuditLog** | Immutable record of every verification-relevant event **and user-lifecycle change** (invite, account creation, role change, (de)activation, password change/reset) with user, timestamp, IP, and before/after diff. Logins and password values are never recorded. Rows store raw IDs; `GET /api/audit` resolves them to names on read (see `lib/auditContext.js`) so the Audit Trail page can name records and link to them. An import additionally records `importedIntoVersionId` - the version it targeted - and, when it wrote onto an existing definition, that definition as its `before` snapshot. |

## Application Structure

```
server.js               Express bootstrap: .env loading, config warnings, sessions,
                        static files, routes, graceful shutdown (SIGTERM/SIGINT)
lib/
  env.js                Minimal .env loader (no dependency)
  db.js                 SQLite data layer (better-sqlite3) - collection-style API,
                        cached prepared statements, UNIQUE-index backstops
  session-store.js      SQLite-backed express-session store (logins survive restarts)
  auth.js               Session auth, bcrypt password hashing, role helpers, role migration
  audit.js              Audit-trail writer (verification-relevant events + user-lifecycle changes; never logins or passwords)
  auditContext.js       Audit-trail reader: resolves an entry's actor, subject and
                        surrounding project/version/verification/setup to names +
                        link IDs, and labels every ID in its payload (read-only)
  signature.js          HMAC-SHA256 electronic signatures (sign / verify, content-binding scheme v2)
  approvals.js          Version sign-off auto-request/withdraw at 100% unit coverage
  versions.js           Version workflow state: which states are frozen, and the
                        message refusing an addition to a frozen version
  rollup.js             Status rollups: setup rollup, draft overrides, unit stats/coverage
  cascade.js            Cascade deletes/resets - whole version-test or a single
                        setup unit (evidence files unlinked only after commit)
  storage.js            Storage-relative path handling for evidence (+ legacy-path migration)
  cleanup.js            Startup + daily sweeps: orphan evidence files, dangling
                        version-test links, duplicate setup ids, orphan drafts
  pdf.js                Verification report generator (Puppeteer → PDF, HTML
                        fallback) - cover with the embedded Magentiq Eye logo,
                        summary stats, results overview, the version's default
                        setup page, then per-verification detail grouped under
                        nested tag headlines (first tag = level 1, mirroring the
                        Drive folder tree) and alphabetical by title within a
                        group. Each detail carries per-step notes, the execution's
                        summary + deviations/comments, and its evidence (images
                        embedded inline, other files listed); setup-tracked ones
                        add a per-setup breakdown repeating those for each setup
  setups.js             Shared replace-on-save persistence for a tracked test's
                        setups (preserves per-setup execution-time averages);
                        also defines the standard version setup template
  backup.js             Full snapshot (consistent DB + storage + all code) → backups/*.zip
  google.js             Drive/Docs client (OAuth, list, download, upload, clear-to-trashcan)
  pdfArchive.js         Copies a generated report into storage/pdf-archive/ and
                        records it as a permanent, browsable pdfArchives row
                        (Verifications Archive) - never overwritten, unlike storage/pdfs/
  verification-doc.js          Clean .docx template generator (inverse of parsers/docx.js)
  verification-tracker-xlsx.js Clean .xlsx tracker generator (inverse of parsers/xlsx.js)
  templates/
    verification-template.docx Styling skeleton reused when generating .docx
  parsers/
    docx.js             .docx test importer (mammoth → table extraction)
    gdoc.js             Native Google Doc importer (Docs API JSON → same shape)
    markdown.js         .md test importer (front-matter + ## sections + step tables)
    xlsx.js             .xlsx "test tracker" importer (jszip → dynamic setups table;
                        converts date cells, fails loudly on unrecognized headers)
    tracker-link.js     Names a docx ↔ its "… test tracker.xlsx" for import pairing
routes/
  auth.js               POST /api/auth/{login,logout}, GET /api/auth/me, invite accept,
                        self password change, login throttling, session regeneration
  projects.js           Projects & versions CRUD (+ test inheritance, cascade delete)
  tests.js              Test definitions CRUD + version-test linking
  executions.js         Executions, step results, signatures, evidence upload, CI webhook
  google.js             Drive OAuth + sync (import), report upload, version export to Drive
  pdfArchive.js         Verifications Archive: list/generate/export-to-drive/download/delete
                        archived PDF reports
  misc.js               Import (.docx/.md/.xlsx), PDF/JSON exports, backups, audit, users
                        (incl. invites, deactivation, password reset), approvals,
                        dashboard stats
public/                 Single-page app (vanilla JS, no build step)
  index.html            Shell: login screen, app grid (top bar / collapsible sidebar /
                        content), page containers, modal, toasts
  favicon.png           Browser-tab icon (the magenta "QA" mark)
  css/app.css           The SPA's stylesheet (light + dark themes)
  fonts/                Self-hosted Inter + IBM Plex Mono (no CDN request)
  img/                  Static brand assets (magentiq-logo.png - the MagentiQA wordmark, used
                        in the top bar/login card; magentiq-eye-logo.png - the PDF cover logo)
  js/api.js             Fetch wrapper for all API calls (central 401 handling)
  js/app.js             Bootstrap, auth, History-API navigation (Back/Forward and a
                        hand-edited hash both work), per-page view state pushed into
                        the URL (syncUrlParams), the link helpers every navigating
                        control uses (navHref/navParams/navLink/navGo/navAux - see
                        below), global search + keyboard shortcuts
  js/ui.js              Shared UI helpers (toast, modal with focus trap/restore and
                        Enter-to-confirm, shortcut reference, badges, sortable
                        headers, theming, sidebar collapse, escaping)
  js/textdiff.js        Dependency-free diff engine, pure and DOM-free. Two
                        aligners: diffAlign for SEQUENCES (steps, setup rows -
                        LCS anchors, then similarity, then moves) and
                        diffAlignSets for SETS (a version's verifications -
                        identity, then exact keys, then a global best-first
                        assignment). Plus word-level diff for highlighting what
                        changed inside a value
  js/testmatch.js       Which of two versions' verifications are the same work:
                        the field weighting, IDF word weights and guards that
                        feed diffAlignSets, plus the candidate ranking behind
                        the "Pair with…" picker. Pure, and tested by npm test
  js/pages/*.js         One file per page: dashboard, projects, tests, compare,
                        compareVersions, trackers, import, pdfArchive
                        (Verifications Archive), approvals, audit, admin
scripts/
  seed.js               Demo user + CI service account + sample project/version
  backup.js             CLI wrapper around lib/backup.js (npm run backup)
  test-diff.js          Tests for textdiff.js + testmatch.js (npm test, Node's
                        own runner - no dev dependency)
  setup-dns.sh          Publish the host as magentiqa.local over mDNS (run once, as root)
data/
  magentiqa.db          THE database (SQLite, WAL mode)
  legacy-json/          Pre-migration JSON files, kept as a backup
storage/
  evidence/             Uploaded evidence files (per execution)
  pdfs/                 Generated verification reports (one file per version,
                        overwritten by every regeneration)
  pdf-archive/          Permanent history of generated/exported PDF reports
                        (Verifications Archive), one uniquely-named copy per entry under
                        <projectId>/<versionId>/
  imports/              Transient upload staging (cleaned after parsing)
backups/                Backup archives (magentiqa-backup_<timestamp>.zip)
docs/img/               README media (the demo preview GIF)
magentiqa_demo.mp4      The 5-minute walkthrough linked from Demo above
Dockerfile              Container image (Node 20 + Chromium; builds better-sqlite3)
docker-compose.yml      Deployment: port publish + data/storage/backups/.env bind-mounts
.dockerignore           Excludes node_modules, runtime data and secrets from the image
```

### Navigating controls are links

Every control that points at another page is a real `<a href>`, so the browser's own
ways of opening one work - Ctrl/⌘-click, middle-click, "Open link in new tab", copy
address. The pattern is one href plus one handler, both built from the same target:

```html
<a href="${navHref('version-detail', params)}"
   onclick="return navLink(event,'version-detail',${navParams(params)})">1.20.0</a>
```

`navHref` is `hashFor()` HTML-escaped; `navParams` is the same params as a JSON
literal for the attribute. `navLink` returns `false` for a plain click - after
`navigate()` has taken it, guards included - and `true` for a modified one, handing
it back to the browser untouched. Returning `false` there is exactly what breaks
"open in a new tab", which is why the check comes first (`navBrowserClick`).

Three deliberate exceptions:

- **Click regions** - a card or table row, which contain their own buttons and so
  cannot be wrapped in an anchor - keep their handler and call `navGo` (plus
  `navAux` on `onauxclick` for the middle button), which opens the second tab
  itself. An anchor inside such a region needs `event.stopPropagation()` on **both**
  `onclick` and `onauxclick`, or the region opens a second tab of its own.
- **Targets only known at click time** - "Open in version view" (carries the live
  filter) and the library's bulk **Compare** (carries the ticked pair) - have no
  fixed href, so they use `navGo`/`navAux` too.
- **Buttons stay buttons** when they act on the screen in front of you: Save, the
  filters, dialog submits, and the back/breadcrumb links, whose purpose is to leave
  a place rather than to point at one.

`emptyState`'s action takes either an `onclick` (a thing to do) or a `page`/`params`
(a place to go, rendered as a link).

## Storage

All structured data lives in **`data/magentiqa.db`** - a single SQLite database
(WAL journal mode, `synchronous = NORMAL`). Each collection is a table of
`(id, json data)` with expression indexes on the hot lookup keys
(`versionTestId`, `executionId`, `entity`, `createdAt`, …), so executions and
audit logs can grow into the millions of rows without performance loss - filtering,
sorting and pagination all run inside SQLite instead of loading whole files into memory.

> **History:** earlier versions stored each collection as one big JSON file in
> `data/*.json` and rewrote the entire file on every change. On first start after
> the upgrade, those files are imported automatically and moved to
> `data/legacy-json/` as a backup. No action needed.

Binary files (evidence, PDFs) stay as plain files under `storage/`; evidence
paths are stored relative to `storage/`, so a restored or relocated install
(including native ↔ Docker) keeps every file reachable. Raw import uploads are
staged under `storage/imports/` only while being parsed, then deleted. A
housekeeping sweep runs at startup and daily: evidence files that no database
record references (interrupted uploads, externally deleted records) are removed
after a one-hour grace period, and in-progress drafts that belong to no
executable unit (a setup renamed or removed since) are dropped - they could never
be signed, and their step marks would otherwise keep reading as live work.

### Backup ("bullet-proofing" the data)

A backup is a single timestamped **zip image** of the whole application, written
to the `backups/` folder. It contains everything needed to restore an old state
after a bad code change or a user mistake (e.g. a deleted project):

- **`data/magentiqa.db`** - a consistent SQLite snapshot taken via the
  online-backup API, so it is safe even while the server is running (pending WAL
  writes are folded in; no separate `-wal`/`-shm` files needed).
- **`storage/`** - all uploaded evidence, generated PDFs and import sources.
- **All application code** - `lib/`, `routes/`, `public/`, `scripts/`,
  `server.js`, `package.json`, `.env`, docs, etc. (`node_modules/`, `backups/`
  and `.git/` are excluded - reproducible or irrelevant).
- **`BACKUP-MANIFEST.json`** - created-at, author, Node/platform and table row
  counts for a quick sanity check of what's inside.

**Two ways to create one - both produce an identical archive:**

```bash
npm run backup          # CLI
```

or, in the app, **Admin → Backup & Restore → Create Backup** (ADMIN role only).
Existing backups are listed there with their size/date and a **Download** link.

**Filename format:** `magentiqa-backup_YYYY-MM-dd_HH-mm.zip`. You may add an
optional label that is inserted after `magentiqa-backup` and before the
timestamp - e.g. label `updated` → `magentiqa-backup-updated_YYYY-MM-dd_HH-mm.zip`.
Labels may contain **lowercase letters, digits, `-` and `_` only** (no spaces,
capitals or other characters); invalid labels are rejected. Same-minute backups
get a numeric suffix so nothing is ever overwritten.

**To restore:** unzip the archive into a folder, run `npm install`, then
`npm start`. **Use a backup instead of copying folders by hand.**

## HTTP API Overview

All routes are under `/api` and require a session cookie (log in first), except
`/api/auth/*` and the CI webhook.

| Area | Endpoints |
|------|-----------|
| Auth | `POST /auth/login` (throttled: 5 failures per 15 min per IP+username) · `POST /auth/logout` · `GET /auth/me` · `GET /auth/invite/:token` · `POST /auth/invite/:token/accept` (set password, activate) · `POST /auth/password` (self-service change) |
| Projects | `GET/POST /projects` · `GET/PUT/DELETE /projects/:id` (PUT writes only name/type/description/status/gitRepo/gitBranch; DELETE is ADMIN, cascade) |
| Versions | `GET/POST /projects/:pid/versions` · `GET/PUT /projects/:pid/versions/:vid` (PUT writes only name/status/defaultSetup) · `DELETE /projects/:pid/versions/:vid` (ADMIN, cascade) |
| Tests | `GET/POST /tests` (GET filters: `search`, `path`, `tag`, `type`, plus `projectId`/`versionId` to keep only definitions linked to that project/version - `versionId` wins if both are sent; every definition comes back with a `links` array of the `{projectId, projectName, versionId, versionName, versionStatus}` pairs it is linked to, grouped by project, newest version first) · `GET/PUT /tests/:id` (PUT writes only the definition's own fields - `testId`/`type`/averages are server-managed; editing the **steps/expected results** auto-resets that verification to `NOT_STARTED` in every open version, and editing one **setup's** details resets only that setup - see *Auto-reset on edit* below) · `DELETE /tests/:id` (ADMIN/APPROVER/QA_ENGINEER) · `POST /tests/:id/convert` (STANDARD ↔ SETUP_TRACKED) |
| Version-tests | `GET/POST /tests/version/:vid` (POST is refused with **409** when the target version is *frozen*, or when the verification is already linked to a *different* project - one project per verification; a successful link re-evaluates the version's auto sign-off) · `PUT /tests/version/:vid/:vtId` (writes only `configurations`/`assignedTo` - `status` is derived from signed executions and can never be set directly) · `DELETE /tests/version/:vid/:vtId` (ADMIN/APPROVER/QA_ENGINEER - unlink, drops this link's history) · `POST /tests/version/:vid/:vtId/reset` (ADMIN/APPROVER/QA_ENGINEER - wipe executions, back to NOT_STARTED) |
| Executions | `GET/POST /executions` (result must be `PASSED/FAILED/BLOCKED/IN_PROGRESS/NOT_APPLICABLE`; on a **setup-tracked** verification the run must name the `setupId` it covered - a run belonging to no unit is refused with **400**; all writes are one transaction) · `GET /executions/:id` · `GET /executions/drafts?versionTestId` · `PUT /executions/draft` (upsert the shared in-progress draft) · `POST /executions/:id/sign` (ADMIN/APPROVER; `REVIEWED`/`APPROVED` counter-signatures only) · `GET /executions/:id/verify` |
| Evidence | `GET/POST /executions/:id/evidence` (validated before anything is written) · `GET .../:evId/download` · `DELETE .../:evId` |
| Import | `POST /import/preview` · `POST /import/folder` · `POST /import/save` · `POST /import/save-batch` (both saves refuse a *frozen* target version with **409**, and re-evaluate its auto sign-off on success) |
| Export | **(A)** `GET /export/report/:vid` - download the PDF report (results + approvals; audited only on success) · `GET /export/tests` (verification library JSON) |
| Backup | `POST /backup` (ADMIN, optional `{ label }`) · `GET /backups` · `GET /backups/:name/download` (all ADMIN) |
| Users | `GET /users` (any authenticated user - feeds assignee pickers) · admin-only: `PUT /users/:id` (name/role) · `POST /users/:id/deactivate` · `POST /users/:id/reactivate` · `POST /users/:id/reset-password` · `POST /users/invite` · `GET /users/invites` · `DELETE /users/invites/:id` |
| Misc | `GET /audit` (filters: `entity`, `entityId`, `userId`, `action`; `limit`/`offset` paging) · `GET /audit/:id` - both return each entry with `userName` and a `context` object: `actor`, `subject`, the surrounding `project`/`version`/`test`/`setup`/`execution`/`account` (each with the IDs needed to open it), a verification's current `versionLinks`, and `idLabels` mapping every ID in the payload to a name · `GET/POST /approvals` · `PUT /approvals/:id` (ADMIN/APPROVER; version sign-off request: `POST {scope:'VERSION',versionId}`) · `GET /dashboard/:vid` |
| Google Drive | `GET /google/status` · `GET /google/connect` (start OAuth) · `GET /google/callback` (OAuth redirect) · `POST /google/disconnect` · `GET /google/folders` (list) · `POST /google/folders` (create subfolder) · `GET /google/folder-info` (resolve URL/ID) · `POST /google/sync` (import) · **(B)** `POST /google/upload-report` (PDF report → Drive) · **(C)** `POST /google/export-version` (templates + trackers → Drive). B and C **replace** the destination folder: its contents are moved to "MagentiQA trashcan" in the Drive root first |
| Verifications Archive | `GET /pdf-archive` (filters: `projectId`, `versionId`) · `POST /pdf-archive/generate` (`{versionId}` - generate a version's report and archive it locally, no Drive call) · `POST /pdf-archive/:id/export-to-drive` (upload that archived report to Drive - same replace-the-destination-folder behavior as upload-report above) · `GET /pdf-archive/:id/download` · `DELETE /pdf-archive/:id` (ADMIN/APPROVER) |
| CI | `POST /executions/ci` (API-key auth, fail-closed - see below) |

### Auto-reset on definition edit

Editing a verification can invalidate runs already recorded against it, so
`PUT /tests/:id` reconciles the affected versions automatically. Two screens write
through that one endpoint - the Library's Edit dialog and the **Compare** screen -
so both behave identically here:

- **Steps or expected results changed** → the verification is reset to
  `NOT_STARTED` in every **open** version that links it (its executions,
  signatures, evidence and drafts are deleted, mirroring a manual
  `.../reset`).
- **A single setup's details changed** (setup-tracked) → only *that* setup's runs
  are reset in each open version; the verification's other setups are left intact
  and its status is re-rolled up.
- **Editing only the title, tags, path, notes, configuration, files or
  preconditions** changes nothing about recorded runs, so it triggers no reset.

Frozen versions (below) are never touched: their signed history stands as the
immutable record of what was verified. Only `DRAFT` and `IN_VERIFICATION` versions
are reset. Each reset is written to the audit trail as a `RESET` on the
version-test.

The response carries `autoReset: {versions, verifications}` so the UI can report
what it cost. The Compare screen goes further and predicts it *before* writing: it
mirrors the server's own `stepsDiffer`/`canonData` checks, names the exact
non-frozen versions whose runs are about to be deleted, and also warns when a
setup's Test ID is disappearing - `saveSetups` rebuilds setup rows keyed on that
ID, so a renamed one silently drops its recorded runs out of the coverage rollup.
It sends `steps`/`setups` only when they actually changed, so an edit to a title
never triggers a reset.

### Comparing

The **Compare** tab is one route (`#/compare`) with two modes, chosen by which
parameters the URL carries. Both add **no endpoint of their own** - they compose
the existing ones, so every save is audited exactly as the same edit made from the
Library or the version view - and both get their alignment from the shared diff
engine described [below](#how-the-two-sides-get-lined-up).

- **Verifications** (`public/js/pages/compare.js`, `?left=&right=`) - two
  definitions side by side, both editable. Reads `GET /tests/:id`, writes
  `PUT /tests/:id`.
- **Versions** (`public/js/pages/compareVersions.js`, `?leftVersion=&rightVersion=`) -
  two versions side by side: name, status, baseline setup, and the verifications
  each contains with their title, tags and type. Each verification also has a
  disclosure that expands a read-only preview (description, meta fields, setups,
  steps) built from data already loaded, so opening one costs no request. Reads
  `GET /projects/:pid/versions/:vid`, `GET /tests/version/:vid` and `GET /tests`
  (for each definition's `links`); writes `PUT /projects/:pid/versions/:vid`,
  `PUT /tests/:id` and the version-test link routes. Three rules worth knowing:
  a verification present in **both** versions is one record, so its definition is
  rendered once across both panes and written by a single `PUT /tests/:id`;
  membership changes are **staged** until Save, then applied *before* the version
  PUT so a save that both adds a verification and freezes the version does not
  refuse its own additions; and nothing that belongs to the **link** rather than
  to the version or the definition is shown - `versionTests.configurations` and
  `assignedTo` are persisted and API-writable but surface nowhere else in the app,
  so editing them here would be an effect with no visible cause. The preview omits
  the setups' Status/Tester columns and coverage bar for the same reason: those
  live on the definition and are not either version's result.

With no parameters, the route shows both pickers.

#### How the two sides get lined up

The two modes align different **kinds** of list, and that is what decides which
aligner they use:

- **Steps, setup rows and setup columns are sequences** - their order is part of
  the meaning - so they use `diffAlign`: an exact-match LCS supplies the anchors,
  the unmatched bands between anchors are then paired by similarity, and identical
  leftovers become **moved** rows.
- **A version's verifications are a set.** Two versions number their verifications
  independently and the screen merely sorts each side by its own Test IDs, so they
  use `diffAlignSets`, which never consults position. An LCS keeps only a
  *monotone* run of the matches it finds and would therefore drop every match that
  "crossed" another - on one real pair of versions, 17 of 40 identically-titled
  verifications, each then reported as an unrelated addition **plus** a removal.
  `diffAlignSets` pairs on the strongest available evidence instead: definition
  **identity** first (never outbid), then **equal titles** matched as a multiset,
  then a global best-first **assignment** over `public/js/testmatch.js` scores.

`testmatch.js` holds that last judgement, and it is deliberately hard to fool. The
title decides, being the only field authored to identify a verification; tags,
`sourceFile`, step text and type are capped at a quarter of the score and cannot
rescue a title that failed the gate, because a shared tag and familiar-looking steps
are true of whole families of verifications at once. Word overlap is weighted by
inverse document frequency over both sides' titles, so "scopeguide" counts for more
than "test"; titles whose numbers disagree outright are held apart ("Full Movie -
Test 1" vs "- Test 2"); and where two candidates score the *same*, both are left
unpaired rather than one being picked arbitrarily. Any pair resting on that
judgement rather than on identity or an equal title carries its match percentage on
the row.

Because inference can still be wrong, the reader outranks it: **Not a pair** and
**Pair with…** feed `diffAlignSets` a `pinned` / `vetoed` list, applied before
anything is computed. Those corrections live on `_cv.manual` as `[leftDefId,
rightDefId]` pairs - **ids, not indices**, so they survive the reload after a save,
and an entry naming a verification that is no longer on its side is silently
dropped. They write nothing: pairing decides what is shown beside what, so it never
marks a side dirty, never enters the change count, and never blocks navigation. A
shared definition cannot be vetoed from the UI - one record is not two
verifications, and splitting it would put two editors on one row whose second save
would undo the first. The picker ranks candidates with `tmRankCandidates`, the same
scorer the automatic pass uses.

Both files are pure - no DOM, no app globals, no knowledge of either entity's API -
and `npm test` covers them.

### Frozen versions

A version in a **frozen** workflow state - `VERIFIED`, `RELEASED`, `OBSOLETE` - is a
closed record. `lib/versions.js` holds the state list and the refusal message so the
rules can't drift apart:

- **Nothing may be added to it.** `POST /tests/version/:vid`, `POST /import/save`
  and `POST /import/save-batch` refuse with **409** - a version whose verification
  list grew after sign-off would no longer match the report that was approved, and
  its archived PDF would stop matching a freshly generated one. The UI follows suit:
  frozen versions are never offered as a link *target* (the New/Duplicate "Link to
  version" picker, the Edit form's "Linked versions" rows, both Import pickers) and
  the version view drops its **Add Test** button. An existing link to a frozen
  version is still rendered in the Edit rows, labelled with its closed state, so it
  stays visible and removable.
- **Removing from it is still allowed.** Unlinking a verification (or deleting the
  definition) is the operator's only way to undo a link that landed in the wrong
  version, so it is never blocked.
- **Its recorded runs are never auto-reset** by a definition edit (above).

### CI/CD Webhook

Push automated results from Jenkins or any CI. The webhook **fails closed**: it
is disabled (503) until `MAGENTIQA_CI_API_KEY` is set in `.env`, and the key is
compared in constant time. Accepted results are `SUCCESS`/`PASSED`,
`FAILURE`/`FAILED`, and `BLOCKED`; anything else is rejected. Submissions are
recorded under the login-disabled **“CI Service”** account
(`ci@magentiqa.local`, auto-created), never attributed to a human user.

```
POST /api/executions/ci
Authorization: Bearer <MAGENTIQA_CI_API_KEY>     (or header: x-api-key: <key>)

{
  "versionTestId": "...",
  "result": "PASSED" | "FAILED" | "BLOCKED",
  "setupId": "TEST-HW-001",
  "swVersion": "v2.4.1",
  "buildNumber": "204",
  "ciJobUrl": "https://jenkins/...",
  "logs": "optional log output (first 2000 chars stored)"
}
```

`setupId` names the setup the run covered. It is **required** for a setup-tracked
verification (each setup is a unit of its own, so a run attributed to none of them
would count nowhere) and omitted for a standard one.

## Importing Verifications

- **Single file** or **whole folder** (drag & drop) of `.docx` / `.md` / `.xlsx` files.
- Folder structure becomes tags: `Features/Login/test.md` → tag `Login`.
- `.md` format: front-matter or `# Title`, optional `## Configuration`,
  `## Files`, `## Description`, `## Pre conditions` sections, and a `## Steps`
  section containing a `| # | Action | Expected Result |` table or a numbered list.
- `.docx` format: a metadata table (`Test: <title>`, Configuration / Files /
  Description / Pre conditions rows) plus a steps table
  (`# | Test | Expected Results | …`).
- An import writes onto an existing definition **only when that definition is
  already linked to the version being imported into** - matched by title
  (case-insensitive) and, when the imported file carries tags, by tag set.
  Anything else becomes a **new definition with a fresh `VT-xxxx` ID**; nothing is
  ever merged by name alone. Consequences:
  - Re-importing a file into the same version still **updates in place**, keeping
    the Test ID and its history; fields the new file doesn't carry (including
    tags) keep their existing values.
  - Importing into a *different* project's version can no longer latch onto a
    same-titled definition - which is what would otherwise link one verification
    to two projects (see TestDefinition in the data model).
  - With **no target version** every import creates a new definition, since there
    is nothing to match against.
  - Two same-titled candidates in the target version that tags can't separate are
    left alone: the import creates a new definition rather than guess.

### Setup trackers (`.xlsx`)

Some verifications are accompanied by a **setup tracker** spreadsheet that lists
every setup/condition the test must be performed under. The link is by file name
in the same folder: `hardware setup.docx` ↔ `hardware setup test tracker.xlsx`.

- On a folder/Drive import the tracker is **paired** with its verification (in
  memory, before saving), which becomes a **setup-tracked** test owning the
  tracker's table. A tracker imported **on its own** attaches to the verification
  of the same base name **in the version being imported into** - so it needs a
  target version; without one, or with no match there, it creates its own
  setup-tracked verification.
- The spreadsheet's summary rows are ignored; parsing starts at the table header
  (located by its `Test ID` column, with a row-8 fallback). A tracker whose
  header can't be located **fails the import with a clear error** - it can never
  silently replace an existing verification's setups with nothing. Date-formatted
  cells are converted to readable dates (not raw Excel serials). **Every
  descriptive column is captured dynamically** (Test ID, any extra columns,
  Setup Details) - no data is lost regardless of the document. The `Status` and
  `Tester Name` columns are treated
  as runtime outcomes rather than setup data: their values seed the setup's
  verdict and signer (exactly as if a tester had run & signed it in-app), and are
  re-created as columns on export - not shown in the execution briefing.
- Setup-tracked verifications live in the **Setup Trackers** page and show coverage
  ("7/10 setups passed"). You can create them by hand, edit columns/rows, and
  **convert** any verification to/from setup-tracked. A new column added under
  **Setups** lands between the `Test ID` column and `Setup Details` (where extra
  columns belong). During execution a tester can pick which setup a run covers,
  feeding per-version coverage.

## Google Drive Sync (optional)

If your verification source-of-truth lives as **Google Docs in a Drive folder**,
the app can read them directly - no export to `.docx`, no manual download:

```
Sync:   Drive API lists the folder recursively → native Google Docs are read as
        structured JSON (Docs API); .docx and .md files stored in Drive are
        downloaded and run through the same parsers as a manual import; .xlsx
        setup trackers are downloaded, parsed and paired with their verification
        - the same preview/save flow as a folder import. Subfolder names along a
        file's path become its tags (Features/Login/MyTest → tag "Login").
        Shared folders and shortcuts are supported: shortcuts resolve to their
        targets, and the folder browser has a "Shared with me" entry.
(B) PDF → Drive: generate the version's PDF report (results + approvals) and
        push it into a chosen Drive folder (Drive files.create) - "PDF → Drive"
        button on every version. The picker defaults to GOOGLE_EXPORT_FOLDER.
(C) Templates → Drive: "Templates → Drive" writes every verification back as a
        blank .docx TEMPLATE (no pass/fail results) - the exact inverse of import:
        a verification's tags become the nested subfolders containing it, and
        setup-tracked verifications also get their "<base> test tracker.xlsx". The
        tracker preserves the original column order and re-creates the `Status`
        and `Tester Name` columns from THIS version's outcomes (each setup's
        latest execution in the exported version, falling back to the imported
        baseline; blank for setups not yet run); the .docx's
        Result/Comment/Signature fields are left blank. The picker defaults to
        GOOGLE_IMPORT_FOLDER. Both the content and the names come from the
        verification's CURRENT state: files are "<title>.docx" and
        "<title> test tracker.xlsx" (all exported file and folder names are
        lowercased, `/` collapsed to `-`), never the name the verification was
        imported under - `sourceFile` is kept as import provenance but is not
        exported under, so renaming a verification renames its exported files.
        Same-titled verifications sharing a tag path get their Test ID appended
        ("boxes overlay (vt-0038).docx"), and a setup-tracked verification with
        nothing for a document to carry (no steps, no configuration/files/
        description/preconditions) exports as its tracker alone. Generated
        trackers place the column headers on row 8 (setup rows from row 9),
        matching the source layout.

Destination is REPLACED (both B and C): before writing, every child of the
        chosen folder is MOVED - files and whole subtrees alike - into
        "MagentiQA trashcan" in the Drive root, under a subfolder named
        "<destination> <YYYY-MM-DD HH-MM-SS>". So a destination always mirrors the
        last export (no stale templates, no duplicate reports) while remaining
        recoverable; nothing is deleted and nothing prunes the trashcan. A failed
        move aborts the export before any file is written. Exporting into My Drive
        itself is refused (it would sweep the whole Drive into the trashcan). The
        item count and trashcan path are returned to the UI and recorded on the
        EXPORT audit entry (`cleared`, `trashcanPath`).

(The PDF report itself can also be downloaded directly - export (A),
`GET /export/report/:vid` - without involving Drive.)
```

Tokens are stored locally in `data/google-tokens.json`; the only network calls
are to Google's APIs, made with native `fetch` (no SDK dependency).

**One-time setup:**

1. Go to [console.cloud.google.com](https://console.cloud.google.com) → create a project.
2. **APIs & Services → Library** → enable **Google Drive API** and **Google Docs API**.
3. **OAuth consent screen** → choose **Internal** (Workspace accounts - no
   verification, tokens don't expire) or **External** in *Testing* mode + add
   yourself as a test user (note: testing-mode refresh tokens expire after 7 days,
   so prefer Internal or publish the app).
4. **Credentials → Create Credentials → OAuth client ID** → type **Desktop app**.
5. Put the client ID/secret in `.env`:
   ```
   GOOGLE_CLIENT_ID=...apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=...
   ```
6. Restart the server → **Import page → Google Drive tab → Connect Google Drive**.

Scopes requested: `drive` (list the folder, upload reports, and write
verification templates + folders into it) and `documents.readonly` (read Doc
content).

## Verifications Archive

Every verification report the app generates is otherwise ephemeral -
`storage/pdfs/` holds exactly one file per version, overwritten by the next
regeneration or export. The **Verifications Archive** page keeps a permanent, browsable
copy of every one instead - ordered by project, version and date - independent
of whatever currently sits in a live Drive folder (which the B/C exports above
replace on every run).

An entry is added to the archive one of two ways:

- **Automatically**, whenever a version's PDF report is exported to Drive
  (`POST /google/upload-report`) - the freshly generated file is copied into the
  archive right after the upload succeeds (best-effort: an archiving failure
  never fails the export itself).
- **Manually**, via **Create PDF** on the Verifications Archive page - generates a
  version's report and adds it to the archive without exporting it to Drive.

From the archive, any entry - old or freshly created - can be:

- **Exported to Drive**, uploading that specific stored PDF via the same
  replace-the-destination-folder flow as a normal Drive export (the folder's
  current contents are moved to "MagentiQA trashcan" first), recording the
  resulting Drive file id/link on the entry.
- **Downloaded** straight from local storage.
- **Deleted** - removes the database row and its local file. Restricted to
  **ADMIN** and **APPROVER** (unlike creating or exporting, which any
  authenticated role can do), since this erases part of a compliance record.

Archived files live under `storage/pdf-archive/<projectId>/<versionId>/`, each
under a unique generated name so re-generating or re-exporting the same version
never overwrites a prior copy. Every create/export/delete is written to the
audit trail under the `pdfArchives` entity.

## Environment Variables

Copy `.env.example` to `.env`:

```
PORT=3000
PUBLIC_URL=http://magentiqa.local           # optional - this host as reached from
                                            #   other machines (mDNS name, or an
                                            #   address like http://192.168.1.20);
                                            #   makes invite links absolute instead
                                            #   of "localhost". Unset for
                                            #   single-machine use. The Admin page
                                            #   also offers the address the admin is
                                            #   browsing as an alternative form of
                                            #   the same invite link, for invitees
                                            #   that can't resolve the name
SESSION_SECRET=your_long_random_string     # cookie signing (warned at boot if unset)
SIGNATURE_SECRET=another_long_random_string # e-signature HMAC key - don't change
                                            # after signatures exist, or verification
                                            # of old signatures will fail (warned
                                            # loudly at boot if unset/placeholder)
MAGENTIQA_CI_API_KEY=ci_api_key             # CI webhook auth - the webhook is
                                            # DISABLED (503) until this is set
                                            # (legacy VMS_CI_API_KEY still honored)
COOKIE_SECURE=                              # "true" only when serving over HTTPS
TRUST_PROXY=                                # set ONLY behind a reverse proxy so
                                            # x-forwarded-* is honoured for audit IPs
GOOGLE_CLIENT_ID=…                          # optional - Google Drive sync
GOOGLE_CLIENT_SECRET=…                      #   (see "Google Drive Sync" above)
GOOGLE_IMPORT_FOLDER=…                      # optional - Drive folder (URL or ID) the
                                            #   import folder picker opens at by default
GOOGLE_EXPORT_FOLDER=…                      # optional - Drive folder (URL or ID) the
                                            #   PDF-report export picker opens at by default
```

The `.env` file is loaded automatically at startup (`lib/env.js`).

## Scripts

| Command | Description |
|---------|-------------|
| `npm start` | Start the server |
| `npm run dev` | Same as `npm start` (alias) |
| `npm run seed` | Seed demo data + the CI service account (idempotent) |
| `npm test` | Run the diff-engine tests (`public/js/textdiff.js`, `public/js/testmatch.js`) - no server or database needed |
| `npm run backup` | Snapshot DB + storage + code into `backups/magentiqa-backup_<timestamp>.zip` (same as the Admin → Backup button) |
| `sudo sh scripts/setup-dns.sh` | One-time host setup: publish this PC as `magentiqa.local` over mDNS (see [Friendly name](#friendly-name-magentiqalocal)) |

## Tech Stack

- **Runtime**: Node.js ≥ 20 + Express 4 - no build step, no transpiler
- **Database**: SQLite via `better-sqlite3` (WAL mode, single file `data/magentiqa.db`)
- **Sessions**: `express-session` with a SQLite store - logins survive restarts
- **Auth**: bcryptjs password hashing; roles: ADMIN, APPROVER, QA_ENGINEER
- **File parsing**: mammoth (`.docx`), gray-matter (`.md`), jszip (`.xlsx` trackers)
- **PDF reports**: puppeteer-core driving an installed Chrome/Chromium
  (falls back to a self-contained HTML file if no browser is found)
- **Frontend**: vanilla JS SPA with hash routing (`#/page?params`), full browser
  Back/Forward support, and self-hosted fonts (no CDN). A page's filters and sort
  are part of its hash, so any view is reloadable and shareable as a link; the
  verifications library and the audit trail filter and sort client-side over one
  fetch (both endpoints are unpaged)

## Roles & Authorization

Three roles. New accounts are created by an admin via an **invite link** (there is
no self-registration); the invitee opens the link once and sets their own password.
Only a *live* invite (unused and unexpired) reserves a username - once an invite
lapses, the same username can be invited again. A dead link (used, revoked or
expired) drops the visitor on the sign-in screen with the reason.

| Role | Granted to | Can additionally… |
|------|-----------|-------------------|
| `ADMIN` | The seeded `sysadmin`; assigned by an admin | Everything: invite/deactivate users, change roles, reset passwords, delete projects/versions, resolve approvals, review/approve executions, backups, the Admin page |
| `APPROVER` | Assigned by an admin | Resolve (approve/reject) version sign-offs; add `REVIEWED`/`APPROVED` counter-signatures to executions; delete, unlink and reset verifications |
| `QA_ENGINEER` | Default for invited accounts | Full day-to-day work incl. deleting/resetting/unlinking verification definitions |

Enforced server-side: all `/api/users*` admin actions (ADMIN); project and
version deletes (ADMIN); `PUT /api/approvals/:id` and execution
counter-signatures (ADMIN/APPROVER); test delete, version-test unlink and reset
(ADMIN/APPROVER/QA_ENGINEER); deleting a Verifications Archive entry (ADMIN/APPROVER -
creating or exporting one is open to any authenticated role, matching Drive
export itself). The destructive-action guards are deliberately
uniform: every path that erases signed history requires the same authority - which
all three roles now hold, so in practice any active account may delete, unlink or
reset a verification, and the audit trail (not the role check) is what makes those
actions accountable. The guards are still listed explicitly rather than dropped,
so an account with an unrecognised legacy role is refused. The UI hides buttons
(and the Admin nav item, and the approvals notification badge) for roles that
can't use them.

**Account lifecycle.** Deactivation is soft (`user.active = false`) - it blocks login
and existing sessions but preserves the user's signatures and audit history; accounts
can be reactivated. A guard prevents demoting or deactivating the only active admin.
All user-lifecycle changes (invite, creation, role change, (de)activation, password
change/reset) are written to the audit trail; password values are never stored. On
startup any user whose stored role predates the current set is migrated to
`QA_ENGINEER` (idempotent).

## Security Notes (current posture)

- Designed for **trusted internal networks**. The server binds HTTP (no TLS);
  put it behind a reverse proxy with HTTPS for anything beyond localhost, set
  `COOKIE_SECURE=true`, and set `TRUST_PROXY` so audit-trail IPs come from
  `x-forwarded-for` (which is otherwise ignored, so clients can't forge them).
- Accounts are admin-provisioned via invite links - there is no open
  self-registration. The first admin is the seeded `sysadmin` (`npm run seed`).
  Invite tokens are single-use and expire after 7 days.
- Login is throttled (5 failed attempts per 15 minutes per IP+username, with
  uniform response timing), sessions are regenerated on login (no fixation),
  and the session cookie is `httpOnly` + `SameSite=Lax`.
- Electronic signatures bind the signed content (scheme v2) - `verify` detects
  both a tampered signature row and a modified signed record. The server warns
  loudly at boot if `SIGNATURE_SECRET` is unset or still the placeholder.
- The CI webhook fails closed (disabled until its key is configured) and
  compares keys in constant time.
- Client-supplied fields are whitelisted on every update endpoint - derived
  fields like a verification's `status` can never be written directly.
- Dependencies are kept minimal (10 runtime packages) and `npm audit` clean.
