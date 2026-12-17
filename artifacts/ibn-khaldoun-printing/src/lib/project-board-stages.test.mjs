import test from "node:test";
import assert from "node:assert/strict";
import {
  PROJECT_BOARD_STAGES,
  formatOrderDesigners,
  formatOrderProductsBrief,
  groupOrdersByBoardStage,
  mapWorkflowStatusToBoardStage,
  resolveOrderBoardStage,
} from "./project-board-stages.ts";

test("PROJECT_BOARD_STAGES defines the exact four required stages in order", () => {
  assert.deepEqual(
    PROJECT_BOARD_STAGES.map((stage) => stage.title),
    [
      "استقبال الطلبات",
      "التصميم وموافقة العميل",
      "اعتماد الإدارة",
      "الإنتاج",
    ],
  );
});

test("maps every authoritative ProductWorkflowStatus to the correct stage", () => {
  assert.equal(mapWorkflowStatusToBoardStage("new"), "order_reception");
  assert.equal(mapWorkflowStatusToBoardStage("awaiting_design"), "order_reception");

  assert.equal(mapWorkflowStatusToBoardStage("in_design"), "design_and_customer");
  assert.equal(mapWorkflowStatusToBoardStage("design_paused"), "design_and_customer");
  assert.equal(mapWorkflowStatusToBoardStage("needs_revision"), "design_and_customer");
  assert.equal(mapWorkflowStatusToBoardStage("awaiting_customer_approval"), "design_and_customer");
  assert.equal(mapWorkflowStatusToBoardStage("customer_approved_awaiting_submission"), "design_and_customer");
  assert.equal(mapWorkflowStatusToBoardStage("customer_changes_requested"), "design_and_customer");
  assert.equal(mapWorkflowStatusToBoardStage("management_changes_requested"), "design_and_customer");

  assert.equal(mapWorkflowStatusToBoardStage("awaiting_management_approval"), "admin_approval");

  assert.equal(mapWorkflowStatusToBoardStage("awaiting_sorting"), "production");
  assert.equal(mapWorkflowStatusToBoardStage("preparing_plate"), "production");
  assert.equal(mapWorkflowStatusToBoardStage("ready_for_printing"), "production");

  assert.equal(mapWorkflowStatusToBoardStage("on_hold"), null);
  assert.equal(mapWorkflowStatusToBoardStage("cancelled"), null);
});

test("excludes held and cancelled orders from active stages and places both sorting and direct-production approved items in production", () => {
  const mkOrder = (id, exception, statuses) => ({
    id,
    orderNumber: `DEMO-00${id}`,
    customerName: `Customer ${id}`,
    branchId: 1,
    branchName: "Branch 1",
    itemCount: statuses.length,
    createdAt: "2026-12-17T00:00:00.000Z",
    orderExceptionStatus: exception,
    isOverdue: false,
    workflowItems: statuses.map((workflowStatus, index) => ({
      id: id * 10 + index,
      productName: `Product ${id}-${index}`,
      workflowStatus,
      designerUserId: index === 0 ? "d1" : null,
      designerName: index === 0 ? "مصمم أ" : null,
    })),
  });

  const grouped = groupOrdersByBoardStage([
    mkOrder(1, "none", ["new"]),
    mkOrder(2, "none", ["awaiting_customer_approval"]),
    mkOrder(3, "none", ["customer_changes_requested"]),
    mkOrder(10, "none", ["design_paused"]),
    mkOrder(11, "none", ["needs_revision"]),
    mkOrder(12, "none", ["customer_approved_awaiting_submission"]),
    mkOrder(4, "none", ["awaiting_management_approval"]),
    mkOrder(5, "none", ["awaiting_sorting"]),
    mkOrder(6, "none", ["preparing_plate"]),
    mkOrder(7, "none", ["ready_for_printing"]),
    mkOrder(8, "on_hold", ["awaiting_sorting"]),
    mkOrder(9, "cancelled", ["new"]),
  ]);

  assert.deepEqual(grouped.stages.order_reception.map((o) => o.id), [1]);
  assert.deepEqual(grouped.stages.design_and_customer.map((o) => o.id), [2, 3, 10, 11, 12]);
  assert.deepEqual(grouped.stages.admin_approval.map((o) => o.id), [4]);
  assert.deepEqual(grouped.stages.production.map((o) => o.id), [5, 6, 7]);
  assert.deepEqual(grouped.inactiveOrders.map((o) => o.id), [8, 9]);
});

test("multi-item active order never prematurely enters production while another active item is unapproved", () => {
  assert.equal(
    resolveOrderBoardStage({
      orderExceptionStatus: "none",
      workflowItems: [
        { id: 1, productName: "A", workflowStatus: "ready_for_printing" },
        { id: 2, productName: "B", workflowStatus: "awaiting_management_approval" },
      ],
    }),
    "admin_approval",
  );
  assert.equal(
    resolveOrderBoardStage({
      orderExceptionStatus: "none",
      workflowItems: [
        { id: 1, productName: "A", workflowStatus: "ready_for_printing" },
        { id: 2, productName: "B", workflowStatus: "design_paused" },
      ],
    }),
    "design_and_customer",
  );
  assert.equal(
    resolveOrderBoardStage({
      orderExceptionStatus: "none",
      workflowItems: [
        { id: 1, productName: "A", workflowStatus: "ready_for_printing" },
        { id: 2, productName: "B", workflowStatus: "customer_approved_awaiting_submission" },
      ],
    }),
    "design_and_customer",
  );
  assert.equal(
    resolveOrderBoardStage({
      orderExceptionStatus: "none",
      workflowItems: [
        { id: 1, productName: "A", workflowStatus: "awaiting_sorting" },
        { id: 2, productName: "B", workflowStatus: "ready_for_printing" },
      ],
    }),
    "production",
  );
});

test("compact row formatters display products and deduplicated designers cleanly", () => {
  assert.equal(formatOrderProductsBrief([]), "—");
  assert.equal(formatOrderProductsBrief([{ productName: "كروت" }]), "كروت");
  assert.equal(
    formatOrderProductsBrief([{ productName: "كروت" }, { productName: "بروشور" }]),
    "كروت · بروشور",
  );
  assert.equal(
    formatOrderProductsBrief([
      { productName: "كروت" },
      { productName: "بروشور" },
      { productName: "علب" },
    ]),
    "كروت · +2 منتجات أخرى",
  );
  assert.equal(
    formatOrderDesigners([
      { designerName: "أحمد" },
      { designerName: "أحمد" },
      { designerName: null },
      { designerName: "سارة" },
    ]),
    "أحمد، سارة",
  );
  assert.equal(formatOrderDesigners([{ designerName: null }]), "—");
});
