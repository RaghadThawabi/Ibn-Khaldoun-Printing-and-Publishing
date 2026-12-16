import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateProductWorkflowStatus,
  countProductWorkflowStatuses,
} from "./productWorkflow.ts";

const base = {
  itemStatus: "new",
  designRequired: true,
  designStatus: "waiting",
  designType: "new_design",
  requiresSorting: false,
  hasDirectFile: false,
  pausedTask: false,
  activePlateStatus: null,
  decisions: [],
};

test("design-required products stay in the design stage until employee actions advance them", () => {
  assert.equal(calculateProductWorkflowStatus(base), "awaiting_design");
  assert.equal(
    calculateProductWorkflowStatus({ ...base, designStatus: "in_progress" }),
    "in_design",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "requires_revision",
    }),
    "needs_revision",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "requires_revision",
      pausedTask: true,
    }),
    "design_paused",
  );
});

test("approval status follows the reviewer decisions on the latest revision", () => {
  // 1. Customer review pending (designStatus awaiting_customer_approval, task waiting for customer approval, or legacy under_review without customer decision)
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "awaiting_customer_approval",
    }),
    "awaiting_customer_approval",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "awaiting_customer_approval",
      decisions: [{ reviewerType: "customer", outcome: "approved" }],
    }),
    "customer_approved_awaiting_submission",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "in_progress",
      taskStatus: "waiting_for_customer_approval",
    }),
    "awaiting_customer_approval",
  );
  assert.equal(
    calculateProductWorkflowStatus({ ...base, designStatus: "under_review" }),
    "awaiting_customer_approval",
  );
  // 2. Customer changes requested
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "requires_revision",
      decisions: [{ reviewerType: "customer", outcome: "changes_requested" }],
    }),
    "customer_changes_requested",
  );
  // 3. Customer approved, awaiting explicit designer submission to management
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "in_progress",
      decisions: [{ reviewerType: "customer", outcome: "approved" }],
    }),
    "customer_approved_awaiting_submission",
  );
  // 4. Customer approved and designer submitted -> awaiting management approval
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "under_review",
      decisions: [{ reviewerType: "customer", outcome: "approved" }],
    }),
    "awaiting_management_approval",
  );
  // 5. Management changes requested (returned)
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "requires_revision",
      decisions: [
        { reviewerType: "customer", outcome: "approved" },
        { reviewerType: "management", outcome: "returned" },
      ],
    }),
    "management_changes_requested",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "under_review",
      decisions: [{ reviewerType: "management", outcome: "approved" }],
    }),
    "awaiting_customer_approval",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "under_review",
      decisions: [
        { reviewerType: "customer", outcome: "approved" },
        { reviewerType: "management", outcome: "request_information" },
      ],
    }),
    "awaiting_management_approval",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "under_review",
      decisions: [
        { reviewerType: "management", outcome: "approved" },
        { reviewerType: "customer", outcome: "approved" },
      ],
    }),
    "awaiting_management_approval",
    "management approval recorded before customer approval must be repeated",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "under_review",
      decisions: [
        { reviewerType: "customer", outcome: "approved" },
        { reviewerType: "management", outcome: "approved" },
        { reviewerType: "customer", outcome: "changes_requested" },
      ],
    }),
    "customer_changes_requested",
    "a customer change request supersedes the earlier approval",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "under_review",
      designType: "ready_to_print",
      decisions: [{ reviewerType: "customer", outcome: "approved" }],
    }),
    "awaiting_management_approval",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "approved",
      designType: "ready_to_print",
      requiresSorting: true,
      decisions: [
        { reviewerType: "customer", outcome: "approved" },
        { reviewerType: "management", outcome: "approved" },
      ],
    }),
    "awaiting_sorting",
    "ready_to_print moves directly to awaiting_sorting after Admin approval without a separate technical gate",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "under_review",
      designType: "ready_to_print",
      decisions: [
        { reviewerType: "customer", outcome: "approved" },
        { reviewerType: "technical", outcome: "approved" },
      ],
    }),
    "awaiting_management_approval",
  );
});

test("approved design without sorting stops at Ready for Printing", () => {
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      designStatus: "approved",
      decisions: [
        { reviewerType: "customer", outcome: "approved" },
        { reviewerType: "management", outcome: "approved" },
      ],
    }),
    "ready_for_printing",
  );
});

test("sorting products progress through plate preparation and stop at print readiness", () => {
  const sortingProduct = {
    ...base,
    designStatus: "approved",
    requiresSorting: true,
    decisions: [
      { reviewerType: "customer", outcome: "approved" },
      { reviewerType: "management", outcome: "approved" },
    ],
  };
  assert.equal(calculateProductWorkflowStatus(sortingProduct), "awaiting_sorting");
  assert.equal(
    calculateProductWorkflowStatus({
      ...sortingProduct,
      activePlateStatus: "preparing",
    }),
    "preparing_plate",
  );
  for (const activePlateStatus of [
    "ready_for_printing",
    "printing_in_progress",
    "printing_completed",
  ]) {
    assert.equal(
      calculateProductWorkflowStatus({ ...sortingProduct, activePlateStatus }),
      "ready_for_printing",
    );
  }
});

test("active plate status takes precedence over historical approval gaps without allowing unplated items to skip approvals", () => {
  const prePolicyHistoricalPlatedItem = {
    ...base,
    itemStatus: "in_progress",
    designStatus: "approved",
    requiresSorting: true,
    decisions: [
      { reviewerType: "management", outcome: "approved" },
      { reviewerType: "technical", outcome: "approved" },
    ],
  };

  // Without an active plate, missing customer approval still cannot skip ahead to awaiting_sorting.
  assert.equal(
    calculateProductWorkflowStatus({
      ...prePolicyHistoricalPlatedItem,
      activePlateStatus: null,
    }),
    "awaiting_customer_approval",
  );

  // Once actively linked to a plate, the product reflects the plate's stage rather than reverting to awaiting_customer_approval.
  assert.equal(
    calculateProductWorkflowStatus({
      ...prePolicyHistoricalPlatedItem,
      activePlateStatus: "preparing",
    }),
    "preparing_plate",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...prePolicyHistoricalPlatedItem,
      activePlateStatus: "ready_for_printing",
    }),
    "ready_for_printing",
  );
  // Terminal/hold item statuses still take precedence even when linked to a plate.
  assert.equal(
    calculateProductWorkflowStatus({
      ...prePolicyHistoricalPlatedItem,
      itemStatus: "cancelled",
      activePlateStatus: "ready_for_printing",
    }),
    "cancelled",
  );
});

test("no-design direct printing requires an item-specific source file", () => {
  const directProduct = {
    ...base,
    designRequired: false,
    designStatus: "not_required",
    designType: null,
  };
  assert.equal(calculateProductWorkflowStatus(directProduct), "new");
  assert.equal(
    calculateProductWorkflowStatus({ ...directProduct, hasDirectFile: true }),
    "ready_for_printing",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...directProduct,
      requiresSorting: true,
      hasDirectFile: true,
    }),
    "awaiting_sorting",
  );
});

test("cancellation and holds stay separate from other products' progress", () => {
  assert.equal(
    calculateProductWorkflowStatus({ ...base, itemStatus: "cancelled" }),
    "cancelled",
  );
  assert.equal(
    calculateProductWorkflowStatus({ ...base, itemStatus: "on_hold" }),
    "on_hold",
  );
  assert.equal(
    calculateProductWorkflowStatus({
      ...base,
      itemStatus: "delivered",
      designStatus: "approved",
    }),
    "outside_confirmed_scope",
  );
  assert.deepEqual(
    countProductWorkflowStatuses([
      "ready_for_printing",
      "cancelled",
      "design_paused",
      "outside_confirmed_scope",
    ]),
    {
      new: 0,
      awaiting_design: 0,
      in_design: 0,
      design_paused: 1,
      needs_revision: 0,
      customer_changes_requested: 0,
      awaiting_customer_approval: 0,
      customer_approved_awaiting_submission: 0,
      awaiting_management_approval: 0,
      management_changes_requested: 0,
      awaiting_sorting: 0,
      preparing_plate: 0,
      ready_for_printing: 1,
      on_hold: 0,
      cancelled: 1,
      outside_confirmed_scope: 1,
    },
  );
});
