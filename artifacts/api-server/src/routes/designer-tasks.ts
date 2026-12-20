import { and, asc, desc, eq, ilike, inArray, ne, or } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  ListDesignerTasksQueryParams,
  ListDesignerTasksResponse,
} from "@workspace/api-zod";
import {
  appUsers,
  branches,
  customers,
  db,
  designRevisionDecisions,
  designRevisions,
  designerRequestFiles,
  designerRequests,
  designerTasks,
  orderAttachments,
  orderItems,
  orders,
} from "@workspace/db";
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
      ne(orders.statusOverride, "cancelled"),
      ne(orderItems.status, "cancelled"),
    ];
    if (parsed.data.designStatus) {
      conditions.push(eq(orderItems.designStatus, parsed.data.designStatus));
    } else {
      // Active designer task list excludes management-approved tasks (moved to archive)
      conditions.push(ne(orderItems.designStatus, "approved"));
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
        orderSource: orders.source,
        orderSourceDetails: orders.sourceDetails,
        customerName: customers.name,
        customerPhone: customers.phone,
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

    const itemIds = rows.map((row) => row.itemId);
    const [taskRows, attachmentRows, revisionRows, requestFileRows] = itemIds.length
      ? await Promise.all([
          db
            .select()
            .from(designerTasks)
            .where(inArray(designerTasks.itemId, itemIds))
            .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id)),
          db
            .select()
            .from(orderAttachments)
            .where(inArray(orderAttachments.itemId, itemIds))
            .orderBy(asc(orderAttachments.createdAt), asc(orderAttachments.id)),
          db
            .select({
              attachmentId: designRevisions.attachmentId,
              revisionKind: designRevisions.revisionKind,
            })
            .from(designRevisions)
            .where(inArray(designRevisions.itemId, itemIds)),
          db
            .select({ attachmentId: designerRequestFiles.attachmentId })
            .from(designerRequestFiles)
            .innerJoin(
              designerRequests,
              eq(designerRequestFiles.requestId, designerRequests.id),
            )
            .where(inArray(designerRequests.itemId, itemIds)),
        ])
      : [[], [], [], []];

    const latestByItem = new Map<number, (typeof taskRows)[number]>();
    for (const task of taskRows) {
      if (!latestByItem.has(task.itemId)) latestByItem.set(task.itemId, task);
    }

    const excludedAttachmentIds = new Set<number>();
    for (const rev of revisionRows) {
      if (rev.revisionKind !== "customer_original") {
        excludedAttachmentIds.add(rev.attachmentId);
      }
    }
    for (const reqFile of requestFileRows) {
      excludedAttachmentIds.add(reqFile.attachmentId);
    }

    const referenceFilesByItem = new Map<
      number,
      Array<{
        id: number;
        fileName: string;
        objectPath: string;
        contentType: string;
        fileSize: number;
        itemId: number | null;
        uploadedBy: string;
        createdAt: string;
      }>
    >();
    for (const attachment of attachmentRows) {
      if (!attachment.itemId || excludedAttachmentIds.has(attachment.id)) continue;
      const list = referenceFilesByItem.get(attachment.itemId) ?? [];
      list.push({
        id: attachment.id,
        fileName: attachment.fileName,
        objectPath: attachment.objectPath,
        contentType: attachment.contentType,
        fileSize: attachment.fileSize,
        itemId: attachment.itemId,
        uploadedBy: attachment.uploadedBy,
        createdAt: attachment.createdAt.toISOString(),
      });
      referenceFilesByItem.set(attachment.itemId, list);
    }

    res.json(ListDesignerTasksResponse.parse(rows.map((row) => {
      const task = latestByItem.get(row.itemId);
      return {
        ...row,
        quantity: Number(row.quantity),
        taskId: task?.id ?? null,
        taskStatus: task?.status ?? null,
        pausedFromStatus: task?.pausedFromStatus ?? null,
        referenceFiles: referenceFilesByItem.get(row.itemId) ?? [],
      };
    }).filter((row) => row.taskStatus !== "cancelled")));
  },
);

router.get(
  "/designer-tasks/archive",
  requireAppUser,
  requireRoles("designer", "admin"),
  async (req, res): Promise<void> => {
    const actor = req.appUser!;
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";

    const conditions = [eq(orderItems.designStatus, "approved")];
    if (actor.role === "designer") {
      if (!actor.branchIds.length) {
        res.json([]);
        return;
      }
      conditions.push(eq(orderItems.designerUserId, actor.id));
      conditions.push(inArray(orders.branchId, actor.branchIds));
    }

    if (search) {
      const term = `%${search}%`;
      conditions.push(
        or(
          ilike(orders.orderNumber, term),
          ilike(customers.name, term),
          ilike(orderItems.productName, term),
        )!,
      );
    }

    const rows = await db
      .select({
        itemId: orderItems.id,
        orderId: orders.id,
        orderNumber: orders.orderNumber,
        customerName: customers.name,
        customerPhone: customers.phone,
        branchId: branches.id,
        branchName: branches.name,
        orderSource: orders.source,
        orderSourceDetails: orders.sourceDetails,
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
        designerUserId: orderItems.designerUserId,
        updatedAt: orderItems.updatedAt,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .innerJoin(branches, eq(orders.branchId, branches.id))
      .where(and(...conditions))
      .orderBy(desc(orderItems.updatedAt), desc(orderItems.id));

    if (!rows.length) {
      res.json([]);
      return;
    }

    const itemIds = rows.map((r) => r.itemId);
    const designerIds = [...new Set(rows.map((r) => r.designerUserId).filter((v): v is string => Boolean(v)))];

    const [designerRows, revisionRows, taskRows, attachmentRows, requestFileRows] = await Promise.all([
      designerIds.length
        ? db
            .select({
              id: appUsers.id,
              firstName: appUsers.firstName,
              lastName: appUsers.lastName,
              email: appUsers.email,
            })
            .from(appUsers)
            .where(inArray(appUsers.id, designerIds))
        : Promise.resolve([]),
      db
        .select({
          id: designRevisions.id,
          itemId: designRevisions.itemId,
          attachmentId: designRevisions.attachmentId,
          revisionNumber: designRevisions.revisionNumber,
          revisionKind: designRevisions.revisionKind,
          fileName: orderAttachments.fileName,
          objectPath: orderAttachments.objectPath,
          createdAt: designRevisions.createdAt,
        })
        .from(designRevisions)
        .innerJoin(orderAttachments, eq(designRevisions.attachmentId, orderAttachments.id))
        .where(inArray(designRevisions.itemId, itemIds))
        .orderBy(desc(designRevisions.revisionNumber)),
      db
        .select()
        .from(designerTasks)
        .where(inArray(designerTasks.itemId, itemIds))
        .orderBy(desc(designerTasks.createdAt), desc(designerTasks.id)),
      db
        .select()
        .from(orderAttachments)
        .where(inArray(orderAttachments.itemId, itemIds))
        .orderBy(asc(orderAttachments.createdAt), asc(orderAttachments.id)),
      db
        .select({ attachmentId: designerRequestFiles.attachmentId })
        .from(designerRequestFiles)
        .innerJoin(
          designerRequests,
          eq(designerRequestFiles.requestId, designerRequests.id),
        )
        .where(inArray(designerRequests.itemId, itemIds)),
    ]);

    const latestRevByItem = new Map<number, (typeof revisionRows)[number]>();
    for (const rev of revisionRows) {
      if (!latestRevByItem.has(rev.itemId)) latestRevByItem.set(rev.itemId, rev);
    }

    const latestRevIds = [...latestRevByItem.values()].map((r) => r.id);
    const excludedReferenceFileIds = new Set<number>();
    for (const revision of revisionRows) {
      if (revision.revisionKind !== "customer_original") {
        excludedReferenceFileIds.add(revision.attachmentId);
      }
    }
    for (const requestFile of requestFileRows) {
      excludedReferenceFileIds.add(requestFile.attachmentId);
    }
    const referenceFilesByItem = new Map<
      number,
      Array<{
        id: number;
        fileName: string;
        objectPath: string;
        contentType: string;
        fileSize: number;
        itemId: number | null;
        uploadedBy: string;
        createdAt: string;
      }>
    >();
    for (const attachment of attachmentRows) {
      if (!attachment.itemId || excludedReferenceFileIds.has(attachment.id)) continue;
      const files = referenceFilesByItem.get(attachment.itemId) ?? [];
      files.push({
        id: attachment.id,
        fileName: attachment.fileName,
        objectPath: attachment.objectPath,
        contentType: attachment.contentType,
        fileSize: attachment.fileSize,
        itemId: attachment.itemId,
        uploadedBy: attachment.uploadedBy,
        createdAt: attachment.createdAt.toISOString(),
      });
      referenceFilesByItem.set(attachment.itemId, files);
    }
    const approvalDecisions = latestRevIds.length
      ? await db
          .select({
            revisionId: designRevisionDecisions.revisionId,
            createdAt: designRevisionDecisions.createdAt,
          })
          .from(designRevisionDecisions)
          .where(
            and(
              inArray(designRevisionDecisions.revisionId, latestRevIds),
              eq(designRevisionDecisions.reviewerType, "management"),
              eq(designRevisionDecisions.outcome, "approved"),
            ),
          )
          .orderBy(desc(designRevisionDecisions.createdAt))
      : [];
    const approvedAtByRev = new Map<number, Date>();
    for (const d of approvalDecisions) {
      if (!approvedAtByRev.has(d.revisionId)) approvedAtByRev.set(d.revisionId, d.createdAt);
    }

    const designerMap = new Map(
      designerRows.map((u) => [
        u.id,
        [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email,
      ]),
    );
    const latestTaskByItem = new Map<number, (typeof taskRows)[number]>();
    for (const task of taskRows) {
      if (!latestTaskByItem.has(task.itemId)) latestTaskByItem.set(task.itemId, task);
    }

    res.json(
      rows.map((row) => {
        const rev = latestRevByItem.get(row.itemId) ?? null;
        const task = latestTaskByItem.get(row.itemId) ?? null;
        const completedAt = (rev ? approvedAtByRev.get(rev.id) : null) ?? row.updatedAt;
        return {
          itemId: row.itemId,
          orderId: row.orderId,
          orderNumber: row.orderNumber,
          customerName: row.customerName,
          customerPhone: row.customerPhone,
          branchId: row.branchId,
          branchName: row.branchName,
          orderSource: row.orderSource,
          orderSourceDetails: row.orderSourceDetails,
          productName: row.productName,
          quantity: Number(row.quantity),
          unit: row.unit,
          designStatus: row.designStatus,
          designRequired: row.designRequired,
          designType: row.designType,
          designBrief: row.designBrief,
          customerRequirements: row.customerRequirements,
          designInternalNotes: row.designInternalNotes,
          assignmentPriority: row.assignmentPriority,
          assignmentDueDate: row.assignmentDueDate,
          assignmentNotes: row.assignmentNotes,
          designerUserId: row.designerUserId,
          designerName: row.designerUserId ? designerMap.get(row.designerUserId) || "غير محدد" : "غير محدد",
          completedAt: completedAt.toISOString(),
          taskId: task?.id ?? null,
          taskStatus: task?.status ?? null,
          pausedFromStatus: task?.pausedFromStatus ?? null,
          referenceFiles: referenceFilesByItem.get(row.itemId) ?? [],
          latestRevision: rev
            ? {
                id: rev.id,
                revisionNumber: rev.revisionNumber,
                fileName: rev.fileName,
                objectPath: rev.objectPath,
                createdAt: rev.createdAt.toISOString(),
              }
            : null,
        };
      }),
    );
  },
);

export default router;
