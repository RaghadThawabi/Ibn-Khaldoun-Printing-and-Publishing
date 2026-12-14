---
name: Replit App Storage GCS client version
description: Keep @google-cloud/storage on major 7 (^7.19.0) and google-auth-library on ^9.15.1 in api-server
---

Keep `@google-cloud/storage` pinned to major 7 (`^7.19.0`) and `google-auth-library` to `^9.15.1` in `artifacts/api-server/package.json`.

**Why:** `@google-cloud/storage` v9 with `google-auth-library` v11 calls `GoogleAuth.findAndCacheProjectId()` on `file.exists()` / metadata / download requests and throws `Unable to detect a Project Id in the current environment` against Replit's App Storage sidecar credentials (`projectId: ""`), causing HTTP 503 on `POST /api/orders/:orderId/attachments` and downloads.

**How to apply:** Never upgrade `@google-cloud/storage` to v9+ or `google-auth-library` to v11+ when using Replit App Storage sidecar authentication.
