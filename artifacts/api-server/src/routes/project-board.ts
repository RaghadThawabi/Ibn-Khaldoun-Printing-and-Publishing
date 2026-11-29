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
import {
  businessDate,
  getProjectBoardProgress,
  getProjectBoardStage,
} from "../lib/projectBoard";
import {
  derivedOrderStatus,
  getAppUsersByIds,
  toIso,
} from "../lib/orderData";

const router: IRouter = Router();

const emptySummary = {
  totalActiveOrders: 0,
  productionOrders: 0,
  readyForDeliveryOrders: 0,
  deliveredOrders: 0,
  overdueOrders: 0,
};

router.get(
  "/orders/project-board",
  requireAppUser,
  requireRoles("admin", "manager"),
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
    const [items, users] = await Promise.all([
      db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)),
      getAppUsersByIds(records.map(({ order }) => order.responsibleUserId)),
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
      const status = derivedOrderStatus(order.statusOverride, productItems);
      if (query.status && status !== query.status) return [];

      const stage = getProjectBoardStage(status, productItems);
      const responsible = order.responsibleUserId
        ? users.get(order.responsibleUserId)
        : undefined;
      const isOverdue =
        order.requestedDeliveryDate !== null &&
        order.requestedDeliveryDate < today &&
        stage !== "delivered" &&
        stage !== "cancelled";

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
        status,
        stage,
        progress: getProjectBoardProgress(productItems),
        isOverdue,
      }];
    });

    const summary = {
      totalActiveOrders: boardOrders.filter(
        ({ stage }) => !["delivered", "on_hold", "cancelled"].includes(stage),
      ).length,
      productionOrders: boardOrders.filter(({ stage }) => stage === "in_production").length,
      readyForDeliveryOrders: boardOrders.filter(
        ({ stage }) => stage === "ready_for_delivery",
      ).length,
      deliveredOrders: boardOrders.filter(({ stage }) => stage === "delivered").length,
      overdueOrders: boardOrders.filter(({ isOverdue }) => isOverdue).length,
    };

    res.json(GetProjectBoardResponse.parse({ orders: boardOrders, summary }));
  },
);

export default router;
