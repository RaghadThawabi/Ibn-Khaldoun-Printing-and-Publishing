import { Readable } from "node:stream";
import { and, desc, eq, isNull } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  AddOrderAttachmentBody,
  AddOrderAttachmentParams,
  AddOrderAttachmentResponse,
  GetPrivateStorageObjectParams,
  RequestUploadUrlBody,
  RequestUploadUrlResponse,
} from "@workspace/api-zod";
import {
  db,
  designRevisionDecisions,
  designRevisions,
  orderAttachments,
  orderActivity,
  orderItems,
  orders,
  plateItems,
  plates,
} from "@workspace/db";
import { canAccessBranch, requireAppUser } from "../lib/auth";
import { orderForUser, toIso } from "../lib/orderData";
import { hasRequiredApprovalsForSorting } from "../lib/prepressRules";
import {
  ObjectNotFoundError,
  ObjectStorageService,
} from "../lib/objectStorage";

const router: IRouter = Router();
const storage = new ObjectStorageService();
const maxUploadSize = 25 * 1024 * 1024;

function describeStorageError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : "";
  if (/errorcode:\s*401/i.test(message)) {
    return "رفض التخزين الخاص تفويض إنشاء رابط الرفع (HTTP 401). يحدث هذا عادةً في المشاريع المنسوخة (Remix) عندما تشير إعدادات التخزين إلى حاوية (Bucket) تابعة للمشروع الأصلي؛ يرجى إنشاء حاوية App Storage خاصة بهذا المشروع وتحديث إعدادات التخزين.";
  }
  if (/PRIVATE_OBJECT_DIR not set|PUBLIC_OBJECT_SEARCH_PATHS not set/i.test(message)) {
    return "إعدادات مجلد التخزين الخاص (PRIVATE_OBJECT_DIR) غير مهيأة في هذا المشروع.";
  }
  const statusMatch = message.match(/errorcode:\s*(\d{3})/i);
  if (statusMatch) {
    return `${fallback} (HTTP ${statusMatch[1]})`;
  }
  return fallback;
}

router.post(
  "/storage/uploads/request-url",
  requireAppUser,
  async (req, res): Promise<void> => {
    const parsed = RequestUploadUrlBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const { orderId, itemId, name, size, contentType } = parsed.data;
    if (size > maxUploadSize) {
      res.status(413).json({ error: "Each attachment must be 25 MB or smaller." });
      return;
    }
    const order = await orderForUser(orderId, req.appUser!);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    if (order.statusOverride === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; uploads are disabled." });
      return;
    }
    if (itemId !== undefined && itemId !== null) {
      const [item] = await db
        .select({
          id: orderItems.id,
          designerUserId: orderItems.designerUserId,
          status: orderItems.status,
        })
        .from(orderItems)
        .where(and(eq(orderItems.id, itemId), eq(orderItems.orderId, orderId)))
        .limit(1);
      if (!item) {
        res.status(400).json({ error: "Choose a product from this order." });
        return;
      }
      if (req.appUser!.role === "designer" && item.designerUserId !== req.appUser!.id) {
        res.status(404).json({ error: "Order item not found." });
        return;
      }
      if (item.status === "cancelled") {
        res.status(409).json({ error: "This product is cancelled; uploads are disabled." });
        return;
      }
    } else if (req.appUser!.role === "designer") {
      res.status(400).json({ error: "Designers must attach files to an assigned item." });
      return;
    }
    try {
      const uploadURL = await storage.getObjectEntityUploadURL();
      const objectPath = storage.normalizeObjectEntityPath(uploadURL);
      res.json(
        RequestUploadUrlResponse.parse({
          uploadURL,
          objectPath,
          metadata: { orderId, itemId: itemId ?? null, name, size, contentType },
        }),
      );
    } catch (error) {
      req.log.error({ err: error }, "Could not create a private file upload URL");
      res.status(503).json({
        error: describeStorageError(
          error,
          "تعذّر إنشاء رابط الرفع للتخزين الخاص مؤقتاً.",
        ),
      });
    }
  },
);

router.post(
  "/orders/:orderId/attachments",
  requireAppUser,
  async (req, res): Promise<void> => {
    const params = AddOrderAttachmentParams.safeParse(req.params);
    const parsed = AddOrderAttachmentBody.safeParse(req.body);
    if (!params.success || !parsed.success) {
      res.status(400).json({ error: "Enter valid attachment details." });
      return;
    }
    const order = await orderForUser(params.data.orderId, req.appUser!);
    if (!order) {
      res.status(404).json({ error: "Order not found." });
      return;
    }
    if (order.statusOverride === "cancelled") {
      res.status(409).json({ error: "This order is cancelled; uploads are disabled." });
      return;
    }
    const input = parsed.data;
    if (!input.objectPath.startsWith("/objects/uploads/")) {
      res.status(400).json({ error: "The attachment path is not valid." });
      return;
    }
    if (input.fileSize > maxUploadSize) {
      res.status(413).json({ error: "Each attachment must be 25 MB or smaller." });
      return;
    }
    if (input.itemId !== undefined && input.itemId !== null) {
      const [item] = await db
        .select({
          id: orderItems.id,
          designerUserId: orderItems.designerUserId,
          status: orderItems.status,
        })
        .from(orderItems)
        .where(
          and(
            eq(orderItems.id, input.itemId),
            eq(orderItems.orderId, params.data.orderId),
          ),
        )
        .limit(1);
      if (!item) {
        res.status(400).json({ error: "Choose a product from this order." });
        return;
      }
      if (req.appUser!.role === "designer" && item.designerUserId !== req.appUser!.id) {
        res.status(404).json({ error: "Order item not found." });
        return;
      }
      if (item.status === "cancelled") {
        res.status(409).json({ error: "This product is cancelled; uploads are disabled." });
        return;
      }
    } else if (req.appUser!.role === "designer") {
      res.status(400).json({ error: "Designers must attach files to an assigned item." });
      return;
    }
    try {
      const object = await storage.getObjectEntityFile(input.objectPath);
      const [metadata] = await object.getMetadata();
      if (Number(metadata.size) !== input.fileSize) {
        res.status(400).json({ error: "The uploaded file size does not match." });
        return;
      }
      if (
        metadata.contentType &&
        metadata.contentType !== input.contentType &&
        input.contentType !== "application/octet-stream"
      ) {
        res.status(400).json({ error: "The uploaded file type does not match." });
        return;
      }
      const result = await db.transaction(async (tx) => {
        const [lockedOrder] = await tx
          .select({ statusOverride: orders.statusOverride })
          .from(orders)
          .where(eq(orders.id, order.id))
          .for("update");
        if (!lockedOrder || lockedOrder.statusOverride === "cancelled") {
          return { kind: "order_cancelled" as const };
        }
        const [attachment] = await tx
          .insert(orderAttachments)
          .values({
            orderId: order.id,
            itemId: input.itemId ?? null,
            fileName: input.fileName.trim(),
            objectPath: input.objectPath,
            contentType: input.contentType,
            fileSize: input.fileSize,
            uploadedBy: req.appUser!.id,
          })
          .returning();
        await tx.insert(orderActivity).values({
          orderId: order.id,
          actorUserId: req.appUser!.id,
          action: "attachment_added",
          summary: `تم إرفاق الملف: ${attachment.fileName}`,
        });
        return { kind: "added" as const, attachment };
      });
      if (result.kind === "order_cancelled") {
        res.status(409).json({ error: "This order is cancelled; uploads are disabled." });
        return;
      }
      const { attachment } = result;
      res.status(201).json(
        AddOrderAttachmentResponse.parse({
          ...attachment,
          createdAt: toIso(attachment.createdAt),
        }),
      );
    } catch (error) {
      if (error instanceof ObjectNotFoundError) {
        res.status(400).json({ error: "لم يُعثر على الملف المرفوع في التخزين؛ يرجى إعادة رفع الملف والمحاولة مرة أخرى." });
        return;
      }
      if ((error as { code?: string }).code === "23505") {
        res.status(409).json({ error: "هذا الملف مرفق بالفعل بهذا الطلب." });
        return;
      }
      req.log.error({ err: error }, "Could not save order attachment metadata");
      res.status(503).json({
        error: "تعذّر حفظ بيانات المرفق في التخزين الخاص. يرجى المحاولة مرة أخرى.",
      });
    }
  },
);

router.get(
  "/storage/objects/*objectPath",
  requireAppUser,
  async (req, res): Promise<void> => {
    const raw = req.params.objectPath;
    const key = Array.isArray(raw) ? raw.join("/") : raw;
    const parsed = GetPrivateStorageObjectParams.safeParse({ objectPath: key });
    if (!parsed.success || !key.startsWith("uploads/")) {
      res.status(404).json({ error: "File not found." });
      return;
    }
    const objectPath = `/objects/${parsed.data.objectPath}`;
    const [attachment] = await db
      .select()
      .from(orderAttachments)
      .where(eq(orderAttachments.objectPath, objectPath))
      .limit(1);
    let designerHasPrepressAccess = false;
    if (attachment && req.appUser!.role === "designer" && attachment.itemId) {
      const [assignedItem] = await db
        .select({
          id: orderItems.id,
          designerUserId: orderItems.designerUserId,
          requiresSorting: orderItems.requiresSorting,
          designType: orderItems.designType,
        })
        .from(orderItems)
        .where(eq(orderItems.id, attachment.itemId))
        .limit(1);
      if (assignedItem?.designerUserId === req.appUser!.id) {
        designerHasPrepressAccess = true;
      } else if (assignedItem?.requiresSorting) {
        // Allow branch-scoped designers to download the approved design file
        // from the Ready-to-Sort Design Library or an active plate.
        const [activePlateLink] = await db
          .select({ branchId: plates.branchId })
          .from(plateItems)
          .innerJoin(plates, eq(plateItems.plateId, plates.id))
          .where(and(eq(plateItems.attachmentId, attachment.id), isNull(plateItems.removedAt)))
          .limit(1);
        if (activePlateLink && canAccessBranch(req.appUser!, activePlateLink.branchId)) {
          designerHasPrepressAccess = true;
        } else {
          const [latestRev] = await db
            .select({ id: designRevisions.id, attachmentId: designRevisions.attachmentId })
            .from(designRevisions)
            .where(eq(designRevisions.itemId, assignedItem.id))
            .orderBy(desc(designRevisions.revisionNumber))
            .limit(1);
          if (latestRev && latestRev.attachmentId === attachment.id) {
            const decisions = await db
              .select({
                id: designRevisionDecisions.id,
                revisionId: designRevisionDecisions.revisionId,
                reviewerType: designRevisionDecisions.reviewerType,
                outcome: designRevisionDecisions.outcome,
                createdAt: designRevisionDecisions.createdAt,
              })
              .from(designRevisionDecisions)
              .where(eq(designRevisionDecisions.revisionId, latestRev.id))
              .orderBy(designRevisionDecisions.createdAt, designRevisionDecisions.id);
            if (
              hasRequiredApprovalsForSorting(
                latestRev.id,
                decisions,
                assignedItem.designType === "ready_to_print",
              )
            ) {
              designerHasPrepressAccess = true;
            }
          }
        }
      }
    }
    if (
      !attachment ||
      !(await orderForUser(attachment.orderId, req.appUser!)) ||
      (req.appUser!.role === "designer" && !designerHasPrepressAccess)
    ) {
      res.status(404).json({ error: "File not found." });
      return;
    }
    try {
      const object = await storage.getObjectEntityFile(objectPath);
      const response = await storage.downloadObject(object, 0);
      res.status(response.status);
      response.headers.forEach((value, name) => res.setHeader(name, value));
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
      );
      if (response.body) {
        Readable.fromWeb(response.body as ReadableStream<Uint8Array>).pipe(res);
      } else {
        res.end();
      }
    } catch (error) {
      if (error instanceof ObjectNotFoundError) {
        res.status(404).json({ error: "File not found." });
        return;
      }
      req.log.error({ err: error }, "Could not read a private order attachment");
      res.status(503).json({ error: "File download is temporarily unavailable." });
    }
  },
);

export default router;
