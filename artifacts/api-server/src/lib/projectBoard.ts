import type {
  ProjectBoardProgress,
  ProjectBoardStage,
} from "@workspace/api-zod";
import { orderItems } from "@workspace/db";

type BoardItem = Pick<
  typeof orderItems.$inferSelect,
  "status" | "designRequired" | "designStatus" | "productionStatus"
>;

const stagePriority: ProjectBoardStage[] = [
  "new",
  "in_design",
  "awaiting_approval",
  "in_production",
  "ready_for_delivery",
  "delivered",
];

export function getBoardItemStage(item: BoardItem): ProjectBoardStage {
  if (item.status === "delivered") return "delivered";
  if (item.status === "cancelled") return "cancelled";
  if (item.status === "on_hold") return "on_hold";

  if (item.designRequired) {
    if (item.designStatus === "under_review") return "awaiting_approval";
    if (["in_progress", "requires_revision"].includes(item.designStatus)) {
      return "in_design";
    }
    if (item.designStatus === "waiting") return "new";
  }

  if (item.status === "ready" || item.productionStatus === "ready") {
    return "ready_for_delivery";
  }
  if (
    item.status === "in_progress" ||
    item.productionStatus === "in_progress"
  ) {
    return "in_production";
  }
  return "new";
}

export function getProjectBoardStage(
  orderStatus: string,
  items: BoardItem[],
): ProjectBoardStage {
  if (orderStatus === "cancelled") return "cancelled";
  if (orderStatus === "on_hold") return "on_hold";
  if (items.length > 0 && items.every((item) => item.status === "delivered")) {
    return "delivered";
  }
  if (!items.length) return "new";

  const itemStages = items.map(getBoardItemStage);
  const unfinishedStages = itemStages.filter(
    (stage) =>
      stage !== "delivered" && stage !== "cancelled" && stage !== "on_hold",
  );
  if (!unfinishedStages.length) {
    if (itemStages.includes("on_hold")) return "on_hold";
    if (itemStages.includes("cancelled")) return "cancelled";
    return "delivered";
  }

  return unfinishedStages.reduce((earliest, current) =>
    stagePriority.indexOf(current) < stagePriority.indexOf(earliest)
      ? current
      : earliest,
  );
}

export function getProjectBoardProgress(
  items: BoardItem[],
): ProjectBoardProgress {
  const progress: ProjectBoardProgress = {
    newCount: 0,
    designCount: 0,
    awaitingApprovalCount: 0,
    productionCount: 0,
    readyCount: 0,
    deliveredCount: 0,
    onHoldCount: 0,
    cancelledCount: 0,
  };

  for (const item of items) {
    switch (getBoardItemStage(item)) {
      case "new":
        progress.newCount += 1;
        break;
      case "in_design":
        progress.designCount += 1;
        break;
      case "awaiting_approval":
        progress.awaitingApprovalCount += 1;
        break;
      case "in_production":
        progress.productionCount += 1;
        break;
      case "ready_for_delivery":
        progress.readyCount += 1;
        break;
      case "delivered":
        progress.deliveredCount += 1;
        break;
      case "on_hold":
        progress.onHoldCount += 1;
        break;
      case "cancelled":
        progress.cancelledCount += 1;
        break;
    }
  }

  return progress;
}

export function businessDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Hebron",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}
