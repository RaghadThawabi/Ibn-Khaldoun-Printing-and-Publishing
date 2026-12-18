import { createHash } from "node:crypto";
import { timingSafeEqual as cryptoTimingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import * as webpush from "web-push";
import type { Logger } from "pino";
import {
  appNotifications,
  db,
  pushDeliveryAttempts,
  pushNotificationOutbox,
  pushSubscriptions,
} from "@workspace/db";

const retryLimit = 8;
const pushTtlSeconds = 60 * 60;
const leaseMilliseconds = 120_000;

type NotificationLog = Pick<Logger, "warn">;
type NotificationValues = typeof appNotifications.$inferInsert;
type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    const host = url.hostname.toLowerCase();
    const allowedHost =
      host === "fcm.googleapis.com" ||
      host === "web.push.apple.com" ||
      host === "push.services.mozilla.com" ||
      host.endsWith(".push.services.mozilla.com");
    return (
      url.protocol === "https:" &&
      allowedHost &&
      !url.username &&
      !url.password &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function fingerprintPushEndpoint(endpoint: string): string {
  return createHash("sha256").update(endpoint).digest("hex");
}

export function hasValidPushConfiguration(): boolean {
  if (process.env.WEB_PUSH_ENABLED !== "true") return false;
  const publicKey = process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
  const privateKey = process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
  const subject = process.env.WEB_PUSH_VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) return false;
  if (!subject.startsWith("mailto:") && !subject.startsWith("https://")) {
    return false;
  }
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    return true;
  } catch {
    return false;
  }
}

export function getPushConfiguration() {
  const enabled = hasValidPushConfiguration();
  return {
    enabled,
    vapidPublicKey: enabled ? process.env.WEB_PUSH_VAPID_PUBLIC_KEY! : null,
  };
}

export async function enqueueNotificationPushOutboxSafely(
  notificationId: number,
  writeOutboxInSavepoint: () => Promise<unknown>,
  log: NotificationLog,
): Promise<void> {
  try {
    await writeOutboxInSavepoint();
  } catch {
    // The notification remains committed; a Push bookkeeping error must not
    // roll back its business transaction or expose notification content.
    log.warn(
      { notificationId },
      "Web Push outbox write failed; the in-app notification was preserved.",
    );
  }
}

export async function createNotificationWithPushOutbox(
  values: NotificationValues,
  log: NotificationLog,
) {
  return db.transaction((tx) =>
    createNotificationInTransaction(tx, values, log),
  );
}

export async function createNotificationInTransaction(
  tx: DatabaseTransaction,
  values: NotificationValues,
  log: NotificationLog,
) {
  const [notification] = await tx
    .insert(appNotifications)
    .values(values)
    .returning();
  await enqueueNotificationPushOutboxSafely(
    notification.id,
    () =>
      tx.transaction(async (savepoint) => {
        await savepoint
          .insert(pushNotificationOutbox)
          .values({
            notificationId: notification.id,
            recipientUserId: notification.recipientUserId,
          })
          .onConflictDoNothing({
            target: pushNotificationOutbox.notificationId,
          });
      }),
    log,
  );
  return notification;
}

export function dispatchNotificationPushBestEffort(
  notificationId: number,
  log: NotificationLog,
): void {
  void dispatchNotificationPush(notificationId, log).catch(() => {
    log.warn(
      { notificationId },
      "Web Push dispatch failed; the in-app notification remains available.",
    );
  });
}

function errorStatusCode(error: unknown): number | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
  ) {
    return error.statusCode;
  }
  return null;
}

function retryDelay(attemptCount: number): number {
  return Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, attemptCount - 1));
}

async function claimOutboxJob(jobId: number) {
  const now = new Date();
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(pushNotificationOutbox)
      .where(
        and(
          eq(pushNotificationOutbox.id, jobId),
          or(
            and(
              inArray(pushNotificationOutbox.status, ["pending", "retry"]),
              lte(pushNotificationOutbox.availableAt, now),
            ),
            and(
              eq(pushNotificationOutbox.status, "processing"),
              lte(pushNotificationOutbox.leaseUntil, now),
            ),
          ),
        ),
      )
      .for("update", { skipLocked: true })
      .limit(1);
    if (!job) return null;
    const [claimed] = await tx
      .update(pushNotificationOutbox)
      .set({
        status: "processing",
        attemptCount: sql`${pushNotificationOutbox.attemptCount} + 1`,
        leaseUntil: new Date(now.getTime() + leaseMilliseconds),
        updatedAt: now,
      })
      .where(eq(pushNotificationOutbox.id, job.id))
      .returning();
    return claimed ?? null;
  });
}

async function markDeliveryFailure(
  attemptId: number,
  statusCode: number | null,
  attemptCount: number,
  now: Date,
) {
  const permanent =
    statusCode !== null &&
    statusCode >= 400 &&
    statusCode < 500 &&
    statusCode !== 408 &&
    statusCode !== 429;
  const terminal = permanent || attemptCount >= retryLimit;
  const nextAttemptAt = new Date(now.getTime() + retryDelay(attemptCount));
  const code =
    statusCode === null
      ? "network_error"
      : statusCode === 404 || statusCode === 410
        ? "subscription_expired"
        : `http_${statusCode}`;
  await db
    .update(pushDeliveryAttempts)
    .set({
      status:
        statusCode === 404 || statusCode === 410
          ? "expired"
          : terminal
            ? "failed"
            : "retry",
      attemptCount,
      availableAt: nextAttemptAt,
      leaseUntil: null,
      lastStatusCode: statusCode,
      lastFailureCode: code,
      updatedAt: now,
    })
    .where(eq(pushDeliveryAttempts.id, attemptId));
  return { permanent, expired: statusCode === 404 || statusCode === 410, terminal };
}

async function sendOneSubscription(
  notificationId: number,
  subscription: typeof pushSubscriptions.$inferSelect,
  log: NotificationLog,
) {
  await db
    .insert(pushDeliveryAttempts)
    .values({ notificationId, subscriptionId: subscription.id })
    .onConflictDoNothing({
      target: [
        pushDeliveryAttempts.notificationId,
        pushDeliveryAttempts.subscriptionId,
      ],
    });

  const [existing] = await db
    .select()
    .from(pushDeliveryAttempts)
    .where(
      and(
        eq(pushDeliveryAttempts.notificationId, notificationId),
        eq(pushDeliveryAttempts.subscriptionId, subscription.id),
      ),
    )
    .limit(1);
  if (
    !existing ||
    ["delivered", "expired", "failed"].includes(existing.status) ||
    existing.availableAt > new Date()
  ) {
    return;
  }

  const now = new Date();
  const nextAttemptCount = existing.attemptCount + 1;
  const [attempt] = await db
    .update(pushDeliveryAttempts)
    .set({
      status: "processing",
      attemptCount: nextAttemptCount,
      leaseUntil: new Date(now.getTime() + leaseMilliseconds),
      updatedAt: now,
    })
    .where(
      and(
        eq(pushDeliveryAttempts.id, existing.id),
        or(
          inArray(pushDeliveryAttempts.status, ["pending", "retry"]),
          and(
            eq(pushDeliveryAttempts.status, "processing"),
            lte(pushDeliveryAttempts.leaseUntil, now),
          ),
        ),
      ),
    )
    .returning({ id: pushDeliveryAttempts.id });
  if (!attempt) return;

  const config = getPushConfiguration();
  if (!config.enabled) return;

  try {
    await webpush.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth,
        },
      },
      JSON.stringify({
        notificationId,
        url: `/dashboard?pushNotificationId=${notificationId}`,
      }),
      { TTL: pushTtlSeconds, urgency: "high" },
    );
    await db
      .update(pushDeliveryAttempts)
      .set({
        status: "delivered",
        deliveredAt: new Date(),
        leaseUntil: null,
        lastStatusCode: 201,
        lastFailureCode: null,
        updatedAt: new Date(),
      })
      .where(eq(pushDeliveryAttempts.id, attempt.id));
  } catch (error) {
    const statusCode = errorStatusCode(error);
    const failure = await markDeliveryFailure(
      attempt.id,
      statusCode,
      nextAttemptCount,
      new Date(),
    );
    if (failure.expired) {
      const revokedAt = new Date();
      await db
        .update(pushSubscriptions)
        .set({
          endpoint: "",
          p256dh: "",
          auth: "",
          revokedAt,
          updatedAt: revokedAt,
        })
        .where(eq(pushSubscriptions.id, subscription.id));
    }
    log.warn(
      { notificationId, statusCode, failureCode: statusCode ? `http_${statusCode}` : "network_error" },
      "Web Push delivery failed.",
    );
  }
}

async function finishOutboxJob(jobId: number, notificationId: number) {
  const now = new Date();
  const outstanding = await db
    .select({
      availableAt: pushDeliveryAttempts.availableAt,
      leaseUntil: pushDeliveryAttempts.leaseUntil,
      status: pushDeliveryAttempts.status,
    })
    .from(pushDeliveryAttempts)
    .where(
      and(
        eq(pushDeliveryAttempts.notificationId, notificationId),
        inArray(pushDeliveryAttempts.status, ["pending", "retry", "processing"]),
      ),
    );
  if (outstanding.length) {
    const dueTimes = outstanding.map((row) =>
      row.status === "processing" &&
      row.leaseUntil !== null &&
      row.leaseUntil > now
        ? row.leaseUntil
        : row.availableAt,
    );
    const availableAt = dueTimes.reduce(
      (earliest, candidate) =>
        candidate < earliest ? candidate : earliest,
      dueTimes[0],
    );
    await db
      .update(pushNotificationOutbox)
      .set({
        status: "retry",
        availableAt,
        leaseUntil: null,
        updatedAt: now,
      })
      .where(eq(pushNotificationOutbox.id, jobId));
    return;
  }
  await db
    .update(pushNotificationOutbox)
    .set({
      status: "completed",
      completedAt: now,
      leaseUntil: null,
      lastFailureCode: null,
      updatedAt: now,
    })
    .where(eq(pushNotificationOutbox.id, jobId));
}

export async function dispatchNotificationPush(
  notificationId: number,
  log: NotificationLog,
): Promise<void> {
  if (!hasValidPushConfiguration()) return;
  const [job] = await db
    .select({ id: pushNotificationOutbox.id })
    .from(pushNotificationOutbox)
    .where(eq(pushNotificationOutbox.notificationId, notificationId))
    .limit(1);
  if (!job) return;
  const claimed = await claimOutboxJob(job.id);
  if (!claimed) return;

  try {
    const [notification] = await db
      .select()
      .from(appNotifications)
      .where(eq(appNotifications.id, notificationId))
      .limit(1);
    if (
      !notification ||
      notification.recipientUserId !== claimed.recipientUserId
    ) {
      await db
        .update(pushNotificationOutbox)
        .set({
          status: "failed",
          completedAt: new Date(),
          leaseUntil: null,
          lastFailureCode: "notification_recipient_mismatch",
          updatedAt: new Date(),
        })
        .where(eq(pushNotificationOutbox.id, claimed.id));
      log.warn(
        { notificationId },
        "Web Push outbox recipient did not match its notification.",
      );
      return;
    }

    const subscriptions = await db
      .select()
      .from(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.userId, notification.recipientUserId),
          isNull(pushSubscriptions.revokedAt),
          lte(pushSubscriptions.createdAt, notification.createdAt),
        ),
      );
    for (const subscription of subscriptions) {
      await sendOneSubscription(notification.id, subscription, log);
    }
    await finishOutboxJob(claimed.id, notificationId);
  } catch {
    const now = new Date();
    await db
      .update(pushNotificationOutbox)
      .set({
        status:
          claimed.attemptCount >= retryLimit ? "failed" : "retry",
        availableAt: new Date(
          now.getTime() + retryDelay(claimed.attemptCount),
        ),
        leaseUntil: null,
        lastFailureCode: "dispatch_error",
        updatedAt: now,
        completedAt: claimed.attemptCount >= retryLimit ? now : null,
      })
      .where(eq(pushNotificationOutbox.id, claimed.id));
    log.warn({ notificationId }, "Web Push dispatch could not be completed.");
  }
}

export async function drainNotificationPushOutbox(
  log: NotificationLog,
  limit = 25,
): Promise<{ configured: boolean; examined: number }> {
  if (!hasValidPushConfiguration()) {
    return { configured: false, examined: 0 };
  }
  const now = new Date();
  const due = await db
    .select({ id: pushNotificationOutbox.id })
    .from(pushNotificationOutbox)
    .where(
      and(
        inArray(pushNotificationOutbox.status, ["pending", "retry", "processing"]),
        or(
          inArray(pushNotificationOutbox.status, ["pending", "retry"]),
          lte(pushNotificationOutbox.leaseUntil, now),
        ),
        lte(pushNotificationOutbox.availableAt, now),
      ),
    )
    .orderBy(pushNotificationOutbox.createdAt)
    .limit(Math.max(1, Math.min(100, Math.trunc(limit))));
  for (const row of due) {
    await dispatchNotificationPush(row.id, log);
  }
  return { configured: true, examined: due.length };
}

export function sameOriginRequest(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    const isSecureOrigin =
      parsed.protocol === "https:" ||
      (parsed.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname));
    return isSecureOrigin && parsed.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function matchesBearerSecret(
  authorization: string | undefined,
  expectedSecret: string | undefined,
): boolean {
  if (!authorization || !expectedSecret) return false;
  const [scheme, token, extra] = authorization.split(" ");
  if (scheme !== "Bearer" || !token || extra) return false;
  const supplied = Buffer.from(token);
  const expected = Buffer.from(expectedSecret);
  return (
    supplied.length === expected.length &&
    cryptoTimingSafeEqual(supplied, expected)
  );
}
