export function normalizeMaterialName(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .toLowerCase();
}

export const PLATE_STATUSES = [
  "preparing",
  "ready_for_printing",
  "printing_in_progress",
  "printing_completed",
  "cancelled",
] as const;

export type PlateStatus = (typeof PLATE_STATUSES)[number];

export function hasManagementApprovalForSorting(
  latestRevisionId: number | null,
  decisions: Array<{ revisionId: number; reviewerType: string; outcome: string }>,
  requiresTechnicalApproval: boolean,
): boolean {
  if (!latestRevisionId) return false;
  const latestByType = new Map<string, string>();
  for (const decision of decisions) {
    if (decision.revisionId !== latestRevisionId) continue;
    latestByType.set(decision.reviewerType, decision.outcome);
  }
  const managementApproved = latestByType.get("management") === "approved";
  if (!managementApproved) return false;
  if (requiresTechnicalApproval) {
    return latestByType.get("technical") === "approved";
  }
  return true;
}

export function isCompatibleMaterial(plateMaterial: string, itemMaterial: string | null | undefined): boolean {
  if (!itemMaterial || !itemMaterial.trim()) return false;
  return normalizeMaterialName(plateMaterial) === normalizeMaterialName(itemMaterial);
}

export function canTransitionPlateStatus(current: PlateStatus, next: PlateStatus): boolean {
  if (current === "preparing") {
    return next === "ready_for_printing" || next === "cancelled";
  }
  if (current === "ready_for_printing") {
    return next === "printing_in_progress" || next === "cancelled";
  }
  if (current === "printing_in_progress") {
    return next === "printing_completed";
  }
  return false;
}
