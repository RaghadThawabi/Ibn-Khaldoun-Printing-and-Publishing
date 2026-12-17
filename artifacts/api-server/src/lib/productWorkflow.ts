import {
  isActivePlateStatus,
  isPrintReadyPlateStatus,
} from "./prepressRules";
import {
  hasCustomerThenManagementApproval,
  latestReviewerDecisions,
  type ReviewerDecision,
} from "./reviewDecisionRules";

export const productWorkflowStatuses = [
  "new",
  "awaiting_design",
  "in_design",
  "design_paused",
  "needs_revision",
  "customer_changes_requested",
  "awaiting_customer_approval",
  "customer_approved_awaiting_submission",
  "awaiting_management_approval",
  "management_changes_requested",
  "awaiting_sorting",
  "preparing_plate",
  "ready_for_printing",
  "on_hold",
  "cancelled",
  "outside_confirmed_scope",
] as const;

export type ProductWorkflowStatus = (typeof productWorkflowStatuses)[number];

export type ProductWorkflowInput = {
  itemStatus: string;
  orderStatusOverride?: string | null;
  designRequired: boolean;
  designStatus: string;
  designType: string | null;
  requiresSorting: boolean;
  hasDirectFile: boolean;
  pausedTask: boolean;
  taskStatus?: string | null;
  activePlateStatus: string | null;
  activePlateRevisionMatchesLatest?: boolean;
  decisions: ReviewerDecision[];
};

const approvalStageByReviewer: Record<string, ProductWorkflowStatus> = {
  customer: "awaiting_customer_approval",
  management: "awaiting_management_approval",
};

function nextApprovalStage(
  _designType: string | null,
  decisions: ProductWorkflowInput["decisions"],
): ProductWorkflowStatus {
  const latest = latestReviewerDecisions(decisions);
  const customer = latest.get("customer");
  const management = latest.get("management");
  const managementApprovalIsCurrent =
    customer?.outcome === "approved" &&
    management?.outcome === "approved" &&
    management.index > customer.index;
  const nextReviewer =
    customer?.outcome !== "approved"
      ? "customer"
      : !managementApprovalIsCurrent
        ? "management"
        : undefined;
  return nextReviewer
    ? approvalStageByReviewer[nextReviewer]
    : "awaiting_management_approval";
}

function allRequiredApprovalsRecorded(input: ProductWorkflowInput): boolean {
  return hasCustomerThenManagementApproval(input.decisions);
}

export function calculateProductWorkflowStatus(
  input: ProductWorkflowInput,
): ProductWorkflowStatus {
  // Order-level cancellation/hold always takes precedence and cannot be hidden by an active plate.
  if (input.orderStatusOverride === "cancelled" || input.itemStatus === "cancelled") {
    return "cancelled";
  }
  if (input.orderStatusOverride === "on_hold" || input.itemStatus === "on_hold") {
    return "on_hold";
  }
  // Preserve explicit legacy terminal records without inventing any downstream stage.
  if (input.itemStatus === "delivered") return "outside_confirmed_scope";

  if (input.designRequired) {
    if (
      input.pausedTask &&
      [
        "waiting",
        "in_progress",
        "awaiting_customer_approval",
        "under_review",
        "requires_revision",
      ].includes(input.designStatus)
    ) {
      return "design_paused";
    }
    if (input.designStatus === "requires_revision") {
      const latest = latestReviewerDecisions(input.decisions);
      const customer = latest.get("customer");
      const management = latest.get("management");
      if (
        management?.outcome === "returned" &&
        (!customer || management.index >= customer.index)
      ) {
        return "management_changes_requested";
      }
      if (customer?.outcome === "changes_requested") {
        return "customer_changes_requested";
      }
      return "needs_revision";
    }
    if (input.designStatus === "waiting") return "awaiting_design";
    if (input.designStatus === "in_progress") {
      const latest = latestReviewerDecisions(input.decisions);
      const customer = latest.get("customer");
      if (customer?.outcome === "changes_requested") {
        return "customer_changes_requested";
      }
      if (customer?.outcome === "approved") {
        return "customer_approved_awaiting_submission";
      }
      if (input.taskStatus === "waiting_for_customer_approval") {
        return "awaiting_customer_approval";
      }
      return "in_design";
    }
    if (input.designStatus === "awaiting_customer_approval") {
      const latest = latestReviewerDecisions(input.decisions);
      const customer = latest.get("customer");
      if (customer?.outcome === "changes_requested") {
        return "customer_changes_requested";
      }
      if (customer?.outcome === "approved") {
        return "customer_approved_awaiting_submission";
      }
      return "awaiting_customer_approval";
    }

    if (input.designStatus === "under_review") {
      const latest = latestReviewerDecisions(input.decisions);
      if (latest.get("customer")?.outcome === "changes_requested") {
        return "customer_changes_requested";
      }
      return nextApprovalStage(input.designType, input.decisions);
    }

    if (input.designStatus !== "approved") return "awaiting_design";
    if (!allRequiredApprovalsRecorded(input)) {
      return nextApprovalStage(input.designType, input.decisions);
    }
  }

  if (input.requiresSorting) {
    if (!input.designRequired && !input.hasDirectFile) {
      return "new";
    }
    const plateMatchesLatestRevision =
      !input.designRequired || input.activePlateRevisionMatchesLatest !== false;
    if (plateMatchesLatestRevision && isActivePlateStatus(input.activePlateStatus)) {
      if (input.activePlateStatus === "preparing") return "preparing_plate";
      // Confirmed printing plate statuses are capped at ready_for_printing;
      // unknown plate statuses are rejected by the allowlist above.
      if (isPrintReadyPlateStatus(input.activePlateStatus)) {
        return "ready_for_printing";
      }
    }
    return "awaiting_sorting";
  }

  if (input.designRequired || input.hasDirectFile) {
    return "ready_for_printing";
  }
  return "new";
}

export type ProductWorkflowCounts = Record<ProductWorkflowStatus, number>;

export function countProductWorkflowStatuses(
  statuses: Iterable<ProductWorkflowStatus>,
): ProductWorkflowCounts {
  const counts = Object.fromEntries(
    productWorkflowStatuses.map((status) => [status, 0]),
  ) as ProductWorkflowCounts;
  for (const status of statuses) counts[status] += 1;
  return counts;
}
