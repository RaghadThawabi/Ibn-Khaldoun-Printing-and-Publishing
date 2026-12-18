import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { createPushTables } from "./push";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const branches = pgTable(
  "branches",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 120 }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("branches_name_lower_uq").on(sql`lower(${table.name})`)],
);

export const appUsers = pgTable(
  "app_users",
  {
    id: text("id").primaryKey(),
    clerkUserId: text("clerk_user_id"),
    email: varchar("email", { length: 320 }).notNull(),
    firstName: varchar("first_name", { length: 120 }),
    lastName: varchar("last_name", { length: 120 }),
    role: varchar("role", { length: 40 }).notNull(),
    status: varchar("status", { length: 30 }).notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("app_users_email_lower_uq").on(sql`lower(${table.email})`),
    uniqueIndex("app_users_clerk_user_id_uq").on(table.clerkUserId),
  ],
);

export const userBranches = pgTable(
  "user_branches",
  {
    userId: text("user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "cascade" }),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.branchId] })],
);

export const staffDepartments = pgTable(
  "staff_departments",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 120 }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("staff_departments_name_lower_uq").on(sql`lower(${table.name})`),
  ],
);

export const designerCapabilities = pgTable(
  "designer_capabilities",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 120 }).notNull(),
    category: varchar("category", { length: 30 }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("designer_capabilities_category_name_lower_uq").on(
      table.category,
      sql`lower(${table.name})`,
    ),
  ],
);

export const userDepartments = pgTable(
  "user_departments",
  {
    userId: text("user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "cascade" }),
    departmentId: integer("department_id")
      .notNull()
      .references(() => staffDepartments.id, { onDelete: "restrict" }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.departmentId] })],
);

export const userDesignerCapabilities = pgTable(
  "user_designer_capabilities",
  {
    userId: text("user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "cascade" }),
    capabilityId: integer("capability_id")
      .notNull()
      .references(() => designerCapabilities.id, { onDelete: "restrict" }),
  },
  (table) => [primaryKey({ columns: [table.userId, table.capabilityId] })],
);

export const userInvitations = pgTable(
  "user_invitations",
  {
    id: serial("id").primaryKey(),
    email: varchar("email", { length: 320 }).notNull(),
    role: varchar("role", { length: 40 }).notNull(),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("user_invitations_email_lower_uq").on(sql`lower(${table.email})`),
  ],
);

export const invitationBranches = pgTable(
  "invitation_branches",
  {
    invitationId: integer("invitation_id")
      .notNull()
      .references(() => userInvitations.id, { onDelete: "cascade" }),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.invitationId, table.branchId] })],
);

export const customers = pgTable(
  "customers",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 180 }).notNull(),
    phone: varchar("phone", { length: 80 }),
    normalizedPhone: varchar("normalized_phone", { length: 80 }),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("customers_name_idx").on(table.name),
    index("customers_phone_idx").on(table.normalizedPhone),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: serial("id").primaryKey(),
    orderNumber: varchar("order_number", { length: 32 }).notNull(),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    source: varchar("source", { length: 40 }).notNull(),
    sourceDetails: varchar("source_details", { length: 300 }),
    responsibleUserId: text("responsible_user_id").references(() => appUsers.id, {
      onDelete: "set null",
    }),
    requestedDeliveryDate: date("requested_delivery_date", { mode: "string" }),
    statusOverride: varchar("status_override", { length: 30 }).notNull().default("none"),
    statusReason: varchar("status_reason", { length: 1000 }),
    notes: varchar("notes", { length: 4000 }),
    createdBy: text("created_by")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("orders_order_number_uq").on(table.orderNumber),
    index("orders_branch_created_idx").on(table.branchId, table.createdAt),
    index("orders_customer_idx").on(table.customerId),
    index("orders_responsible_user_idx").on(table.responsibleUserId),
  ],
);

export const materials = pgTable(
  "materials",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 180 }).notNull(),
    normalizedName: varchar("normalized_name", { length: 180 }).notNull(),
    createdBy: text("created_by").references(() => appUsers.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("materials_normalized_name_uq").on(table.normalizedName),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    productName: varchar("product_name", { length: 180 }).notNull(),
    quantity: numeric("quantity", { precision: 14, scale: 3 }).notNull(),
    unit: varchar("unit", { length: 40 }),
    specifications: varchar("specifications", { length: 4000 }),
    dimensions: varchar("dimensions", { length: 300 }),
    material: varchar("material", { length: 300 }),
    materialId: integer("material_id").references(() => materials.id, {
      onDelete: "set null",
    }),
    requiresSorting: boolean("requires_sorting").notNull().default(false),
    printerType: varchar("printer_type", { length: 120 }),
    templateType: varchar("template_type", { length: 120 }),
    designRequired: boolean("design_required").notNull().default(false),
    designType: varchar("design_type", { length: 40 }),
    designBrief: varchar("design_brief", { length: 4000 }),
    customerRequirements: varchar("customer_requirements", { length: 4000 }),
    designInternalNotes: varchar("design_internal_notes", { length: 2000 }),
    designStatus: varchar("design_status", { length: 40 }).notNull().default("not_required"),
    designerUserId: text("designer_user_id").references(() => appUsers.id, {
      onDelete: "set null",
    }),
    assignmentPriority: varchar("assignment_priority", { length: 20 }).notNull().default("normal"),
    assignmentDueDate: date("assignment_due_date", { mode: "string" }),
    assignmentNotes: varchar("assignment_notes", { length: 2000 }),
    productionStatus: varchar("production_status", { length: 40 }).notNull().default("not_started"),
    status: varchar("status", { length: 40 }).notNull().default("new"),
    notes: varchar("notes", { length: 2000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("order_items_order_id_idx").on(table.orderId)],
);

// Profile capability membership is designer-to-capability only; this narrow join is required
// to express item requirements against the same catalog without creating a duplicate skill list.
export const orderItemRequiredCapabilities = pgTable(
  "order_item_required_capabilities",
  {
    itemId: integer("item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "cascade" }),
    capabilityId: integer("capability_id")
      .notNull()
      .references(() => designerCapabilities.id, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.capabilityId] }),
    index("order_item_required_capabilities_capability_idx").on(table.capabilityId),
  ],
);

export const incomingReferences = pgTable(
  "incoming_references",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    source: varchar("source", { length: 40 }).notNull(),
    referenceDetails: varchar("reference_details", { length: 1000 }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (table) => [index("incoming_references_order_id_idx").on(table.orderId)],
);

export const orderAttachments = pgTable(
  "order_attachments",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    itemId: integer("item_id").references(() => orderItems.id, { onDelete: "set null" }),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    objectPath: text("object_path").notNull(),
    contentType: varchar("content_type", { length: 150 }).notNull(),
    fileSize: integer("file_size").notNull(),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("order_attachments_object_path_uq").on(table.objectPath),
    index("order_attachments_order_id_idx").on(table.orderId),
  ],
);

export const orderActivity = pgTable(
  "order_activity",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    action: varchar("action", { length: 80 }).notNull(),
    summary: varchar("summary", { length: 1000 }).notNull(),
    occurredAt: createdAt(),
  },
  (table) => [index("order_activity_order_time_idx").on(table.orderId, table.occurredAt)],
);

// Designer workflow records are additive and deliberately separate from item,
// design, and production statuses.
export const designerTasks = pgTable(
  "designer_tasks",
  {
    id: serial("id").primaryKey(),
    itemId: integer("item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "restrict" }),
    designerUserId: text("designer_user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    status: varchar("status", { length: 40 }).notNull().default("newly_assigned"),
    pausedFromStatus: varchar("paused_from_status", { length: 40 }),
    createdBy: text("created_by")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("designer_tasks_item_idx").on(table.itemId, table.createdAt),
    index("designer_tasks_user_status_idx").on(table.designerUserId, table.status),
  ],
);

export const designerTaskEvents = pgTable(
  "designer_task_events",
  {
    id: serial("id").primaryKey(),
    taskId: integer("task_id")
      .notNull()
      .references(() => designerTasks.id, { onDelete: "restrict" }),
    itemId: integer("item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "restrict" }),
    designerUserId: text("designer_user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    action: varchar("action", { length: 50 }).notNull(),
    previousStatus: varchar("previous_status", { length: 40 }),
    nextStatus: varchar("next_status", { length: 40 }),
    reason: varchar("reason", { length: 1000 }),
    interruptionSourceUserId: text("interruption_source_user_id").references(() => appUsers.id, {
      onDelete: "set null",
    }),
    interruptionSourceNote: varchar("interruption_source_note", { length: 300 }),
    occurredAt: createdAt(),
  },
  (table) => [index("designer_task_events_task_time_idx").on(table.taskId, table.occurredAt)],
);

export const designRevisions = pgTable(
  "design_revisions",
  {
    id: serial("id").primaryKey(),
    itemId: integer("item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "restrict" }),
    taskId: integer("task_id")
      .notNull()
      .references(() => designerTasks.id, { onDelete: "restrict" }),
    revisionNumber: integer("revision_number").notNull(),
    attachmentId: integer("attachment_id")
      .notNull()
      .references(() => orderAttachments.id, { onDelete: "restrict" }),
    revisionKind: varchar("revision_kind", { length: 30 }).notNull(),
    notes: varchar("notes", { length: 2000 }),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("design_revisions_item_number_uq").on(table.itemId, table.revisionNumber),
    uniqueIndex("design_revisions_attachment_uq").on(table.attachmentId),
    index("design_revisions_task_idx").on(table.taskId, table.createdAt),
  ],
);

export const designRevisionDecisions = pgTable(
  "design_revision_decisions",
  {
    id: serial("id").primaryKey(),
    revisionId: integer("revision_id")
      .notNull()
      .references(() => designRevisions.id, { onDelete: "restrict" }),
    reviewerType: varchar("reviewer_type", { length: 30 }).notNull(),
    outcome: varchar("outcome", { length: 40 }).notNull(),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    notes: varchar("notes", { length: 2000 }),
    createdAt: createdAt(),
  },
  (table) => [
    index("design_revision_decisions_revision_idx").on(table.revisionId, table.reviewerType, table.createdAt),
  ],
);

export const designerRequests = pgTable(
  "designer_requests",
  {
    id: serial("id").primaryKey(),
    itemId: integer("item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "restrict" }),
    taskId: integer("task_id")
      .notNull()
      .references(() => designerTasks.id, { onDelete: "restrict" }),
    requestType: varchar("request_type", { length: 30 }).notNull(),
    details: varchar("details", { length: 3000 }).notNull(),
    status: varchar("status", { length: 30 }).notNull().default("pending"),
    managementNotes: varchar("management_notes", { length: 2000 }),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    reviewedBy: text("reviewed_by").references(() => appUsers.id, { onDelete: "restrict" }),
    integratedTaskId: integer("integrated_task_id").references(() => designerTasks.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("designer_requests_item_status_idx").on(table.itemId, table.status)],
);

export const designerRequestFiles = pgTable(
  "designer_request_files",
  {
    requestId: integer("request_id")
      .notNull()
      .references(() => designerRequests.id, { onDelete: "restrict" }),
    attachmentId: integer("attachment_id")
      .notNull()
      .references(() => orderAttachments.id, { onDelete: "restrict" }),
  },
  (table) => [primaryKey({ columns: [table.requestId, table.attachmentId] })],
);

export const designerRequestEvents = pgTable(
  "designer_request_events",
  {
    id: serial("id").primaryKey(),
    requestId: integer("request_id")
      .notNull()
      .references(() => designerRequests.id, { onDelete: "restrict" }),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    previousStatus: varchar("previous_status", { length: 30 }),
    nextStatus: varchar("next_status", { length: 30 }).notNull(),
    notes: varchar("notes", { length: 2000 }),
    occurredAt: createdAt(),
  },
  (table) => [index("designer_request_events_request_time_idx").on(table.requestId, table.occurredAt)],
);

export const appNotifications = pgTable(
  "app_notifications",
  {
    id: serial("id").primaryKey(),
    recipientUserId: text("recipient_user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    actorUserId: text("actor_user_id").references(() => appUsers.id, { onDelete: "set null" }),
    itemId: integer("item_id").references(() => orderItems.id, { onDelete: "restrict" }),
    taskId: integer("task_id").references(() => designerTasks.id, { onDelete: "restrict" }),
    kind: varchar("kind", { length: 50 }).notNull(),
    message: varchar("message", { length: 1000 }).notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index("app_notifications_recipient_time_idx").on(table.recipientUserId, table.createdAt),
    index("app_notifications_unread_idx").on(table.recipientUserId, table.readAt),
  ],
);

export const {
  pushSubscriptions,
  pushNotificationOutbox,
  pushDeliveryAttempts,
} = createPushTables(appUsers.id, appNotifications.id);

export const plates = pgTable(
  "plates",
  {
    id: serial("id").primaryKey(),
    plateCode: varchar("plate_code", { length: 40 }).notNull(),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "restrict" }),
    materialId: integer("material_id").references(() => materials.id, {
      onDelete: "set null",
    }),
    materialName: varchar("material_name", { length: 300 }).notNull(),
    printerType: varchar("printer_type", { length: 120 }),
    dimensions: varchar("dimensions", { length: 80 }).notNull().default("70 × 100 سم"),
    status: varchar("status", { length: 40 }).notNull().default("preparing"),
    responsibleDesignerId: text("responsible_designer_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    sortingFileName: varchar("sorting_file_name", { length: 255 }),
    sortingDate: date("sorting_date", { mode: "string" }),
    workType: varchar("work_type", { length: 180 }),
    finishingInfo: varchar("finishing_info", { length: 300 }),
    colorCount: integer("color_count"),
    cmykColors: varchar("cmyk_colors", { length: 40 }),
    pullsCount: integer("pulls_count"),
    paperSize: varchar("paper_size", { length: 80 }),
    machineSize: varchar("machine_size", { length: 40 }),
    recipientName: varchar("recipient_name", { length: 180 }),
    notes: varchar("notes", { length: 4000 }),
    isUrgentException: boolean("is_urgent_exception").notNull().default(false),
    urgentExceptionReason: varchar("urgent_exception_reason", { length: 2000 }),
    urgentApprovedBy: text("urgent_approved_by").references(() => appUsers.id, {
      onDelete: "set null",
    }),
    urgentApprovedAt: timestamp("urgent_approved_at", { withTimezone: true }),
    markedReadyBy: text("marked_ready_by").references(() => appUsers.id, {
      onDelete: "set null",
    }),
    markedReadyAt: timestamp("marked_ready_at", { withTimezone: true }),
    createdBy: text("created_by")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("plates_plate_code_uq").on(table.plateCode),
    index("plates_branch_status_idx").on(table.branchId, table.status),
    index("plates_material_idx").on(table.materialId),
  ],
);

export const plateItems = pgTable(
  "plate_items",
  {
    id: serial("id").primaryKey(),
    plateId: integer("plate_id")
      .notNull()
      .references(() => plates.id, { onDelete: "cascade" }),
    orderItemId: integer("order_item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "restrict" }),
    revisionId: integer("revision_id")
      .references(() => designRevisions.id, { onDelete: "restrict" }),
    attachmentId: integer("attachment_id")
      .notNull()
      .references(() => orderAttachments.id, { onDelete: "restrict" }),
    addedBy: text("added_by")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: text("removed_by").references(() => appUsers.id, { onDelete: "set null" }),
  },
  (table) => [
    index("plate_items_plate_idx").on(table.plateId),
    index("plate_items_order_item_idx").on(table.orderItemId),
    uniqueIndex("plate_items_active_order_item_uq")
      .on(table.orderItemId)
      .where(sql`${table.removedAt} is null`),
  ],
);

export const plateEvents = pgTable(
  "plate_events",
  {
    id: serial("id").primaryKey(),
    plateId: integer("plate_id")
      .notNull()
      .references(() => plates.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    action: varchar("action", { length: 60 }).notNull(),
    summary: varchar("summary", { length: 1500 }).notNull(),
    occurredAt: createdAt(),
  },
  (table) => [index("plate_events_plate_time_idx").on(table.plateId, table.occurredAt)],
);

export const userAccountEvents = pgTable(
  "user_account_events",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    actorUserId: text("actor_user_id")
      .notNull()
      .references(() => appUsers.id, { onDelete: "restrict" }),
    action: varchar("action", { length: 30 }).notNull(),
    occurredAt: createdAt(),
  },
  (table) => [
    index("user_account_events_user_time_idx").on(table.userId, table.occurredAt),
  ],
);