import { and, desc, eq, inArray, notInArray, or } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  GetDesignerRecommendationsResponse,
  UpdateOrderItemBody,
  UpdateOrderItemParams,
  UpdateOrderItemResponse,
} from "@workspace/api-zod";
import {
  appUsers,
  db,
  designRevisionDecisions,
  designRevisions,
  designerCapabilities,
  designerTaskEvents,
  designerTasks,
  orderActivity,
  orderAttachments,
  orderItems,
  orderItemRequiredCapabilities,
  orders,
  userBranches,
} from "@workspace/db";
import { requireAppUser, requireRoles } from "../lib/auth";
import { getAppUsersByIds, isItemDesignPermanentlyLocked, orderForUser, serializeOrderItem } from "../lib/orderData";
import { recommendDesignersForItem } from "../lib/designerRecommendations";
import { hasLatestRevisionApprovals } from "../lib/designerWorkflowRules";
import { latestReviewerDecisions } from "../lib/reviewDecisionRules";
import { workflowStatusTransition } from "../lib/workflowActivity";
import {
  createNotificationInTransaction,
  dispatchNotificationPushBestEffort,
} from "../lib/notificationPush";

const router: IRouter = Router();
const dateOnly = (value: Date | null | undefined): string | null | undefined =>
  value == null ? value : value.toISOString().slice(0, 10);

router.get(
  "/order-items/:itemId/designer-recommendations",
  requireAppUser,
  requireRoles("admin", "order_reception"),
  async (req, res): Promise<void> => {
    const params = UpdateOrderItemParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const result = await recommendDesignersForItem(params.data.itemId);
    if (!result || !(await orderForUser(result.order.id, req.appUser!))) {
      res.status(404).json({ error: "Order item not found." });
      return;
    }
    const strategyNote =
      "التوصيات اختيارية ولا تسند المهمة تلقائياً. الترتيب يكافئ تغطية المتطلبات المهارية، ثم تشابه سياق المنتج، ويخفض الترتيب مع المهام النشطة والعاجلة والمتأخرة والقريبة من موعدها؛ ويزيد أثر العبء إذا كان المنتج عاجلاً أو موعده قريباً، مع كسر التعادل بالاسم. مستويات العبء تقريبية: منخفض حتى مهمتين، متوسط من 3 إلى 5، مرتفع من 6 فأكثر. لا تتوفر بيانات موثوقة عن السعة أو التوقفات أو انتظار العميل. تشابه كلمات المنتج مع مهام سابقة مجرد استدلال نصي وليس دليلاً على الخبرة. نسبة التوافق مستقلة عن العبء، وتساوي نسبة المتطلبات المهارية النشطة المسجلة التي تطابق مهارات المصمم النشطة؛ إذا غابت المتطلبات أو تعذّر التحقق من بياناتها تظهر النسبة «غير محدد».";
    res.json(
      GetDesignerRecommendationsResponse.parse({
        itemId: result.item.id,
        strategyNote,
        eligibleDesigners: result.eligibleDesigners,
        recommendations: result.recommendations,
      }),
    );
  },
);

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
    if (order.statusOverride === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; product workflow changes are disabled." });
      return;
    }
    if (item.status === "cancelled") {
      res.status(409).json({ error: "This product is cancelled; workflow changes are disabled." });
      return;
    }

    const updates = parsed.data;
    const isAdminCancellationAction =
      actor.role === "admin" &&
      updates.status === "cancelled" &&
      Object.keys(updates).every((field) =>
        ["status", "cancellationReason"].includes(field),
      );
    if (
      actor.role === "admin" &&
      ["designStatus", "productionStatus", "status"].some(
        (field) => updates[field as keyof typeof updates] !== undefined,
      ) &&
      !isAdminCancellationAction
    ) {
      res.status(403).json({
        error: "Operational statuses must be changed through their authorized workflow actions.",
      });
      return;
    }
    const canManageDesignerAssignment =
      actor.role === "admin" || actor.role === "order_reception";
    const assignmentKeys = [
      "designerUserId",
      "assignmentPriority",
      "assignmentDueDate",
      "assignmentNotes",
      "reassignmentReason",
    ];
    if (
      Object.keys(updates).some((key) => assignmentKeys.includes(key)) &&
      !canManageDesignerAssignment
    ) {
      res.status(403).json({ error: "Only Admin and Order Reception can assign designers." });
      return;
    }
    if (updates.reassignmentReason !== undefined && updates.designerUserId === undefined) {
      res.status(400).json({ error: "A reassignment reason can only accompany a designer change." });
      return;
    }
    if (updates.cancellationReason !== undefined && updates.status !== "cancelled") {
      res.status(400).json({ error: "A cancellation reason can only accompany item cancellation." });
      return;
    }
    if (
      updates.status === "cancelled" &&
      item.status !== "cancelled" &&
      !updates.cancellationReason?.trim()
    ) {
      res.status(400).json({ error: "Enter a reason when cancelling an item." });
      return;
    }
    if (
      actor.role !== "admin" &&
      actor.role !== "order_reception" &&
      Object.keys(updates).some((key) =>
        ["designType", "designBrief", "customerRequirements", "designInternalNotes", "requiredCapabilityIds"].includes(key),
      )
    ) {
      res.status(403).json({ error: "Only order managers and reception staff can update design requirements." });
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
      if (updates.designStatus === "approved" && item.designStatus !== "approved") {
        res.status(403).json({
          error: "لا يمكن للمصمم اعتماد التصميم بنفسه؛ أرسله لموافقة الإدارة بعد موافقة العميل على النسخة الأخيرة.",
        });
        return;
      }
      if (updates.designStatus === "not_required") {
        res.status(403).json({
          error: "لا يمكن اختيار «لا يتطلب تصميم» كحالة تقدم للتصميم.",
        });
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
    } else if (actor.role === "order_reception") {
      const restrictedWorkflowStageKeys = [
        "designStatus",
        "productionStatus",
        "status",
        "cancellationReason",
      ];
      if (Object.keys(updates).some((key) => restrictedWorkflowStageKeys.includes(key))) {
        res.status(403).json({
          error: "Order Reception can create orders and track statuses, but cannot modify departmental workflow stages.",
        });
        return;
      }
    } else if (actor.role !== "admin") {
      res.status(403).json({ error: "This action is not available for your role." });
      return;
    }

    let assignedDesigner:
      | { id: string; firstName: string | null; lastName: string | null; email: string }
      | null = null;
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
    const requestedCapabilityIds = updates.requiredCapabilityIds;
    if (requestedCapabilityIds !== undefined) {
      const ids = [...new Set(requestedCapabilityIds)];
      const requestedDesignRequired =
        updates.designType === undefined
          ? updates.designRequired ?? item.designRequired
          : updates.designType !== null;
      if (ids.length && !requestedDesignRequired) {
        res.status(400).json({ error: "Designer skills can only be required for a design item." });
        return;
      }
      const capabilities = ids.length
        ? await db
            .select({ id: designerCapabilities.id, isActive: designerCapabilities.isActive })
            .from(designerCapabilities)
            .where(inArray(designerCapabilities.id, ids))
        : [];
      if (
        capabilities.length !== ids.length ||
        capabilities.some((capability) => !capability.isActive)
      ) {
        res.status(400).json({ error: "Choose active designer skills or specializations." });
        return;
      }
    }
    const displayDesigner = (
      profile: { id?: string; firstName: string | null; lastName: string | null; email: string } | null,
    ): string =>
      profile
        ? [profile.firstName, profile.lastName].filter(Boolean).join(" ") ||
          profile.email
        : "مصمم غير معروف";

    const {
      requiredCapabilityIds: _requiredCapabilityIds,
      reassignmentReason: _reassignmentReason,
      cancellationReason: _cancellationReason,
      ...itemUpdates
    } = updates;
    const update: Partial<typeof orderItems.$inferInsert> = {
      ...itemUpdates,
      quantity:
        updates.quantity === undefined ? undefined : String(updates.quantity),
      assignmentDueDate:
        updates.assignmentDueDate === undefined
          ? undefined
          : dateOnly(updates.assignmentDueDate) ?? null,
      updatedAt: new Date(),
    };
    if (updates.designType !== undefined) {
      update.designRequired = updates.designType !== null;
    }
    if (updates.designRequired === false) {
      update.designType = null;
    }
    if (
      (updates.designRequired === false || updates.designType === null) &&
      updates.designStatus === undefined
    ) {
      update.designStatus = "not_required";
    } else if (
      (updates.designRequired === true || updates.designType !== null) &&
      updates.designStatus === undefined &&
      item.designStatus === "not_required"
    ) {
      update.designStatus = "waiting";
    }
    let managementHandoffPending = false;
    const pushNotificationIds: number[] = [];
    const transactionResult = await db.transaction(async (tx) => {
      const [lockedOrder] = await tx
        .select({ statusOverride: orders.statusOverride })
        .from(orders)
        .where(eq(orders.id, order.id))
        .for("update");
      if (!lockedOrder || lockedOrder.statusOverride === "cancelled") {
        return {
          missingReason: false,
          updated: false,
          orderCancelled: true,
        };
      }
      const [current] = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.id, item.id))
        .for("update");
      if (!current) return { missingReason: false, updated: false };
      if (
        updates.designerUserId &&
        updates.designerUserId !== current.designerUserId
      ) {
        const [lockedDesigner] = await tx
          .select({
            id: appUsers.id,
            role: appUsers.role,
            status: appUsers.status,
          })
          .from(appUsers)
          .where(eq(appUsers.id, updates.designerUserId))
          .for("share")
          .limit(1);
        const [branchMembership] = await tx
          .select({ branchId: userBranches.branchId })
          .from(userBranches)
          .where(
            and(
              eq(userBranches.userId, updates.designerUserId),
              eq(userBranches.branchId, order.branchId),
            ),
          )
          .limit(1);
        if (
          !lockedDesigner ||
          lockedDesigner.role !== "designer" ||
          lockedDesigner.status !== "active" ||
          !branchMembership
        ) {
          return { missingReason: false, updated: false, invalidAssignee: true };
        }
      }
      const designLockKeys = [
        "designStatus",
        "designRequired",
        "designType",
        "designBrief",
        "customerRequirements",
        "designInternalNotes",
        "requiredCapabilityIds",
        "designerUserId",
      ];
      if (
        Object.keys(updates).some((key) => designLockKeys.includes(key)) &&
        (await isItemDesignPermanentlyLocked(tx, current.id))
      ) {
        return { missingReason: false, updated: false, designPermanentlyLocked: true };
      }
      if (
        updates.status === "cancelled" &&
        current.status !== "cancelled" &&
        !updates.cancellationReason?.trim()
      ) {
        return { missingReason: false, updated: false, cancellationBlocked: true };
      }
      if (current.status === "cancelled") {
        return { missingReason: false, updated: false, itemCancelled: true };
      }
      const effectiveDesignRequired = update.designRequired ?? current.designRequired;
      const effectiveDesignType =
        update.designType !== undefined ? update.designType : current.designType;
      if (
        effectiveDesignRequired &&
        updates.designStatus === "under_review" &&
        current.designStatus !== "under_review"
      ) {
        const [latestRevWithFile] = await tx
          .select({
            revisionId: designRevisions.id,
            objectPath: orderAttachments.objectPath,
          })
          .from(designRevisions)
          .innerJoin(orderAttachments, eq(designRevisions.attachmentId, orderAttachments.id))
          .where(eq(designRevisions.itemId, current.id))
          .orderBy(desc(designRevisions.revisionNumber))
          .limit(1);
        if (!latestRevWithFile || !latestRevWithFile.objectPath) {
          return { missingReason: false, updated: false, missingRevisionAttachment: true };
        }
        const submissionDecisions = await tx
          .select({
            id: designRevisionDecisions.id,
            reviewerType: designRevisionDecisions.reviewerType,
            outcome: designRevisionDecisions.outcome,
            createdAt: designRevisionDecisions.createdAt,
          })
          .from(designRevisionDecisions)
          .where(eq(designRevisionDecisions.revisionId, latestRevWithFile.revisionId))
          .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id);
        const latestSubmissionDecision = latestReviewerDecisions(submissionDecisions);
        const customer = latestSubmissionDecision.get("customer");
        if (customer?.outcome !== "approved") {
          return { missingReason: false, updated: false, customerApprovalRequired: true };
        }
        const management = latestSubmissionDecision.get("management");
        const managementApprovedAfterCustomer =
          management?.outcome === "approved" &&
          management.index > customer.index;
        managementHandoffPending = !managementApprovedAfterCustomer;
      }
      if (
        effectiveDesignRequired &&
        (updates.status === "ready" || updates.productionStatus === "ready")
      ) {
        const [latestRevision] = await tx.select()
          .from(designRevisions)
          .where(eq(designRevisions.itemId, current.id))
          .orderBy(desc(designRevisions.revisionNumber))
          .limit(1);
        if (!latestRevision) {
          return { missingReason: false, updated: false, handoffBlocked: true };
        }
        const decisionRows = await tx.select()
          .from(designRevisionDecisions)
          .where(eq(designRevisionDecisions.revisionId, latestRevision.id))
          .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id);
        if (!hasLatestRevisionApprovals(
          latestRevision.id,
          decisionRows.map((decision) => ({
            revisionId: decision.revisionId,
            reviewerType: decision.reviewerType,
            outcome: decision.outcome,
          })),
          effectiveDesignType === "ready_to_print",
        )) {
          return { missingReason: false, updated: false, handoffBlocked: true };
        }
      }
      const designerAssignmentChanged =
        updates.designerUserId !== undefined &&
        updates.designerUserId !== current.designerUserId;
      if (
        designerAssignmentChanged &&
        current.designerUserId &&
        !updates.reassignmentReason?.trim()
      ) {
        return { missingReason: true, updated: false };
      }
      const metadataChanged =
        (updates.assignmentPriority !== undefined &&
          updates.assignmentPriority !== current.assignmentPriority) ||
        (updates.assignmentDueDate !== undefined &&
          dateOnly(updates.assignmentDueDate) !== current.assignmentDueDate) ||
        (updates.assignmentNotes !== undefined &&
          updates.assignmentNotes !== current.assignmentNotes);
      const previousDesigner = designerAssignmentChanged && current.designerUserId
        ? (await tx
            .select({
              firstName: appUsers.firstName,
              lastName: appUsers.lastName,
              email: appUsers.email,
            })
            .from(appUsers)
            .where(eq(appUsers.id, current.designerUserId))
            .limit(1))[0] ?? null
        : null;
      await tx.update(orderItems).set(update).where(eq(orderItems.id, current.id));
      let orderAutoCancelled = false;
      if (updates.status === "cancelled" && current.status !== "cancelled") {
        const [remainingActiveItem] = await tx
          .select({ id: orderItems.id })
          .from(orderItems)
          .where(and(
            eq(orderItems.orderId, order.id),
            notInArray(orderItems.status, ["cancelled", "delivered"]),
          ))
          .limit(1);
        if (!remainingActiveItem) {
          const cancellationReason = updates.cancellationReason?.trim() || null;
          const statusTransition = workflowStatusTransition(
            "orderStatusOverride",
            lockedOrder.statusOverride,
            "cancelled",
          );
          await tx.update(orders)
            .set({
              statusOverride: "cancelled",
              statusReason: cancellationReason,
              updatedAt: new Date(),
            })
            .where(eq(orders.id, order.id));
          await tx.insert(orderActivity).values({
            orderId: order.id,
            actorUserId: actor.id,
            action: "order_cancelled",
            summary: `تم إلغاء الطلب ${order.orderNumber} تلقائياً بعد إلغاء جميع المنتجات النشطة؛ ${statusTransition}${cancellationReason ? `؛ السبب: ${cancellationReason}` : ""}.`,
          });
          orderAutoCancelled = true;
        }
        const openTasks = await tx
          .select()
          .from(designerTasks)
          .where(
            and(
              eq(designerTasks.itemId, current.id),
              notInArray(designerTasks.status, ["completed", "cancelled"]),
            ),
          );
        for (const openTask of openTasks) {
          await tx
            .update(designerTasks)
            .set({ status: "cancelled", pausedFromStatus: null, updatedAt: new Date() })
            .where(eq(designerTasks.id, openTask.id));
          await tx.insert(designerTaskEvents).values({
            taskId: openTask.id,
            itemId: current.id,
            designerUserId: openTask.designerUserId,
            actorUserId: actor.id,
            action: "cancelled",
            previousStatus: openTask.status,
            nextStatus: "cancelled",
            reason: updates.cancellationReason?.trim() || null,
          });
        }
        if (current.designerUserId) {
          const latestTaskForDesigner = openTasks.find(
            (task) => task.designerUserId === current.designerUserId,
          );
          const notification = await createNotificationInTransaction(tx, {
            recipientUserId: current.designerUserId,
            actorUserId: actor.id,
            itemId: current.id,
            taskId: latestTaskForDesigner?.id ?? null,
            kind: orderAutoCancelled ? "order_cancelled" : "task_cancelled",
            message: orderAutoCancelled
              ? `تم إلغاء الطلب ${order.orderNumber} تلقائياً بعد إلغاء جميع المنتجات النشطة؛ المنتج الأخير «${current.productName}».${updates.cancellationReason?.trim() ? ` السبب: ${updates.cancellationReason.trim()}` : ""}`
              : `تم إلغاء المنتج «${current.productName}» في الطلب ${order.orderNumber}.${updates.cancellationReason?.trim() ? ` السبب: ${updates.cancellationReason.trim()}` : ""}`,
          }, req.log);
          pushNotificationIds.push(notification.id);
        }
      }
      if (designerAssignmentChanged && current.designerUserId) {
        const openTasks = await tx
          .select()
          .from(designerTasks)
          .where(eq(designerTasks.itemId, current.id))
          .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id));
        const activeOpenTasks = openTasks.filter(
          (task) => !["completed", "cancelled"].includes(task.status),
        );
        for (const oldTask of activeOpenTasks) {
          await tx
            .update(designerTasks)
            .set({ status: "cancelled", pausedFromStatus: null, updatedAt: new Date() })
            .where(eq(designerTasks.id, oldTask.id));
          await tx.insert(designerTaskEvents).values({
            taskId: oldTask.id,
            itemId: current.id,
            designerUserId: oldTask.designerUserId,
            actorUserId: actor.id,
            action: "cancelled",
            previousStatus: oldTask.status,
            nextStatus: "cancelled",
            reason: updates.reassignmentReason?.trim() || null,
          });
        }
        const latestPreviousTask = openTasks.find(
          (task) => task.designerUserId === current.designerUserId,
        );
        const notification = await createNotificationInTransaction(tx, {
          recipientUserId: current.designerUserId,
          actorUserId: actor.id,
          itemId: current.id,
          taskId: latestPreviousTask?.id ?? null,
          kind: updates.designerUserId ? "task_reassigned" : "task_unassigned",
          message: updates.designerUserId
            ? `تم إسناد المنتج «${current.productName}» إلى مصمم آخر. السبب: ${updates.reassignmentReason?.trim()}`
            : `تم إلغاء إسناد المنتج «${current.productName}» منك. السبب: ${updates.reassignmentReason?.trim()}`,
        }, req.log);
        pushNotificationIds.push(notification.id);
      }
      if (designerAssignmentChanged && updates.designerUserId) {
        const [createdTask] = await tx.insert(designerTasks).values({
          itemId: current.id,
          designerUserId: updates.designerUserId,
          createdBy: actor.id,
        }).returning();
        await tx.insert(designerTaskEvents).values({
          taskId: createdTask.id,
          itemId: current.id,
          designerUserId: updates.designerUserId,
          actorUserId: actor.id,
          action: "assigned",
          previousStatus: null,
          nextStatus: "newly_assigned",
        });
        const notification = await createNotificationInTransaction(tx, {
          recipientUserId: updates.designerUserId,
          actorUserId: actor.id,
          itemId: current.id,
          taskId: createdTask.id,
          kind: updates.assignmentPriority === "urgent" ? "urgent_assignment" : "task_assigned",
          message: `تم إسناد المنتج «${current.productName}» إليك${updates.assignmentPriority === "urgent" ? " كأولوية عاجلة" : ""}.`,
        }, req.log);
        pushNotificationIds.push(notification.id);
      }
      if (
        !designerAssignmentChanged &&
        current.designerUserId &&
        updates.assignmentPriority === "urgent" &&
        current.assignmentPriority !== "urgent"
      ) {
        const [currentTask] = await tx.select().from(designerTasks)
          .where(and(eq(designerTasks.itemId, current.id), eq(designerTasks.designerUserId, current.designerUserId)))
          .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id))
          .limit(1);
        const notification = await createNotificationInTransaction(tx, {
          recipientUserId: current.designerUserId,
          actorUserId: actor.id,
          itemId: current.id,
          taskId: currentTask?.id ?? null,
          kind: "urgent_assignment",
          message: `تم رفع أولوية المنتج «${current.productName}» إلى عاجلة.`,
        }, req.log);
        pushNotificationIds.push(notification.id);
      }
      if (requestedCapabilityIds !== undefined) {
        await tx
          .delete(orderItemRequiredCapabilities)
          .where(eq(orderItemRequiredCapabilities.itemId, current.id));
        const capabilityLinks = [...new Set(requestedCapabilityIds)].map((capabilityId) => ({
          itemId: current.id,
          capabilityId,
        }));
        if (capabilityLinks.length) {
          await tx.insert(orderItemRequiredCapabilities).values(capabilityLinks);
        }
      }
      await tx.update(orders).set({ updatedAt: new Date() }).where(eq(orders.id, order.id));
      if (designerAssignmentChanged || metadataChanged) {
        const assignmentAction = !designerAssignmentChanged
          ? "designer_assignment_updated"
          : updates.designerUserId === null
            ? "designer_unassigned"
            : current.designerUserId
              ? "designer_reassigned"
              : "designer_assigned";
        const assignmentDetails = [
          `الأولوية ${updates.assignmentPriority ?? current.assignmentPriority}`,
          `موعد الإنجاز ${updates.assignmentDueDate === undefined ? current.assignmentDueDate ?? "غير محدد" : dateOnly(updates.assignmentDueDate) ?? "غير محدد"}`,
          `ملاحظات الإسناد ${updates.assignmentNotes === undefined ? current.assignmentNotes ?? "لا توجد" : updates.assignmentNotes ?? "لا توجد"}`,
        ].join("؛ ");
        const assignmentSummary = !designerAssignmentChanged
          ? `تم تحديث إسناد تصميم المنتج «${current.productName}». ${assignmentDetails}`
          : updates.designerUserId === null
            ? `تم إلغاء إسناد تصميم المنتج «${current.productName}» من ${displayDesigner(previousDesigner)}. السبب: ${updates.reassignmentReason?.trim()}`
            : current.designerUserId
              ? `تم تغيير مصمم المنتج «${current.productName}» من ${displayDesigner(previousDesigner)} إلى ${displayDesigner(assignedDesigner)}. السبب: ${updates.reassignmentReason?.trim()}. ${assignmentDetails}`
              : `تم إسناد تصميم المنتج «${current.productName}» إلى ${displayDesigner(assignedDesigner)}. ${assignmentDetails}`;
        await tx.insert(orderActivity).values({
          orderId: order.id,
          actorUserId: actor.id,
          action: assignmentAction,
          summary: assignmentSummary,
        });
      }
      const statusChanges: Array<{
        field: "designStatus" | "productionStatus" | "status";
        previousStatus: string;
        nextStatus: string;
      }> = [];
      if (updates.designStatus !== undefined && updates.designStatus !== current.designStatus) {
        statusChanges.push({
          field: "designStatus",
          previousStatus: current.designStatus,
          nextStatus: updates.designStatus,
        });
      }
      if (updates.productionStatus !== undefined && updates.productionStatus !== current.productionStatus) {
        statusChanges.push({
          field: "productionStatus",
          previousStatus: current.productionStatus,
          nextStatus: updates.productionStatus,
        });
      }
      if (updates.status !== undefined && updates.status !== current.status) {
        statusChanges.push({
          field: "status",
          previousStatus: current.status,
          nextStatus: updates.status,
        });
      }
      for (const change of statusChanges) {
        const transition = workflowStatusTransition(
          change.field,
          change.previousStatus,
          change.nextStatus,
        );
        const isDesignSubmission =
          change.field === "designStatus" && change.nextStatus === "under_review";
        const isCustomerSubmission =
          change.field === "designStatus" &&
          change.nextStatus === "awaiting_customer_approval";
        const action =
          isDesignSubmission
            ? "design_submitted_for_approval"
            : change.field === "designStatus"
              ? "design_status_changed"
              : change.field === "productionStatus"
                ? "production_status_changed"
                : change.nextStatus === "cancelled"
                  ? "item_cancelled"
                  : "product_status_changed";
        const description = isDesignSubmission
          ? `تم إرسال تصميم «${current.productName}» لموافقة الإدارة بعد موافقة العميل. ${transition}`
          : isCustomerSubmission
            ? `تم إرسال تصميم «${current.productName}» لموافقة العميل. ${transition}`
            : `تغيّرت ${transition} للمنتج «${current.productName}»`;
        const reason = change.field === "status" && change.nextStatus === "cancelled"
          ? updates.cancellationReason?.trim()
          : updates.notes?.trim();
        await tx.insert(orderActivity).values({
          orderId: order.id,
          actorUserId: actor.id,
          action,
          summary: `${description}${reason ? `؛ ${change.nextStatus === "cancelled" ? "السبب" : "الملاحظة"}: ${reason}` : ""}.`,
        });
      }
      const nonStatusItemFieldsChanged = Object.keys(updates).some((key) =>
        ![
          "designerUserId",
          "assignmentPriority",
          "assignmentDueDate",
          "assignmentNotes",
          "reassignmentReason",
          "designStatus",
          "productionStatus",
          "status",
          "cancellationReason",
        ].includes(key),
      );
      if (nonStatusItemFieldsChanged) {
        await tx.insert(orderActivity).values({
          orderId: order.id,
          actorUserId: actor.id,
          action: "item_updated",
          summary: `تم تحديث بيانات المنتج «${current.productName}».`,
        });
      }
      if (
        updates.designStatus === "under_review" &&
        current.designStatus !== "under_review" &&
        managementHandoffPending
      ) {
        const adminRecipients = await tx
          .select({ id: appUsers.id })
          .from(appUsers)
          .where(and(
            eq(appUsers.status, "active"),
            inArray(appUsers.role, ["admin", "manager"]),
          ));
        const uniqueRecipients = [...new Set(adminRecipients.map((r) => r.id).filter((id) => id !== actor.id))];
        for (const recipientUserId of uniqueRecipients) {
          const notification = await createNotificationInTransaction(tx, {
            recipientUserId,
            actorUserId: actor.id,
            itemId: current.id,
            taskId: null,
            kind: "design_submitted_for_approval",
            message: `وافق العميل على التصميم «${current.productName}» في الطلب ${order.orderNumber}، وهو بانتظار موافقة الإدارة.`,
          }, req.log);
          pushNotificationIds.push(notification.id);
        }
      }
      return { missingReason: false, updated: true };
    });
    if (transactionResult.missingReason) {
      res.status(400).json({ error: "Enter a reason when reassigning or unassigning a designer." });
      return;
    }
    if ("invalidAssignee" in transactionResult && transactionResult.invalidAssignee) {
      res.status(400).json({ error: "Choose an active designer assigned to this branch." });
      return;
    }
    if ("orderCancelled" in transactionResult && transactionResult.orderCancelled) {
      res.status(409).json({ error: "This order is cancelled; product workflow changes are disabled." });
      return;
    }
    if ("itemCancelled" in transactionResult && transactionResult.itemCancelled) {
      res.status(409).json({ error: "This product is cancelled; workflow changes are disabled." });
      return;
    }
    if ("cancellationBlocked" in transactionResult && transactionResult.cancellationBlocked) {
      res.status(400).json({ error: "Enter a reason when cancelling an item." });
      return;
    }
    if ("designPermanentlyLocked" in transactionResult && transactionResult.designPermanentlyLocked) {
      res.status(409).json({
        error: "تم اعتماد التصميم نهائياً من الإدارة وقُفل بشكل دائم؛ لا يمكن تعديل حالة التصميم أو بياناته بعد الاعتماد النهائي.",
      });
      return;
    }
    if ("missingRevisionAttachment" in transactionResult && transactionResult.missingRevisionAttachment) {
      res.status(409).json({
        error: "يرجى رفع وحفظ ملف التصميم في قسم «النسخ والمراجعات» أولاً قبل إرساله لموافقة الإدارة.",
      });
      return;
    }
    if ("customerApprovalRequired" in transactionResult && transactionResult.customerApprovalRequired) {
      res.status(409).json({
        error: "لا يمكن إرسال التصميم لموافقة الإدارة قبل تسجيل موافقة العميل على النسخة الأخيرة.",
      });
      return;
    }
    if ("handoffBlocked" in transactionResult && transactionResult.handoffBlocked) {
      res.status(409).json({
        error: "This item cannot be sent to sorting until customer and Admin approve the same latest revision.",
      });
      return;
    }
    if (!transactionResult.updated) {
      res.status(404).json({ error: "Order item not found." });
      return;
    }
    for (const notificationId of pushNotificationIds) {
      dispatchNotificationPushBestEffort(notificationId, req.log);
    }
    const [updated] = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.id, item.id))
      .limit(1);
    const capabilities = await db
      .select({
        id: designerCapabilities.id,
        name: designerCapabilities.name,
        category: designerCapabilities.category,
      })
      .from(orderItemRequiredCapabilities)
      .innerJoin(
        designerCapabilities,
        eq(orderItemRequiredCapabilities.capabilityId, designerCapabilities.id),
      )
      .where(eq(orderItemRequiredCapabilities.itemId, item.id));
    const userMap = await getAppUsersByIds([updated.designerUserId]);
    const savedDesigner = updated.designerUserId
      ? userMap.get(updated.designerUserId)
      : null;
    res.json(
      UpdateOrderItemResponse.parse({
        ...serializeOrderItem(updated, capabilities),
        designer: savedDesigner
          ? {
              id: savedDesigner.id,
              email: savedDesigner.email,
              firstName: savedDesigner.firstName,
              lastName: savedDesigner.lastName,
            }
          : null,
      }),
    );
  },
);

export default router;
