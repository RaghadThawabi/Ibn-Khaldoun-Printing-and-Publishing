import { and, desc, eq, ilike, inArray, or } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  ListDesignerTasksQueryParams,
  ListDesignerTasksResponse,
} from "@workspace/api-zod";
import { branches, customers, db, designerTasks, orderItems, orders } from "@workspace/db";
import { requireAppUser, requireRoles } from "../lib/auth";

const router: IRouter = Router();

router.get(
  "/designer-tasks",
  requireAppUser,
  requireRoles("designer"),
  async (req, res): Promise<void> => {
    const parsed = ListDesignerTasksQueryParams.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const designer = req.appUser!;
    if (!designer.branchIds.length) {
      res.json(ListDesignerTasksResponse.parse([]));
      return;
    }

    const conditions = [
      eq(orderItems.designerUserId, designer.id),
      inArray(orders.branchId, designer.branchIds),
    ];
    if (parsed.data.designStatus) {
      conditions.push(eq(orderItems.designStatus, parsed.data.designStatus));
    }
    const search = parsed.data.search?.trim();
    if (search) {
      const term = `%${search}%`;
      conditions.push(
        or(ilike(orders.orderNumber, term), ilike(customers.name, term))!,
      );
    }

    const rows = await db
      .select({
        itemId: orderItems.id,
        orderId: orders.id,
        orderNumber: orders.orderNumber,
        customerName: customers.name,
        branchId: branches.id,
        branchName: branches.name,
        productName: orderItems.productName,
        quantity: orderItems.quantity,
        unit: orderItems.unit,
        designStatus: orderItems.designStatus,
        designRequired: orderItems.designRequired,
        designType: orderItems.designType,
        designBrief: orderItems.designBrief,
        customerRequirements: orderItems.customerRequirements,
        designInternalNotes: orderItems.designInternalNotes,
        assignmentPriority: orderItems.assignmentPriority,
        assignmentDueDate: orderItems.assignmentDueDate,
        assignmentNotes: orderItems.assignmentNotes,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .innerJoin(branches, eq(orders.branchId, branches.id))
      .where(and(...conditions))
      .orderBy(desc(orderItems.updatedAt), desc(orderItems.id));

    const taskRows = rows.length
      ? await db
          .select()
          .from(designerTasks)
          .where(inArray(designerTasks.itemId, rows.map((row) => row.itemId)))
          .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id))
      : [];
    const latestByItem = new Map<number, (typeof taskRows)[number]>();
    for (const task of taskRows) {
      if (!latestByItem.has(task.itemId)) latestByItem.set(task.itemId, task);
    }
    res.json(ListDesignerTasksResponse.parse(rows.map((row) => {
      const task = latestByItem.get(row.itemId);
      return {
        ...row,
        quantity: Number(row.quantity),
        taskId: task?.id ?? null,
        taskStatus: task?.status ?? null,
        pausedFromStatus: task?.pausedFromStatus ?? null,
      };
    })));
  },
);

export default router;
