import { index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar, type AnyPgColumn } from "drizzle-orm/pg-core";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export function createPushTables(
  appUserId: AnyPgColumn,
  appNotificationId: AnyPgColumn,
) {
  const pushSubscriptions = pgTable(
    "push_subscriptions",
    {
      id: serial("id").primaryKey(),
      userId: text("user_id")
        .notNull()
        .references(() => appUserId, { onDelete: "cascade" }),
      endpoint: text("endpoint").notNull(),
      endpointHash: varchar("endpoint_hash", { length: 64 }).notNull(),
      p256dh: text("p256dh").notNull(),
      auth: text("auth").notNull(),
      createdAt: createdAt(),
      updatedAt: updatedAt(),
      revokedAt: timestamp("revoked_at", { withTimezone: true }),
    },
    (table) => [
      uniqueIndex("push_subscriptions_endpoint_hash_uq").on(table.endpointHash),
      index("push_subscriptions_user_active_idx").on(table.userId, table.revokedAt),
    ],
  );

  const pushNotificationOutbox = pgTable(
    "push_notification_outbox",
    {
      id: serial("id").primaryKey(),
      notificationId: integer("notification_id")
        .notNull()
        .references(() => appNotificationId, { onDelete: "cascade" }),
      recipientUserId: text("recipient_user_id")
        .notNull()
        .references(() => appUserId, { onDelete: "cascade" }),
      status: varchar("status", { length: 24 }).notNull().default("pending"),
      attemptCount: integer("attempt_count").notNull().default(0),
      availableAt: timestamp("available_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      leaseUntil: timestamp("lease_until", { withTimezone: true }),
      lastFailureCode: varchar("last_failure_code", { length: 80 }),
      createdAt: createdAt(),
      updatedAt: updatedAt(),
      completedAt: timestamp("completed_at", { withTimezone: true }),
    },
    (table) => [
      uniqueIndex("push_notification_outbox_notification_uq").on(table.notificationId),
      index("push_notification_outbox_due_idx").on(table.status, table.availableAt),
    ],
  );

  const pushDeliveryAttempts = pgTable(
    "push_delivery_attempts",
    {
      id: serial("id").primaryKey(),
      notificationId: integer("notification_id")
        .notNull()
        .references(() => appNotificationId, { onDelete: "cascade" }),
      subscriptionId: integer("subscription_id")
        .notNull()
        .references(() => pushSubscriptions.id, { onDelete: "cascade" }),
      status: varchar("status", { length: 24 }).notNull().default("pending"),
      attemptCount: integer("attempt_count").notNull().default(0),
      availableAt: timestamp("available_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      leaseUntil: timestamp("lease_until", { withTimezone: true }),
      lastStatusCode: integer("last_status_code"),
      lastFailureCode: varchar("last_failure_code", { length: 80 }),
      createdAt: createdAt(),
      updatedAt: updatedAt(),
      deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    },
    (table) => [
      uniqueIndex("push_delivery_attempts_notification_subscription_uq").on(
        table.notificationId,
        table.subscriptionId,
      ),
      index("push_delivery_attempts_due_idx").on(table.status, table.availableAt),
    ],
  );

  return { pushSubscriptions, pushNotificationOutbox, pushDeliveryAttempts };
}
