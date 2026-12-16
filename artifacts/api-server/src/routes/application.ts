import { and, count, countDistinct, desc, eq, inArray, notInArray } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  branches,
  customers,
  db,
  orderItems,
  orders,
  plates,
} from "@workspace/db";
import {
  GetDashboardSummaryResponse,
  GetDesignerDashboardSummaryResponse,
  GetMyAppProfileResponse,
} from "@workspace/api-zod";
import { loadAppProfile, requireAppUser, requireRoles } from "../lib/auth";
import {
  fetchProductWorkflowStatuses,
  findOrderIdsForBranches,
  getAppUsersByIds,
} from "../lib/orderData";
import { countProductWorkflowStatuses } from "../lib/productWorkflow";

const router: IRouter = Router();

router.get("/me", async (req, res): Promise<void> => {
  try {
    const profile = await loadAppProfile(req);
    const user = profile.user
      ? (await getAppUsersByIds([profile.user.id])).get(profile.user.id) ?? {
          ...profile.user,
          departments: [],
          skills: [],
          specializations: [],
        }
      : null;
    res.json(GetMyAppProfileResponse.parse({ ...profile, user }));
  } catch (error) {
    if (error instanceof Error && error.message === "AUTH_REQUIRED") {
      res.status(401).json({ error: "Sign-in required.", code: "unauthenticated" });
      return;
    }
    req.log.error({ err: error }, "Could not load the current profile");
    res.status(503).json({ error: "App access could not be checked. Please try again." });
  }
});

router.get("/dashboard/summary", requireAppUser, async (req, res): Promise<void> => {
  const user = req.appUser!;
  const orderRows = await findOrderIdsForBranches(user);
  const ids = orderRows.map((row) => row.id);
  const itemRows = ids.length
    ? await db.select().from(orderItems).where(inArray(orderItems.orderId, ids))
    : [];
  const workflowStatuses = await fetchProductWorkflowStatuses(itemRows);
  const itemsByOrder = new Map<number, typeof itemRows>();
  for (const item of itemRows) {
    const list = itemsByOrder.get(item.orderId) ?? [];
    list.push(item);
    itemsByOrder.set(item.orderId, list);
  }
  const dashboardOrders = ids.length
    ? await db
        .select({
          id: orders.id,
          orderNumber: orders.orderNumber,
          customerName: customers.name,
          statusOverride: orders.statusOverride,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .where(inArray(orders.id, ids))
        .orderBy(desc(orders.createdAt), desc(orders.id))
    : [];
  const exceptionByOrder = new Map(
    orderRows.map((order) => [order.id, order.statusOverride]),
  );
  const productWorkflowCounts = countProductWorkflowStatuses(
    itemRows.flatMap((item) =>
      exceptionByOrder.get(item.orderId) === "none"
        ? [workflowStatuses.get(item.id) ?? "new"]
        : [],
    ),
  );
  const workflowOrders = dashboardOrders.map((order) => ({
    id: order.id,
    orderNumber: order.orderNumber,
    customerName: order.customerName,
    orderExceptionStatus: order.statusOverride,
    workflowItems: (itemsByOrder.get(order.id) ?? []).map((item) => ({
      id: item.id,
      productName: item.productName,
      workflowStatus: workflowStatuses.get(item.id) ?? "new",
    })),
  }));

  let totalCustomers = 0;
  if (user.role === "admin") {
    const [result] = await db.select({ value: count() }).from(customers);
    totalCustomers = Number(result?.value ?? 0);
  } else if (user.branchIds.length) {
    const [result] = await db
      .select({ value: countDistinct(customers.id) })
      .from(customers)
      .innerJoin(orders, eq(orders.customerId, customers.id))
      .where(inArray(orders.branchId, user.branchIds));
    totalCustomers = Number(result?.value ?? 0);
  }

  const branchCondition =
    user.role === "admin"
      ? eq(branches.isActive, true)
      : user.branchIds.length
        ? and(eq(branches.isActive, true), inArray(branches.id, user.branchIds))
        : eq(branches.id, -1);
  const [branchCount] = await db
    .select({ value: count() })
    .from(branches)
    .where(branchCondition);

  res.json(
    GetDashboardSummaryResponse.parse({
      totalOrders: orderRows.length,
      activeOrders: orderRows.filter(({ statusOverride }) => statusOverride === "none").length,
      ordersAwaitingAssignment: orderRows.filter(
        (order) => !order.responsibleUserId,
      ).length,
      readyOrders: dashboardOrders.filter(
        (order) =>
          order.statusOverride === "none" &&
          (itemsByOrder.get(order.id) ?? []).some(
            (item) => workflowStatuses.get(item.id) === "ready_for_printing",
          ),
      ).length,
      totalCustomers,
      totalBranches: Number(branchCount?.value ?? 0),
      productWorkflowCounts,
      workflowOrders,
    }),
  );
});

router.get(
  "/dashboard/designer-summary",
  requireAppUser,
  requireRoles("designer"),
  async (req, res): Promise<void> => {
    const designer = req.appUser!;
    if (!designer.branchIds.length) {
      res.json(
        GetDesignerDashboardSummaryResponse.parse({
          notStartedCount: 0,
          inDesignCount: 0,
          awaitingCustomerApprovalCount: 0,
          awaitingManagementApprovalCount: 0,
          returnedForRevisionCount: 0,
          pausedTasksCount: 0,
          approvedWaitingForSortingCount: 0,
          platesInPreparationCount: 0,
        }),
      );
      return;
    }

    const [assignedRows, plateCountRows] = await Promise.all([
      db
        .select({
          item: orderItems,
          orderStatusOverride: orders.statusOverride,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(orderItems.designerUserId, designer.id),
            inArray(orders.branchId, designer.branchIds),
            eq(orders.statusOverride, "none"),
            notInArray(orderItems.status, ["cancelled", "delivered", "on_hold"]),
          ),
        ),
      db
        .select({ value: count() })
        .from(plates)
        .where(
          and(
            eq(plates.responsibleDesignerId, designer.id),
            eq(plates.status, "preparing"),
            inArray(plates.branchId, designer.branchIds),
          ),
        ),
    ]);

    const platesInPreparationCount = Number(plateCountRows[0]?.value ?? 0);
    const assignedItems = assignedRows.map((row) => row.item);
    const workflowStatuses = await fetchProductWorkflowStatuses(assignedItems);

    let notStartedCount = 0;
    let inDesignCount = 0;
    let awaitingCustomerApprovalCount = 0;
    let awaitingManagementApprovalCount = 0;
    let returnedForRevisionCount = 0;
    let pausedTasksCount = 0;
    let approvedWaitingForSortingCount = 0;

    for (const item of assignedItems) {
      const workflowStatus = workflowStatuses.get(item.id) ?? "new";
      switch (workflowStatus) {
        case "design_paused":
          pausedTasksCount += 1;
          break;
        case "needs_revision":
        case "customer_changes_requested":
        case "management_changes_requested":
          returnedForRevisionCount += 1;
          break;
        case "awaiting_management_approval":
          awaitingManagementApprovalCount += 1;
          break;
        case "awaiting_customer_approval":
          awaitingCustomerApprovalCount += 1;
          break;
        case "in_design":
        case "customer_approved_awaiting_submission":
          inDesignCount += 1;
          break;
        case "awaiting_design":
          notStartedCount += 1;
          break;
        case "awaiting_sorting":
          if (item.requiresSorting) {
            approvedWaitingForSortingCount += 1;
          }
          break;
        default:
          break;
      }
    }

    res.json(
      GetDesignerDashboardSummaryResponse.parse({
        notStartedCount,
        inDesignCount,
        awaitingCustomerApprovalCount,
        awaitingManagementApprovalCount,
        returnedForRevisionCount,
        pausedTasksCount,
        approvedWaitingForSortingCount,
        platesInPreparationCount,
      }),
    );
  },
);

export default router;
