---
name: Dashboard status counting
description: Confirmed dashboard rules for active design counts and order responsibility.
---

Paused products do not count as active design/in-progress work. `awaiting_customer_approval` is counted separately from `in_design`, and dashboard counters must use the same authoritative product workflow calculation as detailed product statuses. The order creator is the responsible person; remove the separate “awaiting responsible” card from the Admin dashboard.

**Why:** The user confirmed these counting rules to prevent dashboard totals from disagreeing with product-level workflow states.

**How to apply:** Keep pause as its own status count, exclude paused products from active design counts, avoid overlapping customer-wait and in-design counts, and remove only the Admin dashboard card while preserving unrelated role views.
