# Free-Tier Limits Research: Firebase (Spark) + Cloudflare Workers (Free) + GitHub

Researched 2026-12-03 against primary sources only. Context: app-store site on GitHub Pages, Firebase Auth (Google sign-in) + Firestore on Spark (no Blaze), existing Cloudflare Worker (free plan), GitHub repo for plugin binaries (~5 MB, up to ~95 MB APKs).

---

## 1. Firestore on the Spark (free) plan

Source: https://firebase.google.com/docs/firestore/quotas

Free quotas (per project, **exactly one free database** per project; reset daily ~midnight Pacific):

| Quota | Spark free tier |
|---|---|
| Stored data | 1 GiB |
| Document reads | 50,000/day |
| Document writes | 20,000/day |
| Document deletes | 20,000/day |
| Outbound data transfer | 10 GiB/month |

Standard limits relevant to us:

- **Max document size: 1 MiB** (1,048,576 bytes); max field value 1 MiB − 89 bytes. Max document name 6 KiB.
- Max composite indexes: **200 on the free plan** (1,000 with billing). Single-field configs: 200 on free plan.
- Transaction time limit 270 s; max API request size 10 MiB.

### Gotchas for per-page catalog reads + download counters

- **Every page view by anonymous visitors consumes reads.** A catalog page that queries N plugin docs costs N reads per view. 50k reads/day ≈ ~330 page views/day for a 150-plugin catalog. Mitigations: fewer docs per page (pagination), client-side caching, static/CDN caching of rendered data, or denormalizing the whole catalog into a single (≤1 MiB) document that is 1 read per fetch.
- **Security-rule `get()`/`exists()`/`getAfter()` calls count as reads** (billed/against quota even if the request is denied): https://firebase.google.com/docs/firestore/pricing (see "Rules Pricing" note in https://firebase.google.com/docs/firestore/security/rules-conditions).
- **Download counters = 1 write per download.** 20k writes/day is generous for a small site, but Firestore has no hard published limit number for single-document contention on the free plan; the best-practices doc explicitly warns that high write rates **to a single document** (e.g., one popular plugin's counter doc) cause contention, latency, or errors: https://firebase.google.com/docs/firestore/best-practices#updates_to_a_single_document. If a single download counter could exceed ~1 write/second, use a sharded/distributed counter (https://firebase.google.com/docs/firestore/solutions/counters) or the REST `FieldValue.increment` on multiple shards.
- Outbound transfer 10 GiB/month only covers Firestore responses (small), not binary downloads — binaries come from GitHub raw/releases, so this is fine.

---

## 2. Firebase Auth (Google sign-in) on Spark

Sources: https://firebase.google.com/docs/auth/limits and https://cloud.google.com/identity-platform/pricing

- **Google sign-in is free.** Google/"Social" is a **Tier 1** provider in Identity Platform pricing; Tier 1 = email, phone, anonymous, social. Free allowance is 0–50,000 MAU at $0.00 (on Blaze this is the free allotment; on Spark you never pay).
- **Spark "instrumentless" daily limits** (from `docs/auth/limits`, per project):
  - **Tier 1 providers (incl. Google sign-in): 3,000 Daily Active Users/day.**
  - Tier 2 (OIDC/SAML): 2 DAU/day (irrelevant to us).
- Other limits: new account creation **100 accounts/hour per IP**; registered accounts unlimited; token service 18,000 exchanges/minute per project.
- No MAU cap on Spark below 3,000 DAU/day for Google sign-in — comfortably enough for a small app-store site.

**Verdict: no changes needed.** Google sign-in on Spark is free and the 3,000 DAU/day ceiling is the only practical cap.

---

## 3. Cloudflare Workers free plan

Source: https://developers.cloudflare.com/workers/platform/limits/

| Limit | Workers Free |
|---|---|
| Requests | **100,000/day** (reset midnight UTC; over limit → Error 1027; configurable fail-open/fail-closed) |
| CPU time per request | **10 ms** (network wait time does NOT count; avg Worker ~2.2 ms; auth/parse workloads typically 10–20 ms — can occasionally trip the limit, error 1102) |
| Memory | 128 MB/isolate |
| **Subrequests per invocation** | **50** (each redirect hop counts; Cache API calls share the same quota) |
| Simultaneous open connections/request | 6 |
| Duration (HTTP, wall clock) | No hard limit while client connected |

### Our Worker: GitHub API + Firestore REST in one request

- 2–3 subrequests per invocation is **far below** the 50-subrequest limit. Fine.
- **JWT verification via JWKS + WebCrypto: yes, fully supported.** Workers implements the full Web Crypto surface; `RSASSA-PKCS1-v1_5` (RS256) supports `verify()` and `importKey()` (including JWK format): https://developers.cloudflare.com/workers/runtime-apis/web-crypto/ (supported-algorithms table).
  - Firebase ID tokens are RS256; verify `kid` against the public keys at `https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com` (X.509) or the JWK form `https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com`. Required claims: `exp`, `iat`, `aud` = project ID, `iss` = `https://securetoken.google.com/<projectId>`, `sub` = uid, `auth_time`. Source: https://firebase.google.com/docs/auth/admin/verify-id-tokens
  - Cache the JWKS at isolate/global scope and honor the `Cache-Control: max-age` from the key endpoint — that way JWKS fetching costs a subrequest only rarely, and 10 ms CPU is enough for one RS256 verify (crypto.subtle is native and fast).
- Watch item: 10 ms CPU is the tightest constraint; if the Worker does heavy JSON parsing of large payloads in addition to JWT verification it may intermittently hit 1102. Keep payloads small.

**Verdict: architecture works on free plan.** No changes needed; just keep per-request work lean and cache JWKS globally.

---

## 4. GitHub: file sizes, raw bandwidth, Contents API rate limits

Sources: https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github and https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api?apiVersion=2022-11-28

- **File size limits (regular git commits):** warning at **> 50 MiB** (push still succeeds); **hard block > 100 MiB**. Browser upload limit 25 MiB. Recommended repo size < 1 GB (strongly < 5 GB).
- **~95 MB APK commits are technically allowed** (under 100 MiB) but inadvisable: every version bumps history size, clone times balloon, and repos that "excessively impact infrastructure" get flagged by Support. **GitHub's official recommendation for distributing binaries is Releases**, and: "We don't limit the total size of the binary files in the release or the bandwidth used to deliver them" (each release asset must be under the plan's Git LFS max file size — 2 GiB on free). So: ship APKs as **release assets** (no bandwidth limit, no git bloat), keep ≤ 50 MB plugins in git only if you accept history growth — better to use releases for those too.
- **raw.githubusercontent.com bandwidth/rate limits: NOT officially documented.** GitHub publishes no numbers for raw bandwidth; it is subject to undocumented abuse throttling, and the docs' official answer for binary distribution is Releases (see above). Do not treat raw URLs as a guaranteed CDN for 95 MB APKs.
- **Contents API (api.github.com) unauthenticated: 60 requests/hour, keyed to the originating IP** (5,000/hr with a PAT; GitHub Apps 5,000+/hr installation tokens). Secondary limits also exist (≤900 points/min per endpoint, etc.).
- **If we STOP calling the Contents API entirely** and serve metadata from Firestore + binaries via raw/release URLs: the 60/hr limit becomes irrelevant — it only applies to `api.github.com` REST calls. `raw.githubusercontent.com` and release-asset downloads are not counted against the API rate limit.

**Verdict: plan is sound.** Use release assets for 95 MB APKs (raw for small files is fine but throttling is undocumented). Dropping the Contents API removes the only hard rate-limit risk.

---

## 5. Firestore security rules: "max 1 pending upload per user"

Sources: https://firebase.google.com/docs/firestore/security/rules-conditions (Access other documents / getAfter, Access call limits) and https://firebase.google.com/docs/firestore/quotas (Security rules limits)

**Yes, it's possible, but only via one of two patterns — rules cannot run queries:**

1. **Deterministic doc ID (recommended):** make the pending upload document ID the user's UID, e.g. `match /pendingUploads/{uid} { allow create: if request.auth.uid == uid; }`. A user physically cannot create a second pending doc — IDs are unique. No `getAfter()` needed, costs 0 extra reads.
2. **Counter + `getAfter()` in a transaction:** keep a counter/status doc per user (e.g. `users/{uid}` with `pendingCount`), and enforce:
   ```
   allow create: if getAfter(/databases/$(db)/documents/users/$(request.auth.uid)).data.pendingCount <= 1
   ```
   within a transaction/batched write that atomically writes both the upload doc and the counter. The docs confirm `getAfter()` "access[es] the state of a document after a transaction or batch of writes completes but before the transaction or batch commits" and is exactly for "sets of writes that must take place together as a transaction or batch."

### Caveats

- **Rules can't count a collection.** `exists()`/`get()` check one document; you cannot query "how many docs in `uploads` have `status == 'pending'` and `owner == uid`". Pattern 2 works only if *every* writer path (including the Worker, if it writes via REST with IAM) maintains the counter consistently. Note: Admin-SDK/REST writes with IAM credentials **bypass rules entirely** (rules-conditions doc) — the Worker would have to self-enforce.
- **Access-call limits:** 10 `get()/exists()/getAfter()` calls for single-doc requests; 20 for transactions/batched writes (and 10 per individual operation inside). Exceeding → permission denied. Fine for our simple rule.
- **Rules reads are billed/against quota** even when the request is denied (each `get()`/`getAfter()` = 1 document read).
- `getAfter()` only gives the atomicity guarantee inside a transaction/batch; a client doing a plain non-atomic `create` won't be meaningfully constrained if the counter check depends on a write in the same batch being applied — design the client flow to use `runTransaction`.

---

## What would BREAK or force architecture changes

**Nothing is a hard blocker.** All planned components fit their free tiers. Watch items, in priority order:

1. **50k Firestore reads/day** — the tightest quota. Anonymous catalog page views consume reads per document per view. Cache aggressively (client + Worker-level caching via Cache API) or denormalize the catalog into one document. This is a scaling cliff, not a launch blocker.
2. **95 MB APKs in git are allowed (< 100 MiB hard limit) but should move to GitHub Releases** — officially zero bandwidth/size limits for release assets, no repo-history bloat, and raw.githubusercontent.com throttling is undocumented anyway.
3. **Worker 10 ms CPU limit (free)** — JWT RS256 verify + JSON handling fits, but it's the most likely source of intermittent 1102 errors; verify JWKS via WebCrypto (`RSASSA-PKCS1-v1_5` is fully supported) and cache keys in global scope.
4. **Download counters on popular plugins** — contention on a single counter document at >~1 write/sec causes errors; shard the counter if a plugin goes viral.
5. **"Max 1 pending upload" rule** — enforceable, but prefer the deterministic-doc-ID pattern (0 reads, no transaction needed) over `getAfter()`+counter; and remember the Worker's privileged Firestore REST writes bypass rules entirely.
6. **Auth ceiling: 3,000 DAU/day (Google sign-in) on Spark** and 100 account creations/hour/IP — non-issue for a small site.

---

## Sources

- Firestore quotas & free tier: https://firebase.google.com/docs/firestore/quotas
- Firestore best practices (single-document updates, hotspots): https://firebase.google.com/docs/firestore/best-practices
- Firestore rules conditions (`getAfter()`, access-call limits, rules-read billing): https://firebase.google.com/docs/firestore/security/rules-conditions
- Firebase Auth limits (Spark instrumentless DAU, account creation): https://firebase.google.com/docs/auth/limits
- Identity Platform pricing tiers (Tier 1 = social/Google, 50k MAU free): https://cloud.google.com/identity-platform/pricing
- Firebase ID token verification (RS256, public key endpoints, claims): https://firebase.google.com/docs/auth/admin/verify-id-tokens
- Cloudflare Workers plan limits (requests, CPU, subrequests): https://developers.cloudflare.com/workers/platform/limits/
- Cloudflare Workers Web Crypto (RSASSA-PKCS1-v1_5 support): https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- GitHub large files (50 MiB warning, 100 MiB block, Releases guidance): https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github
- GitHub REST rate limits (60/hr unauthenticated per IP): https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api?apiVersion=2022-11-28
