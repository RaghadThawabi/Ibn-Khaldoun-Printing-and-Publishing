import { and, count, countDistinct, desc, eq, inArray, isNull, ne, notInArray } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  appUsers,
  branches,
  customers,
  db,
  designRevisionDecisions,
  designRevisions,
  designerTasks,
  orderItems,
  orders,
  plateItems,
  plates,
} from "@workspace/db";
import {
  GetDashboardSummaryResponse,
  GetMyAppProfileResponse,
} from "@workspace/api-zod";
import { loadAppProfile, requireAppUser, requireRoles } from "../lib/auth";
import {
  derivedOrderStatus,
  findOrderIdsForBranches,
  getAppUsersByIds,
} from "../lib/orderData";
import { hasManagementApprovalForSorting } from "../lib/prepressRules";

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
  const itemsByOrder = new Map<number, typeof itemRows>();
  for (const item of itemRows) {
    const list = itemsByOrder.get(item.orderId) ?? [];
    list.push(item);
    itemsByOrder.set(item.orderId, list);
  }
  const statuses = orderRows.map((order) => ({
    order,
    status: derivedOrderStatus(order.statusOverride, itemsByOrder.get(order.id) ?? []),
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
      activeOrders: statuses.filter(
        ({ status }) => !["completed", "cancelled", "on_hold"].includes(status),
      ).length,
      ordersAwaitingAssignment: orderRows.filter(
        (order) => !order.responsibleUserId,
      ).length,
      readyOrders: statuses.filter(({ status }) =>
        ["ready", "partially_ready"].includes(status),
      ).length,
      totalCustomers,
      totalBranches: Number(branchCount?.value ?? 0),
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
      res.json({
        notStartedCount: 0,
        inDesignCount: 0,
        awaitingManagementApprovalCount: 0,
        returnedForRevisionCount: 0,
        pausedTasksCount: 0,
        approvedWaitingForSortingCount: 0,
        platesInPreparationCount: 0,
      });
      return;
    }

    const [assignedItems, plateCountRows] = await Promise.all([
      db
        .select({
          id: orderItems.id,
          designStatus: orderItems.designStatus,
          designType: orderItems.designType,
          requiresSorting: orderItems.requiresSorting,
          status: orderItems.status,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(orderItems.designerUserId, designer.id),
            inArray(orders.branchId, designer.branchIds),
            ne(orders.statusOverride, "cancelled"),
            notInArray(orderItems.status, ["cancelled", "delivered"]),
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

    const activeDesignItems = assignedItems.filter((item) =>
      ["waiting", "in_progress", "under_review", "requires_revision"].includes(
        item.designStatus,
      ),
    );
    const sortingCandidateItems = assignedItems.filter((item) => item.requiresSorting);

    const activeItemIds = activeDesignItems.map((item) => item.id);
    const sortingCandidateIds = sortingCandidateItems.map((item) => item.id);

    const [taskRows, revisionRows, activePlateLinks] = await Promise.all([
      activeItemIds.length
        ? db
            .select({
              id: designerTasks.id,
              itemId: designerTasks.itemId,
              status: designerTasks.status,
              createdAt: designerTasks.createdAt,
            })
            .from(designerTasks)
            .where(
              and(
                inArray(designerTasks.itemId, activeItemIds),
                eq(designerTasks.designerUserId, designer.id),
              ),
            )
            .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id))
        : Promise.resolve(
            [] as Array<{ id: number; itemId: number; status: string; createdAt: Date }>,
          ),
      sortingCandidateIds.length
        ? db
            .select({
              id: designRevisions.id,
              itemId: designRevisions.itemId,
              revisionNumber: designRevisions.revisionNumber,
            })
            .from(designRevisions)
            .where(inArray(designRevisions.itemId, sortingCandidateIds))
            .orderBy(desc(designRevisions.revisionNumber))
        : Promise.resolve(
            [] as Array<{ id: number; itemId: number; revisionNumber: number }>,
          ),
      sortingCandidateIds.length
        ? db
            .select({
              orderItemId: plateItems.orderItemId,
              plateStatus: plates.status,
            })
            .from(plateItems)
            .innerJoin(plates, eq(plateItems.plateId, plates.id))
            .where(
              and(
                inArray(plateItems.orderItemId, sortingCandidateIds),
                isNull(plateItems.removedAt),
              ),
            )
        : Promise.resolve(
            [] as Array<{ orderItemId: number; plateStatus: string }>,
          ),
    ]);

    const latestTaskByItem = new Map<number, (typeof taskRows)[number]>();
    for (const task of taskRows) {
      if (!latestTaskByItem.has(task.itemId)) {
        latestTaskByItem.set(task.itemId, task);
      }
    }

    let notStartedCount = 0;
    let inDesignCount = 0;
    let awaitingManagementApprovalCount = 0;
    let returnedForRevisionCount = 0;
    let pausedTasksCount = 0;

    for (const item of activeDesignItems) {
      const taskStatus = latestTaskByItem.get(item.id)?.status ?? null;
      if (taskStatus === "paused") {
        pausedTasksCount += 1;
      } else if (
        item.designStatus === "requires_revision" ||
        taskStatus === "requires_revisions"
      ) {
        returnedForRevisionCount += 1;
      } else if (item.designStatus === "under_review") {
        awaitingManagementApprovalCount += 1;
      } else if (item.designStatus === "in_progress") {
        inDesignCount += 1;
      } else if (item.designStatus === "waiting") {
        notStartedCount += 1;
      }
    }

    const latestRevisionByItem = new Map<number, (typeof revisionRows)[number]>();
    for (const rev of revisionRows) {
      if (!latestRevisionByItem.has(rev.itemId)) {
        latestRevisionByItem.set(rev.itemId, rev);
      }
    }

    const latestRevisionIds = [...latestRevisionByItem.values()].map((r) => r.id);
    const decisionRows = latestRevisionIds.length
      ? await db
          .select({
            revisionId: designRevisionDecisions.revisionId,
            reviewerType: designRevisionDecisions.reviewerType,
            outcome: designRevisionDecisions.outcome,
          })
          .from(designRevisionDecisions)
          .where(inArray(designRevisionDecisions.revisionId, latestRevisionIds))
          .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id)
      : [];

    const decisionsByRevision = new Map<number, typeof decisionRows>();
    for (const decision of decisionRows) {
      const list = decisionsByRevision.get(decision.revisionId) ?? [];
      list.push(decision);
      decisionsByRevision.set(decision.revisionId, list);
    }

    const activePlateItemIds = new Set(
      activePlateLinks
        .filter((link) => link.plateStatus !== "cancelled")
        .map((link) => link.orderItemId),
    );

    let approvedWaitingForSortingCount = 0;
    for (const item of sortingCandidateItems) {
      if (activePlateItemIds.has(item.id)) continue;
      const latest = latestRevisionByItem.get(item.id);
      if (!latest) continue;
      const decisions = decisionsByRevision.get(latest.id) ?? [];
      if (
        hasManagementApprovalForSorting(
          latest.id,
          decisions,
          item.designType === "ready_to_print",
        )
      ) {
        approvedWaitingForSortingCount += 1;
      }
    }

    res.json({
      notStartedCount,
      inDesignCount,
      awaitingManagementApprovalCount,
      returnedForRevisionCount,
      pausedTasksCount,
      approvedWaitingForSortingCount,
      platesInPreparationCount,
    });
  },
);

export default router;
