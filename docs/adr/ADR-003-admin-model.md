# ADR-003: Admin identity is the `admins/{uid}` collection

- Status: Accepted
- Date: 2026-12-03

## Context

The admin console needs a reliable way to decide who may approve, reject, edit, ban, feature, delete, and publish releases. Firebase custom claims are the usual mechanism, but setting them requires the Admin SDK, which here would mean Cloud Functions on Blaze.

## Decision

Admin role is the existence of a Firestore document at `admins/{uid}`.

- Firestore security rules require `exists(/databases/$(database)/documents/admins/$(request.auth.uid))` for admin writes.
- The Worker verifies the ID token, then checks the same document through the Firestore REST API before file deletion or release creation.
- Granting or revoking admin is a single document create or delete in the Firebase console.
- Admin actions write an `auditLogs` entry with the actor UID, actor name, action, target, and timestamp.

## Consequences

Positive:

- Works entirely on Spark. No Cloud Functions, no Admin SDK deployment.
- Role changes take effect immediately and need no token refresh or redeploy.
- The role is visible and auditable in one place.
- Rules and Worker share a single source of truth.

Negative:

- Every admin-gated rules check costs a document read. Rules reads count against the 50,000 reads per day quota even when access is denied.
- The Worker must make an extra Firestore REST call per privileged request, which adds a subrequest but stays far below the 50-subrequest limit.
- There is no role hierarchy. Admin is binary; finer roles would need fields on the document and matching rules.
- `admins` documents are not readable by the client for arbitrary UIDs. The UI learns admin status from an authenticated read of its own `admins/{uid}` document.

## Alternatives considered

- **Custom claims.** The standard Firebase approach, but requires the Admin SDK and therefore Cloud Functions and Blaze.
- **Hardcoded UID list.** Simple, but every change needs a code deploy and the list leaks into public source.
- **Email allowlist.** Weak against account changes and harder to audit than a UID document.
