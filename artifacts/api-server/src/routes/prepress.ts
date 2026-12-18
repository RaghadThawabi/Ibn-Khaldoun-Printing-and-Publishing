import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { Router, type IRouter } from "express";
import { z } from "zod";
import {
  appUsers,
  branches,
  customers,
  db,
  designRevisionDecisions,
  designRevisions,
  materials,
  orderActivity,
  orderAttachments,
  orderItems,
  orders,
  plateEvents,
  plateItems,
  plates,
  userBranches,
} from "@workspace/db";
import { canAccessBranch, requireAppUser, requireRoles, type ActiveAppUser } from "../lib/auth";
import { orderForUser, toIso } from "../lib/orderData";
import {
  canItemEnterPrepressSorting,
  canTransitionPlateStatus,
  hasRequiredApprovalsForSorting,
  isActivePlateStatus,
  isCompatibleMaterial,
  isOrderAndItemEligibleForPrepress,
  normalizeMaterialName,
  PLATE_STATUSES,
  type PlateStatus,
} from "../lib/prepressRules";
import { latestReviewerDecisions } from "../lib/reviewDecisionRules";
import {
  createNotificationWithPushOutbox,
  dispatchNotificationPushBestEffort,
} from "../lib/notificationPush";

const router: IRouter = Router();

const CreateMaterialBody = z.object({
  name: z.string().trim().min(1).max(180),
});

const CreatePlateBody = z.object({
  branchId: z.number().int().positive(),
  materialId: z.number().int().positive().nullable().optional(),
  materialName: z.string().trim().min(1).max(300).optional(),
  printerType: z.string().trim().max(120).nullable().optional(),
  dimensions: z.string().trim().min(1).max(80).optional(),
  sortingFileName: z.string().trim().max(255).nullable().optional(),
  sortingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  workType: z.string().trim().max(180).nullable().optional(),
  finishingInfo: z.string().trim().max(300).nullable().optional(),
  colorCount: z.number().int().min(1).max(5).nullable().optional(),
  cmykColors: z.string().trim().max(40).nullable().optional(),
  pullsCount: z.number().int().min(0).nullable().optional(),
  paperSize: z.string().trim().max(80).nullable().optional(),
  machineSize: z.string().trim().max(40).nullable().optional(),
  recipientName: z.string().trim().max(180).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  itemIds: z.array(z.number().int().positive()).max(50).optional(),
});

const UpdatePlateBody = z.object({
  printerType: z.string().trim().max(120).nullable().optional(),
  dimensions: z.string().trim().min(1).max(80).optional(),
  sortingFileName: z.string().trim().max(255).nullable().optional(),
  sortingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  workType: z.string().trim().max(180).nullable().optional(),
  finishingInfo: z.string().trim().max(300).nullable().optional(),
  colorCount: z.number().int().min(1).max(5).nullable().optional(),
  cmykColors: z.string().trim().max(40).nullable().optional(),
  pullsCount: z.number().int().min(0).nullable().optional(),
  paperSize: z.string().trim().max(80).nullable().optional(),
  machineSize: z.string().trim().max(40).nullable().optional(),
  recipientName: z.string().trim().max(180).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

const AddPlateItemsBody = z.object({
  itemIds: z.array(z.number().int().positive()).min(1).max(50),
});

const UrgentExceptionBody = z.object({
  reason: z.string().trim().min(3, "يجب إدخال سبب واضح للطباعة العاجلة.").max(2000),
});

const TransitionPlateStatusBody = z.object({
  status: z.enum(["printing_in_progress", "printing_completed", "cancelled"]),
  reason: z.string().trim().max(1000).optional(),
});

function displayUserName(user: { firstName: string | null; lastName: string | null; email: string } | null | undefined): string {
  if (!user) return "غير معروف";
  return [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email;
}

async function resolveOrCreateMaterial(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db,
  { materialId, materialName, userId }: { materialId?: number | null; materialName?: string | null; userId: string },
): Promise<{ id: number; name: string } | null> {
  if (materialId) {
    const [existing] = await tx
      .select({ id: materials.id, name: materials.name })
      .from(materials)
      .where(eq(materials.id, materialId))
      .limit(1);
    if (existing) return existing;
  }
  const clean = materialName?.trim();
  if (!clean) return null;
  const normalized = normalizeMaterialName(clean);
  const [found] = await tx
    .select({ id: materials.id, name: materials.name })
    .from(materials)
    .where(eq(materials.normalizedName, normalized))
    .limit(1);
  if (found) return found;
  const [created] = await tx
    .insert(materials)
    .values({ name: clean, normalizedName: normalized, createdBy: userId })
    .onConflictDoNothing({ target: materials.normalizedName })
    .returning({ id: materials.id, name: materials.name });
  if (created) return created;
  const [afterConflict] = await tx
    .select({ id: materials.id, name: materials.name })
    .from(materials)
    .where(eq(materials.normalizedName, normalized))
    .limit(1);
  return afterConflict ?? null;
}

async function notifyBranchStaff(
  branchId: number,
  roles: string[],
  actorUserId: string,
  kind: string,
  message: string,
  log: Pick<import("pino").Logger, "warn">,
  itemId?: number | null,
) {
  const recipients = await db
    .select({ id: appUsers.id })
    .from(appUsers)
    .leftJoin(userBranches, eq(userBranches.userId, appUsers.id))
    .where(
      and(
        eq(appUsers.status, "active"),
        or(
          inArray(appUsers.role, ["admin", "manager"]),
          and(inArray(appUsers.role, roles), eq(userBranches.branchId, branchId)),
        ),
      ),
    );
  const uniqueIds = [...new Set(recipients.map((row) => row.id).filter((id) => id !== actorUserId))];
  for (const recipientUserId of uniqueIds) {
    const notification = await createNotificationWithPushOutbox({
      recipientUserId,
      actorUserId,
      itemId: itemId ?? null,
      taskId: null,
      kind,
      message,
    }, log);
    dispatchNotificationPushBestEffort(notification.id, log);
  }
}

function canEditPlate(plate: typeof plates.$inferSelect, user: ActiveAppUser): boolean {
  if (!canAccessBranch(user, plate.branchId)) return false;
  if (user.role === "admin") return true;
  return user.role === "designer" && plate.responsibleDesignerId === user.id;
}

async function getEligibleSortingItemForPlate(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  orderItemId: number,
  plate: typeof plates.$inferSelect,
) {
  const [record] = await tx
    .select({ item: orderItems, order: orders })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .where(eq(orderItems.id, orderItemId))
    .for("update");
  if (!record) return { error: "المنتج غير موجود.", status: 404 as const };
  if (record.order.branchId !== plate.branchId) {
    return { error: "لا يمكن إضافة تصميم من فرع مختلف إلى هذا البليت.", status: 403 as const };
  }
  if (!record.item.requiresSorting) {
    return { error: "هذا المنتج غير مخصص للفرز ولا يمكن إضافته إلى بليت.", status: 409 as const };
  }
  const prepressEligibility = isOrderAndItemEligibleForPrepress(
    record.item.status,
    record.order.statusOverride,
  );
  if (!prepressEligibility.eligible) {
    return { error: prepressEligibility.reason, status: 409 as const };
  }
  if (!isCompatibleMaterial(plate.materialName, record.item.material)) {
    return {
      error: `نوع الخامة غير متوافق: البليت يستخدم "${plate.materialName}" بينما المنتج "${record.item.productName}" يستخدم "${record.item.material || "غير محددة"}".`,
      status: 409 as const,
    };
  }

  const [existingActive] = await tx
    .select({ id: plateItems.id, plateId: plateItems.plateId })
    .from(plateItems)
    .where(and(eq(plateItems.orderItemId, orderItemId), isNull(plateItems.removedAt)))
    .limit(1);
  if (existingActive) {
    return { error: "هذا التصميم مضاف بالفعل إلى بليت نشط آخر.", status: 409 as const };
  }

  let latestRevision: typeof designRevisions.$inferSelect | undefined;
  let directAttachment: typeof orderAttachments.$inferSelect | undefined;
  if (record.item.designRequired) {
    [latestRevision] = await tx
      .select()
      .from(designRevisions)
      .where(eq(designRevisions.itemId, orderItemId))
      .orderBy(desc(designRevisions.revisionNumber))
      .limit(1);
    if (!latestRevision) {
      return { error: "لا يوجد ملف تصميم مرفوع ومعتمد لهذا المنتج بعد.", status: 409 as const };
    }
    const decisions = await tx
      .select({
        revisionId: designRevisionDecisions.revisionId,
        reviewerType: designRevisionDecisions.reviewerType,
        outcome: designRevisionDecisions.outcome,
      })
      .from(designRevisionDecisions)
      .where(eq(designRevisionDecisions.revisionId, latestRevision.id))
      .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id);

    if (
      !hasRequiredApprovalsForSorting(
        latestRevision.id,
        decisions,
        record.item.designType === "ready_to_print",
      )
    ) {
      return { error: "لم يحصل التصميم بعد على موافقة الإدارة المطلوبة للفرز والطباعة.", status: 409 as const };
    }
  } else {
    [directAttachment] = await tx
      .select()
      .from(orderAttachments)
      .where(
        and(
          eq(orderAttachments.orderId, record.order.id),
          eq(orderAttachments.itemId, orderItemId),
          ne(orderAttachments.objectPath, ""),
        ),
      )
      .orderBy(desc(orderAttachments.createdAt), desc(orderAttachments.id))
      .limit(1);
    if (!directAttachment) {
      return { error: "أرفق ملفاً خاصاً بهذا المنتج قبل إضافته إلى البليت.", status: 409 as const };
    }
  }

  return { record, latestRevision, directAttachment };
}

async function fetchPlateDetail(plateId: number) {
  const [plateRow] = await db
    .select({ plate: plates, branchName: branches.name })
    .from(plates)
    .innerJoin(branches, eq(plates.branchId, branches.id))
    .where(eq(plates.id, plateId))
    .limit(1);
  if (!plateRow) return null;

  const [activeItems, events] = await Promise.all([
    db
      .select({
        plateItem: plateItems,
        item: orderItems,
        order: orders,
        customer: customers,
        revision: designRevisions,
        attachment: orderAttachments,
      })
      .from(plateItems)
      .innerJoin(orderItems, eq(plateItems.orderItemId, orderItems.id))
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .leftJoin(designRevisions, eq(plateItems.revisionId, designRevisions.id))
      .innerJoin(orderAttachments, eq(plateItems.attachmentId, orderAttachments.id))
      .where(and(eq(plateItems.plateId, plateId), isNull(plateItems.removedAt)))
      .orderBy(plateItems.addedAt, plateItems.id),
    db
      .select()
      .from(plateEvents)
      .where(eq(plateEvents.plateId, plateId))
      .orderBy(desc(plateEvents.occurredAt), desc(plateEvents.id)),
  ]);

  const userIds = [
    plateRow.plate.responsibleDesignerId,
    plateRow.plate.urgentApprovedBy,
    plateRow.plate.markedReadyBy,
    plateRow.plate.createdBy,
    ...activeItems.map((row) => row.item.designerUserId),
    ...activeItems.map((row) => row.plateItem.addedBy),
    ...events.map((event) => event.actorUserId),
  ].filter((id): id is string => Boolean(id));

  const users = userIds.length
    ? await db.select().from(appUsers).where(inArray(appUsers.id, [...new Set(userIds)]))
    : [];
  const userMap = new Map(users.map((u) => [u.id, u]));

  return {
    id: plateRow.plate.id,
    plateCode: plateRow.plate.plateCode,
    branchId: plateRow.plate.branchId,
    branchName: plateRow.branchName,
    materialId: plateRow.plate.materialId,
    materialName: plateRow.plate.materialName,
    printerType: plateRow.plate.printerType,
    dimensions: plateRow.plate.dimensions,
    status: plateRow.plate.status,
    responsibleDesignerId: plateRow.plate.responsibleDesignerId,
    responsibleDesignerName: displayUserName(userMap.get(plateRow.plate.responsibleDesignerId)),
    sortingFileName: plateRow.plate.sortingFileName,
    sortingDate: plateRow.plate.sortingDate,
    workType: plateRow.plate.workType,
    finishingInfo: plateRow.plate.finishingInfo,
    colorCount: plateRow.plate.colorCount,
    cmykColors: plateRow.plate.cmykColors,
    pullsCount: plateRow.plate.pullsCount,
    paperSize: plateRow.plate.paperSize,
    machineSize: plateRow.plate.machineSize,
    recipientName: plateRow.plate.recipientName,
    notes: plateRow.plate.notes,
    isUrgentException: plateRow.plate.isUrgentException,
    urgentExceptionReason: plateRow.plate.urgentExceptionReason,
    urgentApprovedBy: plateRow.plate.urgentApprovedBy,
    urgentApprovedByName: plateRow.plate.urgentApprovedBy
      ? displayUserName(userMap.get(plateRow.plate.urgentApprovedBy))
      : null,
    urgentApprovedAt: plateRow.plate.urgentApprovedAt ? toIso(plateRow.plate.urgentApprovedAt) : null,
    markedReadyBy: plateRow.plate.markedReadyBy,
    markedReadyByName: plateRow.plate.markedReadyBy
      ? displayUserName(userMap.get(plateRow.plate.markedReadyBy))
      : null,
    markedReadyAt: plateRow.plate.markedReadyAt ? toIso(plateRow.plate.markedReadyAt) : null,
    createdAt: toIso(plateRow.plate.createdAt),
    updatedAt: toIso(plateRow.plate.updatedAt),
    items: activeItems.map((row) => ({
      plateItemId: row.plateItem.id,
      orderItemId: row.item.id,
      orderId: row.order.id,
      orderNumber: row.order.orderNumber,
      customerId: row.customer.id,
      customerName: row.customer.name,
      productName: row.item.productName,
      quantity: Number(row.item.quantity),
      unit: row.item.unit,
      dimensions: row.item.dimensions,
      material: row.item.material,
      materialId: row.item.materialId,
      printerType: row.item.printerType,
      templateType: row.item.templateType,
      originalDesignerId: row.item.designerUserId,
      originalDesignerName: row.item.designerUserId
        ? displayUserName(userMap.get(row.item.designerUserId))
        : row.item.designRequired
          ? "غير معيّن"
          : "لا يتطلب تصميماً",
      revisionId: row.revision?.id ?? null,
      revisionNumber: row.revision?.revisionNumber ?? null,
      attachmentId: row.attachment.id,
      fileName: row.attachment.fileName,
      objectPath: row.attachment.objectPath,
      contentType: row.attachment.contentType,
      fileSize: row.attachment.fileSize,
      addedBy: row.plateItem.addedBy,
      addedByName: displayUserName(userMap.get(row.plateItem.addedBy)),
      addedAt: toIso(row.plateItem.addedAt),
    })),
    events: events.map((event) => ({
      id: event.id,
      actorUserId: event.actorUserId,
      actorName: displayUserName(userMap.get(event.actorUserId)),
      action: event.action,
      summary: event.summary,
      occurredAt: toIso(event.occurredAt),
    })),
  };
}

// ---------------------------------------------------------------------------
// Flexible Materials Catalog
// ---------------------------------------------------------------------------

router.get("/materials", requireAppUser, async (req, res): Promise<void> => {
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const allMaterials = await db
    .select({
      id: materials.id,
      name: materials.name,
      normalizedName: materials.normalizedName,
      createdAt: materials.createdAt,
      usageCount: sql<number>`count(${orderItems.id})::int`,
    })
    .from(materials)
    .leftJoin(orderItems, eq(orderItems.materialId, materials.id))
    .groupBy(materials.id)
    .orderBy(desc(sql`count(${orderItems.id})`), materials.name);

  const normalizedQuery = search ? normalizeMaterialName(search) : "";
  const filtered = normalizedQuery
    ? allMaterials.filter(
        (m) =>
          m.normalizedName.includes(normalizedQuery) ||
          m.name.toLowerCase().includes(search.toLowerCase()),
      )
    : allMaterials;

  res.json(
    filtered.map((m) => ({
      id: m.id,
      name: m.name,
      usageCount: m.usageCount,
      createdAt: toIso(m.createdAt),
    })),
  );
});

router.post(
  "/materials",
  requireAppUser,
  requireRoles("admin", "order_reception", "designer"),
  async (req, res): Promise<void> => {
    const parsed = CreateMaterialBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "أدخل اسم خامة صحيح." });
      return;
    }
    const normalized = normalizeMaterialName(parsed.data.name);
    const [existing] = await db
      .select()
      .from(materials)
      .where(eq(materials.normalizedName, normalized))
      .limit(1);
    if (existing) {
      res.status(200).json({
        id: existing.id,
        name: existing.name,
        reused: true,
        createdAt: toIso(existing.createdAt),
      });
      return;
    }
    const [created] = await db
      .insert(materials)
      .values({
        name: parsed.data.name,
        normalizedName: normalized,
        createdBy: req.appUser!.id,
      })
      .returning();
    res.status(201).json({
      id: created.id,
      name: created.name,
      reused: false,
      createdAt: toIso(created.createdAt),
    });
  },
);

// ---------------------------------------------------------------------------
// Ready-to-Sort Design Library
// ---------------------------------------------------------------------------

router.get(
  "/prepress/library",
  requireAppUser,
  requireRoles("admin", "designer"),
  async (req, res): Promise<void> => {
    const user = req.appUser!;
    const materialFilter = typeof req.query.material === "string" ? req.query.material.trim() : "";
    const materialIdFilter =
      typeof req.query.materialId === "string" && /^\d+$/.test(req.query.materialId)
        ? Number(req.query.materialId)
        : null;
    const printerTypeFilter = typeof req.query.printerType === "string" ? req.query.printerType.trim() : "";
    const templateTypeFilter = typeof req.query.templateType === "string" ? req.query.templateType.trim() : "";
    const designerFilter = typeof req.query.designerUserId === "string" ? req.query.designerUserId.trim() : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";
    const branchIdFilter =
      typeof req.query.branchId === "string" && /^\d+$/.test(req.query.branchId)
        ? Number(req.query.branchId)
        : null;
    const includeAssigned = req.query.includeAssigned === "true";

    if (user.role !== "admin" && !user.branchIds.length) {
      res.json({ items: [], materialCategories: [], filters: { printerTypes: [], templateTypes: [], designers: [] } });
      return;
    }
    if (branchIdFilter && !canAccessBranch(user, branchIdFilter)) {
      res.status(403).json({ error: "لا تملك صلاحية عرض هذا الفرع." });
      return;
    }

    const conditions = [eq(orderItems.requiresSorting, true)];
    if (user.role !== "admin") {
      conditions.push(inArray(orders.branchId, user.branchIds));
    }
    if (branchIdFilter) {
      conditions.push(eq(orders.branchId, branchIdFilter));
    }

    const rows = await db
      .select({
        item: orderItems,
        order: orders,
        customer: customers,
        branch: branches,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .innerJoin(branches, eq(orders.branchId, branches.id))
      .where(and(...conditions))
      .orderBy(desc(orderItems.updatedAt));

    const activeRows = rows.filter(
      (row) => isOrderAndItemEligibleForPrepress(row.item.status, row.order.statusOverride).eligible,
    );
    if (!activeRows.length) {
      res.json({ items: [], materialCategories: [], filters: { printerTypes: [], templateTypes: [], designers: [] } });
      return;
    }

    const itemIds = activeRows.map((row) => row.item.id);
    const [revisions, activePlateLinks, designerUsers, itemAttachments] = await Promise.all([
      db
        .select({
          revision: designRevisions,
          attachment: orderAttachments,
        })
        .from(designRevisions)
        .innerJoin(orderAttachments, eq(designRevisions.attachmentId, orderAttachments.id))
        .where(inArray(designRevisions.itemId, itemIds))
        .orderBy(desc(designRevisions.revisionNumber)),
      db
        .select({
          orderItemId: plateItems.orderItemId,
          plateId: plates.id,
          plateCode: plates.plateCode,
          plateStatus: plates.status,
        })
        .from(plateItems)
        .innerJoin(plates, eq(plateItems.plateId, plates.id))
        .where(and(inArray(plateItems.orderItemId, itemIds), isNull(plateItems.removedAt))),
      db
        .select()
        .from(appUsers)
        .where(
          inArray(
            appUsers.id,
            [...new Set(activeRows.map((r) => r.item.designerUserId).filter((id): id is string => Boolean(id)))].concat(
              "__none__",
            ),
          ),
        ),
      db
        .select()
        .from(orderAttachments)
        .where(inArray(orderAttachments.itemId, itemIds))
        .orderBy(desc(orderAttachments.createdAt), desc(orderAttachments.id)),
    ]);

    const latestRevisionByItem = new Map<
      number,
      { revision: typeof designRevisions.$inferSelect; attachment: typeof orderAttachments.$inferSelect }
    >();
    for (const row of revisions) {
      if (!latestRevisionByItem.has(row.revision.itemId)) {
        latestRevisionByItem.set(row.revision.itemId, row);
      }
    }
    const directAttachmentByItem = new Map<number, typeof orderAttachments.$inferSelect>();
    for (const attachment of itemAttachments) {
      if (attachment.itemId !== null && !directAttachmentByItem.has(attachment.itemId)) {
        directAttachmentByItem.set(attachment.itemId, attachment);
      }
    }

    const latestRevisionIds = [...latestRevisionByItem.values()].map((entry) => entry.revision.id);
    const decisionRows = latestRevisionIds.length
      ? await db
          .select()
          .from(designRevisionDecisions)
          .where(inArray(designRevisionDecisions.revisionId, latestRevisionIds))
          .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id)
      : [];
    const decisionsByRevision = new Map<number, Array<typeof designRevisionDecisions.$inferSelect>>();
    for (const decision of decisionRows) {
      const list = decisionsByRevision.get(decision.revisionId) ?? [];
      list.push(decision);
      decisionsByRevision.set(decision.revisionId, list);
    }

    const activePlateByItem = new Map(activePlateLinks.map((link) => [link.orderItemId, link]));
    const designerMap = new Map(designerUsers.map((u) => [u.id, u]));

    const eligible = activeRows.flatMap((row) => {
      const latest = latestRevisionByItem.get(row.item.id);
      const directAttachment = row.item.designRequired
        ? undefined
        : directAttachmentByItem.get(row.item.id);
      if (row.item.designRequired && !latest) return [];
      if (!row.item.designRequired && !directAttachment) return [];
      const decisions = latest
        ? decisionsByRevision.get(latest.revision.id) ?? []
        : [];
      const approved = row.item.designRequired && latest
        ? hasRequiredApprovalsForSorting(
            latest.revision.id,
            decisions,
            row.item.designType === "ready_to_print",
          )
        : !row.item.designRequired;
      if (!approved) return [];
      const activePlate = activePlateByItem.get(row.item.id);
      const isAssignedToActivePlate = Boolean(activePlate && isActivePlateStatus(activePlate.plateStatus));
      // By default, exclude designs already assigned to an active plate unless includeAssigned=true
      if (isAssignedToActivePlate && !includeAssigned) return [];

      const managementDecision = [...decisions]
        .reverse()
        .find((d) => d.reviewerType === "management" && d.outcome === "approved");
      const designer = row.item.designerUserId ? designerMap.get(row.item.designerUserId) : null;
      const sourceAttachment = latest?.attachment ?? directAttachment;
      if (!sourceAttachment) return [];

      return [
        {
          itemId: row.item.id,
          orderId: row.order.id,
          orderNumber: row.order.orderNumber,
          branchId: row.branch.id,
          branchName: row.branch.name,
          customerId: row.customer.id,
          customerName: row.customer.name,
          productName: row.item.productName,
          quantity: Number(row.item.quantity),
          unit: row.item.unit,
          dimensions: row.item.dimensions,
          specifications: row.item.specifications,
          materialId: row.item.materialId,
          material: row.item.material,
          printerType: row.item.printerType,
          templateType: row.item.templateType,
          designType: row.item.designType,
          sourceKind: latest ? "design_revision" : "direct_attachment",
          originalDesignerId: row.item.designerUserId,
          originalDesignerName: designer
            ? displayUserName(designer)
            : row.item.designRequired
              ? "غير معيّن"
              : "لا يتطلب تصميماً",
          approvalStatus: latest
            ? "approved_for_sorting_and_printing"
            : "direct_file_for_sorting",
          sortingStatus: isAssignedToActivePlate ? "assigned_to_plate" : "available",
          activePlate: isAssignedToActivePlate && activePlate
            ? {
                plateId: activePlate.plateId,
                plateCode: activePlate.plateCode,
                plateStatus: activePlate.plateStatus,
              }
            : null,
          addedToLibraryAt: managementDecision
            ? toIso(managementDecision.createdAt)
            : latest
              ? toIso(latest.revision.createdAt)
              : toIso(sourceAttachment.createdAt),
          latestRevision: latest
            ? {
                id: latest.revision.id,
                revisionNumber: latest.revision.revisionNumber,
                attachmentId: latest.attachment.id,
                fileName: latest.attachment.fileName,
                objectPath: latest.attachment.objectPath,
                contentType: latest.attachment.contentType,
                fileSize: latest.attachment.fileSize,
              }
            : null,
          sourceAttachment: latest
            ? null
            : {
                id: sourceAttachment.id,
                fileName: sourceAttachment.fileName,
                objectPath: sourceAttachment.objectPath,
                contentType: sourceAttachment.contentType,
                fileSize: sourceAttachment.fileSize,
              },
        },
      ];
    });

    // Build material category counts across all eligible designs in branch scope
    const categoryMap = new Map<string, { name: string; materialId: number | null; count: number }>();
    for (const entry of eligible) {
      const label = entry.material?.trim() || "خامة غير محددة";
      const key = normalizeMaterialName(label);
      const current = categoryMap.get(key);
      if (current) {
        current.count += 1;
      } else {
        categoryMap.set(key, { name: label, materialId: entry.materialId, count: 1 });
      }
    }

    const printerTypes = [...new Set(eligible.map((e) => e.printerType).filter((v): v is string => Boolean(v?.trim())))];
    const templateTypes = [...new Set(eligible.map((e) => e.templateType).filter((v): v is string => Boolean(v?.trim())))];
    const designers = [
      ...new Map(
        eligible
          .filter((e) => e.originalDesignerId)
          .map((e) => [e.originalDesignerId!, { id: e.originalDesignerId!, name: e.originalDesignerName }]),
      ).values(),
    ];

    const normalizedMaterialFilter = materialFilter ? normalizeMaterialName(materialFilter) : "";
    const filtered = eligible.filter((entry) => {
      if (materialIdFilter && entry.materialId !== materialIdFilter) return false;
      if (normalizedMaterialFilter) {
        const entryNorm = normalizeMaterialName(entry.material || "");
        if (!entryNorm.includes(normalizedMaterialFilter)) return false;
      }
      if (printerTypeFilter && (entry.printerType || "").toLowerCase() !== printerTypeFilter.toLowerCase()) {
        return false;
      }
      if (templateTypeFilter && (entry.templateType || "").toLowerCase() !== templateTypeFilter.toLowerCase()) {
        return false;
      }
      if (designerFilter && entry.originalDesignerId !== designerFilter) return false;
      if (search) {
        const haystack = [
          entry.productName,
          entry.orderNumber,
          entry.customerName,
          entry.material || "",
          entry.printerType || "",
          entry.templateType || "",
          entry.originalDesignerName,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      return true;
    });

    res.json({
      items: filtered,
      materialCategories: [...categoryMap.values()].sort((a, b) => b.count - a.count),
      filters: { printerTypes, templateTypes, designers },
    });
  },
);

// ---------------------------------------------------------------------------
// Plate Management & Digital Sorting Form
// ---------------------------------------------------------------------------

router.get(
  "/prepress/plates",
  requireAppUser,
  requireRoles("admin", "designer", "production_employee"),
  async (req, res): Promise<void> => {
    const user = req.appUser!;
    const statusFilter = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const materialFilter = typeof req.query.material === "string" ? req.query.material.trim() : "";

    if (user.role !== "admin" && !user.branchIds.length) {
      res.json([]);
      return;
    }

    const conditions = [];
    if (user.role !== "admin") {
      conditions.push(inArray(plates.branchId, user.branchIds));
    }
    if (statusFilter && (PLATE_STATUSES as readonly string[]).includes(statusFilter)) {
      conditions.push(eq(plates.status, statusFilter));
    }

    const plateRows = await db
      .select({ plate: plates, branchName: branches.name })
      .from(plates)
      .innerJoin(branches, eq(plates.branchId, branches.id))
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(plates.createdAt));

    if (!plateRows.length) {
      res.json([]);
      return;
    }

    const plateIds = plateRows.map((row) => row.plate.id);
    const [counts, designers] = await Promise.all([
      db
        .select({
          plateId: plateItems.plateId,
          itemCount: sql<number>`count(${plateItems.id})::int`,
        })
        .from(plateItems)
        .where(and(inArray(plateItems.plateId, plateIds), isNull(plateItems.removedAt)))
        .groupBy(plateItems.plateId),
      db
        .select()
        .from(appUsers)
        .where(inArray(appUsers.id, [...new Set(plateRows.map((r) => r.plate.responsibleDesignerId))])),
    ]);

    const countMap = new Map(counts.map((c) => [c.plateId, c.itemCount]));
    const designerMap = new Map(designers.map((d) => [d.id, d]));
    const normMaterial = materialFilter ? normalizeMaterialName(materialFilter) : "";

    const result = plateRows
      .filter((row) => !normMaterial || normalizeMaterialName(row.plate.materialName).includes(normMaterial))
      .map((row) => ({
        id: row.plate.id,
        plateCode: row.plate.plateCode,
        branchId: row.plate.branchId,
        branchName: row.branchName,
        materialId: row.plate.materialId,
        materialName: row.plate.materialName,
        printerType: row.plate.printerType,
        dimensions: row.plate.dimensions,
        status: row.plate.status,
        responsibleDesignerId: row.plate.responsibleDesignerId,
        responsibleDesignerName: displayUserName(designerMap.get(row.plate.responsibleDesignerId)),
        sortingFileName: row.plate.sortingFileName,
        sortingDate: row.plate.sortingDate,
        isUrgentException: row.plate.isUrgentException,
        urgentExceptionReason: row.plate.urgentExceptionReason,
        itemCount: countMap.get(row.plate.id) ?? 0,
        createdAt: toIso(row.plate.createdAt),
        updatedAt: toIso(row.plate.updatedAt),
      }));

    res.json(result);
  },
);

router.post(
  "/prepress/plates",
  requireAppUser,
  requireRoles("admin", "designer"),
  async (req, res): Promise<void> => {
    const parsed = CreatePlateBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "بيانات البليت غير مكتملة." });
      return;
    }
    const user = req.appUser!;
    const input = parsed.data;
    if (!canAccessBranch(user, input.branchId)) {
      res.status(403).json({ error: "لا تملك صلاحية إنشاء بليت في هذا الفرع." });
      return;
    }
    if (!input.materialId && !input.materialName?.trim()) {
      res.status(400).json({ error: "يجب تحديد نوع الخامة للبليت." });
      return;
    }

    try {
      const createdId = await db.transaction(async (tx) => {
        const material = await resolveOrCreateMaterial(tx, {
          materialId: input.materialId,
          materialName: input.materialName,
          userId: user.id,
        });
        if (!material) {
          throw Object.assign(new Error("نوع الخامة غير صالح."), { statusCode: 400 });
        }

        const tempCode = `PLT-TMP-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
        const [plate] = await tx
          .insert(plates)
          .values({
            plateCode: tempCode,
            branchId: input.branchId,
            materialId: material.id,
            materialName: material.name,
            printerType: input.printerType?.trim() || null,
            dimensions: input.dimensions?.trim() || "70 × 100 سم",
            status: "preparing",
            responsibleDesignerId: user.id,
            sortingFileName: input.sortingFileName?.trim() || null,
            sortingDate: input.sortingDate || new Date().toISOString().slice(0, 10),
            workType: input.workType?.trim() || null,
            finishingInfo: input.finishingInfo?.trim() || null,
            colorCount: input.colorCount ?? null,
            cmykColors: input.cmykColors?.trim() || null,
            pullsCount: input.pullsCount ?? null,
            paperSize: input.paperSize?.trim() || null,
            machineSize: input.machineSize?.trim() || null,
            recipientName: input.recipientName?.trim() || null,
            notes: input.notes?.trim() || null,
            createdBy: user.id,
          })
          .returning();

        const plateCode = `PLT-${new Date().getFullYear()}-${String(plate.id).padStart(4, "0")}`;
        const [updatedPlate] = await tx
          .update(plates)
          .set({ plateCode })
          .where(eq(plates.id, plate.id))
          .returning();

        await tx.insert(plateEvents).values({
          plateId: plate.id,
          actorUserId: user.id,
          action: "plate_created",
          summary: `تم إنشاء البليت ${plateCode} بخامة ${material.name} (${updatedPlate.dimensions})`,
        });

        const uniqueItemIds = [...new Set(input.itemIds ?? [])];
        for (const itemId of uniqueItemIds) {
          const eligibility = await getEligibleSortingItemForPlate(tx, itemId, updatedPlate);
          if ("error" in eligibility) {
            throw Object.assign(new Error(eligibility.error), { statusCode: eligibility.status });
          }
          await tx.insert(plateItems).values({
            plateId: plate.id,
            orderItemId: itemId,
            revisionId: eligibility.latestRevision?.id ?? null,
            attachmentId: eligibility.latestRevision?.attachmentId ?? eligibility.directAttachment!.id,
            addedBy: user.id,
          });
          await tx.insert(plateEvents).values({
            plateId: plate.id,
            actorUserId: user.id,
            action: "item_added",
            summary: `تمت إضافة التصميم "${eligibility.record.item.productName}" (الطلب ${eligibility.record.order.orderNumber}) إلى البليت`,
          });
          await tx.insert(orderActivity).values({
            orderId: eligibility.record.order.id,
            actorUserId: user.id,
            action: "added_to_plate",
            summary: `تمت إضافة المنتج "${eligibility.record.item.productName}" إلى البليت ${plateCode}`,
          });
        }

        return plate.id;
      });

      const detail = await fetchPlateDetail(createdId);
      res.status(201).json(detail);
    } catch (error) {
      const err = error as { statusCode?: number; code?: string; message?: string };
      if (err.code === "23505") {
        res.status(409).json({ error: "أحد التصاميم المختارة مضاف بالفعل إلى بليت نشط آخر." });
        return;
      }
      if (err.statusCode) {
        res.status(err.statusCode).json({ error: err.message || "تعذّر إنشاء البليت." });
        return;
      }
      throw error;
    }
  },
);

router.get(
  "/prepress/plates/:plateId",
  requireAppUser,
  requireRoles("admin", "designer", "production_employee"),
  async (req, res): Promise<void> => {
    const plateId = Number(req.params.plateId);
    if (!Number.isInteger(plateId) || plateId <= 0) {
      res.status(400).json({ error: "رقم البليت غير صالح." });
      return;
    }
    const detail = await fetchPlateDetail(plateId);
    if (!detail || !canAccessBranch(req.appUser!, detail.branchId)) {
      res.status(404).json({ error: "البليت غير موجود." });
      return;
    }
    res.json(detail);
  },
);

router.patch(
  "/prepress/plates/:plateId",
  requireAppUser,
  requireRoles("admin", "designer"),
  async (req, res): Promise<void> => {
    const plateId = Number(req.params.plateId);
    const parsed = UpdatePlateBody.safeParse(req.body);
    if (!Number.isInteger(plateId) || plateId <= 0 || !parsed.success) {
      res.status(400).json({ error: "بيانات تحديث البليت غير صالحة." });
      return;
    }
    const [plate] = await db.select().from(plates).where(eq(plates.id, plateId)).limit(1);
    if (!plate || !canAccessBranch(req.appUser!, plate.branchId)) {
      res.status(404).json({ error: "البليت غير موجود." });
      return;
    }
    if (!canEditPlate(plate, req.appUser!)) {
      res.status(403).json({ error: "يمكن للمصمم المسؤول عن البليت أو الإدارة فقط تعديل بياناته." });
      return;
    }
    if (["printing_completed", "cancelled"].includes(plate.status)) {
      res.status(409).json({ error: "لا يمكن تعديل بليت مكتمل الطباعة أو ملغي." });
      return;
    }

    const input = parsed.data;
    await db
      .update(plates)
      .set({
        ...(input.printerType !== undefined ? { printerType: input.printerType?.trim() || null } : {}),
        ...(input.dimensions !== undefined ? { dimensions: input.dimensions.trim() } : {}),
        ...(input.sortingFileName !== undefined ? { sortingFileName: input.sortingFileName?.trim() || null } : {}),
        ...(input.sortingDate !== undefined ? { sortingDate: input.sortingDate } : {}),
        ...(input.workType !== undefined ? { workType: input.workType?.trim() || null } : {}),
        ...(input.finishingInfo !== undefined ? { finishingInfo: input.finishingInfo?.trim() || null } : {}),
        ...(input.colorCount !== undefined ? { colorCount: input.colorCount } : {}),
        ...(input.cmykColors !== undefined ? { cmykColors: input.cmykColors?.trim() || null } : {}),
        ...(input.pullsCount !== undefined ? { pullsCount: input.pullsCount } : {}),
        ...(input.paperSize !== undefined ? { paperSize: input.paperSize?.trim() || null } : {}),
        ...(input.machineSize !== undefined ? { machineSize: input.machineSize?.trim() || null } : {}),
        ...(input.recipientName !== undefined ? { recipientName: input.recipientName?.trim() || null } : {}),
        ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(plates.id, plateId));

    await db.insert(plateEvents).values({
      plateId,
      actorUserId: req.appUser!.id,
      action: "sorting_form_updated",
      summary: "تم تحديث بيانات نموذج الفرز الرقمي للبليت",
    });

    res.json(await fetchPlateDetail(plateId));
  },
);

router.post(
  "/prepress/plates/:plateId/items",
  requireAppUser,
  requireRoles("admin", "designer"),
  async (req, res): Promise<void> => {
    const plateId = Number(req.params.plateId);
    const parsed = AddPlateItemsBody.safeParse(req.body);
    if (!Number.isInteger(plateId) || plateId <= 0 || !parsed.success) {
      res.status(400).json({ error: "اختر تصميماً واحداً على الأقل لإضافته إلى البليت." });
      return;
    }
    const user = req.appUser!;
    const uniqueItemIds = [...new Set(parsed.data.itemIds)];

    try {
      await db.transaction(async (tx) => {
        const [plate] = await tx
          .select()
          .from(plates)
          .where(eq(plates.id, plateId))
          .for("update");
        if (!plate || !canAccessBranch(user, plate.branchId)) {
          throw Object.assign(new Error("البليت غير موجود."), { statusCode: 404 });
        }
        if (!canEditPlate(plate, user)) {
          throw Object.assign(new Error("يمكن للمصمم المسؤول عن البليت أو الإدارة فقط إضافة تصاميم إليه."), {
            statusCode: 403,
          });
        }
        if (plate.status !== "preparing") {
          throw Object.assign(new Error("لا يمكن إضافة تصاميم إلا لبليت في حالة التجهيز."), { statusCode: 409 });
        }

        for (const itemId of uniqueItemIds) {
          const eligibility = await getEligibleSortingItemForPlate(tx, itemId, plate);
          if ("error" in eligibility) {
            throw Object.assign(new Error(eligibility.error), { statusCode: eligibility.status });
          }
          await tx.insert(plateItems).values({
            plateId: plate.id,
            orderItemId: itemId,
            revisionId: eligibility.latestRevision?.id ?? null,
            attachmentId: eligibility.latestRevision?.attachmentId ?? eligibility.directAttachment!.id,
            addedBy: user.id,
          });
          await tx.insert(plateEvents).values({
            plateId: plate.id,
            actorUserId: user.id,
            action: "item_added",
            summary: `تمت إضافة التصميم "${eligibility.record.item.productName}" (الطلب ${eligibility.record.order.orderNumber}) إلى البليت`,
          });
          await tx.insert(orderActivity).values({
            orderId: eligibility.record.order.id,
            actorUserId: user.id,
            action: "added_to_plate",
            summary: `تمت إضافة المنتج "${eligibility.record.item.productName}" إلى البليت ${plate.plateCode}`,
          });
        }

        await tx.update(plates).set({ updatedAt: new Date() }).where(eq(plates.id, plate.id));
      });

      res.json(await fetchPlateDetail(plateId));
    } catch (error) {
      const err = error as { statusCode?: number; code?: string; message?: string };
      if (err.code === "23505") {
        res.status(409).json({ error: "هذا التصميم مضاف بالفعل إلى بليت نشط آخر." });
        return;
      }
      if (err.statusCode) {
        res.status(err.statusCode).json({ error: err.message || "تعذّرت إضافة التصميم إلى البليت." });
        return;
      }
      throw error;
    }
  },
);

router.delete(
  "/prepress/plates/:plateId/items/:orderItemId",
  requireAppUser,
  requireRoles("admin", "designer"),
  async (req, res): Promise<void> => {
    const plateId = Number(req.params.plateId);
    const orderItemId = Number(req.params.orderItemId);
    if (!Number.isInteger(plateId) || plateId <= 0 || !Number.isInteger(orderItemId) || orderItemId <= 0) {
      res.status(400).json({ error: "معرّف البليت أو المنتج غير صالح." });
      return;
    }
    const user = req.appUser!;

    const outcome = await db.transaction(async (tx) => {
      const [plate] = await tx.select().from(plates).where(eq(plates.id, plateId)).for("update");
      if (!plate || !canAccessBranch(user, plate.branchId)) {
        return { status: 404 as const, error: "البليت غير موجود." };
      }
      if (!canEditPlate(plate, user)) {
        return { status: 403 as const, error: "يمكن للمصمم المسؤول عن البليت أو الإدارة فقط إزالة التصاميم منه." };
      }
      if (plate.status !== "preparing") {
        return { status: 409 as const, error: "لا يمكن إزالة تصاميم بعد اعتماد جاهزية البليت للطباعة." };
      }

      const [link] = await tx
        .select({
          id: plateItems.id,
          productName: orderItems.productName,
          orderId: orders.id,
          orderNumber: orders.orderNumber,
        })
        .from(plateItems)
        .innerJoin(orderItems, eq(plateItems.orderItemId, orderItems.id))
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(plateItems.plateId, plateId),
            eq(plateItems.orderItemId, orderItemId),
            isNull(plateItems.removedAt),
          ),
        )
        .limit(1);
      if (!link) {
        return { status: 404 as const, error: "التصميم غير موجود ضمن هذا البليت." };
      }

      await tx
        .update(plateItems)
        .set({ removedAt: new Date(), removedBy: user.id })
        .where(eq(plateItems.id, link.id));
      await tx.update(plates).set({ updatedAt: new Date() }).where(eq(plates.id, plateId));
      await tx.insert(plateEvents).values({
        plateId,
        actorUserId: user.id,
        action: "item_removed",
        summary: `تمت إزالة التصميم "${link.productName}" (الطلب ${link.orderNumber}) من البليت وإعادته لمكتبة الفرز`,
      });
      await tx.insert(orderActivity).values({
        orderId: link.orderId,
        actorUserId: user.id,
        action: "removed_from_plate",
        summary: `تمت إزالة المنتج "${link.productName}" من البليت ${plate.plateCode}`,
      });

      return { status: 200 as const };
    });

    if (outcome.status !== 200) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json(await fetchPlateDetail(plateId));
  },
);

async function findBlockedPlateItem(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  plateId: number,
): Promise<{ productName: string; orderNumber: string; reason: string } | null> {
  const rows = await tx
    .select({
      productName: orderItems.productName,
      itemStatus: orderItems.status,
      orderNumber: orders.orderNumber,
      orderStatusOverride: orders.statusOverride,
    })
    .from(plateItems)
    .innerJoin(orderItems, eq(plateItems.orderItemId, orderItems.id))
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .where(and(eq(plateItems.plateId, plateId), isNull(plateItems.removedAt)));

  for (const row of rows) {
    const eligibility = isOrderAndItemEligibleForPrepress(
      row.itemStatus,
      row.orderStatusOverride,
    );
    if (!eligibility.eligible) {
      return {
        productName: row.productName,
        orderNumber: row.orderNumber,
        reason: eligibility.reason,
      };
    }
  }
  return null;
}

router.post(
  "/prepress/plates/:plateId/mark-ready",
  requireAppUser,
  requireRoles("admin", "designer"),
  async (req, res): Promise<void> => {
    const plateId = Number(req.params.plateId);
    if (!Number.isInteger(plateId) || plateId <= 0) {
      res.status(400).json({ error: "رقم البليت غير صالح." });
      return;
    }
    const user = req.appUser!;

    const outcome = await db.transaction(async (tx) => {
      const [plate] = await tx.select().from(plates).where(eq(plates.id, plateId)).for("update");
      if (!plate || !canAccessBranch(user, plate.branchId)) {
        return { status: 404 as const, error: "البليت غير موجود." };
      }
      if (!canEditPlate(plate, user)) {
        return { status: 403 as const, error: "يمكن للمصمم المسؤول عن البليت أو الإدارة فقط تأكيد جاهزيته للطباعة." };
      }
      if (plate.status !== "preparing") {
        return { status: 409 as const, error: "البليت ليس في مرحلة التجهيز." };
      }
      const activeItems = await tx
        .select({ id: plateItems.id })
        .from(plateItems)
        .where(and(eq(plateItems.plateId, plateId), isNull(plateItems.removedAt)));
      if (!activeItems.length) {
        return { status: 400 as const, error: "أضف تصميماً واحداً على الأقل قبل تأكيد جاهزية البليت للطباعة." };
      }
      const blockedItem = await findBlockedPlateItem(tx, plateId);
      if (blockedItem) {
        return {
          status: 409 as const,
          error: `لا يمكن متابعة البليت لأن المنتج «${blockedItem.productName}» (${blockedItem.orderNumber}) معلّق أو ملغي أو مُسلّم. يجب إزالته من البليت أو معالجة حالة الطلب أولاً.`,
        };
      }

      await tx
        .update(plates)
        .set({
          status: "ready_for_printing",
          markedReadyBy: user.id,
          markedReadyAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(plates.id, plateId));

      await tx.insert(plateEvents).values({
        plateId,
        actorUserId: user.id,
        action: "marked_ready",
        summary: `تم اعتماد جاهزية البليت ${plate.plateCode} للطباعة (${activeItems.length} تصاميم) دون الحاجة لموافقة إدارية ثانية`,
      });

      return { status: 200 as const, plate };
    });

    if (outcome.status !== 200) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }

    await notifyBranchStaff(
      outcome.plate.branchId,
      ["admin", "production_employee"],
      user.id,
      "plate_ready",
      `البليت ${outcome.plate.plateCode} (${outcome.plate.materialName}) جاهز الآن للطباعة.`,
      req.log,
    );

    res.json(await fetchPlateDetail(plateId));
  },
);

router.post(
  "/prepress/plates/:plateId/urgent-exception",
  requireAppUser,
  requireRoles("admin"),
  async (req, res): Promise<void> => {
    const plateId = Number(req.params.plateId);
    const parsed = UrgentExceptionBody.safeParse(req.body);
    if (!Number.isInteger(plateId) || plateId <= 0 || !parsed.success) {
      res.status(400).json({ error: parsed.error?.issues[0]?.message || "يجب إدخال سبب واضح للطباعة العاجلة." });
      return;
    }
    const user = req.appUser!;
    const reason = parsed.data.reason;

    const outcome = await db.transaction(async (tx) => {
      const [plate] = await tx.select().from(plates).where(eq(plates.id, plateId)).for("update");
      if (!plate || !canAccessBranch(user, plate.branchId)) {
        return { status: 404 as const, error: "البليت غير موجود." };
      }
      if (plate.status !== "preparing") {
        return { status: 409 as const, error: "الطباعة العاجلة متاحة فقط لبليت في مرحلة التجهيز." };
      }
      const activeItems = await tx
        .select({ id: plateItems.id })
        .from(plateItems)
        .where(and(eq(plateItems.plateId, plateId), isNull(plateItems.removedAt)));
      if (!activeItems.length) {
        return { status: 400 as const, error: "لا يمكن تفويض طباعة عاجلة لبليت فارغ." };
      }
      const blockedItem = await findBlockedPlateItem(tx, plateId);
      if (blockedItem) {
        return {
          status: 409 as const,
          error: `لا يمكن تفويض الطباعة العاجلة لأن المنتج «${blockedItem.productName}» (${blockedItem.orderNumber}) معلّق أو ملغي أو مُسلّم. يجب إزالته من البليت أو معالجة حالة الطلب أولاً.`,
        };
      }

      const now = new Date();
      await tx
        .update(plates)
        .set({
          status: "ready_for_printing",
          isUrgentException: true,
          urgentExceptionReason: reason,
          urgentApprovedBy: user.id,
          urgentApprovedAt: now,
          markedReadyBy: user.id,
          markedReadyAt: now,
          updatedAt: now,
        })
        .where(eq(plates.id, plateId));

      await tx.insert(plateEvents).values({
        plateId,
        actorUserId: user.id,
        action: "urgent_exception_authorized",
        summary: `تفويض إداري بطباعة عاجلة قبل اكتمال البليت ${plate.plateCode}. السبب: ${reason}`,
      });

      return { status: 200 as const, plate };
    });

    if (outcome.status !== 200) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }

    await notifyBranchStaff(
      outcome.plate.branchId,
      ["production_employee", "admin"],
      user.id,
      "plate_urgent_exception",
      `تم تفويض طباعة عاجلة للبليت غير المكتمل ${outcome.plate.plateCode}. السبب: ${reason}`,
      req.log,
    );
    if (outcome.plate.responsibleDesignerId !== user.id) {
      const notification = await createNotificationWithPushOutbox({
        recipientUserId: outcome.plate.responsibleDesignerId,
        actorUserId: user.id,
        itemId: null,
        taskId: null,
        kind: "plate_urgent_exception",
        message: `فوّضت الإدارة طباعة عاجلة للبليت ${outcome.plate.plateCode} قبل اكتماله. السبب: ${reason}`,
      }, req.log);
      dispatchNotificationPushBestEffort(notification.id, req.log);
    }

    res.json(await fetchPlateDetail(plateId));
  },
);

router.post(
  "/prepress/plates/:plateId/status",
  requireAppUser,
  requireRoles("admin", "designer", "production_employee"),
  async (req, res): Promise<void> => {
    const plateId = Number(req.params.plateId);
    const parsed = TransitionPlateStatusBody.safeParse(req.body);
    if (!Number.isInteger(plateId) || plateId <= 0 || !parsed.success) {
      res.status(400).json({ error: "حالة البليت المطلوبة غير صالحة." });
      return;
    }
    const user = req.appUser!;
    const { status: nextStatus, reason } = parsed.data;

    const outcome = await db.transaction(async (tx) => {
      const [plate] = await tx.select().from(plates).where(eq(plates.id, plateId)).for("update");
      if (!plate || !canAccessBranch(user, plate.branchId)) {
        return { status: 404 as const, error: "البليت غير موجود." };
      }
      if (
        (nextStatus === "printing_in_progress" || nextStatus === "printing_completed") &&
        user.role !== "admin"
      ) {
        return {
          status: 403 as const,
          error: "يمكن لمدير النظام فقط تحديث حالة طباعة البليت (قيد الطباعة / اكتملت الطباعة).",
        };
      }
      if (nextStatus === "cancelled" && !canEditPlate(plate, user)) {
        return { status: 403 as const, error: "يمكن للمصمم المسؤول أو الإدارة فقط إلغاء البليت." };
      }
      if (nextStatus === "cancelled" && !reason?.trim()) {
        return { status: 400 as const, error: "يرجى إدخال سبب إلغاء البليت." };
      }
      if (!canTransitionPlateStatus(plate.status as PlateStatus, nextStatus)) {
        return { status: 409 as const, error: "لا يمكن الانتقال إلى هذه الحالة من حالة البليت الحالية." };
      }
      if (nextStatus !== "cancelled") {
        const blockedItem = await findBlockedPlateItem(tx, plateId);
        if (blockedItem) {
          return {
            status: 409 as const,
            error: `لا يمكن متابعة البليت لأن المنتج «${blockedItem.productName}» (${blockedItem.orderNumber}) معلّق أو ملغي أو مُسلّم. يجب إزالته من البليت أو معالجة حالة الطلب أولاً.`,
          };
        }
      }

      if (nextStatus === "cancelled") {
        await tx
          .update(plateItems)
          .set({ removedAt: new Date(), removedBy: user.id })
          .where(and(eq(plateItems.plateId, plateId), isNull(plateItems.removedAt)));
      }

      await tx
        .update(plates)
        .set({ status: nextStatus, updatedAt: new Date() })
        .where(eq(plates.id, plateId));

      const labels: Record<string, string> = {
        printing_in_progress: "بدأت طباعة البليت",
        printing_completed: "اكتملت طباعة البليت",
        cancelled: `تم إلغاء البليت. السبب: ${reason?.trim()}`,
      };
      await tx.insert(plateEvents).values({
        plateId,
        actorUserId: user.id,
        action: `status_${nextStatus}`,
        summary: labels[nextStatus] || `تم تحديث حالة البليت إلى ${nextStatus}`,
      });

      return { status: 200 as const, plate };
    });

    if (outcome.status !== 200) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }

    if (nextStatus === "printing_completed") {
      await notifyBranchStaff(
        outcome.plate.branchId,
        ["admin"],
        user.id,
        "plate_printing_completed",
        `اكتملت طباعة البليت ${outcome.plate.plateCode} (${outcome.plate.materialName}).`,
        req.log,
      );
    }

    res.json(await fetchPlateDetail(plateId));
  },
);

// ---------------------------------------------------------------------------
// Management Approval Queue & Order Prepress Status
// ---------------------------------------------------------------------------

router.get(
  "/prepress/approval-queue",
  requireAppUser,
  requireRoles("admin"),
  async (req, res): Promise<void> => {
    const user = req.appUser!;
    if (user.role !== "admin" && !user.branchIds.length) {
      res.json([]);
      return;
    }

    const conditions = [eq(orderItems.designStatus, "under_review")];
    if (user.role !== "admin") {
      conditions.push(inArray(orders.branchId, user.branchIds));
    }

    const rows = await db
      .select({
        item: orderItems,
        order: orders,
        customer: customers,
        branch: branches,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .innerJoin(branches, eq(orders.branchId, branches.id))
      .where(and(...conditions))
      .orderBy(desc(orderItems.updatedAt));

    const activeRows = rows.filter(
      (row) => isOrderAndItemEligibleForPrepress(row.item.status, row.order.statusOverride).eligible,
    );
    if (!activeRows.length) {
      res.json([]);
      return;
    }

    const itemIds = activeRows.map((row) => row.item.id);
    const [revisions, designers] = await Promise.all([
      db
        .select({
          revision: designRevisions,
          attachment: orderAttachments,
        })
        .from(designRevisions)
        .innerJoin(orderAttachments, eq(designRevisions.attachmentId, orderAttachments.id))
        .where(inArray(designRevisions.itemId, itemIds))
        .orderBy(desc(designRevisions.revisionNumber)),
      db
        .select()
        .from(appUsers)
        .where(
          inArray(
            appUsers.id,
            [...new Set(activeRows.map((r) => r.item.designerUserId).filter((id): id is string => Boolean(id)))].concat(
              "__none__",
            ),
          ),
        ),
    ]);

    const latestByItem = new Map<
      number,
      { revision: typeof designRevisions.$inferSelect; attachment: typeof orderAttachments.$inferSelect }
    >();
    for (const row of revisions) {
      if (!latestByItem.has(row.revision.itemId)) {
        latestByItem.set(row.revision.itemId, row);
      }
    }

    const latestRevIds = [...latestByItem.values()].map((entry) => entry.revision.id);
    const decisionRows = latestRevIds.length
      ? await db
          .select()
          .from(designRevisionDecisions)
          .where(inArray(designRevisionDecisions.revisionId, latestRevIds))
          .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id)
      : [];
    const decisionsByRev = new Map<number, Array<typeof designRevisionDecisions.$inferSelect>>();
    for (const d of decisionRows) {
      const list = decisionsByRev.get(d.revisionId) ?? [];
      list.push(d);
      decisionsByRev.set(d.revisionId, list);
    }
    const designerMap = new Map(designers.map((u) => [u.id, u]));

    const awaitingManagementRows = activeRows.filter((row) => {
      const latest = latestByItem.get(row.item.id);
      if (!latest) return false;
      const latestDecisionByReviewer = latestReviewerDecisions(
        decisionsByRev.get(latest.revision.id) ?? [],
      );
      const customer = latestDecisionByReviewer.get("customer");
      const management = latestDecisionByReviewer.get("management");
      const managementApprovedAfterCustomer =
        management?.outcome === "approved" &&
        customer?.outcome === "approved" &&
        management.index > customer.index;
      return customer?.outcome === "approved" && !managementApprovedAfterCustomer;
    });

    res.json(
      awaitingManagementRows.map((row) => {
        const latest = latestByItem.get(row.item.id);
        const decisions = latest ? decisionsByRev.get(latest.revision.id) ?? [] : [];
        const designer = row.item.designerUserId ? designerMap.get(row.item.designerUserId) : null;
        return {
          itemId: row.item.id,
          orderId: row.order.id,
          orderNumber: row.order.orderNumber,
          branchId: row.branch.id,
          branchName: row.branch.name,
          customerId: row.customer.id,
          customerName: row.customer.name,
          productName: row.item.productName,
          quantity: Number(row.item.quantity),
          unit: row.item.unit,
          dimensions: row.item.dimensions,
          material: row.item.material,
          materialId: row.item.materialId,
          printerType: row.item.printerType,
          templateType: row.item.templateType,
          requiresSorting: row.item.requiresSorting,
          designType: row.item.designType,
          designStatus: row.item.designStatus,
          designerUserId: row.item.designerUserId,
          designerName: designer ? displayUserName(designer) : "غير معيّن",
          submittedAt: toIso(row.item.updatedAt),
          latestRevision: latest
            ? {
                id: latest.revision.id,
                revisionNumber: latest.revision.revisionNumber,
                fileName: latest.attachment.fileName,
                objectPath: latest.attachment.objectPath,
                contentType: latest.attachment.contentType,
                fileSize: latest.attachment.fileSize,
                createdAt: toIso(latest.revision.createdAt),
                decisions: decisions.map((d) => ({
                  id: d.id,
                  reviewerType: d.reviewerType,
                  outcome: d.outcome,
                  notes: d.notes,
                  createdAt: toIso(d.createdAt),
                })),
              }
            : null,
        };
      }),
    );
  },
);

router.get(
  "/prepress/orders/:orderId/items-status",
  requireAppUser,
  async (req, res): Promise<void> => {
    const orderId = Number(req.params.orderId);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      res.status(400).json({ error: "رقم الطلب غير صالح." });
      return;
    }
    const order = await orderForUser(orderId, req.appUser!);
    if (!order) {
      res.status(404).json({ error: "الطلب غير موجود." });
      return;
    }
    const items = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id))
      .orderBy(orderItems.id);
    if (!items.length) {
      res.json([]);
      return;
    }
    const itemIds = items.map((i) => i.id);
    const [revisions, activeLinks, itemAttachments] = await Promise.all([
      db
        .select()
        .from(designRevisions)
        .where(inArray(designRevisions.itemId, itemIds))
        .orderBy(desc(designRevisions.revisionNumber)),
      db
        .select({
          orderItemId: plateItems.orderItemId,
          plateId: plates.id,
          plateCode: plates.plateCode,
          plateStatus: plates.status,
        })
        .from(plateItems)
        .innerJoin(plates, eq(plateItems.plateId, plates.id))
        .where(and(inArray(plateItems.orderItemId, itemIds), isNull(plateItems.removedAt))),
      db
        .select({ itemId: orderAttachments.itemId })
        .from(orderAttachments)
        .where(and(inArray(orderAttachments.itemId, itemIds), ne(orderAttachments.objectPath, ""))),
    ]);

    const latestByItem = new Map<number, typeof designRevisions.$inferSelect>();
    for (const rev of revisions) {
      if (!latestByItem.has(rev.itemId)) latestByItem.set(rev.itemId, rev);
    }
    const latestRevIds = [...latestByItem.values()].map((r) => r.id);
    const decisionRows = latestRevIds.length
      ? await db
          .select()
          .from(designRevisionDecisions)
          .where(inArray(designRevisionDecisions.revisionId, latestRevIds))
          .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id)
      : [];
    const decisionsByRev = new Map<number, Array<typeof designRevisionDecisions.$inferSelect>>();
    for (const d of decisionRows) {
      const list = decisionsByRev.get(d.revisionId) ?? [];
      list.push(d);
      decisionsByRev.set(d.revisionId, list);
    }
    const activePlateByItem = new Map(
      activeLinks
        .filter((link) => isActivePlateStatus(link.plateStatus))
        .map((link) => [link.orderItemId, link]),
    );
    const directFileItemIds = new Set(
      itemAttachments.flatMap(({ itemId }) => itemId === null ? [] : [itemId]),
    );

    res.json(
      items.map((item) => {
        const latest = latestByItem.get(item.id) ?? null;
        const decisions = latest ? decisionsByRev.get(latest.id) ?? [] : [];
        const managementApproved = item.designRequired
          ? hasRequiredApprovalsForSorting(
              latest?.id ?? null,
              decisions,
              item.designType === "ready_to_print",
            )
          : true;
        const hasDirectFile = directFileItemIds.has(item.id);
        const managementDecision = [...decisions]
          .reverse()
          .find((d) => d.reviewerType === "management" && d.outcome === "approved");
        const activePlate = activePlateByItem.get(item.id) ?? null;
        const eligibleForSorting = canItemEnterPrepressSorting({
          requiresSorting: item.requiresSorting,
          itemStatus: item.status,
          orderStatusOverride: order.statusOverride,
          designRequired: item.designRequired,
          hasApprovedLatestRevision: managementApproved,
          hasDirectFile,
          hasActivePlate: Boolean(activePlate),
        });

        return {
          itemId: item.id,
          branchId: order.branchId,
          requiresSorting: item.requiresSorting,
          designRequired: item.designRequired,
          hasDirectFile,
          material: item.material,
          materialId: item.materialId,
          printerType: item.printerType,
          designStatus: item.designStatus,
          latestRevisionId: latest?.id ?? null,
          managementApproved,
          managementApprovedAt: managementDecision ? toIso(managementDecision.createdAt) : null,
          eligibleForSorting,
          activePlate: activePlate
            ? {
                id: activePlate.plateId,
                plateCode: activePlate.plateCode,
                status: activePlate.plateStatus,
              }
            : null,
        };
      }),
    );
  },
);

export default router;
