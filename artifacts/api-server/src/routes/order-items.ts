import { eq } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  UpdateOrderItemBody,
  UpdateOrderItemParams,
  UpdateOrderItemResponse,
} from "@workspace/api-zod";
import { appUsers, db, orderActivity, orderItems, orders, userBranches } from "@workspace/db";
import { requireAppUser } from "../lib/auth";
import { orderForUser, serializeOrderItem } from "../lib/orderData";

const router: IRouter = Router();

router.patch(
  "/order-items/:itemId",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = UpdateOrderItemParams.safeParse(req.params);
    const parsed = UpdateOrderItemBody.safeParse(req.body);
    if (!params.success || !parsed.success || !Object.keys(parsed.data ?? {}).length) {
      res.status(400).json({ error: "Enter a valid product update." });
      return;
    }
    const actor = req.appUser!;
    const [item] = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.id, params.data.itemId))
      .limit(1);
    if (!item) {
      res.status(404).json({ error: "Order item not found." });
      return;
    }
    const order = await orderForUser(item.orderId, actor);
    if (!order) {
      res.status(404).json({ error: "Order item not found." });
      return;
    }

    const updates = parsed.data;
    const canManageDesignerAssignment = ["admin", "manager"].includes(actor.role);
    if (updates.designerUserId !== undefined && !canManageDesignerAssignment) {
      res.status(403).json({ error: "Only administrators and managers can assign designers." });
      return;
    }

    if (actor.role === "designer") {
      if (item.designerUserId !== actor.id) {
        res.status(403).json({ error: "Designers can only update products assigned to them." });
        return;
      }
      if (
        Object.keys(updates).some(
          (key) => !["designStatus", "notes"].includes(key),
        )
      ) {
        res.status(403).json({ error: "Designers can update only design progress and notes." });
        return;
      }
    } else if (actor.role === "production_employee") {
      if (
        Object.keys(updates).some(
          (key) => !["productionStatus", "status", "notes"].includes(key),
        )
      ) {
        res.status(403).json({ error: "Production staff can update only production progress and notes." });
        return;
      }
    } else if (
      !["admin", "manager", "order_reception"].includes(actor.role)
    ) {
      res.status(403).json({ error: "This action is not available for your role." });
      return;
    }

    let assignedDesigner:
      | { firstName: string | null; lastName: string | null; email: string }
      | null = null;
    let previousDesigner:
      | { firstName: string | null; lastName: string | null; email: string }
      | null = null;
    const designerAssignmentChanged =
      updates.designerUserId !== undefined &&
      updates.designerUserId !== item.designerUserId;
    if (updates.designerUserId !== undefined && updates.designerUserId !== null) {
      const [designer] = await db
        .select({
          id: appUsers.id,
          role: appUsers.role,
          status: appUsers.status,
          firstName: appUsers.firstName,
          lastName: appUsers.lastName,
          email: appUsers.email,
        })
        .from(appUsers)
        .where(eq(appUsers.id, updates.designerUserId))
        .limit(1);
      const memberships = await db
        .select({ branchId: userBranches.branchId })
        .from(userBranches)
        .where(eq(userBranches.userId, updates.designerUserId));
      if (
        !designer ||
        designer.role !== "designer" ||
        designer.status !== "active" ||
        !memberships.some((entry) => entry.branchId === order.branchId)
      ) {
        res.status(400).json({ error: "Choose an active designer assigned to this branch." });
        return;
      }
      assignedDesigner = designer;
    }
    if (designerAssignmentChanged && item.designerUserId) {
      const [profile] = await db
        .select({
          firstName: appUsers.firstName,
          lastName: appUsers.lastName,
          email: appUsers.email,
        })
        .from(appUsers)
        .where(eq(appUsers.id, item.designerUserId))
        .limit(1);
      previousDesigner = profile ?? null;
    }
    const displayDesigner = (
      profile: typeof assignedDesigner,
    ): string =>
      profile
        ? [profile.firstName, profile.lastName].filter(Boolean).join(" ") ||
          profile.email
        : "مصمم غير معروف";

    const update: Partial<typeof orderItems.$inferInsert> = {
      ...updates,
      quantity:
        updates.quantity === undefined ? undefined : String(updates.quantity),
      updatedAt: new Date(),
    };
    if (updates.designRequired === false && updates.designStatus === undefined) {
      update.designStatus = "not_required";
    } else if (
      updates.designRequired === true &&
      updates.designStatus === undefined &&
      item.designStatus === "not_required"
    ) {
      update.designStatus = "waiting";
    }
    await db.transaction(async (tx) => {
      await tx.update(orderItems).set(update).where(eq(orderItems.id, item.id));
      await tx.update(orders).set({ updatedAt: new Date() }).where(eq(orders.id, order.id));
      if (designerAssignmentChanged) {
        const assignmentAction = updates.designerUserId === null
          ? "designer_unassigned"
          : item.designerUserId
            ? "designer_reassigned"
            : "designer_assigned";
        const assignmentSummary = updates.designerUserId === null
          ? `تم إلغاء إسناد تصميم المنتج «${item.productName}» من ${displayDesigner(previousDesigner)}.`
          : item.designerUserId
            ? `تم تغيير مصمم المنتج «${item.productName}» من ${displayDesigner(previousDesigner)} إلى ${displayDesigner(assignedDesigner)}.`
            : `تم إسناد تصميم المنتج «${item.productName}» إلى ${displayDesigner(assignedDesigner)}.`;
        await tx.insert(orderActivity).values({
          orderId: order.id,
          actorUserId: actor.id,
          action: assignmentAction,
          summary: assignmentSummary,
        });
      }
      if (
        !designerAssignmentChanged ||
        Object.keys(updates).some((key) => key !== "designerUserId")
      ) {
        await tx.insert(orderActivity).values({
          orderId: order.id,
          actorUserId: actor.id,
          action: "item_updated",
          summary: `تم تحديث تقدم المنتج: ${item.productName}`,
        });
      }
    });
    const [updated] = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.id, item.id))
      .limit(1);
    res.json(UpdateOrderItemResponse.parse(serializeOrderItem(updated)));
  },
);

export default router;
