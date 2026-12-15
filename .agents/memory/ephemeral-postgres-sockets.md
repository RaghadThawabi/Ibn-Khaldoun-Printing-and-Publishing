---
name: Ephemeral PostgreSQL sockets
description: Local PostgreSQL startup settings for disposable integration-test clusters.
---

When starting a temporary PostgreSQL cluster in this workspace, pass a writable directory with `-k` for Unix sockets. The default `/run/postgresql` directory may not exist, causing the server to fail even though TCP binding is configured.

**Why:** The workspace does not guarantee the system PostgreSQL socket directory exists, while disposable clusters can use their own temporary data directory.

**How to apply:** Start test-only PostgreSQL with `-k <temporary-data-directory>` and bind TCP to loopback; never reuse the application database for destructive integration tests.
