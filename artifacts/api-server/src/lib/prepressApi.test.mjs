import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test, { mock } from "node:test";
import express from "express";
import { and, eq, inArray, isNull } from "drizzle-orm";

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();
assert.ok(testDatabaseUrl, "Set TEST_DATABASE_URL to an isolated local *_test PostgreSQL database.");
assert.notEqual(testDatabaseUrl, process.env.DATABASE_URL?.trim(), "TEST_DATABASE_URL must not match DATABASE_URL.");
const parsedTestUrl = new URL(testDatabaseUrl);
assert.ok(["127.0.0.1", "localhost"].includes(parsedTestUrl.hostname), "TEST_DATABASE_URL must be loopback.");
assert.ok(parsedTestUrl.pathname.replace(/^\//, "").endsWith("_test"), "TEST_DATABASE_URL database name must end with _test.");
process.env.DATABASE_URL = testDatabaseUrl;

const storedObjects = new Map();
const fakeUploadPrefix = "https://isolated-test-storage.invalid";

mock.module("@clerk/express", {
  namedExports: {
    getAuth: (req) => ({ userId: req.header("x-test-clerk-user") || null }),
    clerkClient: {
      users: {
        getUser: async (userId) => ({
          id: userId,
          firstName: "Test",
          lastName: "User",
          emailAddresses: [{ id: "e1", emailAddress: `${userId}@example.test` }],
          primaryEmailAddressId: "e1",
        }),
      },
    },
  },
});

class MockObjectNotFoundError extends Error {}

mock.module("../lib/objectStorage", {
  namedExports: {
    ObjectNotFoundError: MockObjectNotFoundError,
    ObjectStorageService: class {
      async getObjectEntityUploadURL() {
        const key = `uploads/${randomUUID()}`;
        const bytes = Buffer.from("isolated-prepress-design-pdf");
        storedObjects.set(`/objects/${key}`, { bytes, contentType: "application/pdf" });
        return `${fakeUploadPrefix}/${key}`;
      }
      normalizeObjectEntityPath(uploadUrl) {
        return `/objects/${uploadUrl.slice(`${fakeUploadPrefix}/`.length)}`;
      }
      async getObjectEntityFile(objectPath) {
        const entry = storedObjects.get(objectPath);
        if (!entry) throw new MockObjectNotFoundError(objectPath);
        return {
          entry,
          async getMetadata() {
            return [{ size: String(entry.bytes.length), contentType: entry.contentType }];
          },
        };
      }
      async downloadObject(object) {
        return new Response(object.entry.bytes, {
          status: 200,
          headers: { "content-type": object.entry.contentType },
        });
      }
    },
  },
});

const { db, pool, ...schema } = await import("@workspace/db");
const { default: router } = await import("../routes/index");

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.log = { error() {}, warn() {}, info() {} };
  next();
});
app.use("/api", router);

let server;
let baseUrl = "";

async function request(userId, method, path, body) {
  const headers = {};
  if (userId) headers["x-test-clerk-user"] = userId;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  return { status: res.status, data };
}

async function setupFixture() {
  const run = randomUUID().slice(0, 8);
  const [branchA, branchB] = await db
    .insert(schema.branches)
    .values([{ name: `Branch A ${run}` }, { name: `Branch B ${run}` }])
    .returning();

  const usersToCreate = [
    { id: `admin_${run}`, email: `admin_${run}@test.local`, firstName: "Admin", lastName: "One", role: "admin", branchId: branchA.id },
    { id: `mgrA_${run}`, email: `mgrA_${run}@test.local`, firstName: "Manager", lastName: "A", role: "manager", branchId: branchA.id },
    { id: `mgrB_${run}`, email: `mgrB_${run}@test.local`, firstName: "Manager", lastName: "B", role: "manager", branchId: branchB.id },
    { id: `des1_${run}`, email: `des1_${run}@test.local`, firstName: "Designer", lastName: "One", role: "designer", branchId: branchA.id },
    { id: `des2_${run}`, email: `des2_${run}@test.local`, firstName: "Designer", lastName: "Two", role: "designer", branchId: branchA.id },
    { id: `desB_${run}`, email: `desB_${run}@test.local`, firstName: "Designer", lastName: "B", role: "designer", branchId: branchB.id },
    { id: `prodA_${run}`, email: `prodA_${run}@test.local`, firstName: "Prod", lastName: "A", role: "production_employee", branchId: branchA.id },
    { id: `recA_${run}`, email: `recA_${run}@test.local`, firstName: "Reception", lastName: "A", role: "order_reception", branchId: branchA.id },
  ];

  await db.insert(schema.appUsers).values(
    usersToCreate.map(({ branchId: _b, ...u }) => ({ ...u, status: "active" })),
  );
  await db.insert(schema.userBranches).values(
    usersToCreate.map((u) => ({ userId: u.id, branchId: u.branchId })),
  );

  const [customer1, customer2] = await db
    .insert(schema.customers)
    .values([
      { name: `Customer 1 ${run}`, phone: "0599111111", normalizedPhone: "0599111111" },
      { name: `Customer 2 ${run}`, phone: "0599222222", normalizedPhone: "0599222222" },
    ])
    .returning();

  const users = Object.fromEntries(usersToCreate.map((u) => [u.id.split("_")[0], u]));

  async function createApprovedOrderItem({
    customerId = customer1.id,
    branchId = branchA.id,
    designerId = users.des1.id,
    productName = "بروشور تعريفي",
    material = "كوشيه 300 غرام",
    requiresSorting = true,
    printerType = "أوفست 100×70",
    templateType = "قالب A4",
    approveManagement = true,
  } = {}) {
    const orderRes = await request(users.recA.id, "POST", "/orders", {
      customerId,
      branchId,
      source: "whatsapp",
      items: [
        {
          productName,
          quantity: 1000,
          unit: "نسخة",
          material,
          requiresSorting,
          printerType,
          templateType,
          designType: "new_design",
          designRequired: true,
        },
      ],
    });
    assert.equal(orderRes.status, 201, JSON.stringify(orderRes.data));
    const order = orderRes.data;
    const item = order.items[0];

    const assignRes = await request(users.mgrA.id, "PATCH", `/order-items/${item.id}`, {
      designerUserId: designerId,
    });
    assert.equal(assignRes.status, 200, JSON.stringify(assignRes.data));

    const taskRes = await request(designerId, "POST", `/order-items/${item.id}/tasks`, {});
    assert.ok([200, 201].includes(taskRes.status), JSON.stringify(taskRes.data));

    const uploadRes = await request(designerId, "POST", "/storage/uploads/request-url", {
      orderId: order.id,
      itemId: item.id,
      name: `${productName}.pdf`,
      size: 28,
      contentType: "application/pdf",
    });
    assert.equal(uploadRes.status, 200, JSON.stringify(uploadRes.data));

    const attachRes = await request(designerId, "POST", `/orders/${order.id}/attachments`, {
      fileName: `${productName}.pdf`,
      objectPath: uploadRes.data.objectPath,
      contentType: "application/pdf",
      fileSize: 28,
      itemId: item.id,
    });
    assert.equal(attachRes.status, 201, JSON.stringify(attachRes.data));

    const revRes = await request(designerId, "POST", `/order-items/${item.id}/revisions`, {
      attachmentId: attachRes.data.id,
      revisionKind: "appearance_change",
    });
    assert.equal(revRes.status, 201, JSON.stringify(revRes.data));

    if (approveManagement) {
      const customerDecision = await request(designerId, "POST", `/design-revisions/${revRes.data.id}/decisions`, {
        reviewerType: "customer",
        outcome: "approved",
      });
      assert.equal(customerDecision.status, 201, JSON.stringify(customerDecision.data));
      const submitRes = await request(designerId, "PATCH", `/order-items/${item.id}`, {
        designStatus: "under_review",
      });
      assert.equal(submitRes.status, 200, JSON.stringify(submitRes.data));
      const decRes = await request(users.mgrA.id, "POST", `/design-revisions/${revRes.data.id}/decisions`, {
        reviewerType: "management",
        outcome: "approved",
      });
      assert.equal(decRes.status, 201, JSON.stringify(decRes.data));
    }

    return { order, item, task: taskRes.data, attachment: attachRes.data, revision: revRes.data };
  }

  return { run, branchA, branchB, customer1, customer2, users, createApprovedOrderItem };
}

async function cleanupAll() {
  await db.delete(schema.plateEvents);
  await db.delete(schema.plateItems);
  await db.delete(schema.plates);
  await db.delete(schema.appNotifications);
  await db.delete(schema.designerRequestEvents);
  await db.delete(schema.designerRequestFiles);
  await db.delete(schema.designerRequests);
  await db.delete(schema.designRevisionDecisions);
  await db.delete(schema.designRevisions);
  await db.delete(schema.designerTaskEvents);
  await db.delete(schema.designerTasks);
  await db.delete(schema.orderActivity);
  await db.delete(schema.orderAttachments);
  await db.delete(schema.incomingReferences);
  await db.delete(schema.orderItemRequiredCapabilities);
  await db.delete(schema.orderItems);
  await db.delete(schema.orders);
  await db.delete(schema.materials);
  await db.delete(schema.customers);
  await db.delete(schema.userBranches);
  await db.delete(schema.appUsers);
  await db.delete(schema.branches);
}

test("Task #7 prepress sorting, library, plate grouping, urgent exception, and interruption history", async (t) => {
  await new Promise((resolve) => {
    server = createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  t.after(async () => {
    await cleanupAll();
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  });

  await t.test("item-specific direct files enter sorting and advance through plate preparation", async () => {
    await cleanupAll();
    const { users, branchA, customer1 } = await setupFixture();
    const orderRes = await request(users.recA.id, "POST", "/orders", {
      customerId: customer1.id,
      branchId: branchA.id,
      source: "in_person",
      items: [{
        productName: "طباعة مباشرة للفرز",
        quantity: 500,
        unit: "نسخة",
        material: "كوشيه 300 غرام",
        requiresSorting: true,
        printerType: "أوفست 100×70",
        designRequired: false,
      }],
    });
    assert.equal(orderRes.status, 201, JSON.stringify(orderRes.data));
    const order = orderRes.data;
    const item = order.items[0];
    assert.equal(item.designRequired, false);

    const uploadRes = await request(users.recA.id, "POST", "/storage/uploads/request-url", {
      orderId: order.id,
      itemId: item.id,
      name: "direct-sorting-file.pdf",
      size: 28,
      contentType: "application/pdf",
    });
    assert.equal(uploadRes.status, 200, JSON.stringify(uploadRes.data));
    const attachmentRes = await request(users.recA.id, "POST", `/orders/${order.id}/attachments`, {
      fileName: "direct-sorting-file.pdf",
      objectPath: uploadRes.data.objectPath,
      contentType: "application/pdf",
      fileSize: 28,
      itemId: item.id,
    });
    assert.equal(attachmentRes.status, 201, JSON.stringify(attachmentRes.data));

    const initialOrder = await request(users.recA.id, "GET", `/orders/${order.id}`);
    assert.equal(initialOrder.status, 200, JSON.stringify(initialOrder.data));
    assert.equal(initialOrder.data.items[0].workflowStatus, "awaiting_sorting");

    const libraryRes = await request(users.des2.id, "GET", "/prepress/library");
    assert.equal(libraryRes.status, 200, JSON.stringify(libraryRes.data));
    const libraryEntry = libraryRes.data.items.find((entry) => entry.itemId === item.id);
    assert.ok(libraryEntry, "The direct-file item should appear in the sorting library");
    assert.equal(libraryEntry.sourceKind, "direct_attachment");
    assert.equal(libraryEntry.approvalStatus, "direct_file_for_sorting");
    assert.equal(libraryEntry.latestRevision, null);
    assert.equal(libraryEntry.sourceAttachment.id, attachmentRes.data.id);

    const plateRes = await request(users.des2.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كوشيه 300 غرام",
      printerType: "أوفست 100×70",
      itemIds: [item.id],
    });
    assert.equal(plateRes.status, 201, JSON.stringify(plateRes.data));
    assert.equal(plateRes.data.items.length, 1);
    assert.equal(plateRes.data.items[0].revisionId, null);
    assert.equal(plateRes.data.items[0].attachmentId, attachmentRes.data.id);

    const preparingOrder = await request(users.recA.id, "GET", `/orders/${order.id}`);
    assert.equal(preparingOrder.status, 200, JSON.stringify(preparingOrder.data));
    assert.equal(preparingOrder.data.items[0].workflowStatus, "preparing_plate");

    const readyRes = await request(users.des2.id, "POST", `/prepress/plates/${plateRes.data.id}/mark-ready`, {});
    assert.equal(readyRes.status, 200, JSON.stringify(readyRes.data));
    assert.equal(readyRes.data.status, "ready_for_printing");
    const readyOrder = await request(users.recA.id, "GET", `/orders/${order.id}`);
    assert.equal(readyOrder.status, 200, JSON.stringify(readyOrder.data));
    assert.equal(readyOrder.data.items[0].workflowStatus, "ready_for_printing");
  });

  await t.test("flexible materials reuse existing normalized entries without duplicates", async () => {
    await cleanupAll();
    const { users } = await setupFixture();
    const first = await request(users.recA.id, "POST", "/materials", { name: "كوشيه 300 غرام" });
    assert.equal(first.status, 201);
    assert.equal(first.data.reused, false);

    const dup = await request(users.des1.id, "POST", "/materials", { name: "  كوشيه   300 غرام " });
    assert.equal(dup.status, 200);
    assert.equal(dup.data.reused, true);
    assert.equal(dup.data.id, first.data.id);
  });

  await t.test("Workflow A vs Workflow B, library search, private file scoping, plate grouping, and traceability", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users, branchA, customer1, customer2 } = fixture;

    // Workflow A: two approved sorting items from different customers & orders
    const design1 = await fixture.createApprovedOrderItem({
      customerId: customer1.id,
      designerId: users.des1.id,
      productName: "فلاير مطعم",
      material: "كوشيه 300 غرام",
      requiresSorting: true,
    });
    const design2 = await fixture.createApprovedOrderItem({
      customerId: customer2.id,
      designerId: users.des1.id,
      productName: "بطاقة أعمال",
      material: "كوشيه 300 غرام",
      requiresSorting: true,
    });
    // Unapproved sorting item — must NOT appear in library
    const unapproved = await fixture.createApprovedOrderItem({
      customerId: customer1.id,
      designerId: users.des1.id,
      productName: "بوستر غير معتمد",
      material: "كوشيه 300 غرام",
      requiresSorting: true,
      approveManagement: false,
    });
    // Workflow B: non-sorting approved item — must NOT appear in library or be added to a plate
    const nonSorting = await fixture.createApprovedOrderItem({
      customerId: customer2.id,
      designerId: users.des1.id,
      productName: "طباعة ديجيتال مباشرة",
      material: "كوشيه 300 غرام",
      requiresSorting: false,
      approveManagement: true,
    });

    // Another designer in the SAME branch searches the library by material
    const libRes = await request(users.des2.id, "GET", `/prepress/library?material=${encodeURIComponent("كوشيه 300")}`);
    assert.equal(libRes.status, 200);
    const libItemIds = libRes.data.items.map((i) => i.itemId);
    assert.ok(libItemIds.includes(design1.item.id));
    assert.ok(libItemIds.includes(design2.item.id));
    assert.ok(!libItemIds.includes(unapproved.item.id), "Unapproved design must not appear in library");
    assert.ok(!libItemIds.includes(nonSorting.item.id), "Non-sorting item must not appear in library");

    // Same-branch designer (des2) CAN download approved sorting file from library
    const key1 = design1.attachment.objectPath.replace(/^\/objects\//, "");
    const allowedDownload = await request(users.des2.id, "GET", `/storage/objects/${key1}`);
    assert.equal(allowedDownload.status, 200);

    // Cross-branch designer (desB) CANNOT download it
    const blockedDownload = await request(users.desB.id, "GET", `/storage/objects/${key1}`);
    assert.equal(blockedDownload.status, 404);

    // Same-branch designer (des2) CANNOT download unapproved design file of des1
    const unapprovedKey = unapproved.attachment.objectPath.replace(/^\/objects\//, "");
    const blockedUnapproved = await request(users.des2.id, "GET", `/storage/objects/${unapprovedKey}`);
    assert.equal(blockedUnapproved.status, 404);

    // des2 creates a 70x100 plate and groups both compatible designs from different customers
    const plateRes = await request(users.des2.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كوشيه 300 غرام",
      printerType: "أوفست 100×70",
      dimensions: "70 × 100 سم",
      itemIds: [design1.item.id, design2.item.id],
    });
    assert.equal(plateRes.status, 201, JSON.stringify(plateRes.data));
    assert.equal(plateRes.data.items.length, 2);
    assert.equal(plateRes.data.dimensions, "70 × 100 سم");

    // Traceability: original order & designer assignment did NOT change!
    const [reloadedItem1] = await db.select().from(schema.orderItems).where(eq(schema.orderItems.id, design1.item.id));
    assert.equal(reloadedItem1.designerUserId, users.des1.id);
    assert.equal(reloadedItem1.orderId, design1.order.id);

    // Cannot add non-sorting item to a plate
    const addNonSorting = await request(users.des2.id, "POST", `/prepress/plates/${plateRes.data.id}/items`, {
      itemIds: [nonSorting.item.id],
    });
    assert.equal(addNonSorting.status, 409);

    // Cannot add an already-assigned design to a second active plate
    const secondPlate = await request(users.des1.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كوشيه 300 غرام",
      printerType: "أوفست 100×70",
    });
    assert.equal(secondPlate.status, 201);
    const conflictingAdd = await request(users.des1.id, "POST", `/prepress/plates/${secondPlate.data.id}/items`, {
      itemIds: [design1.item.id],
    });
    assert.equal(conflictingAdd.status, 409);

    // Remove design2 from plate1 -> returns to library
    const removeRes = await request(users.des2.id, "DELETE", `/prepress/plates/${plateRes.data.id}/items/${design2.item.id}`);
    assert.equal(removeRes.status, 200);
    assert.equal(removeRes.data.items.length, 1);
    const libAfterRemove = await request(users.des2.id, "GET", "/prepress/library");
    assert.ok(libAfterRemove.data.items.some((i) => i.itemId === design2.item.id));

    // Digital Sorting Form fields save & persist
    const sortingUpdate = await request(users.des2.id, "PATCH", `/prepress/plates/${plateRes.data.id}`, {
      sortingFileName: "SORT-2026-A1.pdf",
      workType: "فلايرات تجارية",
      finishingInfo: "سلوفان مطفي + شتانص",
      colorCount: 4,
      cmykColors: "C,M,Y,K",
      pullsCount: 2500,
      paperSize: "70x100",
      machineSize: "100x70",
      recipientName: "أبو محمد",
    });
    assert.equal(sortingUpdate.status, 200);
    assert.equal(sortingUpdate.data.sortingFileName, "SORT-2026-A1.pdf");
    assert.equal(sortingUpdate.data.colorCount, 4);

    // Designer manually marks plate ready WITHOUT a second management approval -> proceeds to printing
    const markReady = await request(users.des2.id, "POST", `/prepress/plates/${plateRes.data.id}/mark-ready`, {});
    assert.equal(markReady.status, 200);
    assert.equal(markReady.data.status, "ready_for_printing");
    assert.equal(markReady.data.isUrgentException, false);

    // Only unified Admin (including legacy manager normalized to Admin) can transition plate printing statuses
    const designerPrintBlocked = await request(users.des2.id, "POST", `/prepress/plates/${plateRes.data.id}/status`, {
      status: "printing_in_progress",
    });
    assert.equal(designerPrintBlocked.status, 403);
    const prodPrintBlocked = await request(users.prodA.id, "POST", `/prepress/plates/${plateRes.data.id}/status`, {
      status: "printing_in_progress",
    });
    assert.equal(prodPrintBlocked.status, 403);

    const startPrint = await request(users.mgrA.id, "POST", `/prepress/plates/${plateRes.data.id}/status`, {
      status: "printing_in_progress",
    });
    assert.equal(startPrint.status, 200);
    assert.equal(startPrint.data.status, "printing_in_progress");

    const designerCompleteBlocked = await request(users.des2.id, "POST", `/prepress/plates/${plateRes.data.id}/status`, {
      status: "printing_completed",
    });
    assert.equal(designerCompleteBlocked.status, 403);

    const completePrint = await request(users.admin.id, "POST", `/prepress/plates/${plateRes.data.id}/status`, {
      status: "printing_completed",
    });
    assert.equal(completePrint.status, 200);
    assert.equal(completePrint.data.status, "printing_completed");
  });

  await t.test("urgent printing before plate completion requires management role and reason", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users, branchA } = fixture;

    const design = await fixture.createApprovedOrderItem({
      designerId: users.des1.id,
      productName: "كتالوج عاجل",
      material: "فبريانو 250",
      requiresSorting: true,
    });

    const plateRes = await request(users.des1.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "فبريانو 250",
      itemIds: [design.item.id],
    });
    assert.equal(plateRes.status, 201);

    // Designer cannot authorize urgent exception
    const designerBlocked = await request(users.des1.id, "POST", `/prepress/plates/${plateRes.data.id}/urgent-exception`, {
      reason: "عميل مستعجل",
    });
    assert.equal(designerBlocked.status, 403);

    // Manager must provide a reason
    const missingReason = await request(users.mgrA.id, "POST", `/prepress/plates/${plateRes.data.id}/urgent-exception`, {
      reason: "",
    });
    assert.equal(missingReason.status, 400);

    // Manager authorizes with reason -> recorded with approver, timestamp, and event
    const authorized = await request(users.mgrA.id, "POST", `/prepress/plates/${plateRes.data.id}/urgent-exception`, {
      reason: "موعد معرض العميل غداً صباحاً",
    });
    assert.equal(authorized.status, 200, JSON.stringify(authorized.data));
    assert.equal(authorized.data.status, "ready_for_printing");
    assert.equal(authorized.data.isUrgentException, true);
    assert.equal(authorized.data.urgentApprovedBy, users.mgrA.id);
    assert.ok(authorized.data.urgentApprovedAt);
    assert.ok(authorized.data.events.some((e) => e.action === "urgent_exception_authorized"));
  });

  await t.test("designer task interruption records reason and source and resumes to prior status", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users } = fixture;

    const design = await fixture.createApprovedOrderItem({
      designerId: users.des1.id,
      productName: "غلاف كتاب",
      requiresSorting: true,
      approveManagement: false,
    });

    // Move task to in_design
    const startRes = await request(users.des1.id, "POST", `/designer-tasks/${design.task.id}/transitions`, {
      status: "in_design",
    });
    assert.equal(startRes.status, 200);

    // Pause with reason + interruption source
    const pauseRes = await request(users.des1.id, "POST", `/designer-tasks/${design.task.id}/transitions`, {
      status: "paused",
      reason: "طلب عاجل آخر من الإدارة",
      interruptionSourceNote: "المدير محمد - طلب مستعجل",
    });
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.data.status, "paused");
    assert.equal(pauseRes.data.pausedFromStatus, "in_design");

    // Resume back to in_design
    const resumeRes = await request(users.des1.id, "POST", `/designer-tasks/${design.task.id}/transitions`, {
      status: "in_design",
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.data.status, "in_design");

    // Verify interruption history preserves reason & source
    const eventsRes = await request(users.des1.id, "GET", `/designer-tasks/${design.task.id}/events`);
    assert.equal(eventsRes.status, 200);
    const pauseEvent = eventsRes.data.find((e) => e.action === "paused");
    assert.ok(pauseEvent);
    assert.equal(pauseEvent.reason, "طلب عاجل آخر من الإدارة");
    assert.equal(pauseEvent.interruptionSourceNote, "المدير محمد - طلب مستعجل");
  });

  await t.test("design submission, management approval queue, automatic library transfer, and Order Details Add-to-Plate", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users, branchA } = fixture;

    const design = await fixture.createApprovedOrderItem({
      designerId: users.des1.id,
      productName: "علبة حلويات فاخرة",
      material: "كرتون دوبلكس 350",
      requiresSorting: true,
      approveManagement: false,
    });

    // 0. Submitting for management approval without any uploaded design revision is blocked (409)
    const [noFileOrder] = await db
      .insert(schema.orders)
      .values({
        orderNumber: "ORD-NOFILE-1",
        branchId: branchA.id,
        customerId: fixture.customer1.id,
        source: "in_person",
        createdBy: users.recA.id,
      })
      .returning();
    const [noFileItem] = await db
      .insert(schema.orderItems)
      .values({
        orderId: noFileOrder.id,
        productName: "منتج بدون ملف",
        quantity: "50",
        designRequired: true,
        designType: "new_design",
        designStatus: "in_progress",
        designerUserId: users.des1.id,
        requiresSorting: true,
      })
      .returning();
    const blockedSubmit = await request(users.des1.id, "PATCH", `/order-items/${noFileItem.id}`, {
      designStatus: "under_review",
    });
    assert.equal(blockedSubmit.status, 409);

    // 1. Designer cannot self-approve directly or set not_required
    const selfApprove = await request(users.des1.id, "PATCH", `/order-items/${design.item.id}`, {
      designStatus: "approved",
    });
    assert.equal(selfApprove.status, 403);
    const notReqBlocked = await request(users.des1.id, "PATCH", `/order-items/${design.item.id}`, {
      designStatus: "not_required",
    });
    assert.equal(notReqBlocked.status, 403);

    // 2. Designer CANNOT submit for management approval before explicit customer approval on the latest revision
    const blockedBeforeCustomer = await request(users.des1.id, "PATCH", `/order-items/${design.item.id}`, {
      designStatus: "under_review",
    });
    assert.equal(blockedBeforeCustomer.status, 409);

    // Management approval is also blocked before customer approval & designer submission
    const prematureApproval = await request(users.mgrA.id, "POST", `/design-revisions/${design.revision.id}/decisions`, {
      reviewerType: "management",
      outcome: "approved",
    });
    assert.equal(prematureApproval.status, 409);

    // 2b. Customer approves the latest revision -> must NOT silently submit to management or appear in queue
    const customerApproved = await request(users.des1.id, "POST", `/design-revisions/${design.revision.id}/decisions`, {
      reviewerType: "customer",
      outcome: "approved",
    });
    assert.equal(customerApproved.status, 201);
    const queueBeforeSubmit = await request(users.mgrA.id, "GET", "/prepress/approval-queue");
    assert.equal(queueBeforeSubmit.status, 200);
    assert.ok(!queueBeforeSubmit.data.some((entry) => entry.itemId === design.item.id));
    const managerNotifsBeforeSubmit = await db
      .select()
      .from(schema.appNotifications)
      .where(eq(schema.appNotifications.recipientUserId, users.mgrA.id));
    assert.ok(!managerNotifsBeforeSubmit.some((n) => n.kind === "design_submitted_for_approval" && n.itemId === design.item.id));

    // Management decision before explicit designer submission is rejected (409)
    const approvalBeforeSubmit = await request(users.mgrA.id, "POST", `/design-revisions/${design.revision.id}/decisions`, {
      reviewerType: "management",
      outcome: "approved",
    });
    assert.equal(approvalBeforeSubmit.status, 409);

    // 2c. Designer explicitly submits the customer-approved design to management
    const submitRes = await request(users.des1.id, "PATCH", `/order-items/${design.item.id}`, {
      designStatus: "under_review",
    });
    assert.equal(submitRes.status, 200);
    assert.equal(submitRes.data.designStatus, "under_review");

    // Task awaiting management approval MUST stay in active designer tasks and NOT be archived prematurely
    const activeWhilePending = await request(users.des1.id, "GET", "/designer-tasks");
    assert.equal(activeWhilePending.status, 200);
    assert.ok(activeWhilePending.data.some((t) => t.itemId === design.item.id));
    const archiveWhilePending = await request(users.des1.id, "GET", "/designer-tasks/archive");
    assert.equal(archiveWhilePending.status, 200);
    assert.ok(!archiveWhilePending.data.some((t) => t.itemId === design.item.id));

    const queueAfterSubmit = await request(users.mgrA.id, "GET", "/prepress/approval-queue");
    assert.equal(queueAfterSubmit.status, 200);
    const queued = queueAfterSubmit.data.find((entry) => entry.itemId === design.item.id);
    assert.ok(queued, "Submitted customer-approved design must appear in management approval queue");
    assert.equal(queued.latestRevision.id, design.revision.id);

    const mgrNotifs = await db
      .select()
      .from(schema.appNotifications)
      .where(eq(schema.appNotifications.recipientUserId, users.mgrA.id));
    assert.ok(mgrNotifs.some((n) => n.kind === "design_submitted_for_approval" && n.itemId === design.item.id));

    // Designer cannot access management approval queue
    const designerQueue = await request(users.des1.id, "GET", "/prepress/approval-queue");
    assert.equal(designerQueue.status, 403);

    // 3. While awaiting approval, item is NOT eligible for sorting or Order Details Add-to-Plate
    const statusBefore = await request(users.des1.id, "GET", `/prepress/orders/${design.order.id}/items-status`);
    assert.equal(statusBefore.status, 200);
    assert.equal(statusBefore.data[0].eligibleForSorting, false);

    // 4. Manager requesting revisions MUST provide a reason
    const missingReason = await request(users.mgrA.id, "POST", `/design-revisions/${design.revision.id}/decisions`, {
      reviewerType: "management",
      outcome: "returned",
    });
    assert.equal(missingReason.status, 400);

    const returned = await request(users.mgrA.id, "POST", `/design-revisions/${design.revision.id}/decisions`, {
      reviewerType: "management",
      outcome: "returned",
      notes: "تعديل ألوان الشعار",
    });
    assert.equal(returned.status, 201);
    const [afterReturn] = await db.select().from(schema.orderItems).where(eq(schema.orderItems.id, design.item.id));
    assert.equal(afterReturn.designStatus, "requires_revision");

    // After management returns the design, designer resubmits before management can approve
    const resubmitAfterReturn = await request(users.des1.id, "PATCH", `/order-items/${design.item.id}`, {
      designStatus: "under_review",
    });
    assert.equal(resubmitAfterReturn.status, 200);

    // 5. Manager approves latest revision -> designStatus becomes approved & automatically enters Ready-to-Sort Library
    const approved = await request(users.mgrA.id, "POST", `/design-revisions/${design.revision.id}/decisions`, {
      reviewerType: "management",
      outcome: "approved",
    });
    assert.equal(approved.status, 201);
    const [afterApprove] = await db.select().from(schema.orderItems).where(eq(schema.orderItems.id, design.item.id));
    assert.equal(afterApprove.designStatus, "approved");

    // Once approved, task leaves active designer list and appears in Completed Tasks Archive
    const activeAfterApprove = await request(users.des1.id, "GET", "/designer-tasks");
    assert.equal(activeAfterApprove.status, 200);
    assert.ok(!activeAfterApprove.data.some((t) => t.itemId === design.item.id));
    const archiveAfterApprove = await request(users.des1.id, "GET", "/designer-tasks/archive");
    assert.equal(archiveAfterApprove.status, 200);
    const archivedTask = archiveAfterApprove.data.find((t) => t.itemId === design.item.id);
    assert.ok(archivedTask, "Approved task must appear in completed tasks archive");
    assert.equal(archivedTask.latestRevision.id, design.revision.id);
    assert.equal(archivedTask.customerPhone, "0599111111");
    assert.equal(archivedTask.orderSource, "whatsapp");
    assert.equal(archivedTask.orderSourceDetails, null);
    assert.equal(archivedTask.designBrief, design.item.designBrief ?? null);
    assert.deepEqual(archivedTask.referenceFiles, [], "design revisions must remain separate from original reference files");
    const anotherDesignerArchive = await request(users.des2.id, "GET", "/designer-tasks/archive");
    assert.equal(anotherDesignerArchive.status, 200);
    assert.ok(!anotherDesignerArchive.data.some((t) => t.itemId === design.item.id));

    const libRes = await request(users.des2.id, "GET", `/prepress/library?material=${encodeURIComponent("دوبلكس 350")}`);
    assert.equal(libRes.status, 200);
    assert.ok(libRes.data.items.some((i) => i.itemId === design.item.id));

    // Order Details status now marks it eligibleForSorting = true
    const statusEligible = await request(users.des1.id, "GET", `/prepress/orders/${design.order.id}/items-status`);
    assert.equal(statusEligible.status, 200);
    assert.equal(statusEligible.data[0].eligibleForSorting, true);
    assert.equal(statusEligible.data[0].activePlate, null);

    // 6. Add to Plate from Order Details (using shared plate creation endpoint)
    const createdPlate = await request(users.des1.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كرتون دوبلكس 350",
      dimensions: "70 × 100 سم",
      itemIds: [design.item.id],
    });
    assert.equal(createdPlate.status, 201);

    // Order Details status now shows activePlate & eligibleForSorting = false
    const statusAssigned = await request(users.des1.id, "GET", `/prepress/orders/${design.order.id}/items-status`);
    assert.equal(statusAssigned.status, 200);
    assert.equal(statusAssigned.data[0].eligibleForSorting, false);
    assert.equal(statusAssigned.data[0].activePlate.plateCode, createdPlate.data.plateCode);

    // Library with includeAssigned=true shows assigned_to_plate status and active plate code
    const libAll = await request(users.des2.id, "GET", "/prepress/library?includeAssigned=true");
    assert.equal(libAll.status, 200);
    const assignedEntry = libAll.data.items.find((i) => i.itemId === design.item.id);
    assert.ok(assignedEntry);
    assert.equal(assignedEntry.sortingStatus, "assigned_to_plate");
    assert.equal(assignedEntry.activePlate.plateCode, createdPlate.data.plateCode);
  });

  await t.test("plate compatibility matches by material only regardless of printer type", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users, branchA, branchB } = fixture;

    // Plate with material "كرتون" and printerType "طباعة كرتون"
    const plateRes = await request(users.des1.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كرتون",
      printerType: "طباعة كرتون",
      dimensions: "70 × 100 سم",
    });
    assert.equal(plateRes.status, 201);

    // Design with SAME material "كرتون" and DIFFERENT printerType "كروت كرتون"
    const compatibleItem = await fixture.createApprovedOrderItem({
      designerId: users.des1.id,
      productName: "كروت كرتون فاخرة",
      material: "كرتون",
      printerType: "كروت كرتون",
      requiresSorting: true,
      approveManagement: true,
    });

    // Adding same-material / different-printer-type item MUST succeed
    const addOk = await request(users.des1.id, "POST", `/prepress/plates/${plateRes.data.id}/items`, {
      itemIds: [compatibleItem.item.id],
    });
    assert.equal(addOk.status, 200, JSON.stringify(addOk.data));
    assert.equal(addOk.data.items.length, 1);
    // Original printerType values on plate and item remain preserved
    assert.equal(addOk.data.printerType, "طباعة كرتون");
    assert.equal(addOk.data.items[0].printerType, "كروت كرتون");

    // Different material MUST still be rejected (409)
    const diffMaterialItem = await fixture.createApprovedOrderItem({
      designerId: users.des1.id,
      productName: "فلاير كوشيه",
      material: "كوشيه 300 غرام",
      printerType: "طباعة كرتون",
      requiresSorting: true,
      approveManagement: true,
    });
    const addDiffMat = await request(users.des1.id, "POST", `/prepress/plates/${plateRes.data.id}/items`, {
      itemIds: [diffMaterialItem.item.id],
    });
    assert.equal(addDiffMat.status, 409);

    // Cross-branch item with same material MUST still be rejected (403)
    const [crossBranchOrder] = await db
      .insert(schema.orders)
      .values({
        orderNumber: "ORD-CROSS-B1",
        branchId: branchB.id,
        customerId: fixture.customer1.id,
        source: "in_person",
        createdBy: users.admin.id,
      })
      .returning();
    const [crossBranchItem] = await db
      .insert(schema.orderItems)
      .values({
        orderId: crossBranchOrder.id,
        productName: "علبة فرع آخر",
        material: "كرتون",
        printerType: "كروت كرتون",
        quantity: "50",
        designRequired: true,
        designType: "new_design",
        designStatus: "approved",
        designerUserId: users.desB.id,
        requiresSorting: true,
      })
      .returning();
    const addCrossBranch = await request(users.des1.id, "POST", `/prepress/plates/${plateRes.data.id}/items`, {
      itemIds: [crossBranchItem.id],
    });
    assert.equal(addCrossBranch.status, 403);
  });

  await t.test("new orders automatically assign the authenticated creator as initial responsible person", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users, branchA, customer1 } = fixture;

    // Seed a historical order with null responsible_user_id to verify it stays untouched
    const [historicalOrder] = await db
      .insert(schema.orders)
      .values({
        orderNumber: "ORD-HIST-NULL-1",
        branchId: branchA.id,
        customerId: customer1.id,
        source: "in_person",
        responsibleUserId: null,
        createdBy: users.recA.id,
      })
      .returning();

    // 1. Admin creating an order becomes its initial responsible person
    const adminCreate = await request(users.admin.id, "POST", "/orders", {
      customerId: customer1.id,
      branchId: branchA.id,
      source: "in_person",
      items: [{ productName: "كتالوج إداري", quantity: 100 }],
    });
    assert.equal(adminCreate.status, 201, JSON.stringify(adminCreate.data));
    assert.equal(adminCreate.data.responsibleUser?.id, users.admin.id);
    const [adminOrderRow] = await db.select().from(schema.orders).where(eq(schema.orders.id, adminCreate.data.id));
    assert.equal(adminOrderRow.responsibleUserId, users.admin.id);
    assert.equal(adminOrderRow.createdBy, users.admin.id);

    // 2. Authorized Order Reception user creating an order becomes its initial responsible person
    const recCreate = await request(users.recA.id, "POST", "/orders", {
      customerId: customer1.id,
      branchId: branchA.id,
      source: "whatsapp",
      items: [{ productName: "بروشور استقبال", quantity: 200 }],
    });
    assert.equal(recCreate.status, 201, JSON.stringify(recCreate.data));
    assert.equal(recCreate.data.responsibleUser?.id, users.recA.id);
    const [recOrderRow] = await db.select().from(schema.orders).where(eq(schema.orders.id, recCreate.data.id));
    assert.equal(recOrderRow.responsibleUserId, users.recA.id);
    assert.equal(recOrderRow.createdBy, users.recA.id);

    // 3. A frontend-supplied responsibleUserId cannot override the automatic creator assignment
    const spoofedCreate = await request(users.recA.id, "POST", "/orders", {
      customerId: customer1.id,
      branchId: branchA.id,
      source: "phone",
      responsibleUserId: users.mgrA.id,
      items: [{ productName: "فلاير اختبار", quantity: 50 }],
    });
    assert.equal(spoofedCreate.status, 201, JSON.stringify(spoofedCreate.data));
    assert.equal(spoofedCreate.data.responsibleUser?.id, users.recA.id);
    const [spoofedRow] = await db.select().from(schema.orders).where(eq(schema.orders.id, spoofedCreate.data.id));
    assert.equal(spoofedRow.responsibleUserId, users.recA.id);
    assert.equal(spoofedRow.createdBy, users.recA.id);

    // 4. An authorized manager can still change the responsible person afterward
    const reassignRes = await request(users.mgrA.id, "PATCH", `/orders/${recCreate.data.id}`, {
      responsibleUserId: users.mgrA.id,
    });
    assert.equal(reassignRes.status, 200, JSON.stringify(reassignRes.data));
    assert.equal(reassignRes.data.responsibleUser?.id, users.mgrA.id);

    // 5. Original creator remains unchanged after reassignment
    const [afterReassignRow] = await db.select().from(schema.orders).where(eq(schema.orders.id, recCreate.data.id));
    assert.equal(afterReassignRow.responsibleUserId, users.mgrA.id);
    assert.equal(afterReassignRow.createdBy, users.recA.id);

    // 6. Existing historical order with null responsible_user_id remains unchanged
    const [reloadedHistorical] = await db.select().from(schema.orders).where(eq(schema.orders.id, historicalOrder.id));
    assert.equal(reloadedHistorical.responsibleUserId, null);
  });

  await t.test("designer dashboard summary returns accurate personal design and prepress counts", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users, branchA, branchB, customer1 } = fixture;

    // Non-designers cannot call the designer-specific summary endpoint
    const adminForbidden = await request(users.admin.id, "GET", "/dashboard/designer-summary");
    assert.equal(adminForbidden.status, 403);
    const mgrForbidden = await request(users.mgrA.id, "GET", "/dashboard/designer-summary");
    assert.equal(mgrForbidden.status, 403);

    // Helper to create an order with items in a branch
    const createOrderWithItem = async (branchId, itemDef, orderOverrides = {}) => {
      const [ord] = await db
        .insert(schema.orders)
        .values({
          orderNumber: `ORD-DD-${randomUUID().slice(0, 6)}`,
          branchId,
          customerId: customer1.id,
          source: "in_person",
          createdBy: users.mgrA.id,
          ...orderOverrides,
        })
        .returning();
      const [it] = await db
        .insert(schema.orderItems)
        .values({
          orderId: ord.id,
          quantity: "100",
          designRequired: true,
          designType: "new_design",
          ...itemDef,
        })
        .returning();
      return { order: ord, item: it };
    };

    // Helper to upload an attachment & create a design revision for an item
    const attachRevision = async (actorId, orderId, itemId, fileName = "design.pdf") => {
      const upload = await request(actorId, "POST", "/storage/uploads/request-url", {
        orderId,
        itemId,
        name: fileName,
        size: 28,
        contentType: "application/pdf",
      });
      assert.equal(upload.status, 200, JSON.stringify(upload.data));
      const att = await request(actorId, "POST", `/orders/${orderId}/attachments`, {
        itemId,
        fileName,
        objectPath: upload.data.objectPath,
        contentType: "application/pdf",
        fileSize: 28,
      });
      assert.equal(att.status, 201, JSON.stringify(att.data));
      const rev = await request(actorId, "POST", `/order-items/${itemId}/revisions`, {
        attachmentId: att.data.id,
        revisionKind: "appearance_change",
      });
      assert.equal(rev.status, 201, JSON.stringify(rev.data));
      return rev.data;
    };

    // 1. des1: Not Started (waiting)
    await createOrderWithItem(branchA.id, {
      productName: "بطاقة لم تبدأ",
      designStatus: "waiting",
      designerUserId: users.des1.id,
    });

    // 2. des1: In Design (in_progress) — active
    const inDesignActive = await createOrderWithItem(branchA.id, {
      productName: "كتالوج قيد التصميم",
      designStatus: "in_progress",
      designerUserId: users.des1.id,
    });
    const inDesignTask = await request(users.des1.id, "POST", `/order-items/${inDesignActive.item.id}/tasks`);
    assert.equal(inDesignTask.status, 201);
    const toInDesign = await request(users.des1.id, "POST", `/designer-tasks/${inDesignTask.data.id}/transitions`, {
      status: "in_design",
    });
    assert.equal(toInDesign.status, 200);

    // 3. des1: In Design -> Paused (must count ONLY in pausedTasksCount, NOT inDesignCount)
    const pausedItem = await createOrderWithItem(branchA.id, {
      productName: "فلاير متوقف مؤقتاً",
      designStatus: "in_progress",
      designerUserId: users.des1.id,
    });
    const pausedTaskRes = await request(users.des1.id, "POST", `/order-items/${pausedItem.item.id}/tasks`);
    assert.equal(pausedTaskRes.status, 201);
    await request(users.des1.id, "POST", `/designer-tasks/${pausedTaskRes.data.id}/transitions`, {
      status: "in_design",
    });
    const pauseAction = await request(users.des1.id, "POST", `/designer-tasks/${pausedTaskRes.data.id}/transitions`, {
      status: "paused",
      reason: "بانتظار رد العميل",
    });
    assert.equal(pauseAction.status, 200);

    // 3b. des1: Awaiting Customer Approval (counted separately from inDesignCount)
    await createOrderWithItem(branchA.id, {
      productName: "كارت بانتظار العميل",
      designStatus: "awaiting_customer_approval",
      designerUserId: users.des1.id,
    });

    // 4. des1: Awaiting Management Approval (customer approved + explicitly submitted to under_review)
    const mgmtAwaitItem = await createOrderWithItem(branchA.id, {
      productName: "بروشور للموافقة",
      designStatus: "in_progress",
      designerUserId: users.des1.id,
    });
    const mgmtAwaitRev = await attachRevision(users.des1.id, mgmtAwaitItem.order.id, mgmtAwaitItem.item.id, "await-mgmt.pdf");
    assert.equal(
      (await request(users.des1.id, "POST", `/design-revisions/${mgmtAwaitRev.id}/decisions`, {
        reviewerType: "customer",
        outcome: "approved",
      })).status,
      201,
    );
    assert.equal(
      (await request(users.des1.id, "PATCH", `/order-items/${mgmtAwaitItem.item.id}`, {
        designStatus: "under_review",
      })).status,
      200,
    );

    // 5a. des1: Returned for Revision by MANAGEMENT (both design_status=requires_revision & task=requires_revisions -> count ONCE)
    const mgmtRevItem = await createOrderWithItem(branchA.id, {
      productName: "تعديل إدارة",
      designStatus: "in_progress",
      designerUserId: users.des1.id,
    });
    const mgmtRev = await attachRevision(users.des1.id, mgmtRevItem.order.id, mgmtRevItem.item.id, "mgmt.pdf");
    const mgmtCustApprove = await request(users.des1.id, "POST", `/design-revisions/${mgmtRev.id}/decisions`, {
      reviewerType: "customer",
      outcome: "approved",
    });
    assert.equal(mgmtCustApprove.status, 201);
    assert.equal((await request(users.des1.id, "PATCH", `/order-items/${mgmtRevItem.item.id}`, { designStatus: "under_review" })).status, 200);
    const mgmtReturn = await request(users.mgrA.id, "POST", `/design-revisions/${mgmtRev.id}/decisions`, {
      reviewerType: "management",
      outcome: "returned",
      notes: "تعديل الهامش",
    });
    assert.equal(mgmtReturn.status, 201);

    // 5b. des1: Returned for Revision by CUSTOMER (only designer_tasks.status=requires_revisions; design_status stays in_progress -> count ONCE, NOT in inDesignCount)
    const custRevItem = await createOrderWithItem(branchA.id, {
      productName: "تعديل عميل",
      designStatus: "in_progress",
      designerUserId: users.des1.id,
    });
    const custRev = await attachRevision(users.des1.id, custRevItem.order.id, custRevItem.item.id, "cust.pdf");
    const custReturn = await request(users.des1.id, "POST", `/design-revisions/${custRev.id}/decisions`, {
      reviewerType: "customer",
      outcome: "changes_requested",
      notes: "تغيير اللون",
    });
    assert.equal(custReturn.status, 201);

    // 5c. Technical decision endpoint is retired (rejected with 400; no separate technical gate)
    const techRevItem = await createOrderWithItem(branchA.id, {
      productName: "تعديل فني ملغى كشرط",
      designType: "ready_to_print",
      designStatus: "in_progress",
      designerUserId: users.des1.id,
    });
    const techRev = await attachRevision(users.des1.id, techRevItem.order.id, techRevItem.item.id, "tech.pdf");
    const techReturn = await request(users.des1.id, "POST", `/design-revisions/${techRev.id}/decisions`, {
      reviewerType: "technical",
      outcome: "needs_correction",
      notes: "دقة الطباعة منخفضة",
    });
    assert.equal(techReturn.status, 400);

    // 6a. des1: Approved design waiting for sorting (requiresSorting=true, customer + management approved, NOT on plate)
    const sortingReadyItem = await createOrderWithItem(branchA.id, {
      productName: "علبة جاهزة للفرز",
      material: "كرتون 300 غرام",
      requiresSorting: true,
      designStatus: "in_progress",
      designerUserId: users.des1.id,
    });
    const sortRev = await attachRevision(users.des1.id, sortingReadyItem.order.id, sortingReadyItem.item.id, "sort1.pdf");
    const sortCustApprove = await request(users.des1.id, "POST", `/design-revisions/${sortRev.id}/decisions`, {
      reviewerType: "customer",
      outcome: "approved",
    });
    assert.equal(sortCustApprove.status, 201);
    assert.equal((await request(users.des1.id, "PATCH", `/order-items/${sortingReadyItem.item.id}`, { designStatus: "under_review" })).status, 200);
    const sortApprove = await request(users.mgrA.id, "POST", `/design-revisions/${sortRev.id}/decisions`, {
      reviewerType: "management",
      outcome: "approved",
    });
    assert.equal(sortApprove.status, 201);

    // 6b. des1: ready_to_print item with customer + Admin approval ONLY -> now eligible for sorting without a technical gate
    const rtpSortingReady = await createOrderWithItem(branchA.id, {
      productName: "ملف جاهز للطباعة معتمد للفرز",
      material: "كرتون 300 غرام",
      requiresSorting: true,
      designType: "ready_to_print",
      designStatus: "in_progress",
      designerUserId: users.des1.id,
    });
    const rtpRev = await attachRevision(users.des1.id, rtpSortingReady.order.id, rtpSortingReady.item.id, "rtp.pdf");
    await request(users.des1.id, "POST", `/design-revisions/${rtpRev.id}/decisions`, {
      reviewerType: "customer",
      outcome: "approved",
    });
    await request(users.des1.id, "PATCH", `/order-items/${rtpSortingReady.item.id}`, { designStatus: "under_review" });
    await request(users.mgrA.id, "POST", `/design-revisions/${rtpRev.id}/decisions`, {
      reviewerType: "management",
      outcome: "approved",
    });

    // 6c. des2: Approved design waiting for sorting in same branch (shared prepress library, NOT des1's personal item)
    const otherDesignerSortItem = await createOrderWithItem(branchA.id, {
      productName: "علبة لمصمم آخر",
      material: "كرتون 300 غرام",
      requiresSorting: true,
      designStatus: "in_progress",
      designerUserId: users.des2.id,
    });
    const otherRev = await attachRevision(users.des2.id, otherDesignerSortItem.order.id, otherDesignerSortItem.item.id, "other.pdf");
    await request(users.des2.id, "POST", `/design-revisions/${otherRev.id}/decisions`, {
      reviewerType: "customer",
      outcome: "approved",
    });
    await request(users.des2.id, "PATCH", `/order-items/${otherDesignerSortItem.item.id}`, { designStatus: "under_review" });
    await request(users.mgrA.id, "POST", `/design-revisions/${otherRev.id}/decisions`, {
      reviewerType: "management",
      outcome: "approved",
    });

    // Other exclusions for des1:
    // - Order where des1 is responsible_user_id (order-level) but item assigned to des2
    await createOrderWithItem(
      branchA.id,
      { productName: "منتج مصمم آخر مع مسؤولية طلب", designStatus: "waiting", designerUserId: users.des2.id },
      { responsibleUserId: users.des1.id },
    );
    // - Cancelled order with item assigned to des1
    await createOrderWithItem(
      branchA.id,
      { productName: "منتج في طلب ملغي", designStatus: "in_progress", designerUserId: users.des1.id },
      { statusOverride: "cancelled" },
    );
    // - Cancelled item assigned to des1
    await createOrderWithItem(branchA.id, {
      productName: "منتج ملغي",
      designStatus: "waiting",
      status: "cancelled",
      designerUserId: users.des1.id,
    });
    // - Delivered item assigned to des1
    await createOrderWithItem(branchA.id, {
      productName: "منتج مسلم",
      designStatus: "under_review",
      status: "delivered",
      designerUserId: users.des1.id,
    });
    // - Item assigned to des1 in Branch B (outside des1's branchIds)
    await createOrderWithItem(branchB.id, {
      productName: "منتج فرع آخر",
      designStatus: "waiting",
      designerUserId: users.des1.id,
    });

    // 7. Plates:
    // - des1 preparing plate in branchA (should count)
    const des1Plate = await request(users.des1.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كرتون 300 غرام",
    });
    assert.equal(des1Plate.status, 201);
    // - des2 preparing plate in branchA (must NOT count for des1)
    const des2Plate = await request(users.des2.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كرتون 300 غرام",
    });
    assert.equal(des2Plate.status, 201);
    // - des1 plate in branchB (outside branch permission, must NOT count)
    await db.insert(schema.plates).values({
      plateCode: `PLT-B-${randomUUID().slice(0, 6)}`,
      branchId: branchB.id,
      materialName: "كرتون 300 غرام",
      status: "preparing",
      responsibleDesignerId: users.des1.id,
      createdBy: users.admin.id,
    });
    // - des1 ready_for_printing plate in branchA (not preparing, must NOT count)
    await db.insert(schema.plates).values({
      plateCode: `PLT-RDY-${randomUUID().slice(0, 6)}`,
      branchId: branchA.id,
      materialName: "كرتون 300 غرام",
      status: "ready_for_printing",
      responsibleDesignerId: users.des1.id,
      createdBy: users.des1.id,
    });

    // Verify des1 initial dashboard counts (derived from canonical ProductWorkflowStatus)
    const summary1 = await request(users.des1.id, "GET", "/dashboard/designer-summary");
    assert.equal(summary1.status, 200, JSON.stringify(summary1.data));
    assert.deepEqual(summary1.data, {
      notStartedCount: 1,
      inDesignCount: 2, // inDesignActive + techRevItem (in_progress; technical decision rejected)
      awaitingCustomerApprovalCount: 1, // counted separately from inDesignCount
      awaitingManagementApprovalCount: 1,
      returnedForRevisionCount: 2, // management + customer, each counted once
      pausedTasksCount: 1, // excluded from inDesignCount
      approvedWaitingForSortingCount: 2, // sortingReadyItem + rtpSortingReady (no technical gate)
      platesInPreparationCount: 1, // only des1's preparing plate in branchA
    });

    // Verify des2 sees only their own counts
    const summaryDes2 = await request(users.des2.id, "GET", "/dashboard/designer-summary");
    assert.equal(summaryDes2.status, 200);
    assert.deepEqual(summaryDes2.data, {
      notStartedCount: 1,
      inDesignCount: 0,
      awaitingCustomerApprovalCount: 0,
      awaitingManagementApprovalCount: 0,
      returnedForRevisionCount: 0,
      pausedTasksCount: 0,
      approvedWaitingForSortingCount: 1,
      platesInPreparationCount: 1,
    });

    // Resume the paused task -> leaves pausedTasksCount and returns to inDesignCount
    const resumeAction = await request(users.des1.id, "POST", `/designer-tasks/${pausedTaskRes.data.id}/transitions`, {
      status: "in_design",
    });
    assert.equal(resumeAction.status, 200);

    // Add des1's sorting-ready item to des1's active plate -> leaves approvedWaitingForSortingCount
    const addToPlate = await request(users.des1.id, "POST", `/prepress/plates/${des1Plate.data.id}/items`, {
      itemIds: [sortingReadyItem.item.id],
    });
    assert.equal(addToPlate.status, 200, JSON.stringify(addToPlate.data));

    const summaryAfter = await request(users.des1.id, "GET", "/dashboard/designer-summary");
    assert.equal(summaryAfter.status, 200);
    assert.deepEqual(summaryAfter.data, {
      notStartedCount: 1,
      inDesignCount: 3, // resumed task returned to inDesignCount
      awaitingCustomerApprovalCount: 1,
      awaitingManagementApprovalCount: 1,
      returnedForRevisionCount: 2,
      pausedTasksCount: 0, // resumed task left pausedTasksCount
      approvedWaitingForSortingCount: 1, // rtpSortingReady remains waiting; sortingReadyItem assigned to plate
      platesInPreparationCount: 1,
    });

    // Verify unified Admin (including legacy manager normalized to Admin) sees global dashboard summary
    const adminSummary = await request(users.admin.id, "GET", "/dashboard/summary");
    assert.equal(adminSummary.status, 200);
    assert.equal(typeof adminSummary.data.totalOrders, "number");
    assert.equal(typeof adminSummary.data.activeOrders, "number");
    assert.equal(typeof adminSummary.data.ordersAwaitingAssignment, "number");
    assert.equal(typeof adminSummary.data.readyOrders, "number");
    assert.equal(typeof adminSummary.data.totalCustomers, "number");
    assert.equal(typeof adminSummary.data.totalBranches, "number");
    assert.ok(adminSummary.data.totalOrders >= 14);
    assert.equal(adminSummary.data.totalBranches, 2);

    const legacyMgrSummary = await request(users.mgrA.id, "GET", "/dashboard/summary");
    assert.equal(legacyMgrSummary.status, 200);
    assert.equal(legacyMgrSummary.data.totalBranches, adminSummary.data.totalBranches);
    assert.equal(legacyMgrSummary.data.totalOrders, adminSummary.data.totalOrders);
  });

  await t.test("synchronizes authoritative product workflow status across orders, details, and dashboards through sorting library and plate readiness", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users, branchA, customer1 } = fixture;

    const assertSyncedStatus = async (orderId, itemId, expectedStatus, label) => {
      const [orderDetailRes, orderListRes, dashboardRes] = await Promise.all([
        request(users.admin.id, "GET", `/orders/${orderId}`),
        request(users.admin.id, "GET", "/orders"),
        request(users.admin.id, "GET", "/dashboard/summary"),
      ]);
      assert.equal(orderDetailRes.status, 200);
      assert.equal(orderListRes.status, 200);
      assert.equal(dashboardRes.status, 200);

      const detailItem = orderDetailRes.data.items.find((entry) => entry.id === itemId);
      const listOrder = orderListRes.data.find((entry) => entry.id === orderId);
      const listItem = listOrder?.workflowItems.find((entry) => entry.id === itemId);
      const dashOrder = dashboardRes.data.workflowOrders.find((entry) => entry.id === orderId);
      const dashItem = dashOrder?.workflowItems.find((entry) => entry.id === itemId);

      assert.equal(detailItem?.workflowStatus, expectedStatus, `order detail mismatch: ${label}`);
      assert.equal(listItem?.workflowStatus, expectedStatus, `order list mismatch: ${label}`);
      assert.equal(dashItem?.workflowStatus, expectedStatus, `dashboard mismatch: ${label}`);
    };

    // 1. Product awaiting customer approval must NOT appear as awaiting_sorting before entering library
    const [order] = await db
      .insert(schema.orders)
      .values({
        orderNumber: "IK-SYNC-0001",
        branchId: branchA.id,
        customerId: customer1.id,
        source: "whatsapp",
        createdBy: users.recA.id,
        responsibleUserId: users.recA.id,
      })
      .returning();
    const [item] = await db
      .insert(schema.orderItems)
      .values({
        orderId: order.id,
        productName: "علبة فرز متزامنة",
        quantity: "500",
        material: "كرتون 350",
        designRequired: true,
        designType: "new_design",
        designStatus: "awaiting_customer_approval",
        designerUserId: users.des1.id,
        requiresSorting: true,
        status: "in_progress",
      })
      .returning();
    const [attachment] = await db
      .insert(schema.orderAttachments)
      .values({
        orderId: order.id,
        itemId: item.id,
        fileName: "sync-design.pdf",
        objectPath: `/objects/uploads/${randomUUID()}`,
        contentType: "application/pdf",
        fileSize: 2048,
        uploadedBy: users.des1.id,
      })
      .returning();
    const [task] = await db
      .insert(schema.designerTasks)
      .values({
        itemId: item.id,
        designerUserId: users.des1.id,
        createdBy: users.admin.id,
        status: "waiting_for_customer_approval",
      })
      .returning();
    const [revision] = await db
      .insert(schema.designRevisions)
      .values({
        itemId: item.id,
        taskId: task.id,
        revisionNumber: 1,
        attachmentId: attachment.id,
        revisionKind: "appearance_change",
        uploadedBy: users.des1.id,
      })
      .returning();

    await assertSyncedStatus(order.id, item.id, "awaiting_customer_approval", "before approvals");
    const libBefore = await request(users.des1.id, "GET", "/prepress/library");
    assert.equal(libBefore.status, 200);
    assert.ok(!libBefore.data.items.some((entry) => entry.itemId === item.id));

    // 2. Customer approves -> Designer submits -> Admin approves -> enters sorting library as awaiting_sorting
    assert.equal(
      (await request(users.des1.id, "POST", `/design-revisions/${revision.id}/decisions`, {
        reviewerType: "customer",
        outcome: "approved",
      })).status,
      201,
    );
    assert.equal(
      (await request(users.des1.id, "PATCH", `/order-items/${item.id}`, {
        designStatus: "under_review",
      })).status,
      200,
    );
    assert.equal(
      (await request(users.admin.id, "POST", `/design-revisions/${revision.id}/decisions`, {
        reviewerType: "management",
        outcome: "approved",
      })).status,
      201,
    );
    const libAfterApprove = await request(users.des1.id, "GET", "/prepress/library");
    assert.equal(libAfterApprove.status, 200);
    assert.ok(libAfterApprove.data.items.some((entry) => entry.itemId === item.id));
    await assertSyncedStatus(order.id, item.id, "awaiting_sorting", "after entering sorting library");

    // 3 & 4. Designer adds product to a preparing plate -> transitions to preparing_plate (NOT ready_for_printing yet)
    const createdPlate = await request(users.des1.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كرتون 350",
      dimensions: "70 × 100 سم",
      itemIds: [item.id],
    });
    assert.equal(createdPlate.status, 201);
    assert.equal(createdPlate.data.status, "preparing");
    await assertSyncedStatus(order.id, item.id, "preparing_plate", "while plate is preparing");

    // 5. Plate becomes ready_for_printing ONLY after Designer explicitly confirms readiness
    const markReady = await request(users.des1.id, "POST", `/prepress/plates/${createdPlate.data.id}/mark-ready`, {});
    assert.equal(markReady.status, 200);
    assert.equal(markReady.data.status, "ready_for_printing");
    await assertSyncedStatus(order.id, item.id, "ready_for_printing", "after designer confirms plate readiness");

    // 6 & 7. Historical plated product with management+technical decisions (no customer row, like IK-2026-000010)
    // must show ready_for_printing across all views while leaving historical decisions untouched
    const [legacyOrder] = await db
      .insert(schema.orders)
      .values({
        orderNumber: "IK-LEGACY-0010",
        branchId: branchA.id,
        customerId: customer1.id,
        source: "in_person",
        createdBy: users.admin.id,
        responsibleUserId: users.admin.id,
      })
      .returning();
    const [legacyItem] = await db
      .insert(schema.orderItems)
      .values({
        orderId: legacyOrder.id,
        productName: "كرت عرس تاريخي",
        quantity: "200",
        material: "كرتون 350",
        designRequired: true,
        designType: "new_design",
        designStatus: "approved",
        designerUserId: users.des1.id,
        requiresSorting: true,
        status: "in_progress",
      })
      .returning();
    const [legacyAtt] = await db
      .insert(schema.orderAttachments)
      .values({
        orderId: legacyOrder.id,
        itemId: legacyItem.id,
        fileName: "legacy-card.pdf",
        objectPath: `/objects/uploads/${randomUUID()}`,
        contentType: "application/pdf",
        fileSize: 1024,
        uploadedBy: users.des1.id,
      })
      .returning();
    const [legacyTask] = await db
      .insert(schema.designerTasks)
      .values({
        itemId: legacyItem.id,
        designerUserId: users.des1.id,
        createdBy: users.admin.id,
        status: "completed",
      })
      .returning();
    const [legacyRev] = await db
      .insert(schema.designRevisions)
      .values({
        itemId: legacyItem.id,
        taskId: legacyTask.id,
        revisionNumber: 1,
        attachmentId: legacyAtt.id,
        revisionKind: "appearance_change",
        uploadedBy: users.des1.id,
      })
      .returning();
    await db.insert(schema.designRevisionDecisions).values([
      {
        revisionId: legacyRev.id,
        reviewerType: "management",
        outcome: "approved",
        actorUserId: users.admin.id,
      },
      {
        revisionId: legacyRev.id,
        reviewerType: "technical",
        outcome: "approved",
        actorUserId: users.des1.id,
      },
    ]);
    const [legacyPlate] = await db
      .insert(schema.plates)
      .values({
        plateCode: "PLT-LEGACY-0001",
        branchId: branchA.id,
        materialName: "كرتون 350",
        dimensions: "70 × 100 سم",
        status: "ready_for_printing",
        responsibleDesignerId: users.des1.id,
        createdBy: users.des1.id,
      })
      .returning();
    await db.insert(schema.plateItems).values({
      plateId: legacyPlate.id,
      orderItemId: legacyItem.id,
      revisionId: legacyRev.id,
      attachmentId: legacyAtt.id,
      addedBy: users.des1.id,
    });

    await assertSyncedStatus(
      legacyOrder.id,
      legacyItem.id,
      "awaiting_customer_approval",
      "active plate link does not mask missing customer approval on latest revision",
    );

    // Verify historical decisions were NOT modified or rewritten
    const preservedDecisions = await db
      .select()
      .from(schema.designRevisionDecisions)
      .where(eq(schema.designRevisionDecisions.revisionId, legacyRev.id));
    assert.deepEqual(
      preservedDecisions.map((d) => `${d.reviewerType}:${d.outcome}`).sort(),
      ["management:approved", "technical:approved"],
      "historical technical and management decisions must remain intact",
    );
  });

  await t.test("permanently locks Admin-approved sorting designs across sorting, plate removal, plate completion, and plate cancellation", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users, branchA, createApprovedOrderItem } = fixture;

    const design = await createApprovedOrderItem({
      branchId: branchA.id,
      designerId: users.des1.id,
      productName: "بروشور مقفل بعد اعتماد الإدارة",
      material: "كوشيه 170",
      requiresSorting: true,
    });

    const [newAttachment] = await db
      .insert(schema.orderAttachments)
      .values({
        orderId: design.order.id,
        itemId: design.item.id,
        fileName: "v2-permanently-locked.pdf",
        objectPath: `/objects/uploads/${randomUUID()}`,
        contentType: "application/pdf",
        fileSize: 2048,
        uploadedBy: users.des1.id,
      })
      .returning();

    const attemptRevision = () =>
      request(users.des1.id, "POST", `/order-items/${design.item.id}/revisions`, {
        attachmentId: newAttachment.id,
        revisionKind: "appearance_change",
        notes: "محاولة رفع نسخة بعد الاعتماد النهائي",
      });

    // 1. Locked immediately after Admin approval (awaiting_sorting, before any plate)
    assert.equal((await attemptRevision()).status, 409);

    // 2. Locked while on a preparing plate
    const plateRes = await request(users.des1.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كوشيه 170",
      itemIds: [design.item.id],
    });
    assert.equal(plateRes.status, 201);
    const plateId = plateRes.data.id;
    assert.equal((await attemptRevision()).status, 409);

    // 3. Removing item from preparing plate must NOT reopen the design
    const removedRes = await request(
      users.des1.id,
      "DELETE",
      `/prepress/plates/${plateId}/items/${design.item.id}`,
    );
    assert.equal(removedRes.status, 200);
    assert.equal((await attemptRevision()).status, 409);

    // 4. Cancelling a plate must NOT reopen the design
    const reAddRes = await request(users.des1.id, "POST", `/prepress/plates/${plateId}/items`, {
      itemIds: [design.item.id],
    });
    assert.equal(reAddRes.status, 200);
    const cancelPlateRes = await request(users.des1.id, "POST", `/prepress/plates/${plateId}/status`, {
      status: "cancelled",
      reason: "إلغاء بليت للاختبار",
    });
    assert.equal(cancelPlateRes.status, 200);
    assert.equal((await attemptRevision()).status, 409);

    // 5. Completing a plate must NOT reopen the design
    const plate2Res = await request(users.des1.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كوشيه 170",
      itemIds: [design.item.id],
    });
    assert.equal(plate2Res.status, 201);
    const plate2Id = plate2Res.data.id;
    assert.equal((await request(users.des1.id, "POST", `/prepress/plates/${plate2Id}/mark-ready`, {})).status, 200);
    assert.equal((await request(users.admin.id, "POST", `/prepress/plates/${plate2Id}/status`, { status: "printing_in_progress" })).status, 200);
    assert.equal((await request(users.admin.id, "POST", `/prepress/plates/${plate2Id}/status`, { status: "printing_completed" })).status, 200);
    assert.equal((await attemptRevision()).status, 409);

    // 6. Trying to reset designStatus back to in_progress via PATCH /order-items/:itemId is also blocked
    const resetDesignStatus = await request(users.admin.id, "PATCH", `/order-items/${design.item.id}`, {
      designStatus: "in_progress",
    });
    assert.equal(resetDesignStatus.status, 409);
  });

  await t.test("unifies prepress eligibility for on_hold, delivered, cancelled items and held/cancelled orders while preserving plate history", async () => {
    await cleanupAll();
    const fixture = await setupFixture();
    const { users, branchA, createApprovedOrderItem } = fixture;

    const heldItemDesign = await createApprovedOrderItem({
      branchId: branchA.id,
      designerId: users.des1.id,
      productName: "منتج معلّق",
      material: "كرتون 350",
      requiresSorting: true,
    });
    const deliveredItemDesign = await createApprovedOrderItem({
      branchId: branchA.id,
      designerId: users.des1.id,
      productName: "منتج مُسلّم",
      material: "كرتون 350",
      requiresSorting: true,
    });
    const heldOrderDesign = await createApprovedOrderItem({
      branchId: branchA.id,
      designerId: users.des1.id,
      productName: "منتج ضمن طلب معلّق",
      material: "كرتون 350",
      requiresSorting: true,
    });
    const platedThenHeldDesign = await createApprovedOrderItem({
      branchId: branchA.id,
      designerId: users.des1.id,
      productName: "منتج على بليت ثم عُلّق طلبه",
      material: "كرتون 350",
      requiresSorting: true,
    });

    // Put platedThenHeldDesign onto a preparing plate BEFORE holding its parent order
    const plateRes = await request(users.des1.id, "POST", "/prepress/plates", {
      branchId: branchA.id,
      materialName: "كرتون 350",
      itemIds: [platedThenHeldDesign.item.id],
    });
    assert.equal(plateRes.status, 201);
    const plateId = plateRes.data.id;

    // Set item & order blocked statuses
    await db
      .update(schema.orderItems)
      .set({ status: "on_hold" })
      .where(eq(schema.orderItems.id, heldItemDesign.item.id));
    await db
      .update(schema.orderItems)
      .set({ status: "delivered" })
      .where(eq(schema.orderItems.id, deliveredItemDesign.item.id));
    await db
      .update(schema.orders)
      .set({ statusOverride: "on_hold", statusReason: "طلب معلّق للاختبار" })
      .where(eq(schema.orders.id, heldOrderDesign.order.id));
    await db
      .update(schema.orders)
      .set({ statusOverride: "on_hold", statusReason: "تعليق بعد الإضافة للبليت" })
      .where(eq(schema.orders.id, platedThenHeldDesign.order.id));

    // 1. None of the blocked items may appear in prepress library
    const libRes = await request(users.des1.id, "GET", "/prepress/library");
    assert.equal(libRes.status, 200);
    const libIds = libRes.data.items.map((entry) => entry.itemId);
    assert.ok(!libIds.includes(heldItemDesign.item.id));
    assert.ok(!libIds.includes(deliveredItemDesign.item.id));
    assert.ok(!libIds.includes(heldOrderDesign.item.id));

    // 2. None of them may be added to a plate
    for (const blockedId of [
      heldItemDesign.item.id,
      deliveredItemDesign.item.id,
      heldOrderDesign.item.id,
    ]) {
      const addRes = await request(users.des1.id, "POST", `/prepress/plates/${plateId}/items`, {
        itemIds: [blockedId],
      });
      assert.equal(addRes.status, 409, `item ${blockedId} must be rejected from plate`);
    }

    // 3. Order-items prepress status must mark eligibleForSorting=false for held/delivered items and held orders
    for (const entry of [heldItemDesign, deliveredItemDesign, heldOrderDesign]) {
      const statusRes = await request(
        users.admin.id,
        "GET",
        `/prepress/orders/${entry.order.id}/items-status`,
      );
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data[0].eligibleForSorting, false);
    }

    // 4. Held parent order is reflected in product workflow status even though active plate link is preserved
    const orderDetail = await request(users.admin.id, "GET", `/orders/${platedThenHeldDesign.order.id}`);
    assert.equal(orderDetail.status, 200);
    assert.equal(orderDetail.data.items[0].workflowStatus, "on_hold");

    const plateLinksAfterHold = await db
      .select()
      .from(schema.plateItems)
      .where(and(eq(schema.plateItems.plateId, plateId), isNull(schema.plateItems.removedAt)));
    assert.equal(plateLinksAfterHold.length, 1, "active plate link must be preserved when order is held");

    // 5. Plate progression (mark-ready and urgent-exception) is blocked until authorized resolution
    const markReadyBlocked = await request(users.des1.id, "POST", `/prepress/plates/${plateId}/mark-ready`, {});
    assert.equal(markReadyBlocked.status, 409);

    const urgentBlocked = await request(users.admin.id, "POST", `/prepress/plates/${plateId}/urgent-exception`, {
      reason: "محاولة طباعة عاجلة رغم تعليق الطلب",
    });
    assert.equal(urgentBlocked.status, 409);

    // 6. Resuming the order (statusOverride = none) restores progression
    await db
      .update(schema.orders)
      .set({ statusOverride: "none", statusReason: null })
      .where(eq(schema.orders.id, platedThenHeldDesign.order.id));
    const markReadyAllowed = await request(users.des1.id, "POST", `/prepress/plates/${plateId}/mark-ready`, {});
    assert.equal(markReadyAllowed.status, 200);
    assert.equal(markReadyAllowed.data.status, "ready_for_printing");
  });
});
