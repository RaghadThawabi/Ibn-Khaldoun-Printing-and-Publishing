---
name: Item capability matching
description: Why item-to-skill requirements need a separate relation to the existing capability catalog.
---

Item requirements should reference the existing designer capability catalog rather than duplicate capability names or profile data.

**Why:** Existing staff relations only express which capabilities belong to a user. They cannot represent which capabilities an order item requires, and free-text fields cannot support reliable structured matching.

**How to apply:** Keep item requirements as relations to existing capability IDs. Do not backfill historical items or create another skill/specialization catalog.
