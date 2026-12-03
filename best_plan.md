# Keyflaw App Store — Full Build Plan

Transform rynn-ui.github.io from a static plugin list into a **free, fully-managed app store**: you post apps + releases, users upload plugins (`.kfpack` / `.kfplug`) after Google sign-in, and you manage everything (approve, reject, edit, ban, feature, moderate reviews, activity) from a browser admin console. No GitHub interaction needed for daily operations.

---

## Strict policies

- **No emoji in the website — strict.** Zero emoji anywhere in the UI: buttons, nav, toggles, badges, toasts, empty states, error/success messages, titles, admin console. All icons must be **inline SVG** (e.g., theme toggle uses drawn sun/moon icons, not ☀️/🌙 characters). Applies to every page and every future change.

## Architecture (100% free-tier)

```
                 ┌───────────────────────────────────────────────┐
 GitHub Pages    │  index.html · upload.html · my-uploads.html   │
 (no migration)  │  admin.html (unlinked, admin-gated)           │
                 └───────┬──────────────────────┬────────────────┘
                         │                      │
              Firebase JS SDK (CDN, compat)     │ HTTPS
              ┌────────────────┴────┐   ┌───────────▼──────────────┐
              │ Firebase Auth       │   │ Cloudflare Worker        │
              │  (Google sign-in)   │   │ (existing, upgraded)     │
              ├─────────────────────┤   │ · verifies ID token(JWKS,│
              │ Firestore           │   │   keys cached globally)  │
              │  catalog/ apps/     │   │ · ban + limits checks    │
              │  plugins/ users/    │   │ · commits plugin file to │
              │  admins/ auditLogs/ │   │   files/kfpack|kfplug/   │
              └─────────────────────┘   │ · admin delete endpoint  │
                                        └───────────┬──────────────┘
              APK releases ──► GitHub Releases      ▼
              (zero size/bandwidth limits)     GitHub repo = plugin
                                               binaries, never listed
```

**Key decisions (recorded as ADRs):**
- **Files in repo, state in Firestore** (ADR-001): Cloud Storage needs Blaze (user has free Spark project), so plugin binaries stay in the GitHub repo, committed by the Worker; catalog/users/status/logs live in Firestore. Site never lists the repo directory anymore.
- **APKs via GitHub Releases** (research-backed): officially zero size/bandwidth limits; repo commits stay for 5 MB plugins only.
- **No Cloud Functions** (ADR-004): they also require Blaze. Auth/role checks happen in Firestore security rules + Worker.
- **Retire**: anonymous upload path, `approve.yml` workflow (approval = Firestore status change, no file moves), the GitHub Contents API call (removes the 60 req/hr-per-IP limit entirely).
- **Hosting stays GitHub Pages** (ADR-002); admin identity via `admins/{uid}` Firestore doc (ADR-003).

**Free-tier safeguards (verified via docs/research/free-tier-limits.md):**
- **Catalog read optimization**: catalog served from one denormalized `catalog/main` doc + `localStorage` cache with TTL, so anonymous page views don't burn through 50k Firestore reads/day.
- **Worker**: cache JWKS keys globally (10 ms CPU is the real Worker constraint); 2–3 subrequests/req is far under the 50 limit.

## Data model (Firestore)

| Collection | Fields |
|---|---|
| `apps/{id}` | name, iconURL, description, featured (bool/order), downloadCount |
| `apps/{id}/versions/{v}` | version, versionCode, changelog, releaseAssetURL (GitHub Releases), size, releaseDate |
| `plugins/{id}` | **type** (`kfpack`/`kfplug`), name, author, description, tags[], screenshotURL, version, versionCode, effects[] (kfplug), paramsPreview, **status** (`pending/approved/rejected`), rejectReason, uploaderUid, uploaderName, fileRepoPath, fileSize, downloadCount, **featured**, ratingAvg, ratingCount, submittedAt, reviewedAt |
| `plugins/{id}/versions/{v}` | version history: version, versionCode, changelog, fileRepoPath, submittedAt, status |
| `plugins/{id}/ratings/{uid}` | stars (1–5), comment, displayName, updatedAt (one per user) |
| `reports/{id}` | pluginId, reporterUid, reason, details, status (`open/closed`), at |
| `users/{uid}` | displayName, photoURL, email, createdAt, lastSeen, **banned**, uploadCountToday, lastUploadDay |
| `pendingUploads/{uid}` | deterministic doc ID = user's uid; existence = user has a pending upload (zero reads to check, created/deleted in the same transaction as the plugin doc) |
| `admins/{uid}` | (existence = admin role) |
| `auditLogs/{id}` | actorUid, actorName, action (approve/reject/edit/ban/unban/delete/feature/login/upload), targetType, targetId, details, at |
| `catalog/main` | denormalized approved-plugin list + apps list, bumped on any approve/hide change (read by index.html) |

**Security rules:**
- Public read: `catalog/main`, approved plugins, apps, ratings on approved plugins
- Uploads: auth + not banned + no existing `pendingUploads/{uid}` doc + daily cooldown (`uploadCountToday < 3`, date-checked) — all in one transaction
- Ratings: auth + not banned + one doc per uid + only on approved plugins
- Reports: auth + not banned (open to all signed-in users)
- Admin writes (approve/reject/edit/ban/feature/delete): require `admins/{uid}` doc

## Shared specs (used by all phases)

**Theme system**
- CSS custom properties + `data-theme="light|dark"` on `<html>`; shared `theme.css`, SVG-icon toggle in nav on every page
- **Light = default**; choice persisted in `localStorage`; inline pre-paint script prevents flash (dark users always get dark)
- **Light (reference: KeyflawX screenshot)**: near-white bg `#f7f8fb`, deep-navy headings, white cards with soft purple/blue glow shadows, blue→purple gradient pill CTAs, gray chip badges
- **"Cute motion"**: floating glow pulse on icons, springy button hover/tap, card lift on hover, drifting gradient blobs in hero, smooth theme cross-fade — all off under `prefers-reduced-motion`
- **Dark**: current dark-navy palette, intensified glows, same layout

**Mobile + responsive (Android-first)**
- Mobile-first CSS; breakpoints 360px / 768px / desktop; single-column cards on phones
- ≥44px tap targets, thumb-reachable download buttons, compact nav (logo + toggle + menu)
- Native Android file picker for uploads; big tap zones; progress feedback
- Admin console fully usable one-column on a phone
- Lazy-loaded images, no bloat, subtle motion on small screens

---

# Phases

## Phase 0 — Setup & docs
Tasks:
1. Firebase console (you click, I instruct): enable Google sign-in; add `rynn-ui.github.io` + localhost to authorized domains; create Firestore in production mode; create web app → config into `firebase-config.js` (committed; keys are public, security via rules)
2. Write `GLOSSARY.md` (kfpack, kfplug, effect, suite.json, manifest.json, submission, approval, ban, featured, cooldown, etc.)
3. Write `docs/adr/` — ADR-001 file storage (repo+Firestore, no Blaze), ADR-002 hosting (GitHub Pages), ADR-003 admin model (admins collection), ADR-004 no Cloud Functions/Storage constraint, ADR-005 upload pipeline (Worker + JWKS), ADR-006 APKs via GitHub Releases, ADR-007 catalog read optimization
Done when: Firebase project ready, docs committed. (Research doc `docs/research/free-tier-limits.md` already done.)

## Phase 1 — Foundation: pages, theme, responsive shell
Tasks:
1. Shared assets: `theme.css` (light + dark tokens, cute-motion animations, reduced-motion guards), `ui.js` (nav, SVG icon set, theme toggle + localStorage persistence + pre-paint script), `firebase-config.js`
2. Page scaffolds: `index.html`, `upload.html`, `my-uploads.html`, `admin.html` (empty shells, correct nav/metadata)
Done when: all four pages render in both themes at 360px / 768px / desktop widths; toggle persists across reloads; no flash on dark; zero emoji anywhere.

## Phase 2 — Firebase wiring
Tasks:
1. Auth UI (Google sign-in button, account menu, sign out) on all relevant pages
2. On-login user doc upsert (createdAt/lastSeen/users collection) + login audit log
3. Full Firestore security rules (public reads, upload transaction checks, ratings/reports rules, admin gating) + rules unit checks
Done when: sign-in works on the live domain; banned/simulated non-admin users cannot write.

## Phase 3 — Store front (index.html)
Tasks:
1. Catalog from `catalog/main` + localStorage cache: `.kfpack` / `.kfplug` tabs, search, tag filters, sort (newest / most downloaded / top rated)
2. Cards (name, author, version chip, description, effect list for kfplug, screenshot, star rating, download button + counter) and featured/pinned carousel in hero
3. Plugin detail view (modal or `plugin.html?id=`): full description, screenshots, version history + changelogs, ratings & reviews list, review form (signed-in), Report button
4. Apps section: your apps with versions, changelog accordion, Download APK (GitHub Releases asset URL)
5. OG meta tag swapping for plugin/app share cards
Done when: catalog browses fast on mobile data; downloads count; share URL unfurls with image in a card checker.

## Phase 4 — Upload flow (upload.html + my-uploads.html)
Tasks:
1. upload.html: sign-in gate, banned check; file input (`.kfpack`/`.kfplug`, ≤5 MB) with client-side unzip + metadata auto-extract (kfpack: `suite.json` + `effect.json`; kfplug: `manifest.json` + per-effect `effect.json`); editable description, tags, screenshot URL; limits enforced (1 pending via `pendingUploads/{uid}` + 3/day cooldown) with friendly non-emoji errors; sends file to Worker
2. my-uploads.html: own submissions with status chips + reject reasons; upload new version of approved plugins (re-enters review, old version stays live, history accumulates)
Done when: a test upload of each type extracts correct metadata end-to-end and lands as pending.

## Phase 5 — Worker upgrade (Cloudflare)
Tasks:
1. Verify Firebase ID tokens via JWKS + WebCrypto (RSASSA-PKCS1-v1_5), keys cached at module scope
2. Upload endpoint: Firestore REST checks (not banned, no pending doc, cooldown) → commit file to `files/{type}/{id}-{version}.{ext}`
3. Admin endpoints: delete plugin file; create GitHub Release + upload APK asset (verify token + `admins/{uid}`)
4. Retire anonymous endpoint; delete `approve.yml` after migration
Done when: upload/approve/delete paths verified with curl + real tokens; anonymous upload rejected.

## Phase 6 — Admin console (admin.html)
Tasks:
1. Review queue: pending submissions with metadata + effect/param previews → Approve / Reject with reason / Edit metadata / Delete (via Worker admin endpoint); updates `catalog/main`
2. Reports queue (view, dismiss, reject plugin) + reviews moderation (edit/delete ratings)
3. Featured manager: pin/unpin + reorder plugins & apps for the hero
4. User management: list, ban/unban, per-user upload history + activity
5. Activity dashboard: logins, uploads, download counts, moderation audit trail
6. App manager: create/edit apps; publish versions (APK → GitHub Releases via Worker + changelog + versionCode)
Done when: full moderation loop works from a phone-sized viewport; every action lands in `auditLogs`.

## Phase 7 — PWA
Tasks:
1. Web manifest (icons, theme colors for both themes) + service worker: offline shell + cached catalog
2. Install prompt handling ("Add to Home Screen" on Android)
Done when: Lighthouse PWA installable check passes; catalog opens offline from cache.

## Phase 8 — Migration & end-to-end verification
Tasks:
1. One-time Node migration script: read 14 existing `plugins/*.kfpack`, extract `suite.json`/`effect.json`, dedupe timestamped duplicates, commit binaries to `files/kfpack/`, delete old `plugins/` folder, write Firestore docs (status=approved) + `catalog/main` + your `admins/{uid}` doc
2. E2E test pass: sign in → upload fake kfpack/kfplug → approve in admin → appears in catalog → rate/review → report → reject flow → version update flow → ban flow; featured pinning reflected in hero; dark persistence across visits; 360px viewport + real Android device check; zero-emoji sweep across all pages
Done when: entire checklist passes on the live site.
