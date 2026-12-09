export const designerTaskStatuses = [
  "newly_assigned",
  "in_design",
  "waiting_for_customer_approval",
  "requires_revisions",
  "paused",
  "completed",
  "cancelled",
] as const;

const workingStates = [
  "newly_assigned",
  "in_design",
  "waiting_for_customer_approval",
  "requires_revisions",
] as const;

const transitions: Record<string, readonly string[]> = {
  newly_assigned: ["in_design", "paused", "cancelled"],
  in_design: ["waiting_for_customer_approval", "requires_revisions", "paused", "completed", "cancelled"],
  waiting_for_customer_approval: ["in_design", "requires_revisions", "paused", "completed", "cancelled"],
  requires_revisions: ["in_design", "paused", "cancelled"],
  paused: [...workingStates, "cancelled"],
  completed: [],
  cancelled: [],
};

export type TaskTransition = {
  status: string;
  pausedFromStatus: string | null;
  nextStatus: string;
};

export function resolveTaskTransition(
  currentStatus: string,
  pausedFromStatus: string | null,
  requestedStatus: string,
  reason?: string | null,
): TaskTransition | null {
  if (!transitions[currentStatus]?.includes(
    currentStatus === "paused" && requestedStatus !== "cancelled"
      ? pausedFromStatus ?? ""
      : requestedStatus,
  )) return null;
  if ((requestedStatus === "paused" || requestedStatus === "cancelled") && !reason?.trim()) return null;
  if (currentStatus === "paused" && requestedStatus !== "cancelled" && requestedStatus !== pausedFromStatus) return null;
  return {
    status: currentStatus === "paused" && requestedStatus !== "cancelled"
      ? pausedFromStatus!
      : requestedStatus,
    pausedFromStatus: requestedStatus === "paused" ? currentStatus : null,
    nextStatus: currentStatus === "paused" && requestedStatus !== "cancelled"
      ? pausedFromStatus!
      : requestedStatus,
  };
}

export type RevisionDecision = {
  revisionId: number;
  reviewerType: string;
  outcome: string;
};

export function hasLatestRevisionApprovals(
  latestRevisionId: number | null,
  decisions: RevisionDecision[],
  requiresTechnicalReview: boolean,
): boolean {
  if (latestRevisionId === null) return false;
  const exactRevisionDecisions = decisions.filter(({ revisionId }) => revisionId === latestRevisionId);
  const latestByReviewer = new Map<string, string>();
  for (const decision of exactRevisionDecisions) {
    latestByReviewer.set(decision.reviewerType, decision.outcome);
  }
  return latestByReviewer.get("customer") === "approved" &&
    latestByReviewer.get("management") === "approved" &&
    (!requiresTechnicalReview || latestByReviewer.get("technical") === "approved");
}

export function nextRevisionNumber(previousMaximum: number | null | undefined): number {
  return (previousMaximum ?? 0) + 1;
}

export function shouldIntegrateApprovedRequest(
  status: string,
  integratedTaskId: number | null,
): boolean {
  return status !== "approved" && status !== "rejected" && integratedTaskId === null;
}
