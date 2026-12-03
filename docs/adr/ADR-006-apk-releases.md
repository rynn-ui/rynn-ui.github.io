# ADR-006: Distribute APKs through GitHub Releases

- Status: Accepted
- Date: 2026-12-03

## Context

APK builds are roughly 95 MB. Committing them to the repository is technically possible below the 100 MiB hard limit, but every version would permanently grow git history and clone time, and GitHub explicitly advises against using repositories for binary distribution. The free Spark plan rules out Cloud Storage.

## Decision

Publish APKs as assets on GitHub Releases.

- An admin creates a release and uploads the APK from the admin console.
- The Worker verifies the admin's ID token and `admins/{uid}` document, then calls the GitHub Releases API with a server-side token.
- The resulting asset URL, version, versionCode, changelog, size, and release date are stored in `apps/{id}/versions/{v}`.
- `index.html` links "Download APK" to the stored release asset URL.
- The repository keeps only the 5 MB plugin packages, not APKs.

## Consequences

Positive:

- GitHub does not limit the total size or bandwidth of release assets, so APK hosting stays free at any realistic scale.
- Repository history stays small and clone times stay reasonable.
- Each APK version has a stable URL and a changelog.
- The admin console can publish a release without touching git.

Negative:

- Release creation and asset upload are GitHub API calls and count against the token's rate limit. This is negligible at app-release frequency.
- Each asset must stay under the plan's per-file limit (2 GiB on the free plan). A 95 MB APK is far below it.
- Release management is a second external dependency in the admin flow. A GitHub API failure must surface as a clear, non-emoji error.
- Deleting a release does not guarantee the asset is unreachable by anyone who saved the URL.

## Alternatives considered

- **Commit APKs to the repo.** Allowed under 100 MiB, but bloats history and invites support flags for infrastructure impact.
- **Cloud Storage on Blaze.** Requires billing.
- **raw.githubusercontent.com.** Undocumented throttling and no official bandwidth guarantee for large files.
- **Third-party file host.** Adds a vendor, credentials, and possibly ads or link expiry.
