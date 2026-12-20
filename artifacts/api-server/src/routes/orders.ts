import { and, desc, eq, inArray, isNotNull, ne, notInArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import {
  CreateOrderBody,
  CreateOrderResponse,
  FindPossibleDuplicateOrdersQueryParams,
  FindPossibleDuplicateOrdersResponse,
  GetOrderParams,
  GetOrderResponse,
  LinkIncomingReferenceBody,
  LinkIncomingReferenceParams,
  LinkIncomingReferenceResponse,
  ListOrderActivityParams,
  ListOrderActivityResponse,
  ListOrdersQueryParams,
  ListOrdersResponse,
  UpdateOrderBody,
  UpdateOrderParams,
  UpdateOrderResponse,
} from "@workspace/api-zod";
import {
  appUsers,
  customers,
  db,
  designerCapabilities,
  designerTaskEvents,
  designerTasks,
  incomingReferences,
  materials,
  orderActivity,
  orderItems,
  orderItemRequiredCapabilities,
  orders,
  userBranches,
} from "@workspace/db";
import { normalizeMaterialName } from "../lib/prepressRules";
import {
  branchExists,
  canAccessBranch,
  requireAppUser,
  requireGeneralDataReadAccess,
  requireRoles,
} from "../lib/auth";
import {
  fetchOrderDetail,
  fetchOrderSummaries,
  getAppUsersByIds,
  normalizePhone,
  orderForUser,
  toIso,
} from "../lib/orderData";
import {
  createNotificationInTransaction,
  dispatchNotificationPushBestEffort,
} from "../lib/notificationPush";
import { workflowStatusTransition } from "../lib/workflowActivity";

const router: IRouter = Router();

class InvalidAssignmentTargetError extends Error {}

const dateOnly = (value: Date | null | undefined): string | null | undefined =>
  value == null ? value : value.toISOString().slice(0, 10);

async function validAssignee(userId: string, branchId: number): Promise<boolean> {
  const [assignee] = await db
    .select({ id: appUsers.id, role: appUsers.role, status: appUsers.status })
    .from(appUsers)
    .where(eq(appUsers.id, userId))
    .limit(1);
  if (!assignee || assignee.status !== "active") return false;
  if (assignee.role === "admin" || assignee.role === "manager") return true;
  const [branch] = await db
    .select({ branchId: userBranches.branchId })
    .from(userBranches)
    .where(and(eq(userBranches.userId, userId), eq(userBranches.branchId, branchId)))
    .limit(1);
  return Boolean(branch);
}

router.get(
  "/orders/possible-duplicates",
  requireAppUser,
  requireGeneralDataReadAccess,
  async (req, res): Promise<void> => {
    const query = FindPossibleDuplicateOrdersQueryParams.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: query.error.message });
      return;
    }
    const phone = normalizePhone(query.data.phone);
    if (!phone || phone.length < 3) {
      res.json(FindPossibleDuplicateOrdersResponse.parse([]));
      return;
    }
    const conditions = [
      eq(customers.normalizedPhone, phone),
      ne(orders.statusOverride, "cancelled"),
    ];
    if (req.appUser!.role !== "admin") {
      if (!req.appUser!.branchIds.length) {
        res.json(FindPossibleDuplicateOrdersResponse.parse([]));
        return;
      }
      conditions.push(inArray(orders.branchId, req.appUser!.branchIds));
    }
    const matches = await db
      .select({ id: orders.id })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .where(and(...conditions))
      .orderBy(desc(orders.createdAt))
      .limit(25);
    const details = await Promise.all(
      matches.map(({ id }) => fetchOrderDetail(id)),
    );
    const candidates = details.flatMap((order) => {
      if (!order || ["completed", "cancelled"].includes(order.status)) return [];
      return [{
        order: {
          id: order.id,
          orderNumber: order.orderNumber,
          customer: order.customer,
          branch: order.branch,
          source: order.source,
          status: order.status,
          orderExceptionStatus: order.orderExceptionStatus,
          cancellationReason: order.cancellationReason,
          cancelledAt: order.cancelledAt,
          responsibleUser: order.responsibleUser,
          requestedDeliveryDate: order.requestedDeliveryDate,
          itemCount: order.itemCount,
          workflowItems: order.items.map((item) => ({
            id: item.id,
            productName: item.productName,
            workflowStatus: item.workflowStatus,
          })),
          createdAt: order.createdAt,
        },
        matchReason: "مطابقة رقم الهاتف",
      }];
    });
    res.json(FindPossibleDuplicateOrdersResponse.parse(candidates));
  },
);

router.get("/orders", requireAppUser, requireGeneralDataReadAccess, async (req, res): Promise<void> => {
  const query = ListOrdersQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: query.error.message });
    return;
  }
  const records = await fetchOrderSummaries({
    user: req.appUser!,
    search: query.data.search,
    branchId: query.data.branchId,
    status: query.data.status,
    orderExceptionStatus: query.data.orderExceptionStatus,
    workflowStatus: query.data.workflowStatus,
    source: query.data.source,
    assignedUserId: query.data.assignedUserId,
    limit: query.data.limit,
  });
  res.json(ListOrdersResponse.parse(records));
});

router.post(
  "/orders",
  requireAppUser,
  requireRoles("admin", "order_reception"),
  async (req, res): Promise<void> => {
    const parsed = CreateOrderBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const input = parsed.data;
    const user = req.appUser!;
    if (!(await branchExists(input.branchId))) {
      res.status(400).json({ error: "Choose an active branch." });
      return;
    }
    if (!canAccessBranch(user, input.branchId)) {
      res.status(403).json({ error: "You do not have access to that branch." });
      return;
    }
    const [customer] = await db
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, input.customerId))
      .limit(1);
    if (!customer) {
      res.status(400).json({ error: "Choose a registered customer." });
      return;
    }
    const requestedCapabilityIds = [
      ...new Set(input.items.flatMap((item) => item.requiredCapabilityIds ?? [])),
    ];
    if (requestedCapabilityIds.length) {
      const capabilities = await db
        .select({ id: designerCapabilities.id, isActive: designerCapabilities.isActive })
        .from(designerCapabilities)
        .where(inArray(designerCapabilities.id, requestedCapabilityIds));
      if (
        capabilities.length !== requestedCapabilityIds.length ||
        capabilities.some((capability) => !capability.isActive)
      ) {
        res.status(400).json({ error: "Choose active designer skills or specializations." });
        return;
      }
    }
    const requestedDesignerIds = [
      ...new Set(
        input.items
          .map((item) => item.designerUserId)
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0),
      ),
    ];
    const designerMap = new Map<
      string,
      { id: string; firstName: string | null; lastName: string | null; email: string }
    >();
    if (requestedDesignerIds.length) {
      const [designerRows, branchMemberships] = await Promise.all([
        db
          .select({
            id: appUsers.id,
            role: appUsers.role,
            status: appUsers.status,
            firstName: appUsers.firstName,
            lastName: appUsers.lastName,
            email: appUsers.email,
          })
          .from(appUsers)
          .where(inArray(appUsers.id, requestedDesignerIds)),
        db
          .select({ userId: userBranches.userId, branchId: userBranches.branchId })
          .from(userBranches)
          .where(
            and(
              inArray(userBranches.userId, requestedDesignerIds),
              eq(userBranches.branchId, input.branchId),
            ),
          ),
      ]);
      const branchMemberSet = new Set(branchMemberships.map((row) => row.userId));
      for (const designerId of requestedDesignerIds) {
        const designer = designerRows.find((row) => row.id === designerId);
        if (
          !designer ||
          designer.role !== "designer" ||
          designer.status !== "active" ||
          !branchMemberSet.has(designerId)
        ) {
          res.status(400).json({ error: "Choose an active designer assigned to this branch." });
          return;
        }
        designerMap.set(designer.id, designer);
      }
    }
    const pushNotificationIds: number[] = [];
    let orderId: number;
    try {
      orderId = await db.transaction(async (tx) => {
      if (requestedDesignerIds.length) {
        const lockedDesigners = await tx
          .select({
            id: appUsers.id,
            role: appUsers.role,
            status: appUsers.status,
          })
          .from(appUsers)
          .where(inArray(appUsers.id, requestedDesignerIds))
          .for("share");
        const currentDesignerIds = new Set(
          lockedDesigners
            .filter((designer) => designer.role === "designer" && designer.status === "active")
            .map((designer) => designer.id),
        );
        const currentBranchMemberships = await tx
          .select({ userId: userBranches.userId })
          .from(userBranches)
          .where(
            and(
              inArray(userBranches.userId, requestedDesignerIds),
              eq(userBranches.branchId, input.branchId),
            ),
          );
        const currentBranchMemberIds = new Set(currentBranchMemberships.map((row) => row.userId));
        if (
          requestedDesignerIds.some(
            (designerId) =>
              !currentDesignerIds.has(designerId) ||
              !currentBranchMemberIds.has(designerId),
          )
        ) {
          throw new InvalidAssignmentTargetError();
        }
      }
      const [created] = await tx
        .insert(orders)
        .values({
          orderNumber: `T${randomUUID().replaceAll("-", "").slice(0, 12)}`,
          customerId: input.customerId,
          branchId: input.branchId,
          source: input.source,
          sourceDetails: input.sourceDetails?.trim() || null,
          // Always assign the authenticated creator as the initial responsible person (server-side).
          responsibleUserId: user.id,
          requestedDeliveryDate: dateOnly(input.requestedDeliveryDate) ?? null,
          notes: input.notes?.trim() || null,
          createdBy: user.id,
        })
        .returning({ id: orders.id });
      const orderNumber = `IK-${new Date().getFullYear()}-${String(created.id).padStart(6, "0")}`;
      await tx
        .update(orders)
        .set({ orderNumber, updatedAt: new Date() })
        .where(eq(orders.id, created.id));
      const resolvedItems = [];
      for (const item of input.items) {
        let resolvedMaterialId: number | null = item.materialId ?? null;
        let resolvedMaterialName: string | null = item.material?.trim() || null;
        if (resolvedMaterialId) {
          const [existing] = await tx
            .select({ id: materials.id, name: materials.name })
            .from(materials)
            .where(eq(materials.id, resolvedMaterialId))
            .limit(1);
          if (existing) {
            resolvedMaterialName = existing.name;
          } else {
            resolvedMaterialId = null;
          }
        }
        if (!resolvedMaterialId && resolvedMaterialName) {
          const normalized = normalizeMaterialName(resolvedMaterialName);
          const [existing] = await tx
            .select({ id: materials.id, name: materials.name })
            .from(materials)
            .where(eq(materials.normalizedName, normalized))
            .limit(1);
          if (existing) {
            resolvedMaterialId = existing.id;
            resolvedMaterialName = existing.name;
          } else {
            const [createdMat] = await tx
              .insert(materials)
              .values({ name: resolvedMaterialName, normalizedName: normalized, createdBy: user.id })
              .onConflictDoNothing({ target: materials.normalizedName })
              .returning({ id: materials.id, name: materials.name });
            if (createdMat) {
              resolvedMaterialId = createdMat.id;
              resolvedMaterialName = createdMat.name;
            }
          }
        }
        resolvedItems.push({
          orderId: created.id,
          productName: item.productName.trim(),
          quantity: String(item.quantity),
          unit: item.unit?.trim() || null,
          specifications: item.specifications?.trim() || null,
          dimensions: item.dimensions?.trim() || null,
          material: resolvedMaterialName,
          materialId: resolvedMaterialId,
          requiresSorting: item.requiresSorting ?? false,
          printerType: item.printerType?.trim() || null,
          templateType: item.templateType?.trim() || null,
          designRequired: Boolean(item.designType) || (item.designRequired ?? false),
          designType: item.designType ?? null,
          designBrief: item.designBrief?.trim() || null,
          customerRequirements: item.customerRequirements?.trim() || null,
          designInternalNotes: item.designInternalNotes?.trim() || null,
          designerUserId: item.designerUserId?.trim() || null,
          designStatus: item.designType || item.designRequired ? "waiting" : "not_required",
        });
      }
      const createdItems = await tx
        .insert(orderItems)
        .values(resolvedItems)
        .returning({
          id: orderItems.id,
          productName: orderItems.productName,
          designerUserId: orderItems.designerUserId,
        });
      const requiredCapabilityLinks = input.items.flatMap((item, index) =>
        (item.requiredCapabilityIds ?? []).map((capabilityId) => ({
          itemId: createdItems[index].id,
          capabilityId,
        })),
      );
      if (requiredCapabilityLinks.length) {
        await tx.insert(orderItemRequiredCapabilities).values(requiredCapabilityLinks);
      }
      await tx.insert(orderActivity).values({
        orderId: created.id,
        actorUserId: user.id,
        action: "order_created",
        summary: `تم تسجيل الطلب ${orderNumber}`,
      });
      for (const createdItem of createdItems) {
        if (!createdItem.designerUserId) continue;
        const [createdTask] = await tx
          .insert(designerTasks)
          .values({
            itemId: createdItem.id,
            designerUserId: createdItem.designerUserId,
            createdBy: user.id,
          })
          .returning({ id: designerTasks.id });
        await tx.insert(designerTaskEvents).values({
          taskId: createdTask.id,
          itemId: createdItem.id,
          designerUserId: createdItem.designerUserId,
          actorUserId: user.id,
          action: "assigned",
          previousStatus: null,
          nextStatus: "newly_assigned",
        });
        const notification = await createNotificationInTransaction(tx, {
          recipientUserId: createdItem.designerUserId,
          actorUserId: user.id,
          itemId: createdItem.id,
          taskId: createdTask.id,
          kind: "task_assigned",
          message: `تم إسناد المنتج «${createdItem.productName}» إليك.`,
        }, req.log);
        pushNotificationIds.push(notification.id);
        const assignedProfile = designerMap.get(createdItem.designerUserId);
        const assignedLabel = assignedProfile
          ? [assignedProfile.firstName, assignedProfile.lastName].filter(Boolean).join(" ") ||
            assignedProfile.email
          : "مصمم غير معروف";
        await tx.insert(orderActivity).values({
          orderId: created.id,
          actorUserId: user.id,
          action: "designer_assigned",
          summary: `تم إسناد تصميم المنتج «${createdItem.productName}» إلى ${assignedLabel} عند تسجيل الطلب.`,
        });
      }
      return created.id;
      });
    } catch (error) {
      if (error instanceof InvalidAssignmentTargetError) {
        res.status(400).json({ error: "Choose an active designer assigned to this branch." });
        return;
      }
      throw error;
    }
    for (const notificationId of pushNotificationIds) {
      dispatchNotificationPushBestEffort(notificationId, req.log);
    }
    const detail = await fetchOrderDetail(orderId);
    if (!detail) {
      res.status(500).json({ error: "The order was saved but could not be loaded." });
      return;
    }
    res.status(201).json(CreateOrderResponse.parse(detail));
  },
);

router.get(
  "/orders/:orderId",
  requireAppUser,
  requireGeneralDataReadAccess,
  async (req, res): Promise<void> => {
    const params = GetOrderParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const order = await orderForUser(params.data.orderId, req.appUser!);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    const detail = await fetchOrderDetail(order.id);
    if (!detail) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    res.json(GetOrderResponse.parse(detail));
  },
);

router.patch(
  "/orders/:orderId",
  requireAppUser,
  requireRoles("admin", "order_reception"),
  async (req, res): Promise<void> => {
    const params = UpdateOrderParams.safeParse(req.params);
    const parsed = UpdateOrderBody.safeParse(req.body);
    if (!params.success || !parsed.success || !Object.keys(parsed.data ?? {}).length) {
      res.status(400).json({ error: "Enter a valid order update." });
      return;
    }
    const user = req.appUser!;
    const current = await orderForUser(params.data.orderId, user);
    if (!current) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    const nextBranchId = parsed.data.branchId ?? current.branchId;
    if (parsed.data.branchId !== undefined) {
      if (user.role === "order_reception") {
        res.status(403).json({ error: "Only Admin can move an order to another branch." });
        return;
      }
      if (!(await branchExists(nextBranchId))) {
        res.status(400).json({ error: "Choose an active branch." });
        return;
      }
      if (!canAccessBranch(user, nextBranchId)) {
        res.status(403).json({ error: "You do not have access to that branch." });
        return;
      }
    }
    if (
      parsed.data.responsibleUserId &&
      !(await validAssignee(parsed.data.responsibleUserId, nextBranchId))
    ) {
      res.status(400).json({ error: "Choose an active employee assigned to this branch." });
      return;
    }
    if (
      parsed.data.branchId !== undefined &&
      parsed.data.responsibleUserId === undefined &&
      current.responsibleUserId &&
      !(await validAssignee(current.responsibleUserId, nextBranchId))
    ) {
      res.status(400).json({ error: "Assign an employee in the new branch or clear the current assignment." });
      return;
    }

    const changes = parsed.data;
    if (
      current.statusOverride === "cancelled" &&
      (
        Object.keys(changes).some((key) => !["statusOverride", "statusReason"].includes(key)) ||
        (changes.statusReason !== undefined &&
          changes.statusReason?.trim() !== current.statusReason)
      )
    ) {
      res.status(409).json({
        error: "Cancelled order details are read-only. Change the order exception status explicitly to continue.",
      });
      return;
    }
    if (
      changes.statusOverride === "cancelled" &&
      !changes.statusReason?.trim()
    ) {
      res.status(400).json({ error: "Enter a reason when cancelling an order." });
      return;
    }
    const update: Partial<typeof orders.$inferInsert> = { updatedAt: new Date() };
    if (changes.branchId !== undefined) update.branchId = changes.branchId;
    if (changes.responsibleUserId !== undefined) update.responsibleUserId = changes.responsibleUserId;
    if (changes.requestedDeliveryDate !== undefined) {
      update.requestedDeliveryDate = dateOnly(changes.requestedDeliveryDate) ?? null;
    }
    if (changes.notes !== undefined) update.notes = changes.notes;
    if (changes.statusOverride !== undefined) {
      update.statusOverride = changes.statusOverride;
      update.statusReason =
        changes.statusOverride === "none" ? null : changes.statusReason?.trim() || null;
    } else if (changes.statusReason !== undefined) {
      update.statusReason = changes.statusReason?.trim() || null;
    }
    const pushNotificationIds: number[] = [];
    const updateResult = await db.transaction(async (tx) => {
      const [lockedOrder] = await tx
        .select({
          statusOverride: orders.statusOverride,
          statusReason: orders.statusReason,
        })
        .from(orders)
        .where(eq(orders.id, current.id))
        .for("update");
      if (!lockedOrder) return { kind: "missing" as const };
      if (
        lockedOrder.statusOverride === "cancelled" &&
        (
          Object.keys(changes).some((key) => !["statusOverride", "statusReason"].includes(key)) ||
          (changes.statusReason !== undefined &&
            changes.statusReason?.trim() !== lockedOrder.statusReason)
        )
      ) {
        return { kind: "read_only" as const };
      }

      const changedStatus =
        changes.statusOverride !== undefined &&
        changes.statusOverride !== lockedOrder.statusOverride;
      if (
        lockedOrder.statusOverride === "cancelled" &&
        (changes.statusOverride === undefined || changes.statusOverride === "cancelled") &&
        Object.keys(changes).every((key) => ["statusOverride", "statusReason"].includes(key)) &&
        (changes.statusReason === undefined ||
          changes.statusReason?.trim() === lockedOrder.statusReason)
      ) {
        return { kind: "unchanged" as const };
      }
      const hasNonStatusChanges = Object.keys(changes).some(
        (key) => key !== "statusOverride",
      );
      if (!changedStatus && !hasNonStatusChanges) {
        return { kind: "unchanged" as const };
      }

      const currentUpdate = {
        ...update,
        ...(changes.statusOverride !== undefined
          ? {
              statusOverride: changes.statusOverride,
              statusReason:
                changes.statusOverride === "none"
                  ? null
                  : changes.statusReason?.trim() || null,
            }
          : {}),
      };
      await tx.update(orders).set(currentUpdate).where(eq(orders.id, current.id));
      const statusTransition = changedStatus
        ? workflowStatusTransition(
            "orderStatusOverride",
            lockedOrder.statusOverride,
            changes.statusOverride!,
          )
        : null;
      const summary = changedStatus && changes.statusOverride === "cancelled"
        ? `تم إلغاء الطلب ${current.orderNumber}؛ ${statusTransition}${changes.statusReason?.trim() ? `؛ السبب: ${changes.statusReason.trim()}` : ""}.`
        : changedStatus
          ? `تم تغيير ${statusTransition}${changes.statusReason?.trim() ? `؛ السبب: ${changes.statusReason.trim()}` : ""}.`
          : changes.responsibleUserId !== undefined
            ? changes.responsibleUserId
              ? "تم تحديث المسؤول عن الطلب"
              : "تم إلغاء تعيين المسؤول عن الطلب"
            : changes.statusOverride !== undefined
              ? `تم تحديث الحالة الاستثنائية للطلب${changes.statusReason?.trim() ? `؛ السبب: ${changes.statusReason.trim()}` : ""}`
              : changes.branchId !== undefined
                ? "تم نقل الطلب إلى فرع آخر"
                : changes.requestedDeliveryDate !== undefined
                  ? "تم تحديث موعد التسليم المطلوب"
                  : "تم تحديث تفاصيل الطلب";

      if (changedStatus && changes.statusOverride === "cancelled") {
        const activeItems = await tx
          .select({
            id: orderItems.id,
            productName: orderItems.productName,
            designerUserId: orderItems.designerUserId,
          })
          .from(orderItems)
          .where(and(
            eq(orderItems.orderId, current.id),
            isNotNull(orderItems.designerUserId),
            notInArray(orderItems.status, ["cancelled", "delivered"]),
          ));
        const activeItemIds = activeItems.map((item) => item.id);
        const activeTasks = activeItemIds.length
          ? await tx
              .select({
                id: designerTasks.id,
                itemId: designerTasks.itemId,
                designerUserId: designerTasks.designerUserId,
                status: designerTasks.status,
              })
              .from(designerTasks)
              .where(and(
                inArray(designerTasks.itemId, activeItemIds),
                notInArray(designerTasks.status, ["completed", "cancelled"]),
              ))
          : [];
        const activeItemsById = new Map(activeItems.map((item) => [item.id, item]));
        for (const task of activeTasks) {
          const item = activeItemsById.get(task.itemId);
          if (!item || item.designerUserId !== task.designerUserId) continue;
          await tx
            .update(designerTasks)
            .set({ status: "cancelled", pausedFromStatus: null, updatedAt: new Date() })
            .where(eq(designerTasks.id, task.id));
          await tx.insert(designerTaskEvents).values({
            taskId: task.id,
            itemId: task.itemId,
            designerUserId: task.designerUserId,
            actorUserId: user.id,
            action: "cancelled",
            previousStatus: task.status,
            nextStatus: "cancelled",
            reason: changes.statusReason?.trim() || null,
          });
        }

        const notificationTargets = new Map<
          string,
          { itemId: number; productName: string; taskId: number | null }
        >();
        for (const item of activeItems) {
          if (!item.designerUserId || notificationTargets.has(item.designerUserId)) continue;
          const task = activeTasks.find(
            (candidate) =>
              candidate.itemId === item.id &&
              candidate.designerUserId === item.designerUserId,
          );
          notificationTargets.set(item.designerUserId, {
            itemId: item.id,
            productName: item.productName,
            taskId: task?.id ?? null,
          });
        }
        const [orderContext] = await tx
          .select({ orderNumber: orders.orderNumber, customerName: customers.name })
          .from(orders)
          .innerJoin(customers, eq(orders.customerId, customers.id))
          .where(eq(orders.id, current.id))
          .limit(1);
        for (const [designerUserId, target] of notificationTargets) {
          const notification = await createNotificationInTransaction(tx, {
            recipientUserId: designerUserId,
            actorUserId: user.id,
            itemId: target.itemId,
            taskId: target.taskId,
            kind: "order_cancelled",
            message: `تم إلغاء الطلب ${orderContext?.orderNumber ?? current.orderNumber} للعميل ${orderContext?.customerName ?? "غير محدد"}؛ المنتج «${target.productName}».${changes.statusReason?.trim() ? ` السبب: ${changes.statusReason.trim()}` : ""}`,
          }, req.log);
          pushNotificationIds.push(notification.id);
        }
      }

      await tx.insert(orderActivity).values({
        orderId: current.id,
        actorUserId: user.id,
        action: changedStatus && changes.statusOverride === "cancelled"
          ? "order_cancelled"
          : changedStatus
            ? "order_exception_status_changed"
            : "order_updated",
        summary,
      });
      return { kind: "updated" as const };
    });
    if (updateResult.kind === "read_only") {
      res.status(409).json({
        error: "Cancelled order details are read-only. Change the order exception status explicitly to continue.",
      });
      return;
    }
    if (updateResult.kind === "missing") {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    for (const notificationId of pushNotificationIds) {
      dispatchNotificationPushBestEffort(notificationId, req.log);
    }
    const detail = await fetchOrderDetail(current.id);
    if (!detail) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    res.json(UpdateOrderResponse.parse(detail));
  },
);

router.post(
  "/orders/:orderId/references",
  requireAppUser,
  requireRoles("admin", "order_reception"),
  async (req, res): Promise<void> => {
    const params = LinkIncomingReferenceParams.safeParse(req.params);
    const parsed = LinkIncomingReferenceBody.safeParse(req.body);
    if (!params.success || !parsed.success) {
      res.status(400).json({ error: "Enter a valid incoming reference." });
      return;
    }
    const order = await orderForUser(params.data.orderId, req.appUser!);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    const receivedAt = parsed.data.receivedAt
      ? new Date(parsed.data.receivedAt)
      : new Date();
    const result = await db.transaction(async (tx) => {
      const [lockedOrder] = await tx
        .select({ statusOverride: orders.statusOverride })
        .from(orders)
        .where(eq(orders.id, order.id))
        .for("update");
      if (!lockedOrder || lockedOrder.statusOverride === "cancelled") {
        return { kind: "order_cancelled" as const };
      }
      const [created] = await tx
        .insert(incomingReferences)
        .values({
          orderId: order.id,
          source: parsed.data.source,
          referenceDetails: parsed.data.referenceDetails?.trim() || null,
          receivedAt,
        })
        .returning();
      await tx.insert(orderActivity).values({
        orderId: order.id,
        actorUserId: req.appUser!.id,
        action: "reference_linked",
        summary: "تم ربط رسالة واردة بالطلب",
      });
      return { kind: "created" as const, reference: created };
    });
    if (result.kind === "order_cancelled") {
      res.status(409).json({ error: "This order is cancelled; new references are disabled." });
      return;
    }
    const reference = result.reference;
    res.status(201).json(
      LinkIncomingReferenceResponse.parse({
        ...reference,
        receivedAt: toIso(reference.receivedAt),
        createdAt: toIso(reference.createdAt),
      }),
    );
  },
);

router.get(
  "/orders/:orderId/activity",
  requireAppUser,
  requireGeneralDataReadAccess,
  async (req, res): Promise<void> => {
    const params = ListOrderActivityParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const order = await orderForUser(params.data.orderId, req.appUser!);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    const rows = await db
      .select()
      .from(orderActivity)
      .where(eq(orderActivity.orderId, order.id))
      .orderBy(orderActivity.occurredAt);
    const actors = await getAppUsersByIds(rows.map((entry) => entry.actorUserId));
    res.json(
      ListOrderActivityResponse.parse(
        rows.map((entry) => ({
          id: entry.id,
          actorUserId: entry.actorUserId,
          action: entry.action,
          summary: entry.summary,
          actorName: (() => {
            const actor = actors.get(entry.actorUserId);
            return actor
              ? [actor.firstName, actor.lastName].filter(Boolean).join(" ") || actor.email
              : "مستخدم غير معروف";
          })(),
          occurredAt: toIso(entry.occurredAt),
        })),
      ),
    );
  },
);

export default router;
