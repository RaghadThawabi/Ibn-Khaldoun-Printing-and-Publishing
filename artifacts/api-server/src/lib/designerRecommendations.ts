import { and, eq, inArray, ne } from "drizzle-orm";
import {
  appUsers,
  db,
  designerCapabilities,
  orderItems,
  orderItemRequiredCapabilities,
  orders,
  userBranches,
} from "@workspace/db";
import { getAppUsersByIds } from "./orderData";
import { businessDate } from "./projectBoard";
import { calculateDesignerCompatibilityPercent } from "./designerCompatibility";

export const activeDesignStatuses = [
  "waiting",
  "in_progress",
  "awaiting_customer_approval",
  "under_review",
  "requires_revision",
];
const priorityWeights: Record<string, number> = {
  low: 1,
  normal: 2,
  high: 3,
  urgent: 4,
};
const tokenStopWords = new Set([
  "the", "and", "for", "with", "from", "new", "design",
  "منتج", "طباعة", "طباعة", "طلب", "تصميم", "للمنتج", "من", "على",
]);
function contextTokens(value: string): Set<string> {
  return new Set(
    (value.toLocaleLowerCase().match(/[a-z0-9\u0600-\u06ff]+/g) ?? [])
      .filter((token) => token.length >= 3 && !tokenStopWords.has(token)),
  );
}

function levelFor(activeCount: number): "low" | "moderate" | "high" {
  if (activeCount >= 6) return "high";
  if (activeCount >= 3) return "moderate";
  return "low";
}

type DesignerTaskRecord = {
  task: typeof orderItems.$inferSelect;
  requestedDeliveryDate: string | null;
};

function workloadSummary(tasks: DesignerTaskRecord[]) {
  const currentDay = businessDate();
  const dueSoonEdge = new Date(`${currentDay}T00:00:00.000Z`);
  dueSoonEdge.setUTCDate(dueSoonEdge.getUTCDate() + 3);
  const dueSoonDate = dueSoonEdge.toISOString().slice(0, 10);
  const active = tasks.filter(
    (task) =>
      activeDesignStatuses.includes(task.task.designStatus) && task.task.status !== "cancelled",
  );
  const urgentTaskCount = active.filter(
    (task) => task.task.assignmentPriority === "urgent",
  ).length;
  const overdueTaskCount = active.filter(
    (task) => {
      const dueDate = task.task.assignmentDueDate ?? task.requestedDeliveryDate;
      return dueDate !== null && dueDate < currentDay;
    },
  ).length;
  const dueSoonTaskCount = active.filter(
    (task) => {
      const dueDate = task.task.assignmentDueDate ?? task.requestedDeliveryDate;
      return dueDate !== null && dueDate >= currentDay && dueDate <= dueSoonDate;
    },
  ).length;
  const priorityPoints = active.reduce(
    (total, task) => total + (priorityWeights[task.task.assignmentPriority] ?? 2),
    0,
  );
  const level = levelFor(active.length);
  const reasons = [
    `${active.length} مهمة تصميم نشطة`,
    `${urgentTaskCount} عاجلة`,
    `${overdueTaskCount} متأخرة`,
    `${dueSoonTaskCount} بموعد خلال 3 أيام`,
  ];
  return {
    level,
    activeTaskCount: active.length,
    urgentTaskCount,
    overdueTaskCount,
    dueSoonTaskCount,
    priorityPoints,
    capacityKnown: false as const,
    pausedTaskCount: null,
    explanation: `مؤشر مؤقت يعتمد على ${reasons.join("، ")}. المستوى: منخفض حتى مهمتين، متوسط من 3 إلى 5، مرتفع من 6 فأكثر. نقاط الأولوية نسبية (منخفضة 1، عادية 2، عالية 3، عاجلة 4) وليست سعة موثوقة؛ بيانات التوقفات أو ملاحظات العميل غير متاحة.`,
  };
}

export async function recommendDesignersForItem(itemId: number) {
  const [itemRecord] = await db
    .select({ item: orderItems, order: orders })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .where(eq(orderItems.id, itemId))
    .limit(1);
  if (!itemRecord) return null;
  const { item, order } = itemRecord;

  const [eligibleUsers, requiredCapabilities] = await Promise.all([
    db
      .select({ id: appUsers.id })
      .from(appUsers)
      .innerJoin(userBranches, eq(appUsers.id, userBranches.userId))
      .where(
        and(
          eq(appUsers.role, "designer"),
          eq(appUsers.status, "active"),
          eq(userBranches.branchId, order.branchId),
        ),
      ),
    db
      .select({
        id: designerCapabilities.id,
        name: designerCapabilities.name,
        category: designerCapabilities.category,
        isActive: designerCapabilities.isActive,
      })
      .from(orderItemRequiredCapabilities)
      .innerJoin(
        designerCapabilities,
        eq(orderItemRequiredCapabilities.capabilityId, designerCapabilities.id),
      )
      .where(eq(orderItemRequiredCapabilities.itemId, item.id)),
  ]);
  const eligibleIds = [...new Set(eligibleUsers.map((user) => user.id))];
  if (!eligibleIds.length) {
    return { item, order, recommendations: [], eligibleDesigners: [] };
  }

  const [profiles, tasks] = await Promise.all([
    getAppUsersByIds(eligibleIds),
    db
      .select({ task: orderItems, requestedDeliveryDate: orders.requestedDeliveryDate })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          inArray(orderItems.designerUserId, eligibleIds),
          ne(orderItems.status, "cancelled"),
          ne(orders.statusOverride, "cancelled"),
        ),
      ),
  ]);
  const tasksByDesigner = new Map<string, DesignerTaskRecord[]>();
  for (const record of tasks) {
    const designerId = record.task.designerUserId;
    if (!designerId) continue;
    const group = tasksByDesigner.get(designerId) ?? [];
    group.push(record);
    tasksByDesigner.set(designerId, group);
  }

  const requiredIds = new Set(requiredCapabilities.map((capability) => capability.id));
  const compatibilityPercentFor = (designerId: string): number | null => {
    const designer = profiles.get(designerId);
    if (!designer) return null;
    return calculateDesignerCompatibilityPercent(requiredCapabilities, [
      ...designer.skills,
      ...designer.specializations,
    ]);
  };
  const eligibleDesigners = eligibleIds.map((designerId) => ({
    designerId,
    compatibilityPercent: compatibilityPercentFor(designerId),
  }));
  const itemText = [
    item.productName,
    item.designBrief,
    item.customerRequirements,
    item.specifications,
    item.dimensions,
    item.material,
    item.designType,
  ]
    .filter(Boolean)
    .join(" ");
  const itemProductTokens = contextTokens(item.productName);
  const deadline = item.assignmentDueDate ?? order.requestedDeliveryDate;
  const daysToDeadline = deadline
    ? Math.ceil(
        (new Date(`${deadline}T00:00:00.000Z`).getTime() -
          new Date(`${businessDate()}T00:00:00.000Z`).getTime()) /
          86_400_000,
      )
    : null;
  const deadlineWeight = daysToDeadline === null ? 1 : daysToDeadline <= 1 ? 1.8 : daysToDeadline <= 3 ? 1.4 : 1;
  const targetPriorityWeight = priorityWeights[item.assignmentPriority] ?? 2;
  const ranked = eligibleIds.flatMap((id) => {
    const designer = profiles.get(id);
    if (!designer) return [];
    const capabilities = [
      ...designer.skills.filter((skill) => skill.isActive).map((skill) => ({ ...skill, category: "skill" })),
      ...designer.specializations.filter((skill) => skill.isActive).map((skill) => ({ ...skill, category: "specialization" })),
    ];
    const contextMatches = capabilities.filter((capability) =>
      capability.name.trim().length >= 2 &&
      itemText.toLocaleLowerCase().includes(capability.name.toLocaleLowerCase()),
    );
    const matchedIds = new Set([
      ...contextMatches.map((capability) => capability.id),
      ...capabilities
        .filter((capability) => requiredIds.has(capability.id))
        .map((capability) => capability.id),
    ]);
    const matchedCapabilities = capabilities
      .filter((capability) => matchedIds.has(capability.id))
      .map((capability) => ({
        id: capability.id,
        name: capability.name,
        category: capability.category,
      }));
    const previousProductTokens = contextTokens(
      (tasksByDesigner.get(id) ?? [])
        .filter(({ task }) => task.designStatus === "approved")
        .map(({ task }) => task.productName)
        .join(" "),
    );
    const productContextMatch = [...itemProductTokens].some((token) =>
      previousProductTokens.has(token),
    );
    const workload = workloadSummary(tasksByDesigner.get(id) ?? []);
    const compatibilityPercent = compatibilityPercentFor(id);
    const coverage = requiredIds.size
      ? matchedCapabilities.filter((capability) => requiredIds.has(capability.id)).length
      : contextMatches.length;
    const loadPenalty =
      (workload.activeTaskCount * 1.15 +
        workload.urgentTaskCount * 1.8 +
        workload.overdueTaskCount * 2.4 +
        workload.dueSoonTaskCount * 0.5) *
      deadlineWeight *
      (targetPriorityWeight >= 3 ? 1.2 : 1);
    const score = coverage * 5 + (productContextMatch ? 2 : 0) - loadPenalty;
    const reasons = [
      requiredIds.size
        ? `يغطي ${matchedCapabilities.filter((capability) => requiredIds.has(capability.id)).length} من ${requiredIds.size} من المتطلبات المسجلة`
        : contextMatches.length
          ? `تطابق مصطلحات المهارات مع وصف هذا المنتج`
          : "لا يوجد تطابق مهاري مسجل لهذا السياق",
      ...(productContextMatch
        ? ["اسم المنتج يتقاطع مع أعمال سابقة؛ هذا تشابه نصي تقريبي وليس دليلاً على الخبرة"]
        : []),
      workload.explanation,
      ...(deadline
        ? [`موعد الإتمام المرجعي ${deadline}${daysToDeadline !== null && daysToDeadline < 0 ? " (متجاوز)" : ""}`]
        : ["لا يوجد موعد إتمام محدد لهذا المنتج"]),
      `أولوية هذا المنتج: ${item.assignmentPriority}`,
    ];
    return [{
      designer,
      workload,
      matchedCapabilities,
      productContextMatch,
      compatibilityPercent,
      reasons,
      score,
    }];
  });
  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aName = `${a.designer.firstName ?? ""} ${a.designer.lastName ?? ""}`.trim() || a.designer.email;
    const bName = `${b.designer.firstName ?? ""} ${b.designer.lastName ?? ""}`.trim() || b.designer.email;
    return aName.localeCompare(bName, "ar");
  });
  return {
    item,
    order,
    eligibleDesigners,
    recommendations: ranked.slice(0, 3).map(({ score: _score, ...recommendation }) => recommendation),
  };
}
