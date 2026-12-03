# ADR-001: Store plugin binaries in the GitHub repo, state in Firestore

- Status: Accepted
- Date: 2026-12-03

## Context

The store must host plugin packages up to 5 MB and APK builds up to roughly 95 MB. The Firebase project is on the free Spark plan. Cloud Storage requires the Blaze (pay-as-you-go) plan, and the project must stay free.

Plugin binaries are immutable once published: a new build is a new file at a new path. Their metadata changes often (status, ratings, downloads, featured order), so it belongs in a database rather than in files.

## Decision

- Plugin binaries live in the GitHub repository under `files/kfpack/` and `files/kfplug/`, named `{id}-{version}.{ext}`.
- The Cloudflare Worker commits binaries using the GitHub Contents API with a server-side token.
- Firestore stores the mutable state: `plugins/{id}`, `plugins/{id}/versions/{v}`, `apps/{id}`, `catalog/main`, users, admins, ratings, reports, and audit logs.
- The storefront never lists the repo directory. It reads Firestore and downloads from the `fileRepoPath` stored on the plugin document.
- APKs are the exception and use GitHub Releases (ADR-006) because of their size.

## Consequences

Positive:

- No Blaze requirement. The project stays on Spark.
- Downloads do not consume Firestore bandwidth or document reads.
- Plugin state changes (approve, reject, feature) are database updates, not file moves. The old `approve.yml` move-based workflow goes away.
- The Worker's token removes the unauthenticated Contents API limit of 60 requests per hour per IP.

Negative:

- Every published version permanently grows git history. With 5 MB packages this is acceptable for a small catalog, but it must be watched.
- GitHub blocks files above 100 MiB and warns above 50 MiB. The 5 MB plugin cap keeps this comfortable; APKs must not be committed.
- `raw.githubusercontent.com` has no documented bandwidth guarantee. It is acceptable for small plugin files but is not treated as a CDN.
- There is no per-file access control. Any file committed to a public repo is reachable if its URL is known. Plugin packages are public by design, so this is acceptable.
- Deleting a plugin file does not erase it from git history. A deletion only removes it from the current tree and from the catalog.

## Alternatives considered

- **Cloud Storage on Blaze.** Correct long-term object store, but violates the free-tier constraint.
- **Git LFS.** Adds a paid storage/bandwidth quota and still depends on GitHub infrastructure.
- **GitHub Releases for plugins.** Good for size and bandwidth, but plugin downloads are small and frequent, and keeping one release per plugin version adds release-management overhead. Revisit if plugin sizes or download volume grow.
- **External object storage (R2, S3).** Adds another vendor and credential; not needed at this scale.
