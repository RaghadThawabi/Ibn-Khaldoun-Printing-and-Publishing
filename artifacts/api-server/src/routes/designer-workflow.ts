import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  CreateDesignRevisionBody,
  CreateDesignRevisionParams,
  CreateDesignRevisionResponse,
  CreateDesignerRequestBody,
  CreateDesignerRequestParams,
  CreateDesignerRequestResponse,
  EnsureDesignerTaskParams,
  EnsureDesignerTaskResponse,
  GetNotificationParams,
  GetNotificationResponse,
  ListDesignRevisionsParams,
  ListDesignRevisionsResponse,
  ListDesignerTaskEventsParams,
  ListDesignerTaskEventsResponse,
  ListDesignerRequestsParams,
  ListDesignerRequestsResponse,
  ListNotificationsResponse,
  MarkAllNotificationsReadResponse,
  MarkNotificationReadParams,
  MarkNotificationReadResponse,
  RecordDesignRevisionDecisionBody,
  RecordDesignRevisionDecisionParams,
  RecordDesignRevisionDecisionResponse,
  ReviewDesignerRequestBody,
  ReviewDesignerRequestParams,
  ReviewDesignerRequestResponse,
  RespondToDesignerRequestInformationBody,
  RespondToDesignerRequestInformationParams,
  RespondToDesignerRequestInformationResponse,
  TransitionDesignerTaskBody,
  TransitionDesignerTaskParams,
  TransitionDesignerTaskResponse,
} from "@workspace/api-zod";
import {
  appNotifications,
  appUsers,
  customers,
  db,
  designRevisionDecisions,
  designRevisions,
  designerRequestFiles,
  designerRequestEvents,
  designerRequests,
  designerTaskEvents,
  designerTasks,
  orderActivity,
  orderAttachments,
  orderItems,
  orders,
  plateItems,
  plates,
  userBranches,
} from "@workspace/db";
import { requireAppUser } from "../lib/auth";
import { isItemDesignPermanentlyLocked, orderForUser, toIso } from "../lib/orderData";
import { nextRevisionNumber, resolveTaskTransition, shouldIntegrateApprovedRequest } from "../lib/designerWorkflowRules";
import { ACTIVE_PLATE_STATUSES } from "../lib/prepressRules";
import { latestReviewerDecisions } from "../lib/reviewDecisionRules";
import {
  designRevisionKindLabel,
  designerTaskStatusLabel,
  workflowStatusTransition,
} from "../lib/workflowActivity";
import {
  createNotificationWithPushOutbox,
  dispatchNotificationPushBestEffort,
} from "../lib/notificationPush";

const router: IRouter = Router();
const terminalStatuses = ["completed", "cancelled"] as const;
const workingStatuses = [
  "newly_assigned",
  "in_design",
  "waiting_for_customer_approval",
  "requires_revisions",
] as const;

type Actor = NonNullable<Express.Request["appUser"]>;
type WorkflowTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function serializeTask(task: typeof designerTasks.$inferSelect) {
  return {
    id: task.id,
    itemId: task.itemId,
    designerUserId: task.designerUserId,
    status: task.status,
    pausedFromStatus: task.pausedFromStatus,
    createdAt: toIso(task.createdAt),
    updatedAt: toIso(task.updatedAt),
  };
}

async function itemContext(itemId: number, actor: Actor) {
  const [record] = await db
    .select({ item: orderItems, order: orders })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .where(eq(orderItems.id, itemId))
    .limit(1);
  if (!record || !(await orderForUser(record.order.id, actor))) return null;
  if (actor.role === "designer" && record.item.designerUserId !== actor.id) return null;
  return record;
}

async function lockActiveOrder(
  tx: WorkflowTransaction,
  orderId: number,
  itemId?: number,
): Promise<boolean> {
  const [order] = await tx
    .select({ statusOverride: orders.statusOverride })
    .from(orders)
    .where(eq(orders.id, orderId))
    .for("update");
  if (!order || order.statusOverride === "cancelled") return false;
  if (itemId !== undefined) {
    const [item] = await tx
      .select({ status: orderItems.status })
      .from(orderItems)
      .where(eq(orderItems.id, itemId))
      .for("update");
    if (!item || item.status === "cancelled") return false;
  }
  return true;
}

async function canAccessTask(taskId: number, actor: Actor) {
  const [task] = await db
    .select()
    .from(designerTasks)
    .where(eq(designerTasks.id, taskId))
    .limit(1);
  if (!task || !(await itemContext(task.itemId, actor))) return null;
  if (actor.role === "designer" && task.designerUserId !== actor.id) return null;
  return task;
}

async function latestTask(itemId: number) {
  const [task] = await db
    .select()
    .from(designerTasks)
    .where(eq(designerTasks.itemId, itemId))
    .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id))
    .limit(1);
  return task ?? null;
}

async function createTask(
  itemId: number,
  designerUserId: string,
  actorUserId: string,
  orderId?: number,
) {
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select({ orderId: orderItems.orderId })
      .from(orderItems)
      .where(eq(orderItems.id, itemId))
      .limit(1);
    const activeOrderId = orderId ?? item?.orderId;
    if (!activeOrderId || !(await lockActiveOrder(tx, activeOrderId, itemId))) return null;
    return createTaskInTransaction(tx, itemId, designerUserId, actorUserId);
  });
}

async function createTaskInTransaction(
  tx: WorkflowTransaction,
  itemId: number,
  designerUserId: string,
  actorUserId: string,
) {
  const [task] = await tx
    .insert(designerTasks)
    .values({ itemId, designerUserId, createdBy: actorUserId })
    .returning();
  await tx.insert(designerTaskEvents).values({
    taskId: task.id,
    itemId,
    designerUserId,
    actorUserId,
    action: "assigned",
    previousStatus: null,
    nextStatus: "newly_assigned",
  });
  return task;
}

async function notify({
  recipientUserId,
  actorUserId,
  itemId,
  taskId,
  kind,
  message,
  log,
}: {
  recipientUserId: string;
  actorUserId: string | null;
  itemId?: number | null;
  taskId?: number | null;
  kind: string;
  message: string;
  log: Pick<import("pino").Logger, "warn">;
}) {
  const notification = await createNotificationWithPushOutbox({
    recipientUserId,
    actorUserId,
    itemId: itemId ?? null,
    taskId: taskId ?? null,
    kind,
    message,
  }, log);
  dispatchNotificationPushBestEffort(notification.id, log);
}

async function notifyAdmins(
  actorUserId: string,
  itemId: number,
  taskId: number,
  kind: string,
  message: string,
  log: Pick<import("pino").Logger, "warn">,
) {
  const recipients = await db
    .select({ id: appUsers.id })
    .from(appUsers)
    .where(and(
      eq(appUsers.status, "active"),
      inArray(appUsers.role, ["admin", "manager"]),
    ));
  const unique = [...new Set(recipients.map(({ id }) => id).filter((id) => id !== actorUserId))];
  for (const recipientUserId of unique) {
    await notify({ recipientUserId, actorUserId, itemId, taskId, kind, message, log });
  }
}

async function logOrderEvent(
  orderId: number,
  actorUserId: string,
  action: string,
  summary: string,
) {
  await db.insert(orderActivity).values({ orderId, actorUserId, action, summary });
}

async function attachOrderIdsToNotifications(
  notifications: (typeof appNotifications.$inferSelect)[],
) {
  const itemIds = [...new Set(notifications.flatMap((notification) =>
    notification.itemId === null ? [] : [notification.itemId],
  ))];
  const itemOrders = itemIds.length
    ? await db.select({ itemId: orderItems.id, orderId: orders.id })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(inArray(orderItems.id, itemIds))
    : [];
  const orderByItem = new Map(itemOrders.map(({ itemId, orderId }) => [itemId, orderId]));
  return notifications.map((notification) => ({
    ...notification,
    orderId: notification.itemId === null ? null : orderByItem.get(notification.itemId) ?? null,
  }));
}

router.post(
  "/order-items/:itemId/tasks",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = EnsureDesignerTaskParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const actor = req.appUser!;
    const record = await itemContext(params.data.itemId, actor);
    if (!record || !record.item.designerUserId) {
      res.status(404).json({ error: "Assigned design item not found." });
      return;
    }
    if (record.order.statusOverride === "cancelled" || record.item.status === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; new design tasks are disabled." });
      return;
    }
    if (actor.role !== "designer" && actor.role !== "admin") {
      res.status(403).json({ error: "This action is not available for your role." });
      return;
    }
    const outcome = await db.transaction(async (tx) => {
      if (!(await lockActiveOrder(tx, record.order.id, record.item.id))) {
        return { kind: "order_cancelled" as const };
      }
      const [currentItem] = await tx
        .select({ id: orderItems.id, designerUserId: orderItems.designerUserId })
        .from(orderItems)
        .where(eq(orderItems.id, record.item.id))
        .for("update");
      if (!currentItem?.designerUserId) return { kind: "missing" as const };
      if (await isItemDesignPermanentlyLocked(tx, currentItem.id)) {
        return { kind: "design_locked" as const };
      }
      const [latest] = await tx
        .select()
        .from(designerTasks)
        .where(eq(designerTasks.itemId, currentItem.id))
        .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id))
        .limit(1);
      if (latest && !terminalStatuses.includes(latest.status as (typeof terminalStatuses)[number])) {
        return { kind: "existing" as const, task: latest };
      }
      const task = await createTaskInTransaction(
        tx,
        currentItem.id,
        currentItem.designerUserId,
        actor.id,
      );
      return { kind: "created" as const, task };
    });
    if (outcome.kind === "order_cancelled") {
      res.status(409).json({ error: "This order is cancelled; new design tasks are disabled." });
      return;
    }
    if (outcome.kind === "design_locked") {
      res.status(409).json({
        error: "تم اعتماد التصميم نهائياً من الإدارة وقُفل بشكل دائم؛ لا يمكن إعادة فتح مهمة التصميم.",
      });
      return;
    }
    if (outcome.kind === "missing") {
      res.status(404).json({ error: "Assigned design item not found." });
      return;
    }
    if (outcome.kind === "created") {
      await notify({
        recipientUserId: record.item.designerUserId,
        actorUserId: actor.id,
        itemId: record.item.id,
        taskId: outcome.task.id,
        kind: "task_assigned",
        message: `تم إنشاء مهمة تصميم للمنتج «${record.item.productName}».`,
        log: req.log,
      });
      await logOrderEvent(record.order.id, actor.id, "designer_task_created", `تم إنشاء مهمة تصميم للمنتج «${record.item.productName}».`);
    }
    res.status(outcome.kind === "created" ? 201 : 200).json(
      EnsureDesignerTaskResponse.parse(serializeTask(outcome.task)),
    );
  },
);

router.post(
  "/designer-tasks/:taskId/transitions",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = TransitionDesignerTaskParams.safeParse(req.params);
    const body = TransitionDesignerTaskBody.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ error: "Enter a valid task state and reason." });
      return;
    }
    const actor = req.appUser!;
    const task = await canAccessTask(params.data.taskId, actor);
    if (!task) {
      res.status(404).json({ error: "Task not found." });
      return;
    }
    const nextStatus = body.data.status;
    if (actor.role !== "designer" && !(actor.role === "admin" && nextStatus === "cancelled")) {
      res.status(403).json({ error: "Only the assigned designer can change task progress." });
      return;
    }
    if (actor.role === "designer" && task.designerUserId !== actor.id) {
      res.status(403).json({ error: "Designers can only change their assigned tasks." });
      return;
    }
    const record = await itemContext(task.itemId, actor);
    if (!record) {
      res.status(404).json({ error: "Task not found." });
      return;
    }
    if (record.order.statusOverride === "cancelled" || record.item.status === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; designer task actions are disabled." });
      return;
    }
    if (["paused", "cancelled"].includes(nextStatus) && !body.data.reason?.trim()) {
      res.status(400).json({ error: "A reason is required to pause or cancel a task." });
      return;
    }
    const resolved = resolveTaskTransition(task.status, task.pausedFromStatus, nextStatus, body.data.reason);
    if (!resolved) {
      if (["paused", "cancelled"].includes(nextStatus) && !body.data.reason?.trim()) {
        res.status(400).json({ error: "A reason is required to pause or cancel a task." });
        return;
      }
      if (task.status === "paused") {
        res.status(400).json({ error: "Resume restores this task's saved working state." });
        return;
      }
      res.status(400).json({ error: `Transition from ${task.status} to ${nextStatus} is not allowed.` });
      return;
    }
    const result = await db.transaction(async (tx) => {
      if (!(await lockActiveOrder(tx, record.order.id, record.item.id))) {
        return { orderCancelled: true as const };
      }
      const [current] = await tx.select().from(designerTasks).where(eq(designerTasks.id, task.id)).for("update");
      if (!current || current.status !== task.status) return null;
      const [updated] = await tx
        .update(designerTasks)
        .set({
          status: resolved.nextStatus,
          pausedFromStatus: resolved.pausedFromStatus,
          updatedAt: new Date(),
        })
        .where(eq(designerTasks.id, current.id))
        .returning();
      await tx.insert(designerTaskEvents).values({
        taskId: current.id,
        itemId: current.itemId,
        designerUserId: current.designerUserId,
        actorUserId: actor.id,
        action: nextStatus === "paused" ? "paused" : current.status === "paused" ? "resumed" : nextStatus === "cancelled" ? "cancelled" : "status_changed",
        previousStatus: current.status,
        nextStatus: resolved.nextStatus,
        reason: body.data.reason?.trim() || null,
        interruptionSourceUserId:
          nextStatus === "paused" ? body.data.interruptionSourceUserId ?? null : null,
        interruptionSourceNote:
          nextStatus === "paused" ? body.data.interruptionSourceNote?.trim() || null : null,
      });
      await tx.insert(orderActivity).values({
        orderId: record.order.id,
        actorUserId: actor.id,
        action: `designer_task_${nextStatus === "paused" ? "paused" : current.status === "paused" ? "resumed" : nextStatus}`,
        summary: `${nextStatus === "paused"
          ? "تم إيقاف مهمة التصميم مؤقتاً"
          : current.status === "paused"
            ? "تم استئناف مهمة التصميم"
            : nextStatus === "cancelled"
              ? "تم إلغاء مهمة التصميم"
              : nextStatus === "completed"
                ? "تم إنجاز مهمة التصميم"
                : "تم تحديث حالة مهمة التصميم"
        } للمنتج «${record.item.productName}»: من «${designerTaskStatusLabel(current.status)}» إلى «${designerTaskStatusLabel(resolved.nextStatus)}»${body.data.reason?.trim() ? `؛ السبب: ${body.data.reason.trim()}` : ""}.`,
      });
      return { updated };
    });
    if (result && "orderCancelled" in result) {
      res.status(409).json({ error: "This order is cancelled; designer task actions are disabled." });
      return;
    }
    if (!result) {
      res.status(409).json({ error: "The task changed. Refresh and try again." });
      return;
    }
    const updatedTask = result.updated;
    if (actor.id !== task.designerUserId) {
      await notify({ recipientUserId: task.designerUserId, actorUserId: actor.id, itemId: task.itemId, taskId: task.id, kind: "task_updated", message: `تم تحديث مهمة «${record.item.productName}» إلى ${updatedTask.status}.`, log: req.log });
    } else {
      await notifyAdmins(actor.id, task.itemId, task.id, "task_updated", `تم تحديث مهمة «${record.item.productName}» إلى ${updatedTask.status}.`, req.log);
    }
    res.json(TransitionDesignerTaskResponse.parse(serializeTask(updatedTask)));
  },
);

router.get(
  "/designer-tasks/:taskId/events",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = ListDesignerTaskEventsParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const task = await canAccessTask(params.data.taskId, req.appUser!);
    if (!task) {
      res.status(404).json({ error: "Task not found." });
      return;
    }
    const itemTasks = await db
      .select({ id: designerTasks.id })
      .from(designerTasks)
      .where(eq(designerTasks.itemId, task.itemId));
    const eventTaskIds = req.appUser!.role === "designer"
      ? itemTasks.map(({ id }) => id)
      : [task.id];
    const rows = await db.select().from(designerTaskEvents)
      .where(inArray(designerTaskEvents.taskId, eventTaskIds))
      .orderBy(designerTaskEvents.occurredAt, designerTaskEvents.id);
    res.json(ListDesignerTaskEventsResponse.parse(rows.map((row) => ({
      ...row,
      occurredAt: toIso(row.occurredAt),
    }))));
  },
);

async function getRevisionRows(itemId: number) {
  const rows = await db
    .select({ revision: designRevisions, fileName: orderAttachments.fileName, objectPath: orderAttachments.objectPath })
    .from(designRevisions)
    .innerJoin(orderAttachments, eq(designRevisions.attachmentId, orderAttachments.id))
    .where(eq(designRevisions.itemId, itemId))
    .orderBy(designRevisions.revisionNumber);
  const decisions = rows.length
    ? await db.select().from(designRevisionDecisions).where(inArray(designRevisionDecisions.revisionId, rows.map(({ revision }) => revision.id))).orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id)
    : [];
  return rows.map(({ revision, fileName, objectPath }) => ({
    id: revision.id,
    itemId: revision.itemId,
    taskId: revision.taskId,
    revisionNumber: revision.revisionNumber,
    attachmentId: revision.attachmentId,
    revisionKind: revision.revisionKind,
    notes: revision.notes,
    uploadedBy: revision.uploadedBy,
    createdAt: toIso(revision.createdAt),
    fileName,
    objectPath,
    decisions: decisions.filter((decision) => decision.revisionId === revision.id).map((decision) => ({
      id: decision.id,
      revisionId: decision.revisionId,
      reviewerType: decision.reviewerType,
      outcome: decision.outcome,
      actorUserId: decision.actorUserId,
      notes: decision.notes,
      createdAt: toIso(decision.createdAt),
    })),
  }));
}

router.get(
  "/order-items/:itemId/revisions",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = ListDesignRevisionsParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    if (!(await itemContext(params.data.itemId, req.appUser!))) {
      res.status(404).json({ error: "Order item not found." });
      return;
    }
    res.json(ListDesignRevisionsResponse.parse(await getRevisionRows(params.data.itemId)));
  },
);

router.post(
  "/order-items/:itemId/revisions",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = CreateDesignRevisionParams.safeParse(req.params);
    const body = CreateDesignRevisionBody.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ error: "Enter a valid revision and attached file." });
      return;
    }
    const actor = req.appUser!;
    const record = await itemContext(params.data.itemId, actor);
    if (!record || !record.item.designerUserId) {
      res.status(404).json({ error: "Assigned design item not found." });
      return;
    }
    if (record.order.statusOverride === "cancelled" || record.item.status === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; new design revisions are disabled." });
      return;
    }
    if (actor.role === "designer" && record.item.designerUserId !== actor.id) {
      res.status(403).json({ error: "Only the assigned designer can add revisions." });
      return;
    }
    if (actor.role !== "designer" && !["admin", "order_reception"].includes(actor.role)) {
      res.status(403).json({ error: "This action is not available for your role." });
      return;
    }
    const [attachment] = await db.select().from(orderAttachments).where(and(
      eq(orderAttachments.id, body.data.attachmentId),
      eq(orderAttachments.orderId, record.order.id),
      eq(orderAttachments.itemId, record.item.id),
    )).limit(1);
    if (!attachment) {
      res.status(400).json({ error: "Choose a private file already attached to this item." });
      return;
    }
    const outcome = await db.transaction(async (tx) => {
      if (!(await lockActiveOrder(tx, record.order.id, record.item.id))) {
        return { kind: "order_cancelled" as const };
      }
      const [currentItem] = await tx
        .select({ id: orderItems.id, designStatus: orderItems.designStatus })
        .from(orderItems)
        .where(eq(orderItems.id, record.item.id))
        .for("update");
      const previousDesignStatus = currentItem?.designStatus ?? record.item.designStatus;
      let nextDesignStatus = previousDesignStatus;
      if (await isItemDesignPermanentlyLocked(tx, record.item.id)) {
        return { kind: "design_permanently_locked" as const };
      }
      const [activePlateLink] = await tx
        .select({
          plateId: plates.id,
          plateCode: plates.plateCode,
          plateStatus: plates.status,
        })
        .from(plateItems)
        .innerJoin(plates, eq(plateItems.plateId, plates.id))
        .where(
          and(
            eq(plateItems.orderItemId, record.item.id),
            isNull(plateItems.removedAt),
            inArray(plates.status, [...ACTIVE_PLATE_STATUSES]),
          ),
        )
        .limit(1);
      if (activePlateLink) {
        return {
          kind: "active_plate_locked" as const,
          plateCode: activePlateLink.plateCode,
        };
      }
      let [task] = await tx
        .select()
        .from(designerTasks)
        .where(eq(designerTasks.itemId, record.item.id))
        .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id))
        .limit(1);
      if (!task || task.designerUserId !== record.item.designerUserId || terminalStatuses.includes(task.status as (typeof terminalStatuses)[number])) {
        const [createdTask] = await tx
          .insert(designerTasks)
          .values({
            itemId: record.item.id,
            designerUserId: record.item.designerUserId!,
            createdBy: actor.id,
          })
          .returning();
        await tx.insert(designerTaskEvents).values({
          taskId: createdTask.id,
          itemId: record.item.id,
          designerUserId: record.item.designerUserId!,
          actorUserId: actor.id,
          action: "task_created",
          previousStatus: null,
          nextStatus: "newly_assigned",
          reason: null,
        });
        task = createdTask;
      }
      const [latest] = await tx.select({ revisionNumber: designRevisions.revisionNumber }).from(designRevisions).where(eq(designRevisions.itemId, record.item.id)).orderBy(desc(designRevisions.revisionNumber)).limit(1);
      const [created] = await tx.insert(designRevisions).values({
        itemId: record.item.id,
        taskId: task.id,
        revisionNumber: nextRevisionNumber(latest?.revisionNumber),
        attachmentId: attachment.id,
        revisionKind: body.data.revisionKind,
        notes: body.data.notes?.trim() || null,
        uploadedBy: actor.id,
      }).returning();
      if (
        currentItem &&
        ["awaiting_customer_approval", "under_review", "requires_revision", "approved"].includes(
          currentItem.designStatus,
        )
      ) {
        await tx
          .update(orderItems)
          .set({ designStatus: "in_progress", updatedAt: new Date() })
          .where(eq(orderItems.id, record.item.id));
        nextDesignStatus = "in_progress";
      }
      await tx.insert(orderActivity).values({
        orderId: record.order.id,
        actorUserId: actor.id,
        action: "design_revision_added",
        summary: `تم رفع النسخة ${created.revisionNumber} للمنتج «${record.item.productName}» (${designRevisionKindLabel(body.data.revisionKind)})${previousDesignStatus !== nextDesignStatus ? `؛ ${workflowStatusTransition("designStatus", previousDesignStatus, nextDesignStatus)}` : ""}.`,
      });
      return { kind: "created" as const, revision: created, taskId: task.id };
    });
    if (outcome.kind === "design_permanently_locked") {
      res.status(409).json({
        error: "تم اعتماد التصميم نهائياً من الإدارة وقُفل بشكل دائم؛ لا يمكن رفع نسخة تصميم جديدة بعد الاعتماد النهائي.",
      });
      return;
    }
    if (outcome.kind === "order_cancelled") {
      res.status(409).json({ error: "This order is cancelled; new design revisions are disabled." });
      return;
    }
    if (outcome.kind === "active_plate_locked") {
      res.status(409).json({
        error: `لا يمكن رفع نسخة تصميم جديدة أثناء ارتباط المنتج بالبليت النشط ${outcome.plateCode}. يجب إزالة المنتج من البليت أولاً عبر إجراء مصرح به.`,
      });
      return;
    }
    const { revision, taskId } = outcome;
    await notifyAdmins(actor.id, record.item.id, taskId, "revision_added", `أضاف المصمم نسخة جديدة للمنتج «${record.item.productName}».`, req.log);
    const rows = await getRevisionRows(record.item.id);
    const serialized = rows.find((row) => row.id === revision.id);
    res.status(201).json(CreateDesignRevisionResponse.parse(serialized));
  },
);

router.post(
  "/design-revisions/:revisionId/decisions",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = RecordDesignRevisionDecisionParams.safeParse(req.params);
    const body = RecordDesignRevisionDecisionBody.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ error: "Enter a valid review decision." });
      return;
    }
    const actor = req.appUser!;
    const [revision] = await db.select().from(designRevisions).where(eq(designRevisions.id, params.data.revisionId)).limit(1);
    const record = revision ? await itemContext(revision.itemId, actor) : null;
    if (!revision || !record) {
      res.status(404).json({ error: "Design revision not found." });
      return;
    }
    if (record.order.statusOverride === "cancelled" || record.item.status === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; design review actions are disabled." });
      return;
    }
    const [item] = await db.select().from(orderItems).where(eq(orderItems.id, revision.itemId)).limit(1);
    const [task] = await db.select().from(designerTasks).where(eq(designerTasks.id, revision.taskId)).limit(1);
    const { reviewerType, outcome } = body.data;
    const isAssignedDesigner =
      actor.role === "designer" &&
      (task?.designerUserId === actor.id || item?.designerUserId === actor.id);
    if (
      (reviewerType === "management" && actor.role !== "admin") ||
      (reviewerType === "customer" &&
        actor.role !== "admin" &&
        !isAssignedDesigner)
    ) {
      res.status(403).json({ error: "You cannot record this type of review." });
      return;
    }
    if (reviewerType === "customer" && !["approved", "changes_requested"].includes(outcome)) {
      res.status(400).json({ error: "Customer review must approve or request changes." });
      return;
    }
    if (reviewerType === "management" && !["approved", "returned", "request_information"].includes(outcome)) {
      res.status(400).json({ error: "Management review must approve, return, or request information." });
      return;
    }
    if (reviewerType === "management" && outcome === "returned" && !body.data.notes?.trim()) {
      res.status(400).json({ error: "يرجى إدخال سبب واضح عند طلب تعديلات على التصميم." });
      return;
    }
    if (reviewerType === "management" && outcome === "approved") {
      const [revAttachment] = await db
        .select({ id: orderAttachments.id, objectPath: orderAttachments.objectPath })
        .from(orderAttachments)
        .where(eq(orderAttachments.id, revision.attachmentId))
        .limit(1);
      if (!revAttachment || !revAttachment.objectPath) {
        res.status(409).json({ error: "لا يمكن اعتماد التصميم بدون ملف تصميم مرفق وفعّال." });
        return;
      }
    }
    const [order] = await db.select({
      id: orders.id,
      branchId: orders.branchId,
      orderNumber: orders.orderNumber,
      productName: orderItems.productName,
    }).from(orders).innerJoin(orderItems, eq(orderItems.orderId, orders.id)).where(eq(orderItems.id, revision.itemId)).limit(1);
    const decisionResult = await db.transaction(async (tx) => {
      if (!(await lockActiveOrder(tx, record.order.id, record.item.id))) {
        return { kind: "order_cancelled" as const };
      }
      const [lockedItem] = await tx
        .select({ id: orderItems.id, designStatus: orderItems.designStatus })
        .from(orderItems)
        .where(eq(orderItems.id, revision.itemId))
        .for("update");
      const previousDesignStatus = lockedItem?.designStatus ?? "waiting";
      let nextDesignStatus = previousDesignStatus;
      if (await isItemDesignPermanentlyLocked(tx, revision.itemId)) {
        return { kind: "design_permanently_locked" as const };
      }
      const [latest] = await tx.select({ id: designRevisions.id }).from(designRevisions)
        .where(eq(designRevisions.itemId, revision.itemId))
        .orderBy(desc(designRevisions.revisionNumber))
        .limit(1);
      if (latest?.id !== revision.id) return { kind: "stale_revision" as const };
      const existingDecisions = await tx
        .select({
          id: designRevisionDecisions.id,
          reviewerType: designRevisionDecisions.reviewerType,
          outcome: designRevisionDecisions.outcome,
          createdAt: designRevisionDecisions.createdAt,
        })
        .from(designRevisionDecisions)
        .where(eq(designRevisionDecisions.revisionId, revision.id))
        .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id);
      const latestByReviewer = latestReviewerDecisions(existingDecisions);
      if (reviewerType === "management" && latestByReviewer.get("customer")?.outcome !== "approved") {
        return { kind: "customer_approval_required" as const };
      }
      if (reviewerType === "management" && lockedItem?.designStatus !== "under_review") {
        return { kind: "management_submission_required" as const };
      }
      const [decision] = await tx.insert(designRevisionDecisions).values({
        revisionId: revision.id,
        reviewerType,
        outcome,
        actorUserId: actor.id,
        notes: body.data.notes?.trim() || null,
      }).returning();
      if (reviewerType === "management" && outcome === "approved") {
        await tx
          .update(orderItems)
          .set({ designStatus: "approved", updatedAt: new Date() })
          .where(eq(orderItems.id, revision.itemId));
        nextDesignStatus = "approved";
      } else if (reviewerType === "management" && outcome === "returned") {
        await tx
          .update(orderItems)
          .set({ designStatus: "requires_revision", updatedAt: new Date() })
          .where(eq(orderItems.id, revision.itemId));
        nextDesignStatus = "requires_revision";
      } else if (reviewerType === "customer" && outcome === "changes_requested") {
        await tx
          .update(orderItems)
          .set({ designStatus: "in_progress", updatedAt: new Date() })
          .where(eq(orderItems.id, revision.itemId));
        nextDesignStatus = "in_progress";
      } else if (
        reviewerType === "customer" &&
        outcome === "approved" &&
        lockedItem?.designStatus === "requires_revision"
      ) {
        await tx
          .update(orderItems)
          .set({ designStatus: "in_progress", updatedAt: new Date() })
          .where(eq(orderItems.id, revision.itemId));
        nextDesignStatus = "in_progress";
      }
      const revisionRequest =
        (reviewerType === "customer" && outcome === "changes_requested") ||
        (reviewerType === "management" && outcome === "returned") ||
      false;
      if (revisionRequest && task && !terminalStatuses.includes(task.status as (typeof terminalStatuses)[number])) {
        const paused = task.status === "paused";
        const next = paused ? "paused" : "requires_revisions";
        await tx.update(designerTasks).set({
          status: next,
          pausedFromStatus: paused ? "requires_revisions" : null,
          updatedAt: new Date(),
        }).where(eq(designerTasks.id, task.id));
        await tx.insert(designerTaskEvents).values({
          taskId: task.id,
          itemId: task.itemId,
          designerUserId: task.designerUserId,
          actorUserId: actor.id,
          action: "review_requested_revisions",
          previousStatus: paused ? task.pausedFromStatus : task.status,
          nextStatus: "requires_revisions",
          reason: body.data.notes?.trim() || `${reviewerType} requested a correction`,
        });
      }
      await tx.insert(orderActivity).values({
        orderId: order.id,
        actorUserId: actor.id,
        action: "design_revision_reviewed",
        summary: `${reviewerType === "customer"
          ? outcome === "approved" ? "وافق العميل على التصميم" : "طلب العميل تعديلات على التصميم"
          : outcome === "approved" ? "وافقت الإدارة على التصميم" : "أعادت الإدارة التصميم للمراجعة"
        } للمنتج «${order.productName}» في النسخة ${revision.revisionNumber}${previousDesignStatus !== nextDesignStatus ? `؛ ${workflowStatusTransition("designStatus", previousDesignStatus, nextDesignStatus)}` : ""}${body.data.notes?.trim() ? `؛ الملاحظة: ${body.data.notes.trim()}` : ""}.`,
      });
      return {
        kind: "saved" as const,
        decision,
      };
    });
    if (decisionResult.kind === "design_permanently_locked") {
      res.status(409).json({
        error: "تم اعتماد التصميم نهائياً من الإدارة وقُفل بشكل دائم؛ لا يمكن تسجيل قرارات مراجعة جديدة على هذا التصميم.",
      });
      return;
    }
    if (decisionResult.kind === "order_cancelled") {
      res.status(409).json({ error: "This order is cancelled; design review actions are disabled." });
      return;
    }
    if (decisionResult.kind === "stale_revision") {
      res.status(409).json({ error: "Reviews can only be recorded against the latest revision." });
      return;
    }
    if (decisionResult.kind === "customer_approval_required") {
      res.status(409).json({ error: "يجب تسجيل موافقة العميل على النسخة الأخيرة قبل مراجعة الإدارة." });
      return;
    }
    if (decisionResult.kind === "management_submission_required") {
      res.status(409).json({ error: "يجب إرسال التصميم من المصمم لموافقة الإدارة بعد موافقة العميل قبل تسجيل قرار الإدارة." });
      return;
    }
    const savedDecision = decisionResult.decision;
    if (reviewerType === "customer" && outcome === "changes_requested" && task) {
      await notify({ recipientUserId: task.designerUserId, actorUserId: actor.id, itemId: item!.id, taskId: task.id, kind: "customer_changes_requested", message: `طُلبت تعديلات على النسخة ${revision.revisionNumber} للمنتج «${item!.productName}».`, log: req.log });
    } else if (reviewerType === "customer" && outcome === "approved" && task) {
      await notify({ recipientUserId: task.designerUserId, actorUserId: actor.id, itemId: item!.id, taskId: task.id, kind: "customer_approved", message: `وافق العميل على النسخة ${revision.revisionNumber} للمنتج «${item!.productName}». يمكنك الآن إرسال التصميم لموافقة الإدارة.`, log: req.log });
    } else if (reviewerType === "management" && task) {
      await notify({ recipientUserId: task.designerUserId, actorUserId: actor.id, itemId: item!.id, taskId: task.id, kind: outcome === "approved" ? "revision_approved" : "revision_returned", message: `تمت مراجعة النسخة ${revision.revisionNumber}: ${outcome}.`, log: req.log });
    }
    res.status(201).json(RecordDesignRevisionDecisionResponse.parse({
      ...savedDecision,
      createdAt: toIso(savedDecision.createdAt),
    }));
  },
);

async function getRequestResponse(requestId: number) {
  const [request] = await db.select().from(designerRequests).where(eq(designerRequests.id, requestId)).limit(1);
  if (!request) return null;
  const files = await db.select({
    attachmentId: orderAttachments.id,
    fileName: orderAttachments.fileName,
    objectPath: orderAttachments.objectPath,
  }).from(designerRequestFiles)
    .innerJoin(orderAttachments, eq(designerRequestFiles.attachmentId, orderAttachments.id))
    .where(eq(designerRequestFiles.requestId, request.id));
  const events = await db.select().from(designerRequestEvents)
    .where(eq(designerRequestEvents.requestId, request.id))
    .orderBy(designerRequestEvents.occurredAt, designerRequestEvents.id);
  return {
    ...request,
    createdAt: toIso(request.createdAt),
    updatedAt: undefined,
    files,
    events: events.map((event) => ({
      ...event,
      occurredAt: toIso(event.occurredAt),
    })),
  };
}

router.get(
  "/order-items/:itemId/designer-requests",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = ListDesignerRequestsParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    if (!(await itemContext(params.data.itemId, req.appUser!))) {
      res.status(404).json({ error: "Order item not found." });
      return;
    }
    const rows = await db.select({ id: designerRequests.id }).from(designerRequests).where(eq(designerRequests.itemId, params.data.itemId)).orderBy(designerRequests.createdAt);
    const data = (await Promise.all(rows.map(({ id }) => getRequestResponse(id)))).filter(Boolean);
    res.json(ListDesignerRequestsResponse.parse(data));
  },
);

router.post(
  "/order-items/:itemId/designer-requests",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = CreateDesignerRequestParams.safeParse(req.params);
    const body = CreateDesignerRequestBody.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ error: "Enter valid additional-work details." });
      return;
    }
    const actor = req.appUser!;
    const record = await itemContext(params.data.itemId, actor);
    if (!record || actor.role !== "designer" || !record.item.designerUserId) {
      res.status(record ? 403 : 404).json({ error: "Only the assigned designer can submit a request." });
      return;
    }
    if (record.order.statusOverride === "cancelled" || record.item.status === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; designer requests are disabled." });
      return;
    }
    if (await isItemDesignPermanentlyLocked(db, record.item.id)) {
      res.status(409).json({
        error: "تم اعتماد التصميم نهائياً من الإدارة وقُفل بشكل دائم؛ لا يمكن تقديم طلبات تعديل تصميم إضافية.",
      });
      return;
    }
    let task = await latestTask(record.item.id);
    if (!task || task.designerUserId !== actor.id || terminalStatuses.includes(task.status as (typeof terminalStatuses)[number])) {
      const createdTask = await createTask(record.item.id, actor.id, actor.id, record.order.id);
      if (!createdTask) {
        res.status(409).json({ error: "This order is cancelled; new design tasks are disabled." });
        return;
      }
      task = createdTask;
    }
    const attachmentIds = [...new Set(body.data.attachmentIds ?? [])];
    const attachedFiles = attachmentIds.length
      ? await db.select({ id: orderAttachments.id }).from(orderAttachments).where(and(
          inArray(orderAttachments.id, attachmentIds),
          eq(orderAttachments.orderId, record.order.id),
          eq(orderAttachments.itemId, record.item.id),
        ))
      : [];
    if (attachedFiles.length !== attachmentIds.length) {
      res.status(400).json({ error: "Reference files must already be attached to this item." });
      return;
    }
    const outcome = await db.transaction(async (tx) => {
      if (!(await lockActiveOrder(tx, record.order.id, record.item.id))) {
        return { kind: "order_cancelled" as const };
      }
      const [created] = await tx.insert(designerRequests).values({
        itemId: record.item.id,
        taskId: task!.id,
        requestType: body.data.requestType,
        details: body.data.details.trim(),
        requestedBy: actor.id,
      }).returning();
      if (attachmentIds.length) {
        await tx.insert(designerRequestFiles).values(attachmentIds.map((attachmentId) => ({ requestId: created.id, attachmentId })));
      }
      await tx.insert(designerRequestEvents).values({
        requestId: created.id,
        actorUserId: actor.id,
        previousStatus: null,
        nextStatus: "pending",
      });
      await tx.insert(orderActivity).values({
        orderId: record.order.id,
        actorUserId: actor.id,
        action: "designer_request_submitted",
        summary: `قدّم المصمم طلب ${body.data.requestType} للمنتج «${record.item.productName}».`,
      });
      return { kind: "created" as const, request: created };
    });
    if (outcome.kind === "order_cancelled") {
      res.status(409).json({ error: "This order is cancelled; designer requests are disabled." });
      return;
    }
    await notifyAdmins(actor.id, record.item.id, task.id, "designer_request", `قدّم المصمم طلب عمل إضافي للمنتج «${record.item.productName}».`, req.log);
    const response = await getRequestResponse(outcome.request.id);
    res.status(201).json(CreateDesignerRequestResponse.parse(response));
  },
);

router.post(
  "/designer-requests/:requestId/review",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = ReviewDesignerRequestParams.safeParse(req.params);
    const body = ReviewDesignerRequestBody.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ error: "Enter a valid request decision." });
      return;
    }
    const actor = req.appUser!;
    if (actor.role !== "admin") {
      res.status(403).json({ error: "Only Admin can review requests." });
      return;
    }
    const [requestRow] = await db.select().from(designerRequests).where(eq(designerRequests.id, params.data.requestId)).limit(1);
    if (!requestRow) {
      res.status(404).json({ error: "Designer request not found." });
      return;
    }
    const record = await itemContext(requestRow.itemId, actor);
    if (!record) {
      res.status(404).json({ error: "Designer request not found." });
      return;
    }
    if (record.order.statusOverride === "cancelled" || record.item.status === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; designer request reviews are disabled." });
      return;
    }
    const result = await db.transaction(async (tx) => {
      if (!(await lockActiveOrder(tx, record.order.id, record.item.id))) {
        return { orderCancelled: true as const };
      }
      const [current] = await tx.select().from(designerRequests).where(eq(designerRequests.id, requestRow.id)).for("update");
      if (!current) return null;
      if (current.status === "approved" || current.status === "rejected") {
        return { request: current, changed: false };
      }
      if (!shouldIntegrateApprovedRequest(current.status, current.integratedTaskId) && current.status !== "information_requested") {
        return { request: current, changed: false };
      }
      let integratedTaskId = current.integratedTaskId;
      if (body.data.outcome === "approved" && !integratedTaskId) {
        if (await isItemDesignPermanentlyLocked(tx, current.itemId)) {
          return { request: current, changed: false, locked: true as const };
        }
        const [item] = await tx.select().from(orderItems).where(eq(orderItems.id, current.itemId)).for("update");
        if (!item.designerUserId) return null;
        const activeTasks = await tx.select().from(designerTasks).where(and(
          eq(designerTasks.itemId, item.id),
          eq(designerTasks.designerUserId, item.designerUserId),
          inArray(designerTasks.status, [...workingStatuses, "paused"]),
        )).orderBy(desc(designerTasks.createdAt)).limit(1);
        let integratedTask = activeTasks[0];
        if (!integratedTask) {
          const [createdTask] = await tx.insert(designerTasks).values({
            itemId: item.id,
            designerUserId: item.designerUserId,
            createdBy: actor.id,
          }).returning();
          await tx.insert(designerTaskEvents).values({
            taskId: createdTask.id,
            itemId: item.id,
            designerUserId: item.designerUserId,
            actorUserId: actor.id,
            action: "assigned",
            previousStatus: null,
            nextStatus: "newly_assigned",
          });
          integratedTask = createdTask;
        }
        integratedTaskId = integratedTask.id;
        const prefix = `طلب إضافي #${current.id}: ${current.details}`;
        await tx.update(orderItems).set({
          designRequired: true,
          designBrief: [item.designBrief, prefix].filter(Boolean).join("\n\n").slice(0, 4000),
          updatedAt: new Date(),
        }).where(eq(orderItems.id, item.id));
      }
      const status = body.data.outcome === "approved"
        ? "approved"
        : body.data.outcome === "rejected"
          ? "rejected"
          : "information_requested";
      const [updated] = await tx.update(designerRequests).set({
        status,
        managementNotes: body.data.notes?.trim() || null,
        reviewedBy: actor.id,
        integratedTaskId,
        updatedAt: new Date(),
      }).where(eq(designerRequests.id, current.id)).returning();
      await tx.insert(designerRequestEvents).values({
        requestId: current.id,
        actorUserId: actor.id,
        previousStatus: current.status,
        nextStatus: status,
        notes: body.data.notes?.trim() || null,
      });
      await tx.insert(orderActivity).values({
        orderId: record.order.id,
        actorUserId: actor.id,
        action: `designer_request_${status}`,
        summary: `تمت مراجعة طلب المصمم #${current.id}: ${status}${body.data.notes ? `؛ ${body.data.notes.trim()}` : ""}.`,
      });
      return { request: updated, changed: true };
    });
    if (result && "orderCancelled" in result) {
      res.status(409).json({ error: "This order is cancelled; designer request reviews are disabled." });
      return;
    }
    if (!result) {
      res.status(409).json({ error: "The request could not be integrated. Refresh and try again." });
      return;
    }
    if ("locked" in result && result.locked) {
      res.status(409).json({
        error: "تم اعتماد التصميم نهائياً من الإدارة وقُفل بشكل دائم؛ لا يمكن دمج طلب تعديل في تصميم مقفل.",
      });
      return;
    }
    if (result.changed) {
      if (result.request.status === "approved" && result.request.integratedTaskId) {
        await notify({ recipientUserId: result.request.requestedBy, actorUserId: actor.id, itemId: result.request.itemId, taskId: result.request.integratedTaskId, kind: "request_approved", message: `تمت الموافقة على طلبك #${result.request.id} وربطه بمهمة التصميم.`, log: req.log });
      } else {
        await notify({ recipientUserId: result.request.requestedBy, actorUserId: actor.id, itemId: result.request.itemId, taskId: result.request.taskId, kind: `request_${result.request.status}`, message: `تم تحديث طلبك #${result.request.id}: ${result.request.status}${result.request.managementNotes ? `؛ ${result.request.managementNotes}` : ""}.`, log: req.log });
      }
    }
    const response = await getRequestResponse(result.request.id);
    res.json(ReviewDesignerRequestResponse.parse(response));
  },
);

router.patch(
  "/designer-requests/:requestId/information",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = RespondToDesignerRequestInformationParams.safeParse(req.params);
    const body = RespondToDesignerRequestInformationBody.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ error: "Enter a valid information response." });
      return;
    }
    const actor = req.appUser!;
    const [request] = await db.select().from(designerRequests)
      .where(eq(designerRequests.id, params.data.requestId))
      .limit(1);
    const record = request ? await itemContext(request.itemId, actor) : null;
    if (!request || !record) {
      res.status(404).json({ error: "Designer request not found." });
      return;
    }
    if (record.order.statusOverride === "cancelled" || record.item.status === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; designer request updates are disabled." });
      return;
    }
    if (actor.role !== "designer" || request.requestedBy !== actor.id) {
      res.status(403).json({ error: "Only the designer who submitted this request can respond." });
      return;
    }
    if (request.status !== "information_requested") {
      res.status(409).json({ error: "Management has not requested more information for this request." });
      return;
    }
    const result = await db.transaction(async (tx) => {
      if (!(await lockActiveOrder(tx, record.order.id, record.item.id))) {
        return { orderCancelled: true as const };
      }
      const [current] = await tx.select().from(designerRequests)
        .where(eq(designerRequests.id, request.id))
        .for("update");
      if (!current || current.status !== "information_requested") return null;
      const [updated] = await tx.update(designerRequests).set({
        status: "pending",
        updatedAt: new Date(),
      }).where(eq(designerRequests.id, current.id)).returning();
      await tx.insert(designerRequestEvents).values({
        requestId: current.id,
        actorUserId: actor.id,
        previousStatus: current.status,
        nextStatus: "pending",
        notes: body.data.details.trim(),
      });
      await tx.insert(orderActivity).values({
        orderId: record.order.id,
        actorUserId: actor.id,
        action: "designer_request_information_provided",
        summary: `أرسل المصمم معلومات إضافية للطلب #${current.id}: ${body.data.details.trim()}`,
      });
      return updated;
    });
    if (result && "orderCancelled" in result) {
      res.status(409).json({ error: "This order is cancelled; designer request updates are disabled." });
      return;
    }
    if (!result) {
      res.status(409).json({ error: "The request changed. Refresh and try again." });
      return;
    }
    await notifyAdmins(actor.id, request.itemId, request.taskId, "designer_request_information", `أرسل المصمم معلومات إضافية للطلب #${request.id}.`, req.log);
    const response = await getRequestResponse(request.id);
    res.json(RespondToDesignerRequestInformationResponse.parse(response));
  },
);

router.get("/notifications", requireAppUser, async (req, res): Promise<void> => {
  const rows = await db.select().from(appNotifications)
    .where(eq(appNotifications.recipientUserId, req.appUser!.id))
    .orderBy(desc(appNotifications.createdAt))
    .limit(100);
  const rowsWithOrderIds = await attachOrderIdsToNotifications(rows);
  res.json(ListNotificationsResponse.parse(rowsWithOrderIds.map((row) => ({
    ...row,
    readAt: row.readAt ? toIso(row.readAt) : null,
    createdAt: toIso(row.createdAt),
  }))));
});

router.post("/notifications/read-all", requireAppUser, async (req, res): Promise<void> => {
  const updated = await db.update(appNotifications)
    .set({ readAt: new Date() })
    .where(and(
      eq(appNotifications.recipientUserId, req.appUser!.id),
      isNull(appNotifications.readAt),
    ))
    .returning({ id: appNotifications.id });
  res.json(MarkAllNotificationsReadResponse.parse({ updatedCount: updated.length }));
});

router.get(
  "/notifications/:notificationId",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = GetNotificationParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [notification] = await db
      .select()
      .from(appNotifications)
      .where(
        and(
          eq(appNotifications.id, params.data.notificationId),
          eq(appNotifications.recipientUserId, req.appUser!.id),
        ),
      )
      .limit(1);
    if (!notification) {
      res.status(404).json({ error: "Notification not found." });
      return;
    }
    const [withOrderId] = await attachOrderIdsToNotifications([notification]);
    res.json(GetNotificationResponse.parse(withOrderId));
  },
);

router.patch("/notifications/:notificationId/read", requireAppUser, async (req, res): Promise<void> => {
  const params = MarkNotificationReadParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [notification] = await db.update(appNotifications)
    .set({ readAt: new Date() })
    .where(and(
      eq(appNotifications.id, params.data.notificationId),
      eq(appNotifications.recipientUserId, req.appUser!.id),
      isNull(appNotifications.readAt),
    ))
    .returning();
  const [result] = notification
    ? [notification]
    : await db.select().from(appNotifications).where(and(
        eq(appNotifications.id, params.data.notificationId),
        eq(appNotifications.recipientUserId, req.appUser!.id),
      )).limit(1);
  if (!result) {
    res.status(404).json({ error: "Notification not found." });
    return;
  }
  const [notificationWithOrderId] = await attachOrderIdsToNotifications([result]);
  res.json(MarkNotificationReadResponse.parse({
    ...notificationWithOrderId,
    readAt: notificationWithOrderId.readAt ? toIso(notificationWithOrderId.readAt) : null,
    createdAt: toIso(notificationWithOrderId.createdAt),
  }));
});

export default router;
