---
name: Unified role model
description: Confirmed target role consolidation and legacy-account preservation rules.
---

The target has one administrative role, `Admin`; there is no separate Manager role or label. Admin and former Manager users should have the same full administrative permissions. Order Reception creates orders and tracks status but does not change departmental workflow stages. Production Employee permissions are not being redefined. Accountant is not a target role; do not delete historical records or silently reassign them.

**Why:** The user confirmed this role model and explicitly required a non-destructive, backward-compatible consolidation that preserves access.

**How to apply:** Before implementing role changes, inspect auth, authorization, invitations, UI selectors, and stored role columns. Keep user IDs, status, branch links, and history. Support legacy `manager` values during a staged transition to canonical `admin`, and require an explicit disposition for any historical unsupported role before changing its access.
