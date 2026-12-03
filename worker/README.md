# Keyflaw Store Cloudflare Worker

Upgraded Worker replacing the legacy anonymous upload endpoint.

## Endpoints

- `GET /` — health check (`anonymousUpload: false`).
- `POST /` or `POST /upload` — authenticated plugin upload (`.kfpack` / `.kfplug`, `<= 5 MB`):
  - Verifies Firebase ID token (`Authorization: Bearer <idToken>`) via cached JWKS + WebCrypto RS256.
  - Checks `users/{uid}` (`banned != true`, `uploadCountToday < 3`) and `pendingUploads/{uid}` absence.
  - Commits package to `files/{type}/{pluginId}-{version}.{type}` via GitHub Contents API.
  - If `FIREBASE_SERVICE_ACCOUNT` is set and `metadata` is provided, atomically records `plugins/{id}` (or `versions/{v}`), `pendingUploads/{uid}`, `users/{uid}.uploadCountToday`, and `auditLogs` in Firestore.
- `POST /admin/delete-file` (or `DELETE /admin/file`) — admin-only deletion of `files/{kfpack|kfplug}/*`.
- `POST /admin/release` — admin-only GitHub Release creation and `.apk` asset upload.

## Secrets

Set secrets via Wrangler before deploying:

```powershell
cd worker
wrangler login
wrangler secret put GITHUB_TOKEN
# Optional, enables server-side uploadCountToday reset/increment + atomic Firestore commit:
wrangler secret put FIREBASE_SERVICE_ACCOUNT
wrangler deploy
```

## Local Verification with curl

```bash
# Anonymous upload must fail (401)
curl -i -X POST https://keyflaw-upload.kagedrop.workers.dev/ -F "file=@EMP.kfplug"

# Authenticated upload (replace $ID_TOKEN)
curl -i -X POST https://keyflaw-upload.kagedrop.workers.dev/ \
  -H "Authorization: Bearer $ID_TOKEN" \
  -F "file=@EMP.kfplug" \
  -F "pluginId=eclipse-masterpack" \
  -F "type=kfplug" \
  -F "version=1.0.0"
```
