# ADR-007: Serve the catalog from one denormalized document with a client cache

- Status: Accepted
- Date: 2026-12-03

## Context

Firestore on Spark allows 50,000 document reads per day. A storefront that reads each approved plugin document on every page view costs one read per plugin per view. With a few hundred plugins and ordinary traffic, the daily quota becomes the tightest limit in the system. Most visitors are anonymous and only need the public catalog.

## Decision

- Maintain a single denormalized document, `catalog/main`, containing the approved plugin list and the apps list.
- The storefront reads `catalog/main` once per visit at most, not the `plugins` collection.
- Cache the catalog in `localStorage` with a time-to-live and serve the cached copy immediately while refreshing in the background.
- Rebuild `catalog/main` whenever an admin action changes public visibility: approve, reject, feature, edit of public fields, delete, or app version publish.
- Keep full descriptions, changelogs, and reviews out of the catalog document. A plugin detail view may read that plugin's own document and subcollections.
- Keep the document under the 1 MiB limit. If the catalog approaches the limit, move long descriptions to detail documents and keep only summaries in the catalog.

## Consequences

Positive:

- A typical storefront visit costs one read instead of one read per plugin.
- Cached revisits cost zero reads until the TTL expires.
- The page renders from cache instantly and refreshes without blocking.
- The admin console already knows when public data changes, so cache invalidation is deterministic.

Negative:

- The catalog is eventually consistent. A newly approved plugin can take up to one TTL to appear for a visitor with a warm cache. Admin actions bump the document, and a version or timestamp field lets clients detect staleness.
- `catalog/main` is a single hot document for writes. Writes happen only on admin actions, so volume is low, but a bulk approval should batch into one write.
- The 1 MiB document limit caps how much can be denormalized. Descriptions must be truncated or moved.
- Approval logic must rebuild the catalog correctly. A missed bump leaves the storefront stale, so the admin console treats the rebuild as part of the approve and reject actions and records it in the audit log.
- Security rules must allow public read of `catalog/main` while keeping pending and rejected plugins private.

## Alternatives considered

- **Query the `plugins` collection per page.** Simple, but one read per plugin per view and quickly exhausts the daily quota.
- **Paginated queries.** Reduces reads per view but adds pagination UI and still costs reads proportional to catalog size.
- **Rebuild a static JSON file in CI.** Removes Firestore reads entirely, but reintroduces a git workflow for daily operations, which contradicts the no-GitHub-interaction goal.
- **Cache at the Worker or CDN.** Useful later, but the site is hosted on GitHub Pages and the catalog is read directly from Firestore. The client cache delivers most of the benefit with no new infrastructure.
