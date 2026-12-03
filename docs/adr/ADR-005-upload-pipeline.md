# ADR-005: Upload pipeline uses the Worker with JWKS token verification

- Status: Accepted
- Date: 2026-12-03

## Context

Uploads must be limited to signed-in users who are not banned, who have no pending submission, and who have not exceeded three uploads that day. The binary must be stored where the free tier allows, and the uploader's identity must be proven without a session server.

The existing Worker accepts anonymous uploads and commits them. That path has no identity, no limits, and no role checks.

## Decision

Uploads flow through the Cloudflare Worker.

1. `upload.html` requires Google sign-in and sends the package plus metadata to the Worker with the Firebase ID token as a bearer token.
2. The Worker verifies the ID token signature with WebCrypto (`RSASSA-PKCS1-v1_5`, RS256) against the Firebase JWKS, then validates `exp`, `iat`, `aud` (project ID), `iss` (`https://securetoken.google.com/{projectId}`), and `sub` (UID).
3. JWKS keys are cached at module scope and refreshed according to the key endpoint's cache headers. The key fetch is not repeated per request.
4. The Worker uses the Firestore REST API to check `users/{uid}` for a ban, `pendingUploads/{uid}` for an existing submission, and the daily counter fields. It rejects on any failure before committing anything.
5. On success, the Worker commits `files/{type}/{id}-{version}.{ext}` through the GitHub Contents API.
6. The authenticated client completes a Firestore transaction that creates or updates the plugin document, creates `pendingUploads/{uid}`, and updates `users/{uid}.uploadCountToday` and `lastUploadDay`. Security rules re-check the same conditions.
7. If the metadata transaction fails after the binary is committed, the orphan file is removed by an admin delete action and the failure is recorded. The client shows a non-emoji error message.

The anonymous upload endpoint is retired. Approval is a Firestore status change and does not move files, so the `approve.yml` workflow is deleted after migration.

## Consequences

Positive:

- Upload identity is proven cryptographically without a session server.
- Limits are enforced twice: cheaply in rules for the database write, and early in the Worker to avoid wasted repo commits.
- The unauthenticated GitHub Contents API limit disappears because the Worker commits with a token.
- The Worker stays within free-plan limits: two to three subrequests per request and one RS256 verification, which fits the 10 ms CPU budget.

Negative:

- Two enforcement points must stay in sync. The Worker's privileged Firestore reads bypass rules, so a bug in the Worker is not caught by rules.
- The commit is not atomic with the Firestore transaction. A failed metadata write can leave an orphan binary.
- Upload latency includes a token verification, up to three Firestore REST calls, and a GitHub commit.
- The upload payload must stay small. Large JSON parsing plus crypto can approach the 10 ms CPU limit.

## Alternatives considered

- **Client commits directly to GitHub.** Exposes a token in the browser and cannot be trusted.
- **Cloud Functions upload handler.** Requires Blaze.
- **Anonymous upload with review.** The current behavior; it cannot enforce who uploaded what, bans, or cooldowns.
