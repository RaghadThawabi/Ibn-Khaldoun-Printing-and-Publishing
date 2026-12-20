import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, mock, test } from "node:test";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error("Set TEST_DATABASE_URL to an empty, local PostgreSQL database ending in _test.");
}

const testDatabase = new URL(testDatabaseUrl);
const currentDatabase = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : null;
const localHosts = new Set(["127.0.0.1", "localhost", "::1"]);
const databaseName = decodeURIComponent(testDatabase.pathname.replace(/^\//, ""));
if (
  !localHosts.has(testDatabase.hostname) ||
  !databaseName.endsWith("_test") ||
  (currentDatabase &&
    currentDatabase.hostname === testDatabase.hostname &&
    currentDatabase.port === testDatabase.port &&
    currentDatabase.pathname === testDatabase.pathname)
) {
  throw new Error("API tests only run against a separate local database whose name ends in _test.");
}

// Point the database package at the explicitly supplied local test database
// before importing any API route or database module.
process.env.DATABASE_URL = testDatabaseUrl;
process.env.NODE_ENV = "test";

const storedObjects = new Map();
const clerkBannedUserIds = new Set();

class TestObjectNotFoundError extends Error {}

class TestObjectStorageService {
  async getObjectEntityUploadURL() {
    const objectId = randomUUID();
    const path = `/objects/uploads/${objectId}`;
    storedObjects.set(path, {
      bytes: Buffer.from("test-only upload"),
      contentType: "application/pdf",
      async getMetadata() {
        return [{ size: this.bytes.length, contentType: this.contentType }];
      },
    });
    return `https://storage.test.invalid${path}`;
  }

  normalizeObjectEntityPath(rawPath) {
    if (rawPath.startsWith("https://storage.test.invalid/")) {
      return new URL(rawPath).pathname;
    }
    return rawPath;
  }

  async getObjectEntityFile(path) {
    const object = storedObjects.get(path);
    if (!object) throw new TestObjectNotFoundError();
    return object;
  }

  async downloadObject(object) {
    return new Response(object.bytes, {
      headers: {
        "Content-Type": object.contentType,
        "Content-Length": String(object.bytes.length),
      },
    });
  }
}

// The test identity header supplies a Clerk user ID only to this test process.
// Production requireAppUser/requireRoles and the database-backed permission
// checks remain real; no app route or authorization code is replaced.
mock.module("@clerk/express", {
  exports: {
    getAuth: (request) => ({ userId: request.get("x-test-clerk-user") || null }),
    clerkClient: {
      users: {
        getUser: async () => { throw new Error("Unexpected Clerk lookup in API tests."); },
        banUser: async (userId) => {
          clerkBannedUserIds.add(userId);
          return { id: userId, banned: true };
        },
        unbanUser: async (userId) => {
          clerkBannedUserIds.delete(userId);
          return { id: userId, banned: false };
        },
      },
    },
  },
});

const schema = await import("@workspace/db/schema");
const requireFromDbPackage = createRequire(new URL("../../../../lib/db/package.json", import.meta.url));
const postgres = requireFromDbPackage("pg");
const { drizzle } = await import("drizzle-orm/node-postgres");
const pool = new postgres.Pool({ connectionString: testDatabaseUrl });
const db = drizzle(pool, { schema });

mock.module("@workspace/db", {
  exports: { ...schema, db, pool },
});
let pushProviderSend = async () => ({ statusCode: 201 });
mock.module("web-push", {
  exports: {
    setVapidDetails() {},
    sendNotification(subscription, payload, options) {
      return pushProviderSend(subscription, payload, options);
    },
  },
});
const {
  createNotificationWithPushOutbox,
  dispatchNotificationPush,
} = await import("./notificationPush.ts");
mock.module(import.meta.resolve("./objectStorage.ts"), {
  exports: {
    ObjectNotFoundError: TestObjectNotFoundError,
    ObjectStorageService: TestObjectStorageService,
  },
});

let baseUrl;
let server;

before(async () => {
  const [existingUser] = await db.select({ id: schema.appUsers.id }).from(schema.appUsers).limit(1);
  const [existingOrder] = await db.select({ id: schema.orders.id }).from(schema.orders).limit(1);
  const [existingBranch] = await db.select({ id: schema.branches.id }).from(schema.branches).limit(1);
  if (existingUser || existingOrder || existingBranch) {
    throw new Error("TEST_DATABASE_URL must point to an empty, disposable test database.");
  }

  const express = (await import("express")).default;
  const [projectBoardRouter, ordersRouter, orderItemsRouter, designerTasksRouter, workflowRouter, storageRouter, pushRouter, usersRouter] =
    await Promise.all([
      import("../routes/project-board.ts"),
      import("../routes/orders.ts"),
      import("../routes/order-items.ts"),
      import("../routes/designer-tasks.ts"),
      import("../routes/designer-workflow.ts"),
      import("../routes/storage.ts"),
      import("../routes/push.ts"),
      import("../routes/users.ts"),
    ]);

  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.log = { error() {}, warn() {} };
    next();
  });
  app.use(
    "/api",
    projectBoardRouter.default,
    usersRouter.default,
    ordersRouter.default,
    orderItemsRouter.default,
    designerTasksRouter.default,
    workflowRouter.default,
    storageRouter.default,
    pushRouter.default,
  );

  server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
  if (pool) await pool.end();
});

async function request(userId, method, path, body, extraHeaders = {}) {
  const headers = { origin: new URL(baseUrl).origin, ...extraHeaders };
  if (userId) headers["x-test-clerk-user"] = userId;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data };
}

async function createFixture() {
  const prefix = `api-test-${randomUUID().slice(0, 8)}`;
  const [branchA, branchB] = await db
    .insert(schema.branches)
    .values([{ name: `${prefix}-A` }, { name: `${prefix}-B` }])
    .returning();
  const roles = {
    admin: "admin",
    managerA: "manager",
    managerB: "manager",
    receptionA: "order_reception",
    receptionB: "order_reception",
    designerA: "designer",
    designerOtherA: "designer",
    designerThirdA: "designer",
    designerFourthA: "designer",
    designerInactiveA: "designer",
    designerB: "designer",
    productionA: "production_employee",
    accountantA: "accountant",
  };
  const users = Object.fromEntries(
    Object.entries(roles).map(([key, role]) => [
      key,
      {
        id: `${prefix}-${key}`,
        email: `${prefix}-${key}@example.test`,
        firstName: key,
        lastName: "API Test",
        role,
        status: key === "designerInactiveA" ? "suspended" : "active",
      },
    ]),
  );
  await db.insert(schema.appUsers).values(Object.values(users));

  const branchLinks = [
    ["managerA", branchA.id],
    ["receptionA", branchA.id],
    ["designerA", branchA.id],
    ["designerOtherA", branchA.id],
    ["designerThirdA", branchA.id],
    ["designerFourthA", branchA.id],
    ["designerInactiveA", branchA.id],
    ["productionA", branchA.id],
    ["accountantA", branchA.id],
    ["managerB", branchB.id],
    ["receptionB", branchB.id],
    ["designerB", branchB.id],
  ].map(([userKey, branchId]) => ({ userId: users[userKey].id, branchId }));
  await db.insert(schema.userBranches).values(branchLinks);

  const [customer] = await db
    .insert(schema.customers)
    .values({ name: `${prefix} customer`, phone: "+972501234567" })
    .returning();
  let orderCounter = 0;
  const itemIds = [];
  const orderIds = [];
  const capabilityIds = [];
  const filePaths = [];

  async function createItem({
    branchId = branchA.id,
    designRequired = true,
    designType = designRequired ? "new_design" : null,
    designerUserId = designRequired ? users.designerA.id : null,
    status = "new",
    productionStatus = "not_started",
  } = {}) {
    orderCounter += 1;
    const [order] = await db
      .insert(schema.orders)
      .values({
        orderNumber: `${prefix}-${orderCounter}`,
        customerId: customer.id,
        branchId,
        source: "phone",
        createdBy: users.admin.id,
      })
      .returning();
    const [item] = await db
      .insert(schema.orderItems)
      .values({
        orderId: order.id,
        productName: `${prefix} product ${orderCounter}`,
        quantity: "1",
        designRequired,
        designType,
        designStatus: designRequired ? "waiting" : "not_required",
        designerUserId,
        status,
        productionStatus,
      })
      .returning();
    orderIds.push(order.id);
    itemIds.push(item.id);
    return { order, item };
  }

  async function createAttachment(orderId, itemId, uploaderId = users.admin.id) {
    const objectPath = `/objects/uploads/${randomUUID()}`;
    const bytes = Buffer.from(`isolated API test file ${objectPath}`);
    const object = {
      bytes,
      contentType: "application/pdf",
      async getMetadata() {
        return [{ size: bytes.length, contentType: "application/pdf" }];
      },
    };
    storedObjects.set(objectPath, object);
    filePaths.push(objectPath);
    const [attachment] = await db
      .insert(schema.orderAttachments)
      .values({
        orderId,
        itemId,
        fileName: "test-proof.pdf",
        objectPath,
        contentType: "application/pdf",
        fileSize: bytes.length,
        uploadedBy: uploaderId,
      })
      .returning();
    return attachment;
  }

  async function createRequiredCapability(name) {
    const [capability] = await db
      .insert(schema.designerCapabilities)
      .values({ name: `${prefix} ${name}`, category: "skill" })
      .returning();
    capabilityIds.push(capability.id);
    return capability;
  }

  async function cleanup() {
    await db.transaction(async (tx) => {
      const userIds = Object.values(users).map((user) => user.id);
      const orderItemRows = orderIds.length
        ? await tx.select({ id: schema.orderItems.id }).from(schema.orderItems)
            .where(inArray(schema.orderItems.orderId, orderIds))
        : [];
      const allItemIds = [...new Set([...itemIds, ...orderItemRows.map(({ id }) => id)])];
      const requests = allItemIds.length
        ? await tx.select({ id: schema.designerRequests.id }).from(schema.designerRequests)
            .where(inArray(schema.designerRequests.itemId, allItemIds))
        : [];
      const revisions = allItemIds.length
        ? await tx.select({ id: schema.designRevisions.id }).from(schema.designRevisions)
            .where(inArray(schema.designRevisions.itemId, allItemIds))
        : [];
      const taskRows = allItemIds.length
        ? await tx.select({ id: schema.designerTasks.id }).from(schema.designerTasks)
            .where(inArray(schema.designerTasks.itemId, allItemIds))
        : [];

      const notificationFilters = [
        inArray(schema.appNotifications.recipientUserId, userIds),
        inArray(schema.appNotifications.actorUserId, userIds),
      ];
      if (allItemIds.length) notificationFilters.push(inArray(schema.appNotifications.itemId, allItemIds));
      await tx.delete(schema.appNotifications).where(or(...notificationFilters));
      if (orderIds.length) {
        await tx.delete(schema.orderActivity).where(inArray(schema.orderActivity.orderId, orderIds));
      }
      await tx.delete(schema.userAccountEvents)
        .where(or(
          inArray(schema.userAccountEvents.userId, userIds),
          inArray(schema.userAccountEvents.actorUserId, userIds),
        ));
      const requestIds = requests.map(({ id }) => id);
      if (requestIds.length) {
        await tx.delete(schema.designerRequestFiles).where(inArray(schema.designerRequestFiles.requestId, requestIds));
        await tx.delete(schema.designerRequestEvents).where(inArray(schema.designerRequestEvents.requestId, requestIds));
        await tx.delete(schema.designerRequests).where(inArray(schema.designerRequests.id, requestIds));
      }
      const revisionIds = revisions.map(({ id }) => id);
      if (revisionIds.length) {
        await tx.delete(schema.designRevisionDecisions).where(inArray(schema.designRevisionDecisions.revisionId, revisionIds));
        await tx.delete(schema.designRevisions).where(inArray(schema.designRevisions.id, revisionIds));
      }
      const taskIds = taskRows.map(({ id }) => id);
      if (taskIds.length) {
        await tx.delete(schema.designerTaskEvents).where(inArray(schema.designerTaskEvents.taskId, taskIds));
        await tx.delete(schema.designerTasks).where(inArray(schema.designerTasks.id, taskIds));
      }
      if (orderIds.length) {
        await tx.delete(schema.orderAttachments).where(inArray(schema.orderAttachments.orderId, orderIds));
        await tx.delete(schema.orderItems).where(inArray(schema.orderItems.orderId, orderIds));
        await tx.delete(schema.orders).where(inArray(schema.orders.id, orderIds));
      }
      if (capabilityIds.length) {
        await tx.delete(schema.designerCapabilities)
          .where(inArray(schema.designerCapabilities.id, capabilityIds));
      }
      await tx.delete(schema.customers).where(eq(schema.customers.id, customer.id));
      await tx.delete(schema.userBranches).where(inArray(schema.userBranches.userId, userIds));
      await tx.delete(schema.appUsers).where(inArray(schema.appUsers.id, userIds));
      await tx.delete(schema.branches).where(inArray(schema.branches.id, [branchA.id, branchB.id]));
    });
    for (const userId of Object.values(users).map((user) => user.id)) {
      clerkBannedUserIds.delete(userId);
    }
    for (const path of filePaths) storedObjects.delete(path);
  }

  function trackOrder(orderId, itemId) {
    orderIds.push(orderId);
    if (itemId) itemIds.push(itemId);
  }

  return { prefix, branchA, branchB, customer, users, createItem, createAttachment, createRequiredCapability, trackOrder, cleanup };
}

async function withFixture(run) {
  const fixture = await createFixture();
  try {
    await run(fixture);
  } finally {
    await fixture.cleanup();
  }
}

async function createRevision(fixture, orderId, itemId, actorId = fixture.users.designerA.id) {
  const attachment = await fixture.createAttachment(orderId, itemId);
  const result = await request(actorId, "POST", `/order-items/${itemId}/revisions`, {
    attachmentId: attachment.id,
    revisionKind: "appearance_change",
    notes: null,
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
}

async function recordDecision(userId, revisionId, reviewerType, outcome, notes = null) {
  return request(userId, "POST", `/design-revisions/${revisionId}/decisions`, {
    reviewerType,
    outcome,
    ...(notes !== null ? { notes } : {}),
  });
}

async function readItem(itemId) {
  const [item] = await db.select().from(schema.orderItems).where(eq(schema.orderItems.id, itemId)).limit(1);
  return item;
}

const { and, eq, inArray, or, sql } = await import("drizzle-orm");

async function createTrackedDesignerTask(fixture, itemId, designerUserId, status = "in_design") {
  const [task] = await db
    .insert(schema.designerTasks)
    .values({
      itemId,
      designerUserId,
      createdBy: fixture.users.admin.id,
      status,
    })
    .returning();
  await db.insert(schema.designerTaskEvents).values({
    taskId: task.id,
    itemId,
    designerUserId,
    actorUserId: fixture.users.admin.id,
    action: "assigned",
    previousStatus: null,
    nextStatus: status,
  });
  return task;
}

test("designer workflow API authorization, isolation, and approval contracts", async (t) => {
  await t.test("returns the customer's stored phone only in the authorized designer task response", () =>
    withFixture(async (fixture) => {
      const { order, item } = await fixture.createItem();
      const designerTasks = await request(fixture.users.designerA.id, "GET", "/designer-tasks");
      assert.equal(designerTasks.status, 200);
      const task = designerTasks.data.find((row) => row.itemId === item.id);
      assert.ok(task);
      assert.equal(task.orderId, order.id);
      assert.equal(task.customerName, `${fixture.prefix} customer`);
      assert.equal(task.customerPhone, "+972501234567");

      const nonDesigner = await request(fixture.users.managerA.id, "GET", "/designer-tasks");
      assert.equal(nonDesigner.status, 403);

      await db.update(schema.customers)
        .set({ phone: null })
        .where(eq(schema.customers.id, (await db.select({ customerId: schema.orders.customerId })
          .from(schema.orders)
          .where(eq(schema.orders.id, order.id))
          .limit(1))[0].customerId));
      const missingPhoneTasks = await request(fixture.users.designerA.id, "GET", "/designer-tasks");
      assert.equal(missingPhoneTasks.status, 200);
      assert.equal(missingPhoneTasks.data.find((row) => row.itemId === item.id).customerPhone, null);
    }),
  );

  await t.test("requires an authenticated active app user", () =>
    withFixture(async (fixture) => {
      const { item } = await fixture.createItem();
      const result = await request(null, "GET", "/notifications");
      assert.equal(result.status, 401);

      const inactiveUser = {
        id: `${fixture.prefix}-suspended`,
        email: `${fixture.prefix}-suspended@example.test`,
        role: "manager",
        status: "suspended",
      };
      await db.insert(schema.appUsers).values(inactiveUser);
      const suspended = await request(inactiveUser.id, "PATCH", `/order-items/${item.id}`, { notes: "test" });
      assert.equal(suspended.status, 403);
      await db.delete(schema.appUsers).where(eq(schema.appUsers.id, inactiveUser.id));
    }),
  );

  await t.test("marks all unread notifications read only for the authenticated recipient", () =>
    withFixture(async (fixture) => {
      const { item } = await fixture.createItem();
      const designer = fixture.users.designerA;
      const otherDesigner = fixture.users.designerOtherA;
      const [first, second] = await db.insert(schema.appNotifications).values([
        {
          recipientUserId: designer.id,
          actorUserId: fixture.users.admin.id,
          itemId: item.id,
          kind: "task_assigned",
          message: "first unread notification",
        },
        {
          recipientUserId: designer.id,
          actorUserId: fixture.users.admin.id,
          itemId: item.id,
          kind: "task_cancelled",
          message: "second unread notification",
        },
      ]).returning();
      const [otherRecipient] = await db.insert(schema.appNotifications).values({
        recipientUserId: otherDesigner.id,
        actorUserId: fixture.users.admin.id,
        itemId: item.id,
        kind: "task_assigned",
        message: "must remain unread for the other recipient",
      }).returning();

      const marked = await request(designer.id, "POST", "/notifications/read-all");
      assert.equal(marked.status, 200);
      assert.equal(marked.data.updatedCount, 2);
      const saved = await db.select().from(schema.appNotifications)
        .where(inArray(schema.appNotifications.id, [first.id, second.id, otherRecipient.id]));
      assert.ok(saved.find((entry) => entry.id === first.id)?.readAt);
      assert.ok(saved.find((entry) => entry.id === second.id)?.readAt);
      assert.equal(saved.find((entry) => entry.id === otherRecipient.id)?.readAt, null);

      const repeated = await request(designer.id, "POST", "/notifications/read-all");
      assert.equal(repeated.status, 200);
      assert.equal(repeated.data.updatedCount, 0);
    }),
  );

  await t.test("scopes push subscriptions to the authenticated user and rejects cross-origin mutations", () =>
    withFixture(async (fixture) => {
      const endpoint = `https://fcm.googleapis.com/send/${randomUUID()}`;
      const endpointHash = createHash("sha256").update(endpoint).digest("hex");
      const unauthenticated = await request(null, "POST", "/push/subscriptions/status", { endpoint });
      assert.equal(unauthenticated.status, 401);
      const crossOrigin = await request(
        fixture.users.managerA.id,
        "POST",
        "/push/subscriptions/status",
        { endpoint },
        { origin: "https://attacker.example" },
      );
      assert.equal(crossOrigin.status, 403);

      const [subscription] = await db
        .insert(schema.pushSubscriptions)
        .values({
          userId: fixture.users.managerA.id,
          endpoint,
          endpointHash,
          p256dh: "test-public-key",
          auth: "test-auth-key",
        })
        .returning();
      const ownerStatus = await request(
        fixture.users.managerA.id,
        "POST",
        "/push/subscriptions/status",
        { endpoint },
      );
      const otherStatus = await request(
        fixture.users.managerB.id,
        "POST",
        "/push/subscriptions/status",
        { endpoint },
      );
      assert.equal(ownerStatus.status, 200);
      assert.deepEqual(ownerStatus.data, {
        subscribed: true,
        subscriptionId: subscription.id,
        expired: false,
      });
      assert.deepEqual(otherStatus.data, {
        subscribed: false,
        subscriptionId: null,
        expired: false,
      });
      await db
        .update(schema.pushSubscriptions)
        .set({
          endpoint: "",
          p256dh: "",
          auth: "",
          revokedAt: new Date(),
        })
        .where(eq(schema.pushSubscriptions.id, subscription.id));
      const expiredStatus = await request(
        fixture.users.managerA.id,
        "POST",
        "/push/subscriptions/status",
        { endpoint },
      );
      assert.deepEqual(expiredStatus.data, {
        subscribed: false,
        subscriptionId: null,
        expired: true,
      });

      const otherDelete = await request(
        fixture.users.managerB.id,
        "DELETE",
        `/push/subscriptions/${subscription.id}`,
      );
      assert.equal(otherDelete.status, 404);
      const ownerDelete = await request(
        fixture.users.managerA.id,
        "DELETE",
        `/push/subscriptions/${subscription.id}`,
      );
      assert.equal(ownerDelete.status, 200);
      assert.deepEqual(ownerDelete.data, { deleted: true });
    }),
  );

  await t.test("protects the idempotent outbox drain endpoint with its bearer token", async () => {
    const previous = {
      drainToken: process.env.WEB_PUSH_DRAIN_TOKEN,
      enabled: process.env.WEB_PUSH_ENABLED,
      publicKey: process.env.WEB_PUSH_VAPID_PUBLIC_KEY,
      privateKey: process.env.WEB_PUSH_VAPID_PRIVATE_KEY,
      subject: process.env.WEB_PUSH_VAPID_SUBJECT,
    };
    delete process.env.WEB_PUSH_DRAIN_TOKEN;
    process.env.WEB_PUSH_ENABLED = "true";
    process.env.WEB_PUSH_VAPID_PUBLIC_KEY = "test-public-key";
    process.env.WEB_PUSH_VAPID_PRIVATE_KEY = "test-private-key";
    process.env.WEB_PUSH_VAPID_SUBJECT = "mailto:push-test@example.test";
    try {
      const unconfigured = await request(null, "POST", "/push/outbox/drain");
      assert.equal(unconfigured.status, 503);
      process.env.WEB_PUSH_DRAIN_TOKEN = "test-only-drain-token";
      const invalid = await request(
        null,
        "POST",
        "/push/outbox/drain",
        undefined,
        { authorization: "Bearer wrong-test-token" },
      );
      assert.equal(invalid.status, 401);
      const authorized = await request(
        null,
        "POST",
        "/push/outbox/drain",
        undefined,
        { authorization: "Bearer test-only-drain-token" },
      );
      assert.equal(authorized.status, 200, JSON.stringify(authorized.data));
      assert.deepEqual(authorized.data, { configured: true, examined: 0 });
    } finally {
      for (const [key, value] of Object.entries({
        WEB_PUSH_DRAIN_TOKEN: previous.drainToken,
        WEB_PUSH_ENABLED: previous.enabled,
        WEB_PUSH_VAPID_PUBLIC_KEY: previous.publicKey,
        WEB_PUSH_VAPID_PRIVATE_KEY: previous.privateKey,
        WEB_PUSH_VAPID_SUBJECT: previous.subject,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  await t.test("delivers once per recipient device, retries transient failures, and revokes expired endpoints", () =>
    withFixture(async (fixture) => {
      const previousConfig = {
        enabled: process.env.WEB_PUSH_ENABLED,
        publicKey: process.env.WEB_PUSH_VAPID_PUBLIC_KEY,
        privateKey: process.env.WEB_PUSH_VAPID_PRIVATE_KEY,
        subject: process.env.WEB_PUSH_VAPID_SUBJECT,
      };
      const originalProvider = pushProviderSend;
      process.env.WEB_PUSH_ENABLED = "true";
      process.env.WEB_PUSH_VAPID_PUBLIC_KEY = "test-public-key";
      process.env.WEB_PUSH_VAPID_PRIVATE_KEY = "test-private-key";
      process.env.WEB_PUSH_VAPID_SUBJECT = "mailto:push-test@example.test";
      try {
        const publicConfig = await request(
          fixture.users.managerA.id,
          "GET",
          "/push/config",
        );
        assert.deepEqual(publicConfig.data, {
          enabled: true,
          vapidPublicKey: "test-public-key",
        });
        const recipientEndpoints = [
          `https://fcm.googleapis.com/send/${randomUUID()}`,
          `https://fcm.googleapis.com/send/${randomUUID()}`,
        ];
        const otherEndpoint = `https://fcm.googleapis.com/send/${randomUUID()}`;
        const createSubscription = async (userId, endpoint) =>
          request(userId, "POST", "/push/subscriptions", {
            endpoint,
            keys: { p256dh: "test-p256dh", auth: "test-auth" },
          });
        const recipientSubscriptions = [];
        for (const endpoint of recipientEndpoints) {
          const result = await createSubscription(fixture.users.managerA.id, endpoint);
          assert.equal(result.status, 201, JSON.stringify(result.data));
          recipientSubscriptions.push(result.data.id);
        }
        const otherSubscription = await createSubscription(
          fixture.users.managerB.id,
          otherEndpoint,
        );
        assert.equal(otherSubscription.status, 201);

        const notification = await createNotificationWithPushOutbox(
          {
            recipientUserId: fixture.users.managerA.id,
            actorUserId: fixture.users.managerB.id,
            itemId: null,
            taskId: null,
            kind: "push_test",
            message: "private test notification body",
          },
          { warn() {} },
        );
        const successfulSends = [];
        pushProviderSend = async (subscription, payload, options) => {
          successfulSends.push({
            endpoint: subscription.endpoint,
            payload: JSON.parse(payload),
            options,
          });
          return { statusCode: 201 };
        };
        const log = { warn() {} };
        await dispatchNotificationPush(notification.id, log);
        await dispatchNotificationPush(notification.id, log);
        assert.equal(successfulSends.length, 2);
        assert.deepEqual(
          new Set(successfulSends.map((send) => send.endpoint)),
          new Set(recipientEndpoints),
        );
        assert.ok(successfulSends.every((send) =>
          JSON.stringify(send.payload) === JSON.stringify({
            notificationId: notification.id,
            url: `/dashboard?pushNotificationId=${notification.id}`,
          }),
        ));
        assert.equal(
          successfulSends.some((send) => send.endpoint === otherEndpoint),
          false,
        );
        assert.ok(successfulSends.every((send) => send.options.TTL === 3600));
        const firstAttempts = await db
          .select()
          .from(schema.pushDeliveryAttempts)
          .where(eq(schema.pushDeliveryAttempts.notificationId, notification.id));
        assert.equal(firstAttempts.length, 2);
        assert.ok(firstAttempts.every((attempt) => attempt.status === "delivered"));

        const transientNotification = await createNotificationWithPushOutbox(
          {
            recipientUserId: fixture.users.managerA.id,
            actorUserId: fixture.users.managerB.id,
            itemId: null,
            taskId: null,
            kind: "push_retry_test",
            message: "transient failure test",
          },
          log,
        );
        let transientCalls = 0;
        pushProviderSend = async () => {
          transientCalls += 1;
          if (transientCalls === 1) {
            const error = new Error("provider transient failure");
            error.statusCode = 503;
            throw error;
          }
          return { statusCode: 201 };
        };
        await dispatchNotificationPush(transientNotification.id, log);
        assert.equal(transientCalls, 2);
        const retryOutbox = await db
          .select()
          .from(schema.pushNotificationOutbox)
          .where(eq(
            schema.pushNotificationOutbox.notificationId,
            transientNotification.id,
          ));
        assert.equal(retryOutbox[0].status, "retry");
        await db
          .update(schema.pushNotificationOutbox)
          .set({ availableAt: new Date(0) })
          .where(eq(schema.pushNotificationOutbox.id, retryOutbox[0].id));
        await db
          .update(schema.pushDeliveryAttempts)
          .set({ availableAt: new Date(0) })
          .where(eq(
            schema.pushDeliveryAttempts.notificationId,
            transientNotification.id,
          ));
        await dispatchNotificationPush(transientNotification.id, log);
        assert.equal(transientCalls, 3);
        const retriedAttempts = await db
          .select()
          .from(schema.pushDeliveryAttempts)
          .where(eq(
            schema.pushDeliveryAttempts.notificationId,
            transientNotification.id,
          ));
        assert.ok(retriedAttempts.every((attempt) => attempt.status === "delivered"));

        const expiredNotification = await createNotificationWithPushOutbox(
          {
            recipientUserId: fixture.users.managerA.id,
            actorUserId: fixture.users.managerB.id,
            itemId: null,
            taskId: null,
            kind: "push_expired_test",
            message: "expired endpoint test",
          },
          log,
        );
        pushProviderSend = async () => {
          const error = new Error("provider subscription expired");
          error.statusCode = 410;
          throw error;
        };
        await dispatchNotificationPush(expiredNotification.id, log);
        const expiredAttempts = await db
          .select()
          .from(schema.pushDeliveryAttempts)
          .where(eq(
            schema.pushDeliveryAttempts.notificationId,
            expiredNotification.id,
          ));
        assert.equal(expiredAttempts.length, 2);
        assert.ok(expiredAttempts.every((attempt) => attempt.status === "expired"));
        const expiredSubscriptions = await db
          .select()
          .from(schema.pushSubscriptions)
          .where(inArray(schema.pushSubscriptions.id, recipientSubscriptions));
        assert.ok(expiredSubscriptions.every((subscription) =>
          subscription.revokedAt &&
          subscription.endpoint === "" &&
          subscription.p256dh === "" &&
          subscription.auth === "",
        ));
        const expiredDeviceStatus = await request(
          fixture.users.managerA.id,
          "POST",
          "/push/subscriptions/status",
          { endpoint: recipientEndpoints[0] },
        );
        assert.deepEqual(expiredDeviceStatus.data, {
          subscribed: false,
          subscriptionId: null,
          expired: true,
        });
      } finally {
        pushProviderSend = originalProvider;
        for (const [key, value] of Object.entries({
          WEB_PUSH_ENABLED: previousConfig.enabled,
          WEB_PUSH_VAPID_PUBLIC_KEY: previousConfig.publicKey,
          WEB_PUSH_VAPID_PRIVATE_KEY: previousConfig.privateKey,
          WEB_PUSH_VAPID_SUBJECT: previousConfig.subject,
        })) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }),
  );

  await t.test("preserves the in-app notification and business action if outbox insertion fails", () =>
    withFixture(async (fixture) => {
      await db.execute(sql`
        CREATE OR REPLACE FUNCTION reject_push_outbox_for_test()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
          RAISE EXCEPTION 'test-only outbox failure';
        END;
        $$
      `);
      await db.execute(sql`
        CREATE TRIGGER reject_push_outbox_for_test
        BEFORE INSERT ON push_notification_outbox
        FOR EACH ROW EXECUTE FUNCTION reject_push_outbox_for_test()
      `);
      try {
        const { item } = await fixture.createItem();
        const result = await request(
          fixture.users.managerA.id,
          "PATCH",
          `/order-items/${item.id}`,
          {
            designerUserId: fixture.users.designerOtherA.id,
            reassignmentReason: "test isolated push failure",
          },
        );
        assert.equal(result.status, 200, JSON.stringify(result.data));
        const notifications = await db
          .select()
          .from(schema.appNotifications)
          .where(eq(schema.appNotifications.itemId, item.id));
        assert.equal(notifications.length, 2);
        const outbox = await db
          .select()
          .from(schema.pushNotificationOutbox)
          .where(inArray(
            schema.pushNotificationOutbox.notificationId,
            notifications.map((notification) => notification.id),
          ));
        assert.equal(outbox.length, 0);
      } finally {
        await db.execute(sql`DROP TRIGGER IF EXISTS reject_push_outbox_for_test ON push_notification_outbox`);
        await db.execute(sql`DROP FUNCTION IF EXISTS reject_push_outbox_for_test()`);
      }
    }),
  );

  await t.test("blocks Admin status edits and records exact authorized status transitions", () =>
    withFixture(async (fixture) => {
      const { order, item } = await fixture.createItem();
      for (const statusUpdate of [
        { designStatus: "in_progress" },
        { productionStatus: "in_progress" },
        { status: "in_progress" },
      ]) {
        const blocked = await request(
          fixture.users.admin.id,
          "PATCH",
          `/order-items/${item.id}`,
          statusUpdate,
        );
        assert.equal(blocked.status, 403, JSON.stringify(blocked.data));
      }
      assert.deepEqual(
        {
          designStatus: (await readItem(item.id)).designStatus,
          productionStatus: (await readItem(item.id)).productionStatus,
          status: (await readItem(item.id)).status,
        },
        { designStatus: "waiting", productionStatus: "not_started", status: "new" },
      );

      const designerUpdate = await request(
        fixture.users.designerA.id,
        "PATCH",
        `/order-items/${item.id}`,
        { designStatus: "in_progress" },
      );
      assert.equal(designerUpdate.status, 200, JSON.stringify(designerUpdate.data));
      const productionUpdate = await request(
        fixture.users.productionA.id,
        "PATCH",
        `/order-items/${item.id}`,
        { productionStatus: "in_progress", status: "in_progress" },
      );
      assert.equal(productionUpdate.status, 200, JSON.stringify(productionUpdate.data));

      const rows = await db.select().from(schema.orderActivity)
        .where(eq(schema.orderActivity.orderId, order.id));
      const designEvent = rows.find((row) => row.action === "design_status_changed");
      const productionEvent = rows.find((row) => row.action === "production_status_changed");
      const productEvent = rows.find((row) => row.action === "product_status_changed");
      assert.match(designEvent.summary, /حالة التصميم من «لم يبدأ» إلى «قيد التصميم»/);
      assert.match(productionEvent.summary, /حالة الإنتاج من «لم يبدأ» إلى «قيد الإنتاج»/);
      assert.match(productEvent.summary, /حالة المنتج من «جديد» إلى «قيد العمل»/);
      assert.equal(designEvent.actorUserId, fixture.users.designerA.id);
      assert.equal(productionEvent.actorUserId, fixture.users.productionA.id);
      assert.equal(productEvent.actorUserId, fixture.users.productionA.id);
      assert.ok(designEvent.occurredAt instanceof Date);
      assert.ok(productionEvent.occurredAt instanceof Date);
      assert.ok(productEvent.occurredAt instanceof Date);
      assert.equal(rows.filter((row) => row.action === "item_updated").length, 0);

      const activityResponse = await request(
        fixture.users.admin.id,
        "GET",
        `/orders/${order.id}/activity`,
      );
      assert.equal(activityResponse.status, 200);
      const visibleDesignEvent = activityResponse.data.find(
        (row) => row.action === "design_status_changed",
      );
      assert.equal(visibleDesignEvent.actorName, "designerA API Test");
      assert.ok(Number.isFinite(Date.parse(visibleDesignEvent.occurredAt)));
    }),
  );

  await t.test("blocks management review and handoff until customer approval comes first", () =>
    withFixture(async (fixture) => {
      const { item } = await fixture.createItem();
      const noRevision = await request(fixture.users.productionA.id, "PATCH", `/order-items/${item.id}`, { status: "ready" });
      assert.equal(noRevision.status, 409);
      const noRevisionProduction = await request(fixture.users.productionA.id, "PATCH", `/order-items/${item.id}`, { productionStatus: "ready" });
      assert.equal(noRevisionProduction.status, 409);
      assert.equal((await readItem(item.id)).status, "new");

      const revision = await createRevision(fixture, item.orderId, item.id);
      // 1. No customer decision -> management submission and management decision are both blocked
      const submitBeforeCustomer = await request(
        fixture.users.designerA.id,
        "PATCH",
        `/order-items/${item.id}`,
        { designStatus: "under_review" },
      );
      assert.equal(submitBeforeCustomer.status, 409);
      const prematureManagement = await recordDecision(
        fixture.users.managerA.id,
        revision.id,
        "management",
        "approved",
      );
      assert.equal(prematureManagement.status, 409);

      // 2. New task starts as waiting; designer starts work (in_progress), sends to customer (awaiting_customer_approval), and records customer change request -> returns to in_progress and preserves feedback on exact revision
      assert.equal((await readItem(item.id)).designStatus, "waiting");

      const startWork = await request(
        fixture.users.designerA.id,
        "PATCH",
        `/order-items/${item.id}`,
        { designStatus: "in_progress" },
      );
      assert.equal(startWork.status, 200);
      assert.equal((await readItem(item.id)).designStatus, "in_progress");

      const sentToCustomer = await request(
        fixture.users.designerA.id,
        "PATCH",
        `/order-items/${item.id}`,
        { designStatus: "awaiting_customer_approval" },
      );
      assert.equal(sentToCustomer.status, 200);
      assert.equal((await readItem(item.id)).designStatus, "awaiting_customer_approval");

      const customerChanges = await recordDecision(
        fixture.users.designerA.id,
        revision.id,
        "customer",
        "changes_requested",
        "تعديل الخط",
      );
      assert.equal(customerChanges.status, 201);
      assert.equal(customerChanges.data.actorUserId, fixture.users.designerA.id);
      assert.equal((await readItem(item.id)).designStatus, "in_progress");
      const submitAfterChangesRequested = await request(
        fixture.users.designerA.id,
        "PATCH",
        `/order-items/${item.id}`,
        { designStatus: "under_review" },
      );
      assert.equal(submitAfterChangesRequested.status, 409);

      // Uploading a revised version preserves revision 1's file & customer feedback and starts fresh on revision 2
      const revision2 = await createRevision(fixture, item.orderId, item.id);
      const revHistory = await request(fixture.users.designerA.id, "GET", `/order-items/${item.id}/revisions`);
      assert.equal(revHistory.status, 200);
      assert.equal(revHistory.data.length, 2);
      assert.equal(revHistory.data[0].id, revision.id);
      assert.equal(revHistory.data[0].decisions[0].outcome, "changes_requested");
      assert.equal(revHistory.data[0].decisions[0].notes, "تعديل الخط");
      assert.equal(revHistory.data[1].id, revision2.id);
      assert.equal(revHistory.data[1].decisions.length, 0);

      // Customer requests changes without notes -> notes stays null (no invented reason)
      const silentChanges = await recordDecision(
        fixture.users.designerA.id,
        revision2.id,
        "customer",
        "changes_requested",
        null,
      );
      assert.equal(silentChanges.status, 201);
      assert.equal(silentChanges.data.notes, null);
      assert.equal((await readItem(item.id)).designStatus, "in_progress");

      // 4, 8 & 9. Assigned designer records final customer approval -> does NOT auto-submit; management decision still blocked until explicit submission
      const customerDecision = await recordDecision(fixture.users.designerA.id, revision2.id, "customer", "approved");
      assert.equal(customerDecision.status, 201);
      assert.equal(customerDecision.data.actorUserId, fixture.users.designerA.id);
      assert.ok(customerDecision.data.createdAt);
      assert.notEqual((await readItem(item.id)).designStatus, "under_review");
      const managementBeforeSubmit = await recordDecision(
        fixture.users.managerA.id,
        revision2.id,
        "management",
        "approved",
      );
      assert.equal(managementBeforeSubmit.status, 409);

      // Explicit designer submission after customer approval succeeds and is recorded as a distinct event
      const submitAfterCustomer = await request(
        fixture.users.designerA.id,
        "PATCH",
        `/order-items/${item.id}`,
        { designStatus: "under_review" },
      );
      assert.equal(submitAfterCustomer.status, 200);
      assert.equal((await readItem(item.id)).designStatus, "under_review");

      const activityRows = await db
        .select()
        .from(schema.orderActivity)
        .where(eq(schema.orderActivity.orderId, item.orderId));
      assert.ok(
        activityRows.some(
          (row) =>
            row.action === "design_revision_reviewed" &&
            row.summary.includes("وافق العميل") &&
            row.summary.includes("النسخة 2"),
        ),
      );
      assert.ok(
        activityRows.some(
          (row) => row.action === "design_submitted_for_approval",
        ),
      );
      assert.equal(
        activityRows.filter((row) => row.action === "design_submitted_for_approval").length,
        1,
        "designer submission has one specific activity entry, not a duplicate generic status entry",
      );
      const submissionActivity = activityRows.find(
        (row) => row.action === "design_submitted_for_approval",
      );
      assert.match(submissionActivity.summary, /حالة التصميم من «.*» إلى «بانتظار موافقة الإدارة»/);
      assert.equal(submissionActivity.actorUserId, fixture.users.designerA.id);
      assert.ok(submissionActivity.occurredAt instanceof Date);

      const activeBeforeMgmtApproval = await request(fixture.users.designerA.id, "GET", "/designer-tasks");
      assert.equal(activeBeforeMgmtApproval.status, 200);
      assert.ok(activeBeforeMgmtApproval.data.some((task) => task.itemId === item.id));

      const missingManagement = await request(fixture.users.productionA.id, "PATCH", `/order-items/${item.id}`, { status: "ready" });
      assert.equal(missingManagement.status, 409);
      const managementDecision = await recordDecision(fixture.users.managerA.id, revision2.id, "management", "approved");
      assert.equal(managementDecision.status, 201);
      const approvalActivities = await db.select().from(schema.orderActivity)
        .where(eq(schema.orderActivity.orderId, item.orderId));
      const approvalActivity = approvalActivities.find(
        (row) => row.action === "design_revision_reviewed" && row.summary.includes("وافقت الإدارة"),
      );
      assert.ok(approvalActivity);
      assert.match(approvalActivity.summary, /حالة التصميم من «بانتظار موافقة الإدارة» إلى «تمت الموافقة»/);
      assert.equal(approvalActivity.actorUserId, fixture.users.managerA.id);

      // 11. Management approval immediately removes the design from the Designer's active design tasks
      const activeAfterMgmtApproval = await request(fixture.users.designerA.id, "GET", "/designer-tasks");
      assert.equal(activeAfterMgmtApproval.status, 200);
      assert.ok(!activeAfterMgmtApproval.data.some((task) => task.itemId === item.id));

      const allowedProductionUpdate = await request(fixture.users.productionA.id, "PATCH", `/order-items/${item.id}`, { productionStatus: "ready" });
      assert.equal(allowedProductionUpdate.status, 200, JSON.stringify(allowedProductionUpdate.data));
      assert.equal((await readItem(item.id)).productionStatus, "ready");

      const managerOnlyItem = await fixture.createItem();
      const managerOnlyRevision = await createRevision(
        fixture,
        managerOnlyItem.order.id,
        managerOnlyItem.item.id,
      );
      assert.equal(
        (await recordDecision(fixture.users.managerA.id, managerOnlyRevision.id, "management", "approved")).status,
        409,
      );
      const missingCustomer = await request(
        fixture.users.productionA.id,
        "PATCH",
        `/order-items/${managerOnlyItem.item.id}`,
        { status: "ready" },
      );
      assert.equal(missingCustomer.status, 409);
    }),
  );

  await t.test("does not accept approvals for an older revision after a newer revision exists", () =>
    withFixture(async (fixture) => {
      const { item } = await fixture.createItem();
      const first = await createRevision(fixture, item.orderId, item.id);
      assert.equal((await recordDecision(fixture.users.designerA.id, first.id, "customer", "approved")).status, 201);
      assert.equal((await request(fixture.users.designerA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "under_review" })).status, 200);
      assert.equal((await recordDecision(fixture.users.managerA.id, first.id, "management", "returned", "تعديل قبل الاعتماد")).status, 201);

      // Uploading revision 2 resets submission and requires fresh customer approval on revision 2
      const latest = await createRevision(fixture, item.orderId, item.id);
      assert.equal((await readItem(item.id)).designStatus, "in_progress");
      const revisionActivities = await db.select().from(schema.orderActivity)
        .where(eq(schema.orderActivity.orderId, item.orderId));
      const revisionActivity = revisionActivities.find(
        (row) => row.action === "design_revision_added" && row.summary.includes("النسخة 2"),
      );
      assert.match(revisionActivity.summary, /حالة التصميم من «يحتاج تعديلات» إلى «قيد التصميم»/);
      assert.equal(revisionActivity.actorUserId, fixture.users.designerA.id);
      assert.equal((await request(fixture.users.designerA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "under_review" })).status, 409);
      // Customer requests changes on revision 2 -> revision 2 still cannot be submitted to management
      assert.equal((await recordDecision(fixture.users.designerA.id, latest.id, "customer", "changes_requested", "تعديل المقاس")).status, 201);
      assert.equal((await request(fixture.users.designerA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "under_review" })).status, 409);
      const staleDecision = await recordDecision(fixture.users.managerA.id, first.id, "management", "approved");
      assert.equal(staleDecision.status, 409);
      const blocked = await request(fixture.users.productionA.id, "PATCH", `/order-items/${item.id}`, { status: "ready" });
      assert.equal(blocked.status, 409);

      assert.equal((await recordDecision(fixture.users.designerA.id, latest.id, "customer", "approved")).status, 201);
      assert.equal((await request(fixture.users.designerA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "under_review" })).status, 200);
      assert.equal((await recordDecision(fixture.users.managerA.id, latest.id, "management", "approved")).status, 201);
      const allowed = await request(fixture.users.productionA.id, "PATCH", `/order-items/${item.id}`, { status: "ready" });
      assert.equal(allowed.status, 200, JSON.stringify(allowed.data));
      assert.equal((await readItem(item.id)).status, "ready");
    }),
  );

  await t.test("permanently locks direct-production design after Admin approval and confirms Order Reception order hold/cancel permissions", () =>
    withFixture(async (fixture) => {
      const { item, order } = await fixture.createItem({ requiresSorting: false });
      const first = await createRevision(fixture, item.orderId, item.id);
      assert.equal((await recordDecision(fixture.users.designerA.id, first.id, "customer", "approved")).status, 201);
      assert.equal((await request(fixture.users.designerA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "under_review" })).status, 200);
      assert.equal((await recordDecision(fixture.users.managerA.id, first.id, "management", "approved")).status, 201);

      // 1. New revision upload is permanently blocked after Admin approval
      const attachment = await fixture.createAttachment(item.orderId, item.id);
      const blockedRevision = await request(fixture.users.designerA.id, "POST", `/order-items/${item.id}/revisions`, {
        attachmentId: attachment.id,
        revisionKind: "appearance_change",
      });
      assert.equal(blockedRevision.status, 409);

      // 2. Further customer/management decisions are blocked
      assert.equal((await recordDecision(fixture.users.designerA.id, first.id, "customer", "changes_requested", "متأخر")).status, 409);
      assert.equal((await recordDecision(fixture.users.managerA.id, first.id, "management", "returned", "متأخر")).status, 409);

      // 3. Reopening designStatus or editing design fields via PATCH /order-items/:itemId is blocked
      assert.equal((await request(fixture.users.designerA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "in_progress" })).status, 409);
      assert.equal((await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "requires_revision" })).status, 403);
      assert.equal((await request(fixture.users.receptionA.id, "PATCH", `/order-items/${item.id}`, { designBrief: "تعديل بعد القفل" })).status, 409);

      // 4. Reopening task or submitting additional-work request is blocked
      assert.equal((await request(fixture.users.designerA.id, "POST", `/order-items/${item.id}/tasks`, {})).status, 409);
      assert.equal((await request(fixture.users.designerA.id, "POST", `/order-items/${item.id}/designer-requests`, {
        requestType: "modification",
        details: "محاولة تعديل بعد الاعتماد النهائي",
      })).status, 409);

      // 5. Order Reception can hold and cancel orders (and Admin can resume)
      const receptionHold = await request(fixture.users.receptionA.id, "PATCH", `/orders/${order.id}`, {
        statusOverride: "on_hold",
        statusReason: "تعليق من استقبال الطلبات",
      });
      assert.equal(receptionHold.status, 200);
      assert.equal(receptionHold.data.orderExceptionStatus, "on_hold");

      const receptionCancel = await request(fixture.users.receptionA.id, "PATCH", `/orders/${order.id}`, {
        statusOverride: "cancelled",
        statusReason: "إلغاء بطلب العميل",
      });
      assert.equal(receptionCancel.status, 200);
      assert.equal(receptionCancel.data.orderExceptionStatus, "cancelled");
      const activity = await request(
        fixture.users.admin.id,
        "GET",
        `/orders/${order.id}/activity`,
      );
      const exceptionEvents = activity.data.filter(
        (event) =>
          event.action === "order_exception_status_changed" ||
          event.action === "order_cancelled",
      );
      assert.equal(exceptionEvents.length, 2);
      assert.equal(exceptionEvents[0].action, "order_exception_status_changed");
      assert.equal(exceptionEvents[1].action, "order_cancelled");
      assert.match(exceptionEvents[0].summary, /حالة الطلب الاستثنائية من «لا توجد حالة استثنائية» إلى «معلّق»/);
      assert.match(exceptionEvents[1].summary, /حالة الطلب الاستثنائية من «معلّق» إلى «ملغي»/);
      assert.ok(exceptionEvents.every((event) => event.actorName === "receptionA API Test"));
      assert.ok(exceptionEvents.every((event) => Number.isFinite(Date.parse(event.occurredAt))));
    }),
  );

  await t.test("Ready-to-Print requires customer + Admin approval with no separate technical approval gate", () =>
    withFixture(async (fixture) => {
      const { item } = await fixture.createItem({ designType: "ready_to_print" });
      const revision = await createRevision(fixture, item.orderId, item.id);
      assert.equal((await recordDecision(fixture.users.designerA.id, revision.id, "customer", "approved")).status, 201);
      assert.equal((await request(fixture.users.designerA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "under_review" })).status, 200);
      assert.equal((await recordDecision(fixture.users.managerA.id, revision.id, "management", "approved")).status, 201);

      const rejectedTechnical = await recordDecision(fixture.users.designerA.id, revision.id, "technical", "approved");
      assert.equal(rejectedTechnical.status, 400, "technical approval is no longer an active decision gate");
      const allowed = await request(fixture.users.productionA.id, "PATCH", `/order-items/${item.id}`, { status: "ready" });
      assert.equal(allowed.status, 200, JSON.stringify(allowed.data));
    }),
  );

  await t.test("Admin cannot combine design setup with a direct product-status update", () =>
    withFixture(async (fixture) => {
      const { item } = await fixture.createItem({ designRequired: false });
      const result = await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, {
        designType: "new_design",
        status: "ready",
      });
      const saved = await readItem(item.id);
      assert.deepEqual(
        { responseStatus: result.status, designRequired: saved.designRequired, status: saved.status },
        { responseStatus: 403, designRequired: false, status: "new" },
        "Admin cannot enable design and directly change product status in the same general update.",
      );
    }),
  );

  await t.test("checks the approval gate when a production employee marks a design-required item ready", () =>
    withFixture(async (fixture) => {
      const { item } = await fixture.createItem({ designRequired: false });
      const enabledDesign = await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, {
        designType: "new_design",
      });
      assert.equal(enabledDesign.status, 200, JSON.stringify(enabledDesign.data));
      const result = await request(fixture.users.productionA.id, "PATCH", `/order-items/${item.id}`, {
        productionStatus: "ready",
      });
      const saved = await readItem(item.id);
      assert.deepEqual(
        { responseStatus: result.status, designRequired: saved.designRequired, productionStatus: saved.productionStatus },
        { responseStatus: 409, designRequired: true, productionStatus: "not_started" },
        "Production progress must not bypass the approval gate after design is enabled.",
      );
    }),
  );

  await t.test("enforces role and branch limits, unified Admin access, and Order Reception workflow restrictions", () =>
    withFixture(async (fixture) => {
      const { item } = await fixture.createItem();
      const wrongBranchReception = await request(fixture.users.receptionB.id, "PATCH", `/order-items/${item.id}`, { notes: "out of branch" });
      assert.equal(wrongBranchReception.status, 404);
      const receptionBlockedDesignStage = await request(fixture.users.receptionA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "in_progress" });
      assert.equal(receptionBlockedDesignStage.status, 403);
      const receptionBlockedProductionStage = await request(fixture.users.receptionA.id, "PATCH", `/order-items/${item.id}`, { productionStatus: "in_progress" });
      assert.equal(receptionBlockedProductionStage.status, 403);
      const receptionBlockedItemStatus = await request(fixture.users.receptionA.id, "PATCH", `/order-items/${item.id}`, { status: "ready" });
      assert.equal(receptionBlockedItemStatus.status, 403);
      const wrongRole = await request(fixture.users.accountantA.id, "PATCH", `/order-items/${item.id}`, { notes: "role blocked" });
      assert.equal(wrongRole.status, 403);
      const wrongDesigner = await request(fixture.users.designerOtherA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "in_progress" });
      assert.equal(wrongDesigner.status, 403);
      const hiddenRevisionList = await request(fixture.users.receptionB.id, "GET", `/order-items/${item.id}/revisions`);
      assert.equal(hiddenRevisionList.status, 404);
      const unifiedAdminCrossBranchList = await request(fixture.users.managerB.id, "GET", `/order-items/${item.id}/revisions`);
      assert.equal(unifiedAdminCrossBranchList.status, 200, "legacy manager normalizes to unified global Admin");

      const revision = await createRevision(fixture, item.orderId, item.id);
      const receptionOutsideBranch = await recordDecision(fixture.users.receptionB.id, revision.id, "customer", "approved");
      assert.equal(receptionOutsideBranch.status, 404);
      const receptionCustomerDecision = await recordDecision(fixture.users.receptionA.id, revision.id, "customer", "approved");
      assert.equal(receptionCustomerDecision.status, 403, "Order Reception must NOT record customer approvals");
      const receptionManagementDecision = await recordDecision(fixture.users.receptionA.id, revision.id, "management", "approved");
      assert.equal(receptionManagementDecision.status, 403, "Order Reception must NOT record Admin approvals");
      const unassignedDesignerCustomerDecision = await recordDecision(fixture.users.designerOtherA.id, revision.id, "customer", "approved");
      assert.equal(unassignedDesignerCustomerDecision.status, 404);
      const designerManagementDecision = await recordDecision(fixture.users.designerA.id, revision.id, "management", "approved");
      assert.equal(designerManagementDecision.status, 403);
      const productionReview = await recordDecision(fixture.users.productionA.id, revision.id, "customer", "approved");
      assert.equal(productionReview.status, 403);
      assert.equal((await readItem(item.id)).notes, null);
      const decisionsAfterRejected = await db.select().from(schema.designRevisionDecisions)
        .where(eq(schema.designRevisionDecisions.revisionId, revision.id));
      assert.equal(decisionsAfterRejected.length, 0);

      const customerDecision = await recordDecision(fixture.users.designerA.id, revision.id, "customer", "approved");
      assert.equal(customerDecision.status, 201);
      const submitForMgmt = await request(fixture.users.designerA.id, "PATCH", `/order-items/${item.id}`, { designStatus: "under_review" });
      assert.equal(submitForMgmt.status, 200);
      const adminDecision = await recordDecision(fixture.users.managerB.id, revision.id, "management", "approved");
      assert.equal(adminDecision.status, 201, "legacy manager has unified Admin approval authority across branches");
    }),
  );

  await t.test("allows Order Reception to assign on creation and reassign with preserved history, no duplicate tasks, and Project Board sync", () =>
    withFixture(async (fixture) => {
      // 1. Reject ineligible out-of-branch designer on creation
      const badCreate = await request(fixture.users.receptionA.id, "POST", "/orders", {
        customerId: fixture.customer.id,
        branchId: fixture.branchA.id,
        source: "whatsapp",
        items: [
          {
            productName: "منتج بمصمم غير مؤهل",
            quantity: 100,
            designType: "new_design",
            designRequired: true,
            designerUserId: fixture.users.designerB.id,
          },
        ],
      });
      assert.equal(badCreate.status, 400);

      // 2. Order Reception creates order with eligible branch designer assigned
      const created = await request(fixture.users.receptionA.id, "POST", "/orders", {
        customerId: fixture.customer.id,
        branchId: fixture.branchA.id,
        source: "whatsapp",
        items: [
          {
            productName: "بروشور إسناد من الاستقبال",
            quantity: 500,
            designType: "new_design",
            designRequired: true,
            requiresSorting: false,
            designerUserId: fixture.users.designerA.id,
          },
        ],
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      const orderId = created.data.id;
      const itemId = created.data.items[0].id;
      fixture.trackOrder(orderId, itemId);
      assert.equal(created.data.items[0].designerUserId, fixture.users.designerA.id);

      // Assigned designer appears immediately in Designer Tasks, Orders List, and Project Board
      const designerATasks = await request(fixture.users.designerA.id, "GET", "/designer-tasks");
      assert.equal(designerATasks.status, 200);
      assert.ok(designerATasks.data.some((t) => t.itemId === itemId));

      const boardInitial = await request(fixture.users.managerA.id, "GET", "/orders/project-board");
      assert.equal(boardInitial.status, 200);
      const boardOrderInitial = boardInitial.data.orders.find((o) => o.id === orderId);
      assert.ok(boardOrderInitial);
      assert.equal(boardOrderInitial.workflowItems[0].designerUserId, fixture.users.designerA.id);
      assert.ok(boardOrderInitial.workflowItems[0].designerName);

      // 3. Designer A uploads revision & records customer changes_requested
      const rev1 = await createRevision(fixture, orderId, itemId, fixture.users.designerA.id);
      assert.equal((await recordDecision(fixture.users.designerA.id, rev1.id, "customer", "changes_requested", "تعديل العنوان")).status, 201);

      // Order Reception still cannot record customer or management approvals
      assert.equal((await recordDecision(fixture.users.receptionA.id, rev1.id, "customer", "approved")).status, 403);
      assert.equal((await recordDecision(fixture.users.receptionA.id, rev1.id, "management", "approved")).status, 403);

      // 4. Order Reception reassigns item to designerOtherA with reason
      const reassigned = await request(fixture.users.receptionA.id, "PATCH", `/order-items/${itemId}`, {
        designerUserId: fixture.users.designerOtherA.id,
        reassignmentReason: "توزيع ضغط العمل بين المصممين",
      });
      assert.equal(reassigned.status, 200, JSON.stringify(reassigned.data));
      assert.equal(reassigned.data.designerUserId, fixture.users.designerOtherA.id);

      // Verify zero duplicate active tasks and full preservation of revisions + decisions
      const allTasks = await db
        .select()
        .from(schema.designerTasks)
        .where(eq(schema.designerTasks.itemId, itemId));
      const activeTasks = allTasks.filter((t) => !["completed", "cancelled"].includes(t.status));
      assert.equal(activeTasks.length, 1, "reassignment must leave exactly one active task");
      assert.equal(activeTasks[0].designerUserId, fixture.users.designerOtherA.id);

      // Current assignee can review the item's previous assignment history, including the reason.
      const reassignedTaskEvents = await request(
        fixture.users.designerOtherA.id,
        "GET",
        `/designer-tasks/${activeTasks[0].id}/events`,
      );
      assert.equal(reassignedTaskEvents.status, 200, JSON.stringify(reassignedTaskEvents.data));
      assert.ok(reassignedTaskEvents.data.some(
        (event) =>
          event.action === "cancelled" &&
          event.reason === "توزيع ضغط العمل بين المصممين",
      ));
      assert.ok(reassignedTaskEvents.data.some(
        (event) =>
          event.action === "assigned" &&
          event.designerUserId === fixture.users.designerOtherA.id,
      ));
      const previousAssigneeCannotReadCurrentTaskEvents = await request(
        fixture.users.designerA.id,
        "GET",
        `/designer-tasks/${activeTasks[0].id}/events`,
      );
      assert.equal(previousAssigneeCannotReadCurrentTaskEvents.status, 404);

      const preservedRevs = await request(fixture.users.managerA.id, "GET", `/order-items/${itemId}/revisions`);
      assert.equal(preservedRevs.status, 200);
      assert.equal(preservedRevs.data.length, 1);
      assert.equal(preservedRevs.data[0].decisions.length, 1);

      // 5. Project Board reflects updated designer immediately, then Admin approval moves it to production (ready_for_printing)
      const boardAfterReassign = await request(fixture.users.managerA.id, "GET", "/orders/project-board");
      const boardOrderAfterReassign = boardAfterReassign.data.orders.find((o) => o.id === orderId);
      assert.equal(boardOrderAfterReassign.workflowItems[0].designerUserId, fixture.users.designerOtherA.id);

      const rev2 = await createRevision(fixture, orderId, itemId, fixture.users.designerOtherA.id);
      assert.equal((await recordDecision(fixture.users.designerOtherA.id, rev2.id, "customer", "approved")).status, 201);
      assert.equal((await request(fixture.users.designerOtherA.id, "PATCH", `/order-items/${itemId}`, { designStatus: "under_review" })).status, 200);

      const boardPendingAdmin = await request(fixture.users.managerA.id, "GET", "/orders/project-board");
      assert.equal(
        boardPendingAdmin.data.orders.find((o) => o.id === orderId).workflowItems[0].workflowStatus,
        "awaiting_management_approval",
      );

      assert.equal((await recordDecision(fixture.users.managerA.id, rev2.id, "management", "approved")).status, 201);
      const boardProduction = await request(fixture.users.managerA.id, "GET", "/orders/project-board");
      assert.equal(
        boardProduction.data.orders.find((o) => o.id === orderId).workflowItems[0].workflowStatus,
        "ready_for_printing",
      );

      // Holding the order via Order Reception marks it on_hold on Project Board (excluded from active stages)
      assert.equal((await request(fixture.users.receptionA.id, "PATCH", `/orders/${orderId}`, { statusOverride: "on_hold", statusReason: "تعليق مؤقت" })).status, 200);
      const boardHeld = await request(fixture.users.managerA.id, "GET", "/orders/project-board");
      assert.equal(boardHeld.data.orders.find((o) => o.id === orderId).orderExceptionStatus, "on_hold");
    }),
  );

  await t.test("keeps assignment branch-restricted and allows manual assignment without a skill match", () =>
    withFixture(async (fixture) => {
      const { order, item } = await fixture.createItem();
      const requirement = await fixture.createRequiredCapability("required capability");
      await db.insert(schema.orderItemRequiredCapabilities).values({
        itemId: item.id,
        capabilityId: requirement.id,
      });
      const recommendations = await request(
        fixture.users.managerA.id,
        "GET",
        `/order-items/${item.id}/designer-recommendations`,
      );
      assert.equal(recommendations.status, 200, JSON.stringify(recommendations.data));
      assert.deepEqual(
        recommendations.data.eligibleDesigners.map((candidate) => candidate.designerId).sort(),
        [
          fixture.users.designerA.id,
          fixture.users.designerOtherA.id,
          fixture.users.designerThirdA.id,
          fixture.users.designerFourthA.id,
        ].sort(),
      );
      assert.ok(recommendations.data.eligibleDesigners.every(
        (candidate) => candidate.compatibilityPercent === 0,
      ));
      assert.ok(!recommendations.data.eligibleDesigners.some(
        (candidate) =>
          candidate.designerId === fixture.users.designerB.id ||
          candidate.designerId === fixture.users.designerInactiveA.id,
      ));
      assert.equal(recommendations.data.recommendations.length, 3);

      const createdTask = await request(fixture.users.managerA.id, "POST", `/order-items/${item.id}/tasks`, {});
      assert.equal(createdTask.status, 201);

      const designerCannotAssign = await request(
        fixture.users.designerA.id,
        "PATCH",
        `/order-items/${item.id}`,
        {
          designerUserId: fixture.users.designerOtherA.id,
          reassignmentReason: "designer permission check",
        },
      );
      assert.equal(designerCannotAssign.status, 403);

      const crossBranch = await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, {
        designerUserId: fixture.users.designerB.id,
        reassignmentReason: "test branch isolation",
      });
      assert.equal(crossBranch.status, 400);
      const missingReason = await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, {
        designerUserId: fixture.users.designerOtherA.id,
      });
      assert.equal(missingReason.status, 400);
      assert.equal((await readItem(item.id)).designerUserId, fixture.users.designerA.id);

      const reassigned = await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, {
        designerUserId: fixture.users.designerOtherA.id,
        reassignmentReason: "isolated test reassignment",
      });
      assert.equal(reassigned.status, 200, JSON.stringify(reassigned.data));
      assert.equal((await readItem(item.id)).designerUserId, fixture.users.designerOtherA.id);
      const tasks = await db.select().from(schema.designerTasks).where(eq(schema.designerTasks.itemId, item.id));
      assert.equal(tasks.length, 2);
      assert.equal(tasks.find((task) => task.designerUserId === fixture.users.designerA.id)?.status, "cancelled");
      assert.equal(tasks.find((task) => task.designerUserId === fixture.users.designerOtherA.id)?.status, "newly_assigned");
      const reassignmentEvents = await db.select().from(schema.designerTaskEvents)
        .where(eq(schema.designerTaskEvents.itemId, item.id));
      assert.ok(reassignmentEvents.some((event) => event.action === "cancelled"));
      const reassignmentNotifications = await db.select().from(schema.appNotifications)
        .where(eq(schema.appNotifications.itemId, item.id));
      assert.ok(reassignmentNotifications.some((notice) =>
        notice.recipientUserId === fixture.users.designerA.id && notice.kind === "task_reassigned",
      ));
      assert.ok(reassignmentNotifications.some((notice) =>
        notice.recipientUserId === fixture.users.designerOtherA.id && notice.kind === "task_assigned",
      ));
      const reassignmentOutbox = await db
        .select()
        .from(schema.pushNotificationOutbox)
        .where(inArray(
          schema.pushNotificationOutbox.notificationId,
          reassignmentNotifications.map((notification) => notification.id),
        ));
      assert.equal(reassignmentOutbox.length, reassignmentNotifications.length);
      const assignmentActivity = await db.select().from(schema.orderActivity)
        .where(eq(schema.orderActivity.orderId, order.id));
      assert.ok(assignmentActivity.some((event) =>
        event.action === "designer_reassigned" && event.summary.includes("isolated test reassignment"),
      ));

      const missingUnassignReason = await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, {
        designerUserId: null,
      });
      assert.equal(missingUnassignReason.status, 400);
      const unassigned = await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, {
        designerUserId: null,
        reassignmentReason: "isolated test unassignment",
      });
      assert.equal(unassigned.status, 200, JSON.stringify(unassigned.data));
      assert.equal((await readItem(item.id)).designerUserId, null);
      const adminAssigned = await request(fixture.users.admin.id, "PATCH", `/order-items/${item.id}`, {
        designerUserId: fixture.users.designerA.id,
      });
      assert.equal(adminAssigned.status, 200, JSON.stringify(adminAssigned.data));
      assert.equal((await readItem(item.id)).designerUserId, fixture.users.designerA.id);
    }),
  );

  await t.test("requires a cancellation reason and preserves the item when it is missing", () =>
    withFixture(async (fixture) => {
      const { order, item } = await fixture.createItem({ designRequired: false });
      const missingReason = await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, { status: "cancelled" });
      assert.equal(missingReason.status, 400);
      assert.equal((await readItem(item.id)).status, "new");
      const productionCancellation = await request(fixture.users.productionA.id, "PATCH", `/order-items/${item.id}`, {
        status: "cancelled",
        cancellationReason: "Production cannot cancel items directly",
      });
      assert.equal(productionCancellation.status, 403);
      const cancelled = await request(fixture.users.managerA.id, "PATCH", `/order-items/${item.id}`, {
        status: "cancelled",
        cancellationReason: "isolated test cancellation",
      });
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
      assert.equal((await readItem(item.id)).status, "cancelled");
      const singleItemOrder = await request(fixture.users.managerA.id, "GET", `/orders/${order.id}`);
      assert.equal(singleItemOrder.status, 200);
      assert.equal(singleItemOrder.data.orderExceptionStatus, "cancelled");
      assert.equal(singleItemOrder.data.cancellationReason, "isolated test cancellation");
      assert.ok(singleItemOrder.data.cancelledAt);
      const activeOrders = await request(fixture.users.managerA.id, "GET", "/orders");
      const cancelledOrders = await request(
        fixture.users.managerA.id,
        "GET",
        "/orders?orderExceptionStatus=cancelled",
      );
      assert.equal(activeOrders.data.some((entry) => entry.id === order.id), false);
      assert.ok(cancelledOrders.data.some((entry) => entry.id === order.id));
      const activity = await db.select().from(schema.orderActivity)
        .where(eq(schema.orderActivity.orderId, order.id));
      assert.ok(activity.some((event) =>
        event.action === "item_cancelled" &&
        event.summary.includes("حالة المنتج من «جديد» إلى «ملغي»") &&
        event.summary.includes("isolated test cancellation") &&
        event.actorUserId === fixture.users.managerA.id,
      ));
      assert.ok(activity.some((event) =>
        event.action === "order_cancelled" &&
        event.summary.includes("isolated test cancellation") &&
        event.actorUserId === fixture.users.managerA.id,
      ));
    }),
  );

  await t.test("integrates an approved designer request once and scopes its notifications to recipients", () =>
    withFixture(async (fixture) => {
      const { item } = await fixture.createItem();
      const submitted = await request(fixture.users.designerA.id, "POST", `/order-items/${item.id}/designer-requests`, {
        requestType: "additional_work",
        details: "isolated API test request",
      });
      assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
      const requestId = submitted.data.id;

      const nonAdminReview = await request(fixture.users.receptionA.id, "POST", `/designer-requests/${requestId}/review`, {
        outcome: "approved",
      });
      assert.equal(nonAdminReview.status, 403);
      const [approved, repeated] = await Promise.all([
        request(fixture.users.managerA.id, "POST", `/designer-requests/${requestId}/review`, {
          outcome: "approved",
        }),
        request(fixture.users.managerA.id, "POST", `/designer-requests/${requestId}/review`, {
          outcome: "approved",
        }),
      ]);
      assert.equal(approved.status, 200, JSON.stringify(approved.data));
      assert.equal(repeated.status, 200, JSON.stringify(repeated.data));
      assert.equal(repeated.data.integratedTaskId, approved.data.integratedTaskId);
      const tasks = await db.select().from(schema.designerTasks).where(eq(schema.designerTasks.itemId, item.id));
      assert.equal(tasks.length, 1);
      const events = await db.select().from(schema.designerRequestEvents)
        .where(eq(schema.designerRequestEvents.requestId, requestId));
      assert.equal(events.length, 2, "a repeated approval must not duplicate request history");

      const adminAInbox = await request(fixture.users.managerA.id, "GET", "/notifications");
      const receptionBInbox = await request(fixture.users.receptionB.id, "GET", "/notifications");
      const matching = adminAInbox.data.filter((entry) => entry.itemId === item.id);
      assert.ok(matching.some((entry) => entry.kind === "designer_request"));
      assert.deepEqual(receptionBInbox.data.filter((entry) => entry.itemId === item.id), []);
      const notification = matching.find((entry) => entry.kind === "designer_request");
      const recipientDetail = await request(
        fixture.users.managerA.id,
        "GET",
        `/notifications/${notification.id}`,
      );
      const otherRecipientDetail = await request(
        fixture.users.receptionB.id,
        "GET",
        `/notifications/${notification.id}`,
      );
      assert.equal(recipientDetail.status, 200);
      assert.equal(recipientDetail.data.id, notification.id);
      assert.equal(otherRecipientDetail.status, 404);
      const otherRecipientRead = await request(fixture.users.receptionB.id, "PATCH", `/notifications/${notification.id}/read`, {});
      assert.equal(otherRecipientRead.status, 404);
      const recipientRead = await request(fixture.users.managerA.id, "PATCH", `/notifications/${notification.id}/read`, {});
      assert.equal(recipientRead.status, 200);
      assert.ok(recipientRead.data.readAt);
    }),
  );

  await t.test("scopes private file requests, attachment records, and downloads to branch and assignment", () =>
    withFixture(async (fixture) => {
      const { order, item } = await fixture.createItem();
      const attachment = await fixture.createAttachment(order.id, item.id);
      const path = attachment.objectPath.replace(/^\/objects\//, "");

      const assignedDesignerDownload = await request(
        fixture.users.designerA.id,
        "GET",
        `/storage/objects/${path}`,
      );
      assert.equal(assignedDesignerDownload.status, 200);
      const managerDownload = await request(
        fixture.users.managerA.id,
        "GET",
        `/storage/objects/${path}`,
      );
      assert.equal(managerDownload.status, 200);
      const wrongDesignerDownload = await request(
        fixture.users.designerOtherA.id,
        "GET",
        `/storage/objects/${path}`,
      );
      assert.equal(wrongDesignerDownload.status, 404);
      const otherBranchDownload = await request(
        fixture.users.receptionB.id,
        "GET",
        `/storage/objects/${path}`,
      );
      assert.equal(otherBranchDownload.status, 404);

      const assignedUpload = await request(fixture.users.designerA.id, "POST", "/storage/uploads/request-url", {
        orderId: order.id,
        itemId: item.id,
        name: "next-proof.pdf",
        size: 30,
        contentType: "application/pdf",
      });
      assert.equal(assignedUpload.status, 200, JSON.stringify(assignedUpload.data));
      const storedUpload = storedObjects.get(assignedUpload.data.objectPath);
      const attachedByManager = await request(fixture.users.managerA.id, "POST", `/orders/${order.id}/attachments`, {
        fileName: "manager-added.pdf",
        objectPath: assignedUpload.data.objectPath,
        contentType: storedUpload.contentType,
        fileSize: storedUpload.bytes.length,
        itemId: item.id,
      });
      assert.equal(attachedByManager.status, 201, JSON.stringify(attachedByManager.data));
      const downloadedNewAttachment = await request(
        fixture.users.managerA.id,
        "GET",
        `/storage/objects/${attachedByManager.data.objectPath.replace(/^\/objects\//, "")}`,
      );
      assert.equal(downloadedNewAttachment.status, 200);
      const wrongDesignerUpload = await request(fixture.users.designerOtherA.id, "POST", "/storage/uploads/request-url", {
        orderId: order.id,
        itemId: item.id,
        name: "wrong-item.pdf",
        size: 30,
        contentType: "application/pdf",
      });
      assert.equal(wrongDesignerUpload.status, 404);
      const crossBranchAttach = await request(fixture.users.receptionB.id, "POST", `/orders/${order.id}/attachments`, {
        fileName: "blocked.pdf",
        objectPath: attachment.objectPath,
        contentType: "application/pdf",
        fileSize: attachment.fileSize,
        itemId: item.id,
      });
      assert.equal(crossBranchAttach.status, 404);
    }),
  );

  await t.test("returns order communication source and authorized item-scoped original reference files on GET /designer-tasks", () =>
    withFixture(async (fixture) => {
      // Create order with communication source + details and two items assigned to different designers
      const createdWithDetails = await request(fixture.users.receptionA.id, "POST", "/orders", {
        customerId: fixture.customer.id,
        branchId: fixture.branchA.id,
        source: "whatsapp",
        sourceDetails: "واتساب المبيعات - رقم 0599",
        items: [
          {
            productName: "علب فاخرة مع مراجع",
            quantity: 200,
            designRequired: true,
            designType: "new_design",
            designerUserId: fixture.users.designerA.id,
          },
          {
            productName: "ملصقات مصمم آخر",
            quantity: 100,
            designRequired: true,
            designType: "new_design",
            designerUserId: fixture.users.designerOtherA.id,
          },
        ],
      });
      assert.equal(createdWithDetails.status, 201, JSON.stringify(createdWithDetails.data));
      const orderId = createdWithDetails.data.id;
      const itemA = createdWithDetails.data.items[0];
      const itemOther = createdWithDetails.data.items[1];
      fixture.trackOrder(orderId, itemA.id);
      fixture.trackOrder(orderId, itemOther.id);

      // Create a second order with null sourceDetails to verify graceful null handling
      const createdWithoutDetails = await request(fixture.users.receptionA.id, "POST", "/orders", {
        customerId: fixture.customer.id,
        branchId: fixture.branchA.id,
        source: "in_person",
        sourceDetails: null,
        items: [
          {
            productName: "بروشور بدون تفاصيل مصدر",
            quantity: 50,
            designRequired: true,
            designType: "modification",
            designerUserId: fixture.users.designerA.id,
          },
        ],
      });
      assert.equal(createdWithoutDetails.status, 201, JSON.stringify(createdWithoutDetails.data));
      const itemNoDetails = createdWithoutDetails.data.items[0];
      fixture.trackOrder(createdWithoutDetails.data.id, itemNoDetails.id);

      // Helper to upload & attach a file via the real storage endpoints
      const attachFile = async (actorId, targetOrderId, targetItemId, fileName) => {
        const up = await request(actorId, "POST", "/storage/uploads/request-url", {
          orderId: targetOrderId,
          ...(targetItemId !== null ? { itemId: targetItemId } : {}),
          name: fileName,
          size: 30,
          contentType: "application/pdf",
        });
        assert.equal(up.status, 200, JSON.stringify(up.data));
        const stored = storedObjects.get(up.data.objectPath);
        const att = await request(actorId, "POST", `/orders/${targetOrderId}/attachments`, {
          fileName,
          objectPath: up.data.objectPath,
          contentType: stored.contentType,
          fileSize: stored.bytes.length,
          ...(targetItemId !== null ? { itemId: targetItemId } : {}),
        });
        assert.equal(att.status, 201, JSON.stringify(att.data));
        return att.data;
      };

      // 1. Original reference file attached by Order Reception to itemA
      const origRefA = await attachFile(fixture.users.receptionA.id, orderId, itemA.id, "customer-brief.pdf");
      // 2. Order-level attachment (itemId = null) — must NOT leak to designer tasks or downloads
      const orderLevelAtt = await attachFile(fixture.users.receptionA.id, orderId, null, "general-order-note.pdf");
      // 3. Another item's attachment — must NOT leak to designerA
      const otherItemAtt = await attachFile(fixture.users.receptionA.id, orderId, itemOther.id, "other-item-ref.pdf");
      // 4. Subsequent design revision (appearance_change) — must stay separate from referenceFiles
      const revisionAtt = await attachFile(fixture.users.designerA.id, orderId, itemA.id, "designer-v1.pdf");
      const createdRev = await request(fixture.users.designerA.id, "POST", `/order-items/${itemA.id}/revisions`, {
        attachmentId: revisionAtt.id,
        revisionKind: "appearance_change",
        notes: "النسخة الأولى",
      });
      assert.equal(createdRev.status, 201, JSON.stringify(createdRev.data));
      // 5. Designer additional-work request file — must stay separate from referenceFiles
      const requestAtt = await attachFile(fixture.users.designerA.id, orderId, itemA.id, "extra-request.pdf");
      const createdReq = await request(fixture.users.designerA.id, "POST", `/order-items/${itemA.id}/designer-requests`, {
        requestType: "additional_work",
        details: "ملف مرجعي لطلب إضافي",
        attachmentIds: [requestAtt.id],
      });
      assert.equal(createdReq.status, 201, JSON.stringify(createdReq.data));

      // Verify GET /designer-tasks for designerA
      const tasksRes = await request(fixture.users.designerA.id, "GET", "/designer-tasks");
      assert.equal(tasksRes.status, 200, JSON.stringify(tasksRes.data));
      const taskA = tasksRes.data.find((task) => task.itemId === itemA.id);
      const taskNoDetails = tasksRes.data.find((task) => task.itemId === itemNoDetails.id);
      assert.ok(taskA, "assigned itemA must appear in designerA tasks");
      assert.ok(taskNoDetails, "assigned itemNoDetails must appear in designerA tasks");
      assert.equal(tasksRes.data.some((task) => task.itemId === itemOther.id), false);

      // Verify orderSource and orderSourceDetails
      assert.equal(taskA.orderSource, "whatsapp");
      assert.equal(taskA.orderSourceDetails, "واتساب المبيعات - رقم 0599");
      assert.equal(taskNoDetails.orderSource, "in_person");
      assert.equal(taskNoDetails.orderSourceDetails, null);

      // Verify referenceFiles contains ONLY the original reference file for itemA
      assert.deepEqual(
        taskA.referenceFiles.map((file) => file.id),
        [origRefA.id],
      );
      assert.equal(taskA.referenceFiles[0].fileName, "customer-brief.pdf");
      assert.deepEqual(taskNoDetails.referenceFiles, []);

      // Verify download authorization for original reference files vs unrelated attachments
      const origKey = origRefA.objectPath.replace(/^\/objects\//, "");
      const orderLevelKey = orderLevelAtt.objectPath.replace(/^\/objects\//, "");
      const otherItemKey = otherItemAtt.objectPath.replace(/^\/objects\//, "");

      assert.equal((await request(fixture.users.designerA.id, "GET", `/storage/objects/${origKey}`)).status, 200);
      assert.equal((await request(fixture.users.designerOtherA.id, "GET", `/storage/objects/${origKey}`)).status, 404);
      assert.equal((await request(fixture.users.designerA.id, "GET", `/storage/objects/${orderLevelKey}`)).status, 404);
      assert.equal((await request(fixture.users.designerA.id, "GET", `/storage/objects/${otherItemKey}`)).status, 404);
    }),
  );
});

test("employee deactivation and reactivation preserve assignment history", async (t) => {
  await t.test("deactivates without assignments, blocks access, and reactivates without assigning work", () =>
    withFixture(async (fixture) => {
      const employee = fixture.users.designerFourthA;
      const { item } = await fixture.createItem({ designerUserId: null });
      const currentAssignments = await request(
        fixture.users.admin.id,
        "GET",
        `/users/${employee.id}/deactivation-assignments`,
      );
      assert.equal(currentAssignments.status, 200, JSON.stringify(currentAssignments.data));
      assert.deepEqual(currentAssignments.data, []);

      const deactivated = await request(
        fixture.users.admin.id,
        "POST",
        `/users/${employee.id}/deactivate`,
      );
      assert.equal(deactivated.status, 200, JSON.stringify(deactivated.data));
      assert.equal(deactivated.data.status, "suspended");
      assert.ok(clerkBannedUserIds.has(employee.id), "the Clerk identity must be banned");

      const blockedTasks = await request(employee.id, "GET", "/designer-tasks");
      assert.equal(blockedTasks.status, 403);
      const rejectedAssignment = await request(
        fixture.users.admin.id,
        "PATCH",
        `/order-items/${item.id}`,
        { designerUserId: employee.id },
      );
      assert.equal(rejectedAssignment.status, 400);
      assert.equal((await readItem(item.id)).designerUserId, null);

      const reactivated = await request(
        fixture.users.admin.id,
        "POST",
        `/users/${employee.id}/reactivate`,
      );
      assert.equal(reactivated.status, 200, JSON.stringify(reactivated.data));
      assert.equal(reactivated.data.status, "active");
      assert.equal(clerkBannedUserIds.has(employee.id), false);
      assert.equal((await request(employee.id, "GET", "/designer-tasks")).status, 200);
      assert.equal((await readItem(item.id)).designerUserId, null);

      const events = await db
        .select()
        .from(schema.userAccountEvents)
        .where(eq(schema.userAccountEvents.userId, employee.id))
        .orderBy(schema.userAccountEvents.id);
      assert.deepEqual(events.map((event) => event.action), ["deactivated", "reactivated"]);
      assert.ok(events.every((event) => event.actorUserId === fixture.users.admin.id));
      assert.ok(events.every((event) => event.occurredAt instanceof Date));
      const savedEmployee = await db
        .select({ id: schema.appUsers.id })
        .from(schema.appUsers)
        .where(eq(schema.appUsers.id, employee.id))
        .limit(1);
      assert.equal(savedEmployee.length, 1, "reactivation must preserve the employee record");
    }),
  );

  await t.test("refuses deactivation until every active assignment has a successful replacement", () =>
    withFixture(async (fixture) => {
      const employee = fixture.users.designerA;
      const { item } = await fixture.createItem();
      const blocked = await request(
        fixture.users.admin.id,
        "POST",
        `/users/${employee.id}/deactivate`,
      );
      assert.equal(blocked.status, 409);
      assert.match(blocked.data.error, /Reassign all active design assignments/);
      assert.equal((await readItem(item.id)).designerUserId, employee.id);
      assert.equal(
        (await db.select().from(schema.appUsers).where(eq(schema.appUsers.id, employee.id)).limit(1))[0].status,
        "active",
      );
      assert.equal(clerkBannedUserIds.has(employee.id), false);

      const genericStatusEdit = await request(
        fixture.users.admin.id,
        "PATCH",
        `/users/${employee.id}`,
        { status: "suspended" },
      );
      assert.equal(genericStatusEdit.status, 400);

      const invalidReplacement = await request(
        fixture.users.admin.id,
        "PATCH",
        `/order-items/${item.id}`,
        {
          designerUserId: fixture.users.designerInactiveA.id,
          reassignmentReason: "إعادة توزيع بسبب إيقاف الموظف",
        },
      );
      assert.equal(invalidReplacement.status, 400);
      assert.equal(
        (await request(fixture.users.admin.id, "POST", `/users/${employee.id}/deactivate`)).status,
        409,
      );
      assert.equal(clerkBannedUserIds.has(employee.id), false);
    }),
  );

  await t.test("reassigns multiple items to one replacement and never restores them on reactivation", () =>
    withFixture(async (fixture) => {
      const employee = fixture.users.designerA;
      const replacement = fixture.users.designerOtherA;
      const first = await fixture.createItem();
      const second = await fixture.createItem();
      const firstTask = await createTrackedDesignerTask(fixture, first.item.id, employee.id, "in_design");
      const secondTask = await createTrackedDesignerTask(fixture, second.item.id, employee.id, "newly_assigned");

      const impact = await request(
        fixture.users.admin.id,
        "GET",
        `/users/${employee.id}/deactivation-assignments`,
      );
      assert.equal(impact.status, 200, JSON.stringify(impact.data));
      assert.equal(impact.data.length, 2);
      const firstAssignment = impact.data.find((assignment) => assignment.itemId === first.item.id);
      assert.ok(firstAssignment);
      const eligibleIds = firstAssignment.eligibleDesigners.map((designer) => designer.designerId);
      assert.ok(eligibleIds.includes(replacement.id));
      assert.equal(eligibleIds.includes(fixture.users.designerInactiveA.id), false);
      assert.equal(eligibleIds.includes(fixture.users.designerB.id), false);
      assert.deepEqual(firstAssignment.activeTaskStatuses, ["in_design"]);

      for (const item of [first.item, second.item]) {
        const reassigned = await request(
          fixture.users.admin.id,
          "PATCH",
          `/order-items/${item.id}`,
          {
            designerUserId: replacement.id,
            reassignmentReason: "توزيع المهام قبل إيقاف حساب المصمم",
          },
        );
        assert.equal(reassigned.status, 200, JSON.stringify(reassigned.data));
      }

      const deactivated = await request(
        fixture.users.admin.id,
        "POST",
        `/users/${employee.id}/deactivate`,
      );
      assert.equal(deactivated.status, 200, JSON.stringify(deactivated.data));
      assert.equal((await request(employee.id, "GET", "/designer-tasks")).status, 403);

      for (const item of [first.item, second.item]) {
        assert.equal((await readItem(item.id)).designerUserId, replacement.id);
      }
      for (const oldTask of [firstTask, secondTask]) {
        const [savedTask] = await db
          .select()
          .from(schema.designerTasks)
          .where(eq(schema.designerTasks.id, oldTask.id))
          .limit(1);
        assert.equal(savedTask.status, "cancelled");
        const events = await db
          .select()
          .from(schema.designerTaskEvents)
          .where(eq(schema.designerTaskEvents.taskId, oldTask.id));
        const cancellation = events.find((event) => event.action === "cancelled");
        assert.ok(cancellation);
        assert.equal(cancellation.reason, "توزيع المهام قبل إيقاف حساب المصمم");
      }
      const activity = await db
        .select()
        .from(schema.orderActivity)
        .where(inArray(schema.orderActivity.orderId, [first.order.id, second.order.id]));
      assert.equal(activity.filter((event) => event.action === "designer_reassigned").length, 2);
      assert.ok(activity.some((event) => event.summary.includes("توزيع المهام قبل إيقاف حساب المصمم")));

      const reactivated = await request(
        fixture.users.admin.id,
        "POST",
        `/users/${employee.id}/reactivate`,
      );
      assert.equal(reactivated.status, 200, JSON.stringify(reactivated.data));
      assert.equal(reactivated.data.status, "active");
      assert.equal((await request(employee.id, "GET", "/designer-tasks")).status, 200);
      for (const item of [first.item, second.item]) {
        assert.equal((await readItem(item.id)).designerUserId, replacement.id);
      }
      const replacementTasks = await db
        .select()
        .from(schema.designerTasks)
        .where(
          and(
            inArray(schema.designerTasks.itemId, [first.item.id, second.item.id]),
            eq(schema.designerTasks.designerUserId, replacement.id),
          ),
        );
      assert.equal(replacementTasks.length, 2);
      assert.ok(replacementTasks.every((task) => task.status === "newly_assigned"));
    }),
  );

  await t.test("supports different eligible replacements for different assignments", () =>
    withFixture(async (fixture) => {
      const employee = fixture.users.designerA;
      const replacements = [fixture.users.designerOtherA, fixture.users.designerThirdA];
      const items = [await fixture.createItem(), await fixture.createItem()];
      for (let index = 0; index < items.length; index += 1) {
        const result = await request(
          fixture.users.admin.id,
          "PATCH",
          `/order-items/${items[index].item.id}`,
          {
            designerUserId: replacements[index].id,
            reassignmentReason: "تقسيم مهام المصمم قبل إيقاف الحساب",
          },
        );
        assert.equal(result.status, 200, JSON.stringify(result.data));
      }
      const deactivated = await request(
        fixture.users.admin.id,
        "POST",
        `/users/${employee.id}/deactivate`,
      );
      assert.equal(deactivated.status, 200, JSON.stringify(deactivated.data));
      for (let index = 0; index < items.length; index += 1) {
        assert.equal((await readItem(items[index].item.id)).designerUserId, replacements[index].id);
      }
    }),
  );

  await t.test("restricts deactivation, assignment review, and reactivation to Admin users", () =>
    withFixture(async (fixture) => {
      const activeEmployee = fixture.users.designerA;
      const suspendedEmployee = fixture.users.designerInactiveA;
      const unauthorizedRequests = [
        request(
          fixture.users.receptionA.id,
          "GET",
          `/users/${activeEmployee.id}/deactivation-assignments`,
        ),
        request(
          fixture.users.receptionA.id,
          "POST",
          `/users/${activeEmployee.id}/deactivate`,
        ),
        request(
          fixture.users.receptionA.id,
          "POST",
          `/users/${suspendedEmployee.id}/reactivate`,
        ),
      ];
      const results = await Promise.all(unauthorizedRequests);
      assert.deepEqual(results.map((result) => result.status), [403, 403, 403]);
      assert.equal((await readItem((await fixture.createItem()).item.id)).designerUserId, activeEmployee.id);
      assert.equal(clerkBannedUserIds.has(activeEmployee.id), false);
      assert.equal(clerkBannedUserIds.has(suspendedEmployee.id), false);
    }),
  );
});

test("order-level cancellation workflow across orders, designer tasks, and notifications", async (t) => {
  await t.test("cancelling an order removes active tasks, blocks workflow mutations, notifies assigned designers once, and preserves history", () =>
    withFixture(async (fixture) => {
      const designerA = fixture.users.designerA;
      const designerB = fixture.users.designerOtherA;
      const admin = fixture.users.admin;

      // Create an order with two items assigned to two different designers, plus a second item for designerA to verify deduplication.
      const { order, item: itemA1 } = await fixture.createItem({
        designerUserId: designerA.id,
      });
      const [itemA2] = await db
        .insert(schema.orderItems)
        .values({
          orderId: order.id,
          productName: "Second Product for Designer A",
          quantity: "250",
          designRequired: true,
          designType: "new_design",
          designerUserId: designerA.id,
          status: "new",
          designStatus: "waiting",
        })
        .returning();
      const [itemB1] = await db
        .insert(schema.orderItems)
        .values({
          orderId: order.id,
          productName: "Product for Designer B",
          quantity: "500",
          designRequired: true,
          designType: "new_design",
          designerUserId: designerB.id,
          status: "new",
          designStatus: "waiting",
        })
        .returning();

      // Start tasks, upload a revision, record a customer decision, and submit a designer request so history exists before cancellation.
      const taskA1 = await request(designerA.id, "POST", `/order-items/${itemA1.id}/tasks`);
      assert.equal(taskA1.status, 201);
      const taskA2 = await request(designerA.id, "POST", `/order-items/${itemA2.id}/tasks`);
      assert.equal(taskA2.status, 201);
      const taskB1 = await request(designerB.id, "POST", `/order-items/${itemB1.id}/tasks`);
      assert.equal(taskB1.status, 201);

      const revision = await createRevision(fixture, order.id, itemA1.id, designerA.id);
      const customerDecision = await request(
        designerA.id,
        "POST",
        `/design-revisions/${revision.id}/decisions`,
        { reviewerType: "customer", outcome: "approved", notes: "موافقة العميل قبل الإلغاء" },
      );
      assert.equal(customerDecision.status, 201, JSON.stringify(customerDecision.data));

      const designerReq = await request(
        designerA.id,
        "POST",
        `/order-items/${itemA1.id}/designer-requests`,
        { requestType: "additional_work", details: "توضيح مقاس قبل الإلغاء" },
      );
      assert.equal(designerReq.status, 201, JSON.stringify(designerReq.data));

      // Verify order and tasks are active before cancellation.
      const activeBefore = await request(admin.id, "GET", "/orders");
      assert.equal(activeBefore.status, 200);
      assert.ok(activeBefore.data.some((o) => o.id === order.id));
      const tasksABefore = await request(designerA.id, "GET", "/designer-tasks");
      assert.ok(tasksABefore.data.some((row) => row.itemId === itemA1.id));
      const tasksBBefore = await request(designerB.id, "GET", "/designer-tasks");
      assert.ok(tasksBBefore.data.some((row) => row.itemId === itemB1.id));

      // Cancel the entire order.
      const cancelReason = "العميل ألغى الطلب بالكامل";
      const cancelRes = await request(admin.id, "PATCH", `/orders/${order.id}`, {
        statusOverride: "cancelled",
        statusReason: cancelReason,
      });
      assert.equal(cancelRes.status, 200, JSON.stringify(cancelRes.data));
      assert.equal(cancelRes.data.orderExceptionStatus, "cancelled");
      assert.equal(cancelRes.data.cancellationReason, cancelReason);
      assert.ok(cancelRes.data.cancelledAt);

      // 1. Active designer tasks must no longer include cancelled order items.
      const tasksAAfter = await request(designerA.id, "GET", "/designer-tasks");
      assert.equal(tasksAAfter.status, 200);
      assert.equal(tasksAAfter.data.some((row) => row.orderId === order.id), false);
      const tasksBAfter = await request(designerB.id, "GET", "/designer-tasks");
      assert.equal(tasksBAfter.status, 200);
      assert.equal(tasksBAfter.data.some((row) => row.orderId === order.id), false);

      // Verify tasks are preserved in DB with status='cancelled' and task cancellation events recorded.
      const savedTasks = await db
        .select()
        .from(schema.designerTasks)
        .where(inArray(schema.designerTasks.id, [taskA1.data.id, taskA2.data.id, taskB1.data.id]));
      assert.equal(savedTasks.length, 3);
      assert.ok(savedTasks.every((row) => row.status === "cancelled"));

      // 2 & 3. Direct API mutations on cancelled order/items/tasks/revisions/requests/uploads are rejected with 409.
      assert.equal(
        (await request(designerA.id, "POST", `/designer-tasks/${taskA1.data.id}/transitions`, {
          status: "in_design",
        })).status,
        409,
      );
      assert.equal(
        (await request(designerA.id, "POST", `/order-items/${itemA1.id}/tasks`)).status,
        409,
      );
      assert.equal(
        (await request(designerA.id, "PATCH", `/order-items/${itemA1.id}`, {
          designStatus: "under_review",
        })).status,
        409,
      );
      const extraAttachment = await fixture.createAttachment(order.id, itemA1.id);
      assert.equal(
        (await request(designerA.id, "POST", `/order-items/${itemA1.id}/revisions`, {
          attachmentId: extraAttachment.id,
          revisionKind: "appearance_change",
          notes: "should fail",
        })).status,
        409,
      );
      assert.equal(
        (await request(admin.id, "POST", `/design-revisions/${revision.id}/decisions`, {
          reviewerType: "management",
          outcome: "approved",
        })).status,
        409,
      );
      assert.equal(
        (await request(designerA.id, "POST", `/order-items/${itemA1.id}/designer-requests`, {
          requestType: "modification",
          details: "should fail",
        })).status,
        409,
      );
      assert.equal(
        (await request(admin.id, "POST", `/designer-requests/${designerReq.data.id}/review`, {
          outcome: "approved",
        })).status,
        409,
      );
      assert.equal(
        (await request(designerA.id, "POST", "/storage/uploads/request-url", {
          orderId: order.id,
          itemId: itemA1.id,
          name: "blocked.pdf",
          size: 128,
          contentType: "application/pdf",
        })).status,
        409,
      );
      assert.equal(
        (await request(admin.id, "PATCH", `/orders/${order.id}`, {
          notes: "should be read-only",
        })).status,
        409,
      );

      // 4. Reassignment cannot reactivate tasks on cancelled orders, and cancelled order does not block deactivation or count toward active workload.
      assert.equal(
        (await request(admin.id, "PATCH", `/order-items/${itemA1.id}`, {
          designerUserId: fixture.users.designerThirdA.id,
          reassignmentReason: "attempt reassign cancelled order",
        })).status,
        409,
      );
      const deactivationAssignments = await request(
        admin.id,
        "GET",
        `/users/${designerA.id}/deactivation-assignments`,
      );
      assert.equal(deactivationAssignments.status, 200);
      assert.equal(
        deactivationAssignments.data.some((row) => row.orderId === order.id),
        false,
      );

      // Check designer workload recommendation on a separate active item does not count the cancelled order's items.
      const { item: activeProbeItem } = await fixture.createItem({
        designerUserId: null,
      });
      const recRes = await request(
        admin.id,
        "GET",
        `/order-items/${activeProbeItem.id}/designer-recommendations`,
      );
      assert.equal(recRes.status, 200);
      const designerARec = recRes.data.recommendations.find((r) => r.designer.id === designerA.id);
      assert.ok(designerARec);
      assert.equal(designerARec.workload.activeTaskCount, 0);

      // 5 & 6. Each assigned designer received exactly one order_cancelled notification with order number and customer name.
      const notifsA = await request(designerA.id, "GET", "/notifications");
      const cancelNotifsA = notifsA.data.filter((n) => n.kind === "order_cancelled" && n.orderId === order.id);
      assert.equal(cancelNotifsA.length, 1);
      assert.ok(cancelNotifsA[0].message.includes(order.orderNumber));
      assert.ok(cancelNotifsA[0].message.includes(`${fixture.prefix} customer`));

      const notifsB = await request(designerB.id, "GET", "/notifications");
      const cancelNotifsB = notifsB.data.filter((n) => n.kind === "order_cancelled" && n.orderId === order.id);
      assert.equal(cancelNotifsB.length, 1);
      assert.ok(cancelNotifsB[0].message.includes(order.orderNumber));

      // Idempotent re-cancellation must NOT duplicate notifications or activity events.
      const idempotentCancel = await request(admin.id, "PATCH", `/orders/${order.id}`, {
        statusOverride: "cancelled",
        statusReason: cancelReason,
      });
      assert.equal(idempotentCancel.status, 200);
      const notifsAAfterRepeat = (await request(designerA.id, "GET", "/notifications")).data.filter(
        (n) => n.kind === "order_cancelled" && n.orderId === order.id,
      );
      assert.equal(notifsAAfterRepeat.length, 1);

      // 7 & 8. Cancelled order disappears from active Orders list and appears in Cancelled Orders list.
      const activeOrdersAfter = await request(admin.id, "GET", "/orders");
      assert.equal(activeOrdersAfter.status, 200);
      assert.equal(activeOrdersAfter.data.some((o) => o.id === order.id), false);

      const cancelledOrdersList = await request(
        admin.id,
        "GET",
        "/orders?orderExceptionStatus=cancelled",
      );
      assert.equal(cancelledOrdersList.status, 200);
      const listedCancelled = cancelledOrdersList.data.find((o) => o.id === order.id);
      assert.ok(listedCancelled);
      assert.equal(listedCancelled.cancellationReason, cancelReason);
      assert.ok(listedCancelled.cancelledAt);

      // 9. Historical revisions, decisions, requests, order details, and activity events remain accessible.
      const detailAfter = await request(admin.id, "GET", `/orders/${order.id}`);
      assert.equal(detailAfter.status, 200);
      assert.equal(detailAfter.data.items.length, 3);
      const revisionsAfter = await request(admin.id, "GET", `/order-items/${itemA1.id}/revisions`);
      assert.equal(revisionsAfter.status, 200);
      assert.equal(revisionsAfter.data.length, 1);
      assert.equal(revisionsAfter.data[0].decisions.length, 1);
      const requestsAfter = await request(admin.id, "GET", `/order-items/${itemA1.id}/designer-requests`);
      assert.equal(requestsAfter.status, 200);
      assert.equal(requestsAfter.data.length, 1);
      const activityAfter = await request(admin.id, "GET", `/orders/${order.id}/activity`);
      assert.equal(activityAfter.status, 200);
      const cancelEvents = activityAfter.data.filter((e) => e.action === "order_cancelled");
      assert.equal(cancelEvents.length, 1);
      assert.equal(cancelEvents[0].actorUserId, admin.id);
      assert.ok(cancelEvents[0].summary.includes(cancelReason));
    }),
  );

  await t.test("held orders and individual item cancellation keep existing behavior separate from whole-order cancellation", () =>
    withFixture(async (fixture) => {
      const admin = fixture.users.admin;
      const designerA = fixture.users.designerA;

      // 10. Held order remains in active Orders list and its task stays active (not cancelled).
      const { order: heldOrder, item: heldItem } = await fixture.createItem({
        designerUserId: designerA.id,
      });
      const heldTask = await request(designerA.id, "POST", `/order-items/${heldItem.id}/tasks`);
      assert.equal(heldTask.status, 201);
      const holdRes = await request(admin.id, "PATCH", `/orders/${heldOrder.id}`, {
        statusOverride: "on_hold",
        statusReason: "تأجيل مؤقت من العميل",
      });
      assert.equal(holdRes.status, 200);
      const activeOrders = await request(admin.id, "GET", "/orders");
      assert.ok(activeOrders.data.some((o) => o.id === heldOrder.id));
      const cancelledOrders = await request(admin.id, "GET", "/orders?orderExceptionStatus=cancelled");
      assert.equal(cancelledOrders.data.some((o) => o.id === heldOrder.id), false);

      // 11. Individual product cancellation cancels only that product's active task, blocks designer edits on it, and does NOT cancel the entire order.
      const { order: multiOrder, item: item1 } = await fixture.createItem({
        designerUserId: designerA.id,
      });
      const [item2] = await db.insert(schema.orderItems).values({
        orderId: multiOrder.id,
        productName: "Remaining Active Product",
        quantity: "300",
        designRequired: true,
        designType: "new_design",
        designerUserId: designerA.id,
        status: "new",
        designStatus: "waiting",
      }).returning();
      const [deliveredItem] = await db.insert(schema.orderItems).values({
        orderId: multiOrder.id,
        productName: "Historical Delivered Product",
        quantity: "1",
        designRequired: false,
        status: "delivered",
      }).returning();
      const item1Task = await request(designerA.id, "POST", `/order-items/${item1.id}/tasks`);
      assert.equal(item1Task.status, 201);
      const item2Task = await request(designerA.id, "POST", `/order-items/${item2.id}/tasks`);
      assert.equal(item2Task.status, 201);

      const cancelItemRes = await request(admin.id, "PATCH", `/order-items/${item1.id}`, {
        status: "cancelled",
        cancellationReason: "إلغاء منتج واحد فقط",
      });
      assert.equal(cancelItemRes.status, 200, JSON.stringify(cancelItemRes.data));
      const multiDetail = await request(admin.id, "GET", `/orders/${multiOrder.id}`);
      assert.equal(multiDetail.status, 200);
      assert.equal(multiDetail.data.orderExceptionStatus, "none");
      const activeAfterItemCancel = await request(admin.id, "GET", "/orders");
      assert.ok(activeAfterItemCancel.data.some((o) => o.id === multiOrder.id));
      const cancelledAfterItemCancel = await request(
        admin.id,
        "GET",
        "/orders?orderExceptionStatus=cancelled",
      );
      assert.equal(cancelledAfterItemCancel.data.some((o) => o.id === multiOrder.id), false);

      // Cancelled item disappears from designer's active tasks while remaining active item stays visible.
      const designerTasksAfterItemCancel = await request(designerA.id, "GET", "/designer-tasks");
      assert.equal(designerTasksAfterItemCancel.status, 200);
      assert.equal(designerTasksAfterItemCancel.data.some((row) => row.itemId === item1.id), false);
      assert.equal(designerTasksAfterItemCancel.data.some((row) => row.itemId === item2.id), true);

      // Cancelled item's task is marked cancelled in DB and cannot be modified by designer.
      const [savedItem1Task] = await db
        .select()
        .from(schema.designerTasks)
        .where(eq(schema.designerTasks.id, item1Task.data.id))
        .limit(1);
      assert.equal(savedItem1Task.status, "cancelled");
      assert.equal(
        (await request(designerA.id, "PATCH", `/order-items/${item1.id}`, {
          designStatus: "in_progress",
        })).status,
        409,
      );
      assert.equal(
        (await request(designerA.id, "POST", `/designer-tasks/${item1Task.data.id}/transitions`, {
          status: "in_design",
        })).status,
        409,
      );
      assert.equal(
        (await request(designerA.id, "POST", "/storage/uploads/request-url", {
          orderId: multiOrder.id,
          itemId: item1.id,
          name: "blocked-item.pdf",
          size: 128,
          contentType: "application/pdf",
        })).status,
        409,
      );

      // Cancelling the last active product auto-cancels the order, while delivered history remains intact.
      const cancelLastActive = await request(admin.id, "PATCH", `/order-items/${item2.id}`, {
        status: "cancelled",
        cancellationReason: "إلغاء آخر منتج نشط",
      });
      assert.equal(cancelLastActive.status, 200, JSON.stringify(cancelLastActive.data));
      const autoCancelledDetail = await request(admin.id, "GET", `/orders/${multiOrder.id}`);
      assert.equal(autoCancelledDetail.data.orderExceptionStatus, "cancelled");
      assert.equal(autoCancelledDetail.data.cancellationReason, "إلغاء آخر منتج نشط");
      assert.ok(autoCancelledDetail.data.cancelledAt);
      assert.equal((await readItem(deliveredItem.id)).status, "delivered");
      const activeAfterLastCancel = await request(admin.id, "GET", "/orders");
      assert.equal(activeAfterLastCancel.data.some((o) => o.id === multiOrder.id), false);
      const cancelledAfterLastCancel = await request(
        admin.id,
        "GET",
        "/orders?orderExceptionStatus=cancelled",
      );
      assert.ok(cancelledAfterLastCancel.data.some((o) => o.id === multiOrder.id));

      const productCancellationNotifications = await db
        .select()
        .from(schema.appNotifications)
        .where(and(
          inArray(schema.appNotifications.itemId, [item1.id, item2.id]),
          inArray(schema.appNotifications.kind, ["task_cancelled", "order_cancelled"]),
        ));
      assert.equal(
        productCancellationNotifications.filter((entry) => entry.itemId === item1.id).length,
        1,
      );
      assert.equal(
        productCancellationNotifications.find((entry) => entry.itemId === item1.id)?.kind,
        "task_cancelled",
      );
      assert.equal(
        productCancellationNotifications.filter((entry) => entry.itemId === item2.id).length,
        1,
      );
      assert.equal(
        productCancellationNotifications.find((entry) => entry.itemId === item2.id)?.kind,
        "order_cancelled",
      );
      const cancellationEventsBeforeRepeat = await db
        .select()
        .from(schema.orderActivity)
        .where(and(
          eq(schema.orderActivity.orderId, multiOrder.id),
          inArray(schema.orderActivity.action, ["item_cancelled", "order_cancelled"]),
        ));
      assert.equal(cancellationEventsBeforeRepeat.filter((event) => event.action === "item_cancelled").length, 2);
      assert.equal(cancellationEventsBeforeRepeat.filter((event) => event.action === "order_cancelled").length, 1);

      const repeatedProductCancellation = await request(admin.id, "PATCH", `/order-items/${item2.id}`, {
        status: "cancelled",
        cancellationReason: "إلغاء آخر منتج نشط",
      });
      assert.equal(repeatedProductCancellation.status, 409);
      const notificationsAfterRepeat = await db
        .select()
        .from(schema.appNotifications)
        .where(and(
          inArray(schema.appNotifications.itemId, [item1.id, item2.id]),
          inArray(schema.appNotifications.kind, ["task_cancelled", "order_cancelled"]),
        ));
      const cancellationEventsAfterRepeat = await db
        .select()
        .from(schema.orderActivity)
        .where(and(
          eq(schema.orderActivity.orderId, multiOrder.id),
          inArray(schema.orderActivity.action, ["item_cancelled", "order_cancelled"]),
        ));
      assert.equal(notificationsAfterRepeat.length, productCancellationNotifications.length);
      assert.equal(cancellationEventsAfterRepeat.length, cancellationEventsBeforeRepeat.length);
    }),
  );
});
