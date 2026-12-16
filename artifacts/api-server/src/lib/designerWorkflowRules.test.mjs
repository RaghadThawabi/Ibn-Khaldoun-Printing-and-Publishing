import assert from "node:assert/strict";
import test from "node:test";
import {
  hasLatestRevisionApprovals,
  nextRevisionNumber,
  resolveTaskTransition,
  shouldIntegrateApprovedRequest,
} from "./designerWorkflowRules.ts";

test("paused tasks restore their own prior working state when resumed out of order", () => {
  const firstPause = resolveTaskTransition("in_design", null, "paused", "waiting on proof");
  const secondPause = resolveTaskTransition("waiting_for_customer_approval", null, "paused", "customer follow-up");
  assert.equal(firstPause?.pausedFromStatus, "in_design");
  assert.equal(secondPause?.pausedFromStatus, "waiting_for_customer_approval");

  const resumeSecond = resolveTaskTransition("paused", secondPause?.pausedFromStatus ?? null, "waiting_for_customer_approval");
  const resumeFirst = resolveTaskTransition("paused", firstPause?.pausedFromStatus ?? null, "in_design");
  assert.equal(resumeSecond?.nextStatus, "waiting_for_customer_approval");
  assert.equal(resumeFirst?.nextStatus, "in_design");
});

test("pause and cancellation require reasons and terminal tasks cannot resume", () => {
  assert.equal(resolveTaskTransition("in_design", null, "paused"), null);
  assert.equal(resolveTaskTransition("in_design", null, "cancelled"), null);
  assert.equal(resolveTaskTransition("completed", null, "in_design"), null);
});

test("handoff approvals must be recorded on the exact latest revision", () => {
  const oldRevisionApprovals = [
    { revisionId: 4, reviewerType: "customer", outcome: "approved" },
    { revisionId: 4, reviewerType: "management", outcome: "approved" },
  ];
  assert.equal(hasLatestRevisionApprovals(5, oldRevisionApprovals, false), false);

  const latestApprovals = [
    ...oldRevisionApprovals,
    { revisionId: 5, reviewerType: "customer", outcome: "approved" },
    { revisionId: 5, reviewerType: "management", outcome: "approved" },
  ];
  assert.equal(hasLatestRevisionApprovals(5, latestApprovals, false), true);
  assert.equal(hasLatestRevisionApprovals(5, [
    ...latestApprovals,
    { revisionId: 5, reviewerType: "management", outcome: "returned" },
  ], false), false);
  assert.equal(hasLatestRevisionApprovals(5, latestApprovals, true), true, "ready_to_print no longer requires a separate technical approval gate after Admin approval");
  assert.equal(hasLatestRevisionApprovals(5, [
    ...latestApprovals,
    { revisionId: 5, reviewerType: "technical", outcome: "approved" },
  ], true), true);
  assert.equal(
    hasLatestRevisionApprovals(5, [
      { revisionId: 5, reviewerType: "management", outcome: "approved" },
      { revisionId: 5, reviewerType: "customer", outcome: "approved" },
    ], false),
    false,
    "management approval must follow customer approval on the revision",
  );
  assert.equal(
    hasLatestRevisionApprovals(5, [
      { revisionId: 5, reviewerType: "customer", outcome: "approved" },
      { revisionId: 5, reviewerType: "management", outcome: "approved" },
    ], false),
    true,
  );
  assert.equal(
    hasLatestRevisionApprovals(5, [
      { revisionId: 5, reviewerType: "customer", outcome: "approved" },
      { revisionId: 5, reviewerType: "management", outcome: "approved" },
      { revisionId: 5, reviewerType: "customer", outcome: "changes_requested" },
    ], false),
    false,
    "a later customer change request invalidates the previous approval",
  );
});

test("revision numbering advances and request integration is idempotent", () => {
  assert.equal(nextRevisionNumber(null), 1);
  assert.equal(nextRevisionNumber(8), 9);
  assert.equal(shouldIntegrateApprovedRequest("pending", null), true);
  assert.equal(shouldIntegrateApprovedRequest("approved", 12), false);
  assert.equal(shouldIntegrateApprovedRequest("approved", null), false);
});
