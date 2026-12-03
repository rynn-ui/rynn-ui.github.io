# ADR-004: No Cloud Functions and no Cloud Storage

- Status: Accepted
- Date: 2026-12-03

## Context

The original Cloud Functions proposal covered three jobs: set admin custom claims, enforce upload limits, and handle file moves. Cloud Functions and Cloud Storage both require the Blaze plan. The project must remain on the free Spark plan.

## Decision

Use no Cloud Functions and no Cloud Storage.

- Authentication is Firebase Auth with Google sign-in.
- Authorization is Firestore security rules for client operations and token plus `admins/{uid}` checks in the Cloudflare Worker for privileged operations.
- Plugin binaries are committed to the GitHub repository (ADR-001).
- APKs are distributed as GitHub Releases (ADR-006).
- Upload limit checks run twice: in Firestore rules for the metadata transaction, and again in the Worker before it commits a binary.

## Consequences

Positive:

- The architecture fits the free tier with no billing account.
- There is no function cold start and no function deploy pipeline.
- The Worker is already deployed and is the only server-side component to maintain.

Negative:

- There is no trusted server that runs on a schedule. Daily counters reset on the next upload rather than at midnight, and there is no automated cleanup job. Orphaned binaries, if any, are removed by an admin action.
- The Worker's Firestore REST credentials bypass security rules. The Worker must therefore enforce bans, pending uploads, cooldowns, and admin checks itself. Rules and Worker logic can drift, so both must be tested.
- No Cloud Storage means binary hosting quality depends on GitHub. This is acceptable for 5 MB plugins and handled by Releases for APKs.
- Admin role management is a Firestore document rather than a custom claim (ADR-003).

## Alternatives considered

- **Upgrade to Blaze.** Removes every constraint, but adds a billing relationship and violates the stated free-tier requirement.
- **Cloud Functions only for admin claims and limits.** Still requires Blaze.
- **Firestore-only uploads via base64.** Document size is capped at 1 MiB, far below the 5 MB plugin limit, and every download would be a Firestore read.
