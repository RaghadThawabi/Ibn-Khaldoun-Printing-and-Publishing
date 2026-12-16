---
name: Product workflow boundary
description: Confirmed cutoff for per-product statuses and rules for downstream stages.
---

After customer approval on the latest revision and explicit designer submission, Admin approval authorizes sorting and progression toward printing. The Designer still performs shared-library sorting and plate preparation; Admin approval alone must not mark a plate ready or start printing. Do not add a technical-approval gate or a second Admin approval after this decision. The current modeled product workflow ends at Ready for Printing (البليت جاهز للطباعة); do not infer printing completion, cutting, finishing, packaging, or delivery. Preserve historical records for retired workflow states rather than rewriting them.

**Why:** The user confirmed that management approval authorizes the work but does not replace the Designer's sorting and plate-preparation responsibilities; later printing stages still need a separate handoff.

**How to apply:** Model Admin approval as eligibility for sorting, then represent sorting/plate preparation separately. Do not make `awaiting_technical_approval` a required new-flow gate; retain historical values if needed for compatibility. Confirm the detailed digital sorting form and printing handoff before implementing them.
