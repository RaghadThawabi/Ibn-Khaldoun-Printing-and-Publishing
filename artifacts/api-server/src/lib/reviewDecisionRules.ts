export type ReviewerDecision = {
  reviewerType: string;
  outcome: string;
  id?: number;
  createdAt?: Date | string;
};

export type LatestReviewerDecision = {
  outcome: string;
  index: number;
};

export function latestReviewerDecisions(
  decisions: readonly ReviewerDecision[],
): Map<string, LatestReviewerDecision> {
  const ordered = decisions
    .map((decision, sourceIndex) => ({ decision, sourceIndex }))
    .sort((left, right) => {
      const leftTime = left.decision.createdAt
        ? new Date(left.decision.createdAt).getTime()
        : Number.NaN;
      const rightTime = right.decision.createdAt
        ? new Date(right.decision.createdAt).getTime()
        : Number.NaN;
      if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
        return leftTime - rightTime;
      }
      if (
        left.decision.id !== undefined &&
        right.decision.id !== undefined &&
        left.decision.id !== right.decision.id
      ) {
        return left.decision.id - right.decision.id;
      }
      return left.sourceIndex - right.sourceIndex;
    });

  const latest = new Map<string, LatestReviewerDecision>();
  ordered.forEach(({ decision }, index) => {
    latest.set(decision.reviewerType, { outcome: decision.outcome, index });
  });
  return latest;
}

export function hasCustomerThenManagementApproval(
  decisions: readonly ReviewerDecision[],
): boolean {
  const latest = latestReviewerDecisions(decisions);
  const customer = latest.get("customer");
  const management = latest.get("management");
  return customer?.outcome === "approved" &&
    management?.outcome === "approved" &&
    management.index > customer.index;
}

export function hasFinalAdminDesignApproval(
  decisions: ReadonlyArray<ReviewerDecision & { revisionId: number }>,
): boolean {
  if (!decisions.length) return false;
  const byRevision = new Map<number, ReviewerDecision[]>();
  for (const decision of decisions) {
    const list = byRevision.get(decision.revisionId) ?? [];
    list.push(decision);
    byRevision.set(decision.revisionId, list);
  }
  for (const revisionDecisions of byRevision.values()) {
    if (hasCustomerThenManagementApproval(revisionDecisions)) {
      return true;
    }
  }
  return false;
}
