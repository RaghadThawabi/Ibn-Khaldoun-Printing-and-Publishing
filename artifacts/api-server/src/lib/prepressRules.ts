import {
  hasCustomerThenManagementApproval,
  type ReviewerDecision,
} from "./reviewDecisionRules";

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

export const ACTIVE_PLATE_STATUSES = [
  "preparing",
  "ready_for_printing",
  "printing_in_progress",
  "printing_completed",
] as const;

export type ActivePlateStatus = (typeof ACTIVE_PLATE_STATUSES)[number];

export const PRINT_READY_PLATE_STATUSES = [
  "ready_for_printing",
  "printing_in_progress",
  "printing_completed",
] as const;

export type PrintReadyPlateStatus = (typeof PRINT_READY_PLATE_STATUSES)[number];

const knownPlateStatusSet = new Set<string>(PLATE_STATUSES);
const activePlateStatusSet = new Set<string>(ACTIVE_PLATE_STATUSES);
const printReadyPlateStatusSet = new Set<string>(PRINT_READY_PLATE_STATUSES);

export function isKnownPlateStatus(
  status: string | null | undefined,
): status is PlateStatus {
  return typeof status === "string" && knownPlateStatusSet.has(status);
}

export function isActivePlateStatus(
  status: string | null | undefined,
): status is ActivePlateStatus {
  return typeof status === "string" && activePlateStatusSet.has(status);
}

export function isPrintReadyPlateStatus(
  status: string | null | undefined,
): status is PrintReadyPlateStatus {
  return typeof status === "string" && printReadyPlateStatusSet.has(status);
}

export const BLOCKED_PREPRESS_ITEM_STATUSES = [
  "cancelled",
  "on_hold",
  "delivered",
] as const;

export const BLOCKED_PREPRESS_ORDER_OVERRIDES = [
  "cancelled",
  "on_hold",
] as const;

export type PrepressEligibilityResult =
  | { eligible: true }
  | { eligible: false; reason: string };

export function isOrderAndItemEligibleForPrepress(
  itemStatus: string,
  orderStatusOverride: string | null | undefined,
): PrepressEligibilityResult {
  if (orderStatusOverride === "cancelled") {
    return {
      eligible: false,
      reason: "لا يمكن إدخال منتج ضمن طلب ملغي إلى مرحلة ما قبل الطباعة أو متابعة تجهيزه.",
    };
  }
  if (orderStatusOverride === "on_hold") {
    return {
      eligible: false,
      reason: "لا يمكن إدخال منتج ضمن طلب معلّق إلى مرحلة ما قبل الطباعة أو متابعة تجهيزه.",
    };
  }
  if (itemStatus === "cancelled") {
    return {
      eligible: false,
      reason: "لا يمكن إدخال منتج ملغي إلى مرحلة ما قبل الطباعة أو متابعة تجهيزه.",
    };
  }
  if (itemStatus === "on_hold") {
    return {
      eligible: false,
      reason: "لا يمكن إدخال منتج معلّق إلى مرحلة ما قبل الطباعة أو متابعة تجهيزه.",
    };
  }
  if (itemStatus === "delivered") {
    return {
      eligible: false,
      reason: "لا يمكن إدخال منتج تم تسليمه إلى مرحلة ما قبل الطباعة أو متابعة تجهيزه.",
    };
  }
  return { eligible: true };
}

export function canItemEnterPrepressSorting(input: {
  requiresSorting: boolean;
  itemStatus: string;
  orderStatusOverride: string | null | undefined;
  designRequired: boolean;
  hasApprovedLatestRevision: boolean;
  hasDirectFile: boolean;
  hasActivePlate: boolean;
}): boolean {
  if (!input.requiresSorting) return false;
  if (!isOrderAndItemEligibleForPrepress(input.itemStatus, input.orderStatusOverride).eligible) {
    return false;
  }
  if (input.hasActivePlate) return false;
  if (input.designRequired) return input.hasApprovedLatestRevision;
  return input.hasDirectFile;
}

export function hasRequiredApprovalsForSorting(
  latestRevisionId: number | null,
  decisions: Array<ReviewerDecision & { revisionId: number }>,
  _requiresTechnicalApproval = false,
): boolean {
  if (!latestRevisionId) return false;
  const revisionDecisions = decisions.filter(
    (decision) => decision.revisionId === latestRevisionId,
  );
  return hasCustomerThenManagementApproval(revisionDecisions);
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
