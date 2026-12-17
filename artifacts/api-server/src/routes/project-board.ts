import {
  and,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  GetProjectBoardQueryParams,
  GetProjectBoardResponse,
} from "@workspace/api-zod";
import {
  branches,
  customers,
  db,
  orderItems,
  orders,
} from "@workspace/db";
import { requireAppUser, requireRoles } from "../lib/auth";
import { businessDate } from "../lib/projectBoard";
import {
  derivedOrderStatus,
  fetchProductWorkflowStatuses,
  getAppUsersByIds,
  toIso,
} from "../lib/orderData";
import { countProductWorkflowStatuses } from "../lib/productWorkflow";

const router: IRouter = Router();

const emptySummary = {
  totalActiveOrders: 0,
  onHoldOrders: 0,
  cancelledOrders: 0,
  overdueOrders: 0,
  productWorkflowCounts: countProductWorkflowStatuses([]),
};

router.get(
  "/orders/project-board",
  requireAppUser,
  requireRoles("admin"),
  async (req, res): Promise<void> => {
    const parsed = GetProjectBoardQueryParams.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const query = parsed.data;
    if (
      (query.createdFrom && query.createdTo && query.createdFrom > query.createdTo) ||
      (query.deliveryFrom && query.deliveryTo && query.deliveryFrom > query.deliveryTo)
    ) {
      res.status(400).json({ error: "Date range start must not be after its end." });
      return;
    }

    const user = req.appUser!;
    if (
      query.branchId !== undefined &&
      user.role !== "admin" &&
      !user.branchIds.includes(query.branchId)
    ) {
      res.status(403).json({ error: "You do not have access to that branch." });
      return;
    }
    if (user.role !== "admin" && user.branchIds.length === 0) {
      res.json(GetProjectBoardResponse.parse({ orders: [], summary: emptySummary }));
      return;
    }

    const conditions: SQL[] = [];
    if (user.role !== "admin") {
      conditions.push(inArray(orders.branchId, user.branchIds));
    }
    if (query.branchId !== undefined) {
      conditions.push(eq(orders.branchId, query.branchId));
    }
    if (query.responsibleUserId === "unassigned") {
      conditions.push(isNull(orders.responsibleUserId));
    } else if (query.responsibleUserId) {
      conditions.push(eq(orders.responsibleUserId, query.responsibleUserId));
    }
    if (query.createdFrom) {
      conditions.push(
        sql`(${orders.createdAt} AT TIME ZONE 'Asia/Hebron')::date >= ${query.createdFrom}::date`,
      );
    }
    if (query.createdTo) {
      conditions.push(
        sql`(${orders.createdAt} AT TIME ZONE 'Asia/Hebron')::date <= ${query.createdTo}::date`,
      );
    }
    if (query.deliveryFrom) {
      conditions.push(gte(orders.requestedDeliveryDate, query.deliveryFrom));
    }
    if (query.deliveryTo) {
      conditions.push(lte(orders.requestedDeliveryDate, query.deliveryTo));
    }
    const customerSearch = query.customerSearch?.trim();
    if (customerSearch) {
      conditions.push(ilike(customers.name, `%${customerSearch}%`));
    }
    const orderNumberSearch = query.orderNumberSearch?.trim();
    if (orderNumberSearch) {
      conditions.push(ilike(orders.orderNumber, `%${orderNumberSearch}%`));
    }

    const orderQuery = db
      .select({ order: orders, customerName: customers.name, branchName: branches.name })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .innerJoin(branches, eq(orders.branchId, branches.id))
      .orderBy(desc(orders.createdAt), desc(orders.id));
    const records = conditions.length
      ? await orderQuery.where(and(...conditions))
      : await orderQuery;

    if (!records.length) {
      res.json(GetProjectBoardResponse.parse({ orders: [], summary: emptySummary }));
      return;
    }

    const orderIds = records.map(({ order }) => order.id);
    const items = await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds));
    const [users, workflowStatuses] = await Promise.all([
      getAppUsersByIds([
        ...records.map(({ order }) => order.responsibleUserId),
        ...items.map((item) => item.designerUserId),
      ]),
      fetchProductWorkflowStatuses(items),
    ]);
    const itemsByOrder = new Map<number, typeof items>();
    for (const item of items) {
      const group = itemsByOrder.get(item.orderId) ?? [];
      group.push(item);
      itemsByOrder.set(item.orderId, group);
    }

    const today = businessDate();
    const boardOrders = records.flatMap(({ order, customerName, branchName }) => {
      const productItems = itemsByOrder.get(order.id) ?? [];
      if (query.status && derivedOrderStatus(order.statusOverride, productItems) !== query.status) return [];
      const workflowItems = productItems.map((item) => {
        const designer = item.designerUserId ? users.get(item.designerUserId) : undefined;
        const designerName = designer
          ? [designer.firstName, designer.lastName].filter(Boolean).join(" ") || designer.email
          : null;
        return {
          id: item.id,
          productName: item.productName,
          workflowStatus: workflowStatuses.get(item.id) ?? "new",
          designerUserId: item.designerUserId ?? null,
          designerName,
        };
      });
      if (
        query.workflowStatus &&
        !workflowItems.some((item) => item.workflowStatus === query.workflowStatus)
      ) {
        return [];
      }
      const responsible = order.responsibleUserId
        ? users.get(order.responsibleUserId)
        : undefined;
      const isOverdue =
        order.requestedDeliveryDate !== null &&
        order.requestedDeliveryDate < today &&
        order.statusOverride === "none";

      return [{
        id: order.id,
        orderNumber: order.orderNumber,
        customerName,
        branchId: order.branchId,
        branchName,
        responsibleUserId: order.responsibleUserId,
        responsibleName: responsible
          ? [responsible.firstName, responsible.lastName].filter(Boolean).join(" ") ||
            responsible.email
          : null,
        itemCount: productItems.length,
        createdAt: toIso(order.createdAt),
        requestedDeliveryDate: order.requestedDeliveryDate,
        orderExceptionStatus: order.statusOverride,
        workflowItems,
        isOverdue,
      }];
    });

    const summary = {
      totalActiveOrders: boardOrders.filter(
        ({ orderExceptionStatus }) => orderExceptionStatus === "none",
      ).length,
      onHoldOrders: boardOrders.filter(
        ({ orderExceptionStatus }) => orderExceptionStatus === "on_hold",
      ).length,
      cancelledOrders: boardOrders.filter(
        ({ orderExceptionStatus }) => orderExceptionStatus === "cancelled",
      ).length,
      overdueOrders: boardOrders.filter(({ isOverdue }) => isOverdue).length,
      productWorkflowCounts: countProductWorkflowStatuses(
        boardOrders
          .filter(({ orderExceptionStatus }) => orderExceptionStatus === "none")
          .flatMap(({ workflowItems }) => workflowItems.map(({ workflowStatus }) => workflowStatus)),
      ),
    };

    res.json(GetProjectBoardResponse.parse({ orders: boardOrders, summary }));
  },
);

export default router;
