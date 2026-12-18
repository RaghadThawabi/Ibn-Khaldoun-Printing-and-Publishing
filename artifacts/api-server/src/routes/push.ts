import { and, eq, sql } from "drizzle-orm";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  CheckPushSubscriptionBody,
  CheckPushSubscriptionResponse,
  CreatePushSubscriptionBody,
  CreatePushSubscriptionResponse,
  DeletePushSubscriptionParams,
  DeletePushSubscriptionResponse,
  DrainPushOutboxResponse,
  GetPushConfigResponse,
} from "@workspace/api-zod";
import {
  db,
  pushDeliveryAttempts,
  pushSubscriptions,
} from "@workspace/db";
import { requireAppUser } from "../lib/auth";
import {
  drainNotificationPushOutbox,
  fingerprintPushEndpoint,
  getPushConfiguration,
  isAllowedPushEndpoint,
  matchesBearerSecret,
  sameOriginRequest,
} from "../lib/notificationPush";

const router: IRouter = Router();

function requireSameOrigin(req: Request, res: Response): boolean {
  if (sameOriginRequest(req.get("origin"), req.get("host"))) return true;
  res.status(403).json({ error: "Cross-origin push subscription requests are not allowed." });
  return false;
}

router.get("/push/config", requireAppUser, (req, res): void => {
  res.json(GetPushConfigResponse.parse(getPushConfiguration()));
});

router.post(
  "/push/subscriptions/status",
  requireAppUser,
  async (req, res): Promise<void> => {
    if (!requireSameOrigin(req, res)) return;
    const parsed = CheckPushSubscriptionBody.safeParse(req.body);
    if (!parsed.success || !isAllowedPushEndpoint(parsed.data?.endpoint ?? "")) {
      res.status(400).json({ error: "The browser push endpoint is invalid or unsupported." });
      return;
    }
    const endpointHash = fingerprintPushEndpoint(parsed.data.endpoint);
    const [subscription] = await db
      .select({
        id: pushSubscriptions.id,
        revokedAt: pushSubscriptions.revokedAt,
      })
      .from(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.endpointHash, endpointHash),
          eq(pushSubscriptions.userId, req.appUser!.id),
        ),
      )
      .limit(1);
    res.json(
      CheckPushSubscriptionResponse.parse({
        subscribed: Boolean(subscription && !subscription.revokedAt),
        subscriptionId:
          subscription && !subscription.revokedAt ? subscription.id : null,
        expired: Boolean(subscription?.revokedAt),
      }),
    );
  },
);

router.post(
  "/push/subscriptions",
  requireAppUser,
  async (req, res): Promise<void> => {
    if (!requireSameOrigin(req, res)) return;
    const parsed = CreatePushSubscriptionBody.safeParse(req.body);
    if (!parsed.success || !isAllowedPushEndpoint(parsed.data?.endpoint ?? "")) {
      res.status(400).json({ error: "The browser push endpoint is invalid or unsupported." });
      return;
    }
    if (!getPushConfiguration().enabled) {
      res.status(503).json({ error: "Browser push is not configured in this environment." });
      return;
    }

    const endpoint = parsed.data.endpoint;
    const endpointHash = fingerprintPushEndpoint(endpoint);
    const now = new Date();
    const subscription = await db.transaction(async (tx) => {
      // Serialize ownership changes for this endpoint without persisting or logging it elsewhere.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${endpointHash}))`);
      const [existing] = await tx
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.endpointHash, endpointHash))
        .for("update")
        .limit(1);
      if (existing) {
        const resetDeliveryHistory =
          existing.userId !== req.appUser!.id || existing.revokedAt !== null;
        if (resetDeliveryHistory) {
          await tx
            .delete(pushDeliveryAttempts)
            .where(eq(pushDeliveryAttempts.subscriptionId, existing.id));
        }
        const [updated] = await tx
          .update(pushSubscriptions)
          .set({
            userId: req.appUser!.id,
            endpoint,
            endpointHash,
            p256dh: parsed.data.keys.p256dh,
            auth: parsed.data.keys.auth,
            revokedAt: null,
            updatedAt: now,
            ...(resetDeliveryHistory ? { createdAt: now } : {}),
          })
          .where(eq(pushSubscriptions.id, existing.id))
          .returning({ id: pushSubscriptions.id, createdAt: pushSubscriptions.createdAt });
        return updated;
      }
      const [created] = await tx
        .insert(pushSubscriptions)
        .values({
          userId: req.appUser!.id,
          endpoint,
          endpointHash,
          p256dh: parsed.data.keys.p256dh,
          auth: parsed.data.keys.auth,
        })
        .returning({ id: pushSubscriptions.id, createdAt: pushSubscriptions.createdAt });
      return created;
    });
    res.status(201).json(CreatePushSubscriptionResponse.parse(subscription));
  },
);

router.delete(
  "/push/subscriptions/:subscriptionId",
  requireAppUser,
  async (req, res): Promise<void> => {
    if (!requireSameOrigin(req, res)) return;
    const params = DeletePushSubscriptionParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [deleted] = await db
      .delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.id, params.data.subscriptionId),
          eq(pushSubscriptions.userId, req.appUser!.id),
        ),
      )
      .returning({ id: pushSubscriptions.id });
    if (!deleted) {
      res.status(404).json({ error: "Subscription not found for this user." });
      return;
    }
    res.json(DeletePushSubscriptionResponse.parse({ deleted: true }));
  },
);

router.post("/push/outbox/drain", async (req, res): Promise<void> => {
  const expectedToken = process.env.WEB_PUSH_DRAIN_TOKEN;
  if (!expectedToken) {
    res.status(503).json({ error: "The push outbox drain token is not configured." });
    return;
  }
  if (!matchesBearerSecret(req.get("authorization"), expectedToken)) {
    res.status(401).json({ error: "A valid push outbox drain token is required." });
    return;
  }
  const result = await drainNotificationPushOutbox(req.log);
  res.json(DrainPushOutboxResponse.parse(result));
});

export default router;
