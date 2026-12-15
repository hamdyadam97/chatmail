# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Internal correspondence system for a group of institutes: Outlook-style internal mail, chat, announcements, approvals with signed PDFs, reminders, external e-mail. Three clients share one Django API: web (`frontend/`), native app (`mobile/`), and the TWA wrapper (`deploy/android/`).

**`AGENTS.md` is the project log and source of truth.** It records every user decision, with its date, and every feature with its endpoints, migrations and test counts. Read the relevant entry before changing a feature, and add or extend an entry (in Arabic, same style) when you finish one. `docs/phase1`, `docs/phase2` are the original design. Anything there about MLS, device keys or recovery keys is historical: end-to-end encryption was replaced by server-side sealing.

The user writes in Arabic, usually Egyptian dialect. Reply in Egyptian Arabic. When the user asks an exploratory question ("ممكن؟", "ايه رأيك", "عايز افهم"), explain and propose, then wait for an explicit «نفذ» before building.

## Environment (Windows + Git Bash)

- No `python` on PATH. Use the venv binary `.venv/Scripts/python.exe` (not `bin/`), or `py` for throwaway scripts.
- Node 22. `frontend copy*/` directories are stale copies; ignore them.

## Commands

```bash
# Backend (settings: config.settings.dev; pytest runs on SQLite)
.venv/Scripts/python.exe backend/manage.py migrate
.venv/Scripts/python.exe backend/manage.py runserver
.venv/Scripts/python.exe backend/manage.py makemigrations <app> -n <name>
.venv/Scripts/python.exe -m pytest backend/tests -q
.venv/Scripts/python.exe -m pytest backend/tests/test_signed_requests.py::test_name -q   # single test

# Web
cd frontend && npx tsc -b && npm run build
cd frontend && npm run test:ui      # real UI in installed Edge (isolated servers 8001/5180) — mandatory after any web change
UI_BROWSER=chrome npm run test:ui   # if Edge won't start

# Mobile (Expo SDK 58 — check versioned Expo docs, see mobile/AGENTS.md)
cd mobile && npx tsc --noEmit
cd mobile && npx expo start --tunnel
bash mobile/scripts/publish-update.sh "description"   # OTA update to installed apps (JS-only changes)

# Local trial with demo accounts (own DB, never touches dev DB)
powershell -ExecutionPolicy Bypass -File .\start-trial.ps1 [-Reset]
```

- `test:ui` is `frontend/scripts/ui-smoke.mjs`, one long Playwright script against a real backend.
  - Extend it for each user-visible web feature.
  - It fails on any browser console error.
- Do not run `npx expo lint`: it generates `mobile/eslint.config.js` and modifies `package.json`.

Playwright gotchas learned:
- `RecipientPicker` keeps its suggestion list open after you pick someone (`onMouseDown preventDefault`), and the open list can cover the submit button below it — move focus (fill another field, click a heading) before clicking a button the list might cover.

**PostgreSQL as the production role.** SQLite ignores `FOR UPDATE` and role grants, so check anything touching the DB before deploying.
- Migrate as the owner role, apply `deploy/postgres/grants.sql`, then run `UI_SMOKE_DATABASE_URL=postgresql://corr_app@localhost:55432/correspondence npm run test:ui`.
- PostgreSQL 16 is installed in WSL at `/usr/lib/postgresql/16/bin`.

Rules learned the hard way:
- **`corr_app` has no UPDATE/DELETE on `audit_logs`, and Django issues an UPDATE for every SET_NULL cascade, even when no rows match.**
  - So never delete rows that audit logs point to, such as `TrustedDevice` (revoke and wipe them instead).
  - Evaluate SET_NULL querysets before deleting.
- No `select_for_update` on append-only tables. `test_append_only_locks.py` enforces this.
- `grants.sql` runs with `ON_ERROR_STOP`. Dropping a table means removing its line there.

## Deploy

No Docker. Ubuntu 24.04 with nginx, Daphne under systemd, PostgreSQL, Redis, and Postfix for inbound mail. There is no server access from here: give the user the command to run.

```
cd /opt/correspondence && sudo git pull && sudo DOMAIN=mail.m3had-system.cloud bash deploy/scripts/deploy.sh
```

`deploy.sh` does the following on every deploy:
- Migrates and refreshes the systemd units and timers.
- Runs idempotent catch-up commands: `purge_legacy_content`, `relink_external_threads`, `sync_request_executors`, `deliver_announcements_to_members`.
- Runs `verify_integrity`.

Any new one-off data fix must be idempotent so it can run on every deploy. Scheduled jobs are management commands driven by systemd timers in `deploy/systemd/`.

## Architecture

### Backend (`backend/apps/<app>/`)

Each app has the same shape:
- `models.py`
- `services.py`: all business rules and permission checks live here.
- `api/views.py` and `api/urls.py`: thin DRF `APIView`s.
- `management/commands/`

URLs are mounted under `/api/v1/` in `config/urls.py`. Settings are `base` / `dev` / `prod`; `prod.py` refuses to boot without its secrets.

**Content is sealed, never stored readable.**
- `apps/vault.py` holds the seal/open functions: AES-256-GCM with `CONTENT_ENCRYPTION_KEY`, format `v1‖nonce‖ct`.
- The AAD is purpose plus row id, so a blob copied to another row won't open.
- Every piece of content goes through `vault.seal_json(..., purpose=..., owner=row.id)`: subjects, bodies, notes, reminder titles, file names (`meta_enc`), external mail.
- Content never goes into logs, audit metadata, notifications, or notification e-mails (SEC-03/10/11).
- Search (`apps/textsearch.py`) opens recent items in memory and matches with Arabic normalization.

**Read access comes only from participation.**
- That means a correspondence participant, a conversation member, an announcement recipient, or the external mailbox owner.
- Gate functions such as `correspondence.services.get_readable` / `can_read`, `approvals` `get_viewable`, and announcements `get_trackable` must guard every endpoint.
- No "view all" permission may exist; a CI check (SEC-14) enforces this.
- When a feature needs someone to "follow" something, add them as a participant (for example CC on the request's correspondence, as `add_executor_reader` does), never as a side-channel permission.

**Correspondence is the backbone.**
- An internal mail thread is a `messaging.Conversation(type="correspondence")`, and each sent item freezes its sealed content into a thread `Message`.
- Drafts live server-side in `draft_enc`.
- Approval requests (`apps/approvals`) are built on a correspondence. `file_request` sends the PDF as a correspondence to the type's approvers, then `create_request` runs steps over it.
- Signing stamps the PDF in `approvals/signing.py` (pypdf + fpdf2 + Amiri font).

**Authorization** uses roles scoped to org units (`apps/authorization`, `roles.py`).
- `has_permission(user, perm, unit=...)` checks a permission within a unit; the org is institute → branch → department (`apps/org`).
- There are five assignable roles: employee, branch_manager, regional_manager, executive, sys_admin.

**Notifications**
- Call `notifications.services.notify(user_ids, kind, ref_type=, ref_id=, actor=)`.
- Titles are fixed per kind, in `TITLES`, and never contain content.
- A new kind needs the `KINDS` choice in `notifications/models.py`, a `TITLES` entry, and a `notifications` migration.
- The same call fans out to the in-app list, web push (VAPID), Expo push, and the optional notify e-mail via Brevo.

**Audit**
- `audit.services.log(actor=, action=, target_type=, target_id=, metadata=)`.
- The table is append-only; metadata holds counts and flags only.

### Web (`frontend/src`)

- Vite, React 18, TypeScript, Tailwind, right-to-left layout. Server state uses TanStack Query.
- `features/<area>/` holds `api.ts` (typed calls through `shared/api` `apiFetch`) and the pages and components.
- `app/` holds the shell (`AppShell`, `nav-items.ts`, `router.tsx`). `shared/` holds UI primitives and libraries.
- The access token is kept in memory only; refresh uses an httpOnly cookie.
- Never render server HTML with `innerHTML`. Rich text is built from ranges (`shared/ui/RichText.tsx`). External HTML mail is rendered in a Shadow DOM after server-side `nh3` sanitizing.
- The production CSP is strict (`style-src 'self'`).

### Mobile (`mobile/src`)

- Expo Router screens live in `app/`; non-route code goes in `components/` and `lib/`.
- Import `Text` / `TextInput` from `@/components/Text`, never from `react-native`. It maps fontWeight to IBM Plex font families and applies theme text color.
- No hex colors in screens: use `colors.*` from `lib/theme.ts`. The light or dark palette is chosen once at startup.
- The API sends header `X-Corr-Client: app`, so refresh and device tokens come back in the response body and are stored in SecureStore.
- JS-only changes ship over the air with `publish-update.sh`. A native library, permission, or plugin change needs a new `expo.version` and a new APK; it is built in WSL with `mobile/scripts/build-apk.sh`.
- Signing keys, `google-services.json`, and the Expo token live outside the repo in `C:/Users/USER/android-build/signing/`.

## Repo hygiene

- The GitHub repo is **public**. Never commit personal data, phone numbers, staff spreadsheets (`*.xlsx` at the root), env files, or keys.
- Stage explicit paths only, never `git add -A`.
- Commit, then `git push origin main`.
