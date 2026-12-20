import { and, desc, eq, inArray, ilike, isNotNull, isNull, ne, or } from "drizzle-orm";
import {
  appUsers,
  branches,
  customers,
  db,
  designRevisionDecisions,
  designRevisions,
  designerTasks,
  incomingReferences,
  orderActivity,
  orderAttachments,
  orderItemRequiredCapabilities,
  orderItems,
  orders,
  plateItems,
  plates,
  designerCapabilities,
  staffDepartments,
  userBranches,
  userDepartments,
  userDesignerCapabilities,
} from "@workspace/db";
import { normalizeAppRole, type ActiveAppUser } from "./auth";
import { ACTIVE_PLATE_STATUSES } from "./prepressRules";
import {
  calculateProductWorkflowStatus,
  type ProductWorkflowStatus,
} from "./productWorkflow";
import { hasFinalAdminDesignApproval } from "./reviewDecisionRules";

export const toIso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : value;

export function serializeBranch(branch: typeof branches.$inferSelect) {
  return {
    id: branch.id,
    name: branch.name,
    isActive: branch.isActive,
    createdAt: toIso(branch.createdAt),
    updatedAt: toIso(branch.updatedAt),
  };
}

export function serializeCustomer(customer: typeof customers.$inferSelect) {
  return {
    id: customer.id,
    name: customer.name,
    phone: customer.phone,
    notes: customer.notes,
    createdAt: toIso(customer.createdAt),
    updatedAt: toIso(customer.updatedAt),
  };
}

export async function getAppUsersByIds(
  ids: Array<string | null | undefined>,
): Promise<Map<string, ReturnType<typeof serializeAppUser>>> {
  const cleanIds = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!cleanIds.length) return new Map();
  const [profiles, memberships, departmentMemberships, capabilityMemberships] =
    await Promise.all([
      db.select().from(appUsers).where(inArray(appUsers.id, cleanIds)),
      db
        .select({ userId: userBranches.userId, branchId: userBranches.branchId })
        .from(userBranches)
        .where(inArray(userBranches.userId, cleanIds)),
      db
        .select({
          userId: userDepartments.userId,
          id: staffDepartments.id,
          name: staffDepartments.name,
          isActive: staffDepartments.isActive,
        })
        .from(userDepartments)
        .innerJoin(
          staffDepartments,
          eq(userDepartments.departmentId, staffDepartments.id),
        )
        .where(inArray(userDepartments.userId, cleanIds)),
      db
        .select({
          userId: userDesignerCapabilities.userId,
          id: designerCapabilities.id,
          name: designerCapabilities.name,
          category: designerCapabilities.category,
          isActive: designerCapabilities.isActive,
        })
        .from(userDesignerCapabilities)
        .innerJoin(
          designerCapabilities,
          eq(userDesignerCapabilities.capabilityId, designerCapabilities.id),
        )
        .where(inArray(userDesignerCapabilities.userId, cleanIds)),
    ]);
  const branchesByUser = new Map<string, number[]>();
  for (const membership of memberships) {
    const list = branchesByUser.get(membership.userId) ?? [];
    list.push(membership.branchId);
    branchesByUser.set(membership.userId, list);
  }
  const valuesByUser = new Map<
    string,
    {
      departments: Array<{ id: number; name: string; isActive: boolean }>;
      skills: Array<{ id: number; name: string; isActive: boolean }>;
      specializations: Array<{ id: number; name: string; isActive: boolean }>;
    }
  >();
  for (const userId of cleanIds) {
    valuesByUser.set(userId, { departments: [], skills: [], specializations: [] });
  }
  for (const membership of departmentMemberships) {
    valuesByUser.get(membership.userId)?.departments.push({
      id: membership.id,
      name: membership.name,
      isActive: membership.isActive,
    });
  }
  for (const membership of capabilityMemberships) {
    const values = valuesByUser.get(membership.userId);
    if (!values) continue;
    const entry = {
      id: membership.id,
      name: membership.name,
      isActive: membership.isActive,
    };
    if (membership.category === "skill") values.skills.push(entry);
    if (membership.category === "specialization") values.specializations.push(entry);
  }
  return new Map(
    profiles.map((profile) => [
      profile.id,
      serializeAppUser(
        profile,
        branchesByUser.get(profile.id) ?? [],
        valuesByUser.get(profile.id),
      ),
    ]),
  );
}

type StaffValueSummary = { id: number; name: string; isActive: boolean };

export function serializeAppUser(
  user: typeof appUsers.$inferSelect,
  branchIds: number[],
  staffValues?: {
    departments?: StaffValueSummary[];
    skills?: StaffValueSummary[];
    specializations?: StaffValueSummary[];
  },
) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: normalizeAppRole(user.role) ?? user.role,
    status: user.status,
    branchIds,
    departments: staffValues?.departments ?? [],
    skills: staffValues?.skills ?? [],
    specializations: staffValues?.specializations ?? [],
    createdAt: toIso(user.createdAt),
  };
}

export function normalizePhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length ? digits : null;
}

export function derivedOrderStatus(
  statusOverride: string,
  items: Array<{ status: string }>,
): string {
  if (statusOverride === "on_hold" || statusOverride === "cancelled") return statusOverride;
  if (!items.length) return "new";
  const activeItems = items.filter((item) => item.status !== "cancelled");
  if (!activeItems.length) return "cancelled";
  const delivered = activeItems.filter((item) => item.status === "delivered").length;
  const ready = activeItems.filter((item) => item.status === "ready" || item.status === "delivered").length;
  if (delivered === activeItems.length) {
    return activeItems.length === items.length ? "completed" : "partially_delivered";
  }
  if (delivered > 0) return "partially_delivered";
  if (ready === activeItems.length) return "ready";
  if (ready > 0) return "partially_ready";
  if (activeItems.some((item) => item.status === "in_progress")) return "in_progress";
  if (activeItems.every((item) => item.status === "on_hold")) return "on_hold";
  return "new";
}

export function serializeOrderItem(
  item: typeof orderItems.$inferSelect,
  requiredCapabilities: Array<{ id: number; name: string; category: string }> = [],
) {
  return {
    ...item,
    quantity: Number(item.quantity),
    requiredCapabilities,
    createdAt: toIso(item.createdAt),
    updatedAt: toIso(item.updatedAt),
  };
}

export async function fetchProductWorkflowStatuses(
  items: Array<typeof orderItems.$inferSelect>,
): Promise<Map<number, ProductWorkflowStatus>> {
  if (!items.length) return new Map();
  const itemIds = items.map((item) => item.id);
  const orderIds = [...new Set(items.map((item) => item.orderId))];
  const [tasks, revisions, activePlates, itemAttachments, orderRows] = await Promise.all([
    db
      .select({
        id: designerTasks.id,
        itemId: designerTasks.itemId,
        status: designerTasks.status,
      })
      .from(designerTasks)
      .where(inArray(designerTasks.itemId, itemIds))
      .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id)),
    db
      .select({
        id: designRevisions.id,
        itemId: designRevisions.itemId,
        revisionNumber: designRevisions.revisionNumber,
      })
      .from(designRevisions)
      .where(inArray(designRevisions.itemId, itemIds))
      .orderBy(desc(designRevisions.revisionNumber), desc(designRevisions.id)),
    db
      .select({
        itemId: plateItems.orderItemId,
        revisionId: plateItems.revisionId,
        status: plates.status,
      })
      .from(plateItems)
      .innerJoin(plates, eq(plateItems.plateId, plates.id))
      .where(
        and(
          inArray(plateItems.orderItemId, itemIds),
          isNull(plateItems.removedAt),
          inArray(plates.status, [...ACTIVE_PLATE_STATUSES]),
        ),
      )
      .orderBy(desc(plateItems.addedAt), desc(plateItems.id)),
    db
      .select({ itemId: orderAttachments.itemId })
      .from(orderAttachments)
      .where(
        and(
          inArray(orderAttachments.itemId, itemIds),
          isNotNull(orderAttachments.itemId),
          ne(orderAttachments.objectPath, ""),
        ),
      ),
    db
      .select({
        id: orders.id,
        statusOverride: orders.statusOverride,
      })
      .from(orders)
      .where(inArray(orders.id, orderIds)),
  ]);

  const activeTaskByItem = new Map<number, (typeof tasks)[number]>();
  for (const task of tasks) {
    if (!activeTaskByItem.has(task.itemId)) activeTaskByItem.set(task.itemId, task);
  }
  const latestRevisionByItem = new Map<number, (typeof revisions)[number]>();
  for (const revision of revisions) {
    if (!latestRevisionByItem.has(revision.itemId)) {
      latestRevisionByItem.set(revision.itemId, revision);
    }
  }
  const activePlateByItem = new Map<number, (typeof activePlates)[number]>();
  for (const plate of activePlates) {
    if (!activePlateByItem.has(plate.itemId)) activePlateByItem.set(plate.itemId, plate);
  }
  const orderOverrideByOrderId = new Map<number, string>(
    orderRows.map((row) => [row.id, row.statusOverride]),
  );
  const hasItemAttachment = new Set(
    itemAttachments.flatMap(({ itemId }) => (itemId === null ? [] : [itemId])),
  );
  const revisionIds = [...latestRevisionByItem.values()].map(({ id }) => id);
  const decisions = revisionIds.length
    ? await db
        .select({
          revisionId: designRevisionDecisions.revisionId,
          reviewerType: designRevisionDecisions.reviewerType,
          outcome: designRevisionDecisions.outcome,
          createdAt: designRevisionDecisions.createdAt,
          id: designRevisionDecisions.id,
        })
        .from(designRevisionDecisions)
        .where(inArray(designRevisionDecisions.revisionId, revisionIds))
        .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id)
    : [];
  const decisionsByRevision = new Map<number, typeof decisions>();
  for (const decision of decisions) {
    const list = decisionsByRevision.get(decision.revisionId) ?? [];
    list.push(decision);
    decisionsByRevision.set(decision.revisionId, list);
  }

  return new Map(
    items.map((item) => {
      const revision = latestRevisionByItem.get(item.id);
      const task = activeTaskByItem.get(item.id);
      const activePlate = activePlateByItem.get(item.id);
      const activePlateRevisionMatchesLatest = !item.designRequired
        ? true
        : Boolean(
            activePlate &&
              revision &&
              activePlate.revisionId !== null &&
              activePlate.revisionId === revision.id,
          );
      return [
        item.id,
        calculateProductWorkflowStatus({
          itemStatus: item.status,
          orderStatusOverride: orderOverrideByOrderId.get(item.orderId) ?? "none",
          designRequired: item.designRequired,
          designStatus: item.designStatus,
          designType: item.designType,
          requiresSorting: item.requiresSorting,
          hasDirectFile: hasItemAttachment.has(item.id),
          pausedTask: task?.status === "paused",
          taskStatus: task?.status ?? null,
          activePlateStatus: activePlate?.status ?? null,
          activePlateRevisionMatchesLatest,
          decisions: revision
            ? (decisionsByRevision.get(revision.id) ?? []).map(
                ({ id, reviewerType, outcome, createdAt }) => ({
                  id,
                  reviewerType,
                  outcome,
                  createdAt,
                }),
              )
            : [],
        }),
      ];
    }),
  );
}

export async function fetchOrderDetail(orderId: number) {
  const [record] = await db
    .select({ order: orders, customer: customers, branch: branches })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .innerJoin(branches, eq(orders.branchId, branches.id))
    .where(eq(orders.id, orderId))
    .limit(1);
  if (!record) return null;

  const [items, attachments, references, activity, itemCapabilities] = await Promise.all([
    db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(orderItems.id),
    db.select().from(orderAttachments).where(eq(orderAttachments.orderId, orderId)).orderBy(orderAttachments.createdAt),
    db.select().from(incomingReferences).where(eq(incomingReferences.orderId, orderId)).orderBy(incomingReferences.receivedAt),
    db.select().from(orderActivity).where(eq(orderActivity.orderId, orderId)).orderBy(orderActivity.occurredAt),
    db
      .select({
        itemId: orderItemRequiredCapabilities.itemId,
        id: designerCapabilities.id,
        name: designerCapabilities.name,
        category: designerCapabilities.category,
      })
      .from(orderItemRequiredCapabilities)
      .innerJoin(
        designerCapabilities,
        eq(orderItemRequiredCapabilities.capabilityId, designerCapabilities.id),
      )
      .innerJoin(orderItems, eq(orderItemRequiredCapabilities.itemId, orderItems.id))
      .where(eq(orderItems.orderId, orderId)),
  ]);
  const workflowStatuses = await fetchProductWorkflowStatuses(items);
  const users = await getAppUsersByIds([
    record.order.responsibleUserId,
    ...items.map((item) => item.designerUserId),
    ...attachments.map((attachment) => attachment.uploadedBy),
    ...activity.map((entry) => entry.actorUserId),
  ]);
  const serializedItems = items.map((item) => {
    const designer = item.designerUserId
      ? users.get(item.designerUserId)
      : undefined;
    return {
      ...serializeOrderItem(item),
      workflowStatus: workflowStatuses.get(item.id) ?? "new",
      requiredCapabilities: itemCapabilities
        .filter((capability) => capability.itemId === item.id)
        .map(({ id, name, category }) => ({ id, name, category })),
      designer: designer
        ? {
            id: designer.id,
            email: designer.email,
            firstName: designer.firstName,
            lastName: designer.lastName,
          }
        : null,
    };
  });

  return {
    id: record.order.id,
    orderNumber: record.order.orderNumber,
    customer: serializeCustomer(record.customer),
    branch: serializeBranch(record.branch),
    source: record.order.source,
    sourceDetails: record.order.sourceDetails,
    status: derivedOrderStatus(record.order.statusOverride, serializedItems),
    orderExceptionStatus: record.order.statusOverride,
    cancellationReason:
      record.order.statusOverride === "cancelled" ? record.order.statusReason : null,
    cancelledAt:
      record.order.statusOverride === "cancelled" ? toIso(record.order.updatedAt) : null,
    responsibleUser: record.order.responsibleUserId
      ? users.get(record.order.responsibleUserId) ?? null
      : null,
    requestedDeliveryDate: record.order.requestedDeliveryDate,
    itemCount: serializedItems.length,
    workflowItems: serializedItems.map((item) => ({
      id: item.id,
      productName: item.productName,
      workflowStatus: item.workflowStatus,
    })),
    createdAt: toIso(record.order.createdAt),
    notes: record.order.notes,
    items: serializedItems,
    attachments: attachments.map((attachment) => ({
      ...attachment,
      uploadedBy: attachment.uploadedBy,
      createdAt: toIso(attachment.createdAt),
    })),
    references: references.map((reference) => ({
      ...reference,
      receivedAt: toIso(reference.receivedAt),
      createdAt: toIso(reference.createdAt),
    })),
    activity: activity.map((entry) => ({
      id: entry.id,
      actorUserId: entry.actorUserId,
      action: entry.action,
      summary: entry.summary,
      actorName: (() => {
        const actor = users.get(entry.actorUserId);
        return actor
          ? [actor.firstName, actor.lastName].filter(Boolean).join(" ") || actor.email
          : "مستخدم غير معروف";
      })(),
      occurredAt: toIso(entry.occurredAt),
    })),
    updatedAt: toIso(record.order.updatedAt),
  };
}

export async function fetchOrderSummaries({
  user,
  search,
  branchId,
  status,
  orderExceptionStatus,
  workflowStatus,
  source,
  assignedUserId,
  limit,
}: {
  user: ActiveAppUser;
  search?: string;
  branchId?: number;
  status?: string;
  orderExceptionStatus?: string;
  workflowStatus?: string;
  source?: string;
  assignedUserId?: string;
  limit: number;
}) {
  const conditions = [];
  if (user.role !== "admin") {
    if (!user.branchIds.length) return [];
    conditions.push(inArray(orders.branchId, user.branchIds));
  }
  if (branchId !== undefined) {
    if (user.role !== "admin" && !user.branchIds.includes(branchId)) return [];
    conditions.push(eq(orders.branchId, branchId));
  }
  if (source) conditions.push(eq(orders.source, source));
  if (orderExceptionStatus) {
    conditions.push(eq(orders.statusOverride, orderExceptionStatus));
  } else {
    conditions.push(ne(orders.statusOverride, "cancelled"));
  }
  if (assignedUserId) conditions.push(eq(orders.responsibleUserId, assignedUserId));
  if (search?.trim()) {
    const term = `%${search.trim()}%`;
    conditions.push(or(ilike(orders.orderNumber, term), ilike(customers.name, term), ilike(customers.phone, term))!);
  }

  const baseQuery = db
    .select({ order: orders, customer: customers, branch: branches })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .innerJoin(branches, eq(orders.branchId, branches.id))
    .orderBy(desc(orders.createdAt))
    .limit(Math.min(Math.max(limit * 10, 100), 1000));
  const records = await (conditions.length ? baseQuery.where(and(...conditions)) : baseQuery);
  if (!records.length) return [];

  const orderIds = records.map(({ order }) => order.id);
  const items = await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds));
  const itemsByOrder = new Map<number, typeof items>();
  for (const item of items) {
    const list = itemsByOrder.get(item.orderId) ?? [];
    list.push(item);
    itemsByOrder.set(item.orderId, list);
  }
  const users = await getAppUsersByIds([
    ...records.map(({ order }) => order.responsibleUserId),
    ...items.map((item) => item.designerUserId),
  ]);
  const workflowStatuses = await fetchProductWorkflowStatuses(items);
  const mapped = records.map(({ order, customer, branch }) => {
    const orderItems = itemsByOrder.get(order.id) ?? [];
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      customer: serializeCustomer(customer),
      branch: serializeBranch(branch),
      source: order.source,
      status: derivedOrderStatus(order.statusOverride, orderItems),
      orderExceptionStatus: order.statusOverride,
      cancellationReason:
        order.statusOverride === "cancelled" ? order.statusReason : null,
      cancelledAt:
        order.statusOverride === "cancelled" ? toIso(order.updatedAt) : null,
      responsibleUser: order.responsibleUserId
        ? users.get(order.responsibleUserId) ?? null
        : null,
      requestedDeliveryDate: order.requestedDeliveryDate,
      itemCount: orderItems.length,
      workflowItems: orderItems.map((item) => {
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
      }),
      createdAt: toIso(order.createdAt),
    };
  });
  return mapped
    .filter((item) => !status || item.status === status)
    .filter(
      (item) =>
        !workflowStatus ||
        item.workflowItems.some(
          (product) => product.workflowStatus === workflowStatus,
        ),
    )
    .slice(0, limit);
}

export async function orderForUser(orderId: number, user: ActiveAppUser) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return null;
  if (user.role !== "admin" && !user.branchIds.includes(order.branchId)) return null;
  return order;
}

export async function isItemDesignPermanentlyLocked(
  executor: Pick<typeof db, "select">,
  itemId: number,
): Promise<boolean> {
  const decisionRows = await executor
    .select({
      revisionId: designRevisionDecisions.revisionId,
      reviewerType: designRevisionDecisions.reviewerType,
      outcome: designRevisionDecisions.outcome,
      id: designRevisionDecisions.id,
      createdAt: designRevisionDecisions.createdAt,
    })
    .from(designRevisionDecisions)
    .innerJoin(
      designRevisions,
      eq(designRevisionDecisions.revisionId, designRevisions.id),
    )
    .where(eq(designRevisions.itemId, itemId))
    .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id);

  return hasFinalAdminDesignApproval(decisionRows);
}

export async function recordOrderActivity(
  orderId: number,
  actorUserId: string,
  action: string,
  summary: string,
): Promise<void> {
  await db.insert(orderActivity).values({ orderId, actorUserId, action, summary });
}

export async function findOrderIdsForBranches(user: ActiveAppUser) {
  const query = db
    .select({
      id: orders.id,
      customerId: orders.customerId,
      statusOverride: orders.statusOverride,
      responsibleUserId: orders.responsibleUserId,
    })
    .from(orders);
  if (user.role === "admin") return query;
  if (!user.branchIds.length) return [];
  return query.where(inArray(orders.branchId, user.branchIds));
}
