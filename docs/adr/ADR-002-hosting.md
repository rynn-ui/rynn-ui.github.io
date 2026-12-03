# ADR-002: Keep GitHub Pages as the host

- Status: Accepted
- Date: 2026-12-03

## Context

The store is currently a static site served by GitHub Pages at `rynn-ui.github.io`. The new architecture adds Firebase Auth, Firestore, and a Cloudflare Worker, but the pages themselves remain static HTML, CSS, and JavaScript. Firebase Hosting was considered as part of introducing Firebase.

## Decision

Keep GitHub Pages as the web host. Do not migrate to Firebase Hosting.

## Consequences

Positive:

- No migration, no DNS change, no new deploy pipeline.
- Free, and already connected to the repository that holds the project.
- Static pages are easy to audit and cache.
- Firebase Auth and Firestore are consumed directly from the browser SDK, so the host is not involved in authentication or data access.

Negative:

- There is no server-side rendering. Social share metadata must be set on the client, which crawlers may not execute consistently.
- There is no built-in redirect rewriting. `plugin.html?id=` style links must work as static paths.
- Admin pages are reachable by URL. They are gated by Firebase Auth, Firestore rules, and Worker token checks, not by network location.
- Deploys are tied to git pushes to the Pages branch.

## Alternatives considered

- **Firebase Hosting.** Integrated with the rest of Firebase, but requires a migration and a second deploy path for no functional gain. It does not remove the need for a Worker or for Firestore.
- **Cloudflare Pages.** Would pair well with the Worker, but again requires a migration and does not change the architecture.
- **Netlify or Vercel.** Same migration cost with no benefit for a static site that already works.
