---
name: Product workflow boundary
description: Confirmed cutoff for per-product statuses and rules for downstream stages.
---

The confirmed per-product workflow currently ends at Ready for Printing (البليت جاهز للطباعة). Do not infer completion from design approval, sorting, plate readiness, or printing events. Do not add cutting, finishing, packaging, or delivery stages until the actual departmental workflow is confirmed. Preserve explicit legacy terminal records separately from calculated prepress statuses; do not treat them as a newly modeled completion stage.

**Why:** Management needs statuses based only on verified employee actions, and a false completion status can mislead work planning.

**How to apply:** Keep the status calculation extensible, retain current internal states, and confirm actual downstream events and permissions with employees before adding stages.
