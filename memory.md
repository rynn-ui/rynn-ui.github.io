# Project Memory

Working memory for the Keyflaw App Store build. Update this file at the end of every phase with what was done, what is blocked, and what comes next.

Last updated: 2026-12-03

## Non-negotiables

- Zero emoji anywhere in the UI. All icons are inline SVG.
- 100% free tier: Firebase Spark + Cloudflare Workers free + GitHub Pages + GitHub Releases.
- No Cloud Storage, no Cloud Functions, no Blaze.
- Light theme is the default; dark theme persists via `localStorage` with no flash.
- Solid royal-blue design: no gradients anywhere, no glow blobs, no side hero visual. Main focus is centered.
- Android-first, mobile-first responsive design.
- Do not commit unless the user explicitly asks.

## Project facts

- Repository: `rynn-ui`
- Repo: `rynn-ui.github.io`
- Live host: `https://rynn-ui.github.io` (GitHub Pages, no migration)
- Branch: `main`
- Firebase project ID: `keyflaw`
- Firebase web app nickname: `rynn's store`
- Firestore confirmed live in production (deny-all) mode: unauthenticated `catalog/main` read returned `403 PERMISSION_DENIED`.
- Auth authorized domains: `localhost`, `keyflaw.firebaseapp.com`, `keyflaw.web.app`, `rynn-ui.github.io`.
- Existing Worker URL in the old site: `https://keyflaw-upload.kagedrop.workers.dev` (to be upgraded in Phase 5).
- Old plugin listing: `plugins/*.kfpack` (14 files, includes timestamped duplicates); old approval workflow: `.github/workflows/approve.yml` (to be retired after migration).

## Files and docs

- `best_plan.md` - full phased build plan.
- `GLOSSARY.md` - shared vocabulary.
- `firebase-config.js` - public Firebase web config, exposes `window.FIREBASE_CONFIG`.
- `auth.js` - initializes Firebase app/auth/Firestore, renders the account menu, handles Google sign-in/out, upserts `users/{uid}`, checks `admins/{uid}`, and writes login audit logs.
- `firestore.rules` - full Spark-compatible rules for catalog, plugins, versions, ratings, reports, users, pending uploads, admins, and audit logs.
- `firebase.json` / `.firebaserc` - Firestore rules and emulator config for project `keyflaw`.
- `tests/firestore.rules.test.js` - 11 emulator-backed rules checks.
- `package.json` - local emulator and rules-test scripts; dev-only Firebase tooling.
- `manifest.webmanifest` & `icons/` (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`) - PWA manifest and solid royal-blue PNG icons.
- `sw.js` - service worker precaching app shell, Firebase compat SDK caching, and offline navigation fallback.
- `theme.css` - shared solid royal light/dark tokens, navigation, cards, buttons, centered hero, auth menu, reduced-motion guards; no gradients.
- `ui.js` - injects the shared nav, auth slot, inline SVG icon set, theme toggle, mobile menu, footer year.
- `index.html` - Play Store-themed App Store (`data-view="apps"`, apps-only view).
- `plugins.html` - dedicated Plugins catalog (`data-view="catalog"`, `.kfplug`/`.kfpack` tabs, search, tags, sort, featured plugins).
- `plugin.html` - plugin detail page with effects, parameter preview, version history, ratings/reviews, report form, and dynamic OG meta tags.
- `app.html` - app release detail page with version history, APK links, and dynamic OG meta tags.
- `store.js` - catalog loader (`catalog/main` + `localStorage` TTL cache), isolated `apps`/`catalog` views, Play Store app cards, filter/sort engine, download counter increments, and plugin/app detail rendering.
- `scripts/migrate.js` - one-time Phase 8 migration script (`plugins/*.kfpack` -> `files/kfpack/`, dedupe timestamped files, Firestore `plugins/` + `catalog/main` + `admins/{uid}`, legacy cleanup).
- `tests/e2e.verify.js` - automated Phase 8 E2E browser suite across all flows and 360px viewports.
- `upload.html` - creator upload workspace with sign-in/ban/quota gates, file dropzone, client-side ZIP extraction, editable metadata, and Worker upload progress.
- `my-uploads.html` - submission history showing status chips, rejection reasons, version submissions, and version-update links.
- `upload.js` - zero-dependency ZIP reader (`DecompressionStream`), `.kfpack`/`.kfplug` metadata extractor, eligibility checks, Worker XHR upload, and Firestore batch submission.
- `admin.html` - unlinked, noindex admin console shell gated on `admins/{uid}` with 7 moderation tabs.
- `admin.js` - full admin console: review queue (new + version updates), reports moderation, review editing/deletion with rating recalculation, featured hero manager, user ban/history, activity/audit dashboard, app & APK release manager, and `catalog/main` rebuilds.
- `worker/wrangler.toml` - Cloudflare Worker config (`keyflaw-upload`, `keyflaw`, `rynn-ui/rynn-ui.github.io`).
- `worker/src/index.js` - upgraded Worker with JWKS RS256 ID-token verification, ban/pending/quota Firestore REST checks, GitHub Contents commits, admin file delete, and GitHub Release APK upload.
- `worker/README.md` - secrets, deploy, and curl verification notes.
- `tests/worker.test.js` - 8 WebCrypto-backed Worker unit tests.
- `docs/research/free-tier-limits.md` - verified free-tier research.
- `docs/adr/ADR-001-file-storage.md` - plugin binaries in repo, state in Firestore.
- `docs/adr/ADR-002-hosting.md` - stay on GitHub Pages.
- `docs/adr/ADR-003-admin-model.md` - admin role = `admins/{uid}` document.
- `docs/adr/ADR-004-no-cloud-functions-storage.md` - no Functions/Storage.
- `docs/adr/ADR-005-upload-pipeline.md` - Worker + JWKS token verification.
- `docs/adr/ADR-006-apk-releases.md` - APKs via GitHub Releases.
- `docs/adr/ADR-007-catalog-read-optimization.md` - `catalog/main` + localStorage TTL.

## Architecture summary

- Static pages on GitHub Pages: `index.html`, `upload.html`, `my-uploads.html`, `admin.html` (unlinked, admin-gated).
- Firebase Auth (Google) and Firestore are used directly from the browser via the compat SDK from CDN.
- Cloudflare Worker verifies Firebase ID tokens via JWKS + WebCrypto, enforces bans/limits, commits plugin binaries, and performs admin delete/release operations.
- Plugin binaries: `files/kfpack/` and `files/kfplug/` in the repo, named `{id}-{version}.{ext}`.
- APKs: GitHub Releases assets; URL stored in `apps/{id}/versions/{v}.releaseAssetURL`.
- Public storefront reads `catalog/main`, not the `plugins` collection.
- `pendingUploads/{uid}` existence enforces one pending submission per user.
- Upload limits: one pending, three per day (`users/{uid}.uploadCountToday`, `lastUploadDay`).

## Firestore collections

`apps/{id}`, `apps/{id}/versions/{v}`, `plugins/{id}`, `plugins/{id}/versions/{v}`, `plugins/{id}/ratings/{uid}`, `reports/{id}`, `users/{uid}`, `pendingUploads/{uid}`, `admins/{uid}`, `auditLogs/{id}`, `catalog/main`.

## Form conventions observed

- `kfpack`: root `suite.json`, `effects/<id>/effect.json`, `effects/<id>/*.glsl`.
- `kfplug`: root `manifest.json` (format, api, id, name, version, versionCode, author, description, license, effects[]), `effects/<id>/effect.json`, `effects/<id>/passN.frag`.
- Existing `plugins/` contains `.kfpack` only, including duplicate timestamped files to dedupe in migration.

## Phase log

### Phase 0 - Setup and docs: DONE (2026-12-03)

- Created Firebase web app under existing `keyflaw` project; Google sign-in enabled; authorized domains confirmed; Firestore created in production mode.
- Created `firebase-config.js` with the web app config.
- Wrote `GLOSSARY.md`.
- Wrote `docs/adr/ADR-001` through `ADR-007`.
- Verified docs are ASCII-clean (zero emoji).
- `firebase-config.js` passed `node --check`.

### Phase 1 - Foundation: DONE (2026-12-03)

- Created `theme.css` with light/dark tokens, solid royal-blue surfaces, centered hero stage, cards, chips, buttons, forms, mobile navigation, restrained motion, and reduced-motion guards.
- Created `ui.js` with shared nav injection, inline SVG icon set (logo, sun, moon, menu, close), theme toggle, localStorage persistence, mobile menu, footer year, and active-link state.
- Added the inline pre-paint theme script to every page before the stylesheet so dark users get dark on first paint.
- Built `index.html`, `upload.html`, `my-uploads.html`, and `admin.html` shells. `admin.html` is unlinked and `noindex`.
- `firebase-config.js` is loaded on every page but the Firebase SDK is not initialized yet (Phase 2).
- Verified with headless Edge via CDP:
  - All four pages render at 360px, 768px, and 1440px with no horizontal overflow.
  - Theme toggle switches both ways, persists across reloads, and updates the theme label and meta color.
  - Mobile menu opens and closes, updates `aria-expanded`, and closes on Escape.
  - Nav links are 46px on mobile and 44px on desktop; theme and menu buttons are 44px.
  - Reduced motion drops animation durations to near zero; normal preference restores the logo pulse.
  - Zero emoji in rendered page text; all icons are inline SVG.
  - No console errors or runtime exceptions.

### UI redesign - solid royal and centered: DONE (2026-12-03)

- Rewrote `theme.css` around solid royal-blue tokens: no `linear-gradient`, no `radial-gradient`, no glow blobs, no glass blur, no floating side visual.
- Centered the hero with `.hero-stage` and `.hero-copy`; desktop hero copy is centered at 780px inside a 1064px stage at 1440px.
- Centered navigation and section heads; content remains centered at every breakpoint.
- Replaced the gradient hero word with solid `.highlight`; removed `.hero-visual`, `.phone`, `.blob`, and `.float-chip`.
- Replaced gradient favicons in all four pages with a solid royal SVG mark.
- Updated `GLOSSARY.md` reduced-motion entry to match the current motion set.
- Re-verified with headless Edge/CDP at 360px, 768px, and 1440px: no overflow, centered hero, centered section heads, theme persistence, mobile menu, reduced motion, zero emoji, and no console errors.
- Grep confirms no gradient, blob, phone, float-chip, or screen-line references remain in site files.

### Phase 2 - Firebase wiring: DONE (2026-12-03)

- Added compat Firebase SDK loading to all four pages: `firebase-app-compat.js`, `firebase-auth-compat.js`, and `firebase-firestore-compat.js` from `10.14.1`.
- Added `auth.js` with Google sign-in popup, account menu, avatar fallback, sign-out, friendly auth errors, and `window.KeyflawAuth`.
- Added nav auth slot with compact 44px signed-out button on mobile and labeled button on desktop.
- Added signed-out/signed-in states to `upload.html`, `my-uploads.html`, and `admin.html`; admin page distinguishes admin vs non-admin via `admins/{uid}`.
- On auth, upserts `users/{uid}` with profile fields, `createdAt`, `lastSeen`, `banned: false`, `uploadCountToday: 0`, `lastUploadDay: ""`, then refreshes `lastSeen`.
- Writes a `login` audit log only after an explicit successful Google sign-in.
- Wrote full `firestore.rules` with public catalog/app/approved-plugin reads, owner/admin reads, upload quota + one-pending transaction checks, self-profile write limits, ratings, reports, admin gating, and login audit self-write limits.
- Added `firebase.json`, `.firebaserc`, `package.json`, and 11 emulator-backed rules tests.
- Rules tests pass: 11/11 with Firestore emulator v1.22.0 (used a temporary Temurin JRE 21 because system Java is 11).
- Re-verified pages at 360px, 768px, 1440px: signed-out auth control is 44px on mobile / 100.578px desktop, centered nav stays centered, no overflow, no console errors, zero emoji.
- `firestore.rules` deployed to project `keyflaw`; CLI compiled and released rules successfully.
- Live unauthenticated `catalog/main` read returns `404 NOT_FOUND` (allowed, document absent) instead of `403 PERMISSION_DENIED`, confirming the deployed public-read rule.
- Live Google sign-in still needs one human account-choice check.

### Phase 3 - Store front: DONE (2026-12-03)

- Fixed `index.html` and `store.js` wiring (`data-filter-tabs`, `.kfplug`/`.kfpack` filter types, `data-plugin-grid`, `name` sort, `.input`/`.select` classes).
- Updated `store.js`: featured hero carousel now supports both plugins and apps; app cards link to `app.html?id=` and sort versions newest-first; `plugin.html?id=` renders `paramsPreview`, appends the Reviews section cleanly, and serves fresh `localStorage` cache immediately before Firestore fallback.
- Added complete Phase 3 styles in `theme.css` (solid royal-blue featured carousel, filter tabs, tag pills, responsive plugin/app grids, detail hero, version rows, review cards, report box, `>=44px` tap targets, zero gradients).
- Verified with `node --check`, zero-emoji/zero-gradient source scans, and headless Edge CDP across 360px, 768px, and 1440px (seeded `localStorage` catalog fixture): all tabs/search/tags/sorts, theme persistence, `plugin.html?id=`, `app.html?id=`, and OG meta tag swapping pass with zero overflow and zero console exceptions.
- Note: live Firestore `catalog/main` document does not exist yet (populated in Phase 8 migration / Phase 6 admin console).

### Phase 4 - Upload flow: DONE (2026-12-03)

- Updated `auth.js` (`mergeProfile`, `refreshProfile`) so `users/{uid}` quota and ban fields (`banned`, `uploadCountToday`, `lastUploadDay`) stay intact in `KeyflawAuth.current().profile`.
- Built `upload.js` with a native browser ZIP parser (`DataView` + `DecompressionStream("deflate-raw")`, no external ZIP dependency) that inspects `.kfpack` (`suite.json` + `effects/*/effect.json` + root `effect.json` fallback) and `.kfplug` (`manifest.json` + `effects/*/effect.json`).
- Wired `upload.html` with auth/ban/pending/daily-quota gates, mobile-friendly `.kfpack`/`.kfplug` file dropzone (<=5 MB), extracted effect & parameter previews, editable title/author/description/tags/screenshot/version, `?update=<id>` version-update mode with changelog, XHR upload progress to the Worker, and Firestore `writeBatch` submission (`pendingUploads/{uid}` + `plugins/{id}` or `plugins/{id}/versions/{v}`).
- Wired `my-uploads.html` to list user submissions with status chips (`pending`/`approved`/`rejected`), rejection reasons, per-listing version submission history, and `"Upload new version"` triggers.
- Added Phase 4 dropzone, progress bar, notice callout, and status chip styles to `theme.css`.
- Verified with `node --check`, zero-emoji/zero-gradient source checks, and headless Edge CDP (`upload.html` and `my-uploads.html` at 360px/768px/1440px, real extraction of `EMP.kfplug`, `aether_cc.kfpack`, `pinch_bulge.kfpack`, and `advanced_glassmorphism_v1_1.kfpack`, plus extension/size/corrupt-ZIP rejection checks).
- Note: end-to-end live upload submission is gated on deploying the upgraded Worker in Phase 5.

### Phase 5 - Worker upgrade (Cloudflare): CODE COMPLETE, PENDING DEPLOY (2026-12-03)

- Built `worker/src/index.js`, `worker/wrangler.toml`, `worker/package.json`, and `worker/README.md`:
  - Verifies Firebase ID tokens via JWKS (`securetoken@system.gserviceaccount.com`) + WebCrypto `RSASSA-PKCS1-v1_5` with module-scope key caching honoring `Cache-Control: max-age`.
  - Retires anonymous uploads (`401` when Bearer token is missing); `GET /` reports `anonymousUpload: false`.
  - `POST /` and `POST /upload` check `users/{uid}` (`banned`, `uploadCountToday < 3` on current UTC day) and `pendingUploads/{uid}` absence, then commit `files/{type}/{pluginId}-{version}.{type}` via GitHub Contents API (`409` if already exists).
  - Supports optional `FIREBASE_SERVICE_ACCOUNT` secret to reset `uploadCountToday` on a new UTC day and atomically commit `plugins/{id}` (or `versions/{v}`), `pendingUploads/{uid}`, `users/{uid}`, and `auditLogs` in one Firestore `:commit` call.
  - Admin endpoints (`POST /admin/delete-file`, `DELETE /admin/file`, `POST /admin/release`) verify token + `admins/{uid}` existence; delete endpoint restricts paths to `files/(kfpack|kfplug)/*`, and release endpoint creates/reuses GitHub Releases and streams `.apk` assets.
- Updated `upload.js` `sendToWorker` to include serialized `metadata` in `FormData`.
- Added `tests/worker.test.js` (8/8 passing with real WebCrypto RS256 keys) and verified `wrangler deploy --dry-run` (28.84 KiB / 7.40 KiB gzip).
- Kept `.github/workflows/approve.yml` until Phase 8 migration completes (per `best_plan.md`).
- Blocked on live deploy + live `curl` check because `wrangler whoami` is not logged in and `GITHUB_TOKEN` secret must be set on Cloudflare.

### Phase 6 - Admin console: DONE (2026-12-03)

- Updated `firestore.rules` (and added test in `tests/firestore.rules.test.js`) so `isAdmin()` can moderate/edit existing `plugins/{id}/ratings/{uid}` docs; deployed updated `firestore.rules` to project `keyflaw`.
- Built `admin.js` and wired `admin.html` with 7 mobile-first tabs:
  - **Review queue**: inspects pending plugins and pending version updates (`effects`, `paramsPreview`), edits metadata, approves/rejects (clearing `pendingUploads/{uid}`), deletes binaries via Worker `/admin/delete-file`, and rebuilds `catalog/main`.
  - **Reports**: lists open/closed reports, dismisses or rejects the reported plugin and closes the report.
  - **Reviews**: inspects per-plugin ratings, edits/deletes ratings, recomputes `ratingAvg`/`ratingCount`, and rebuilds `catalog/main`.
  - **Featured**: pins/unpins and orders plugins and apps in `catalog/main`.
  - **Users**: searches users, bans/unbans accounts, and expands per-user upload history and activity.
  - **Activity**: summary stats + filterable `auditLogs` stream; every admin action writes an `auditLogs` entry.
  - **Apps**: creates/edits apps and publishes APK versions via Worker `/admin/release` (or manual release URL fallback).
- Added responsive Phase 6 styles to `theme.css` (single-column phone layout, `>=44px` tap targets, zero gradients, zero emoji).
- Verified with `node --check admin.js`, zero-emoji/zero-gradient source scans, and headless Edge CDP across all 7 tabs at 360px/768px/1440px (stubbed Firebase SDK exercising Approve + audit log flow).

### Phase 7 - PWA: DONE (2026-12-03)

- Generated solid royal-blue PNG icons (`icons/icon-192.png`, `icons/icon-512.png`, `icons/icon-maskable-512.png`) and wrote `manifest.webmanifest` (`display: standalone`, `theme_color: #1836b8`, `background_color: #f4f6fb`).
- Linked `manifest.webmanifest` and `apple-touch-icon` in all 6 HTML pages; synced `ui.js` `themeColor` to `#f4f6fb` / `#07142f`.
- Created `sw.js` (`keyflaw-shell-v1`): precaches the app shell, caches Firebase compat CDN scripts stale-while-revalidate, bypasses Firestore/Auth/Workers endpoints, and supports offline navigation (`ignoreSearch: true` for `plugin.html?id=...` and `app.html?id=...`).
- Updated `store.js` so cached `localStorage` catalog and detail views still render cleanly offline even when `window.firebase` is unavailable.
- Added `beforeinstallprompt` / `appinstalled` handling in `ui.js` with an accessible, dismissible `.install-banner` (`>=44px` tap targets, zero emoji) and `window.KeyflawPWA`.
- Verified via `node --check` (`sw.js`, `ui.js`, `store.js`), zero-emoji/zero-gradient scans, and headless Edge CDP: active `sw.js` registration, `beforeinstallprompt` banner at 360px, and full offline navigation to `index.html` and `plugin.html?id=glow-pack` with the HTTP server stopped and network emulation offline.

### Storefront split & Play Store layout: DONE (2026-12-03)

- Split App Store (`index.html`, `data-view="apps"`) and Plugins (`plugins.html`, `data-view="catalog"`) with a 4-item navbar (`App Store`, `Plugins`, `Uploads`, `My Uploads`) so each view stays isolated.
- Redesigned App Store cards into Play Store-style install cards (72x72 icon, `Official` chip, Downloads / Latest / Package stats bar, primary `Install vX.Y` CTA, `Release notes` link, and collapsible changelog).

### Phase 8 - Migration & end-to-end verification: MIGRATED, PENDING GIT PUSH & LIVE PHONE CHECK (2026-12-03)

- Built `scripts/migrate.js` (`--dry-run` / `--apply`) and ran live migration (`--admin-uid bklSCQwSFOTP8qMXKiIyW1HwK4H3`):
  - Copied 11 unique `.kfpack` packages into `files/kfpack/` (3 timestamped duplicates removed).
  - Removed legacy `plugins/` folder and `.github/workflows/approve.yml`.
  - Committed 11 approved `plugins/` docs + `catalog/main` + `admins/bklSCQwSFOTP8qMXKiIyW1HwK4H3` to Firestore (`keyflaw`); verified public `catalog/main` read returns HTTP 200 with 11 plugins.
- Built `tests/e2e.verify.js` (`npm run test:e2e`) and passed full browser E2E suite in headless Edge across all flows and 360px viewports.
- Deployed Worker (`https://keyflaw-upload.kagedrop.workers.dev`) and verified `GET /` (`200`) and anonymous `POST /` (`401`).
- Remaining final steps: commit & push to `origin/main` for GitHub Pages deploy, publish the first APK in `admin.html`, and verify on a real Android phone.

### Admin Console Upgrades (Review queue split, Reviews search, Owner role): DONE (2026-12-03)

- Split `Review` tab into `.kfpack Review Queue` and `.kfplug Review Queue` collapsible `<details>` cards (plus collapsible `Approved listings`), renamed `Approve` to `Accept`, styled rejected cards red (`.is-rejected-entry`) with only `Recover` and `Delete` actions, and made rejection reasons optional for the Owner and compulsory for regular admins.
- Added live `Search plugins` filter input (`Filter by plugin name, ID, or author`) to the `Reviews` moderation tab.
- Added highest-power `Owner` role (`admins/{uid}.role === "owner"`), enforced in `firestore.rules` (deployed to `keyflaw`) and exposed as the Owner-only `Admins` tab in `admin.js` / `admin.html` / `auth.js`; promoted live `admins/bklSCQwSFOTP8qMXKiIyW1HwK4H3` to `role: "owner"`.
- Verified with `node --check`, zero-emoji/zero-gradient source scans, `npm run test:worker` (9/9 passed), and `npm run test:e2e` (`ALL PHASE 8 E2E CHECKS PASSED`).
