---
name: Design approval sequence
description: Confirmed printing company approval order for design revisions before prepress sorting.
---

Customer approval must be explicitly recorded on the exact latest design revision before the designer may submit it to management (`under_review`); customer approval alone must not silently submit the design, and management cannot review or approve before explicit designer submission. Uploading a new revision resets submission so every revised version requires a new customer approval. Only after management approves that submitted, customer-approved revision does the design enter the shared prepress library for sorting, plate preparation, and printing. No second management approval is required after sorting.

**Why:** The user explicitly confirmed this is the printing company's real business workflow (designer submits to customer first, then to management after customer approval) and corrected an earlier management-first assumption.

**How to apply:** Keep status calculation, decision recording, the management approval queue, and prepress eligibility aligned to customer-before-management ordering, while preserving technical approval requirements for ready-to-print items.
