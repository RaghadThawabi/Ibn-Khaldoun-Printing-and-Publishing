import type { ProductWorkflowStatus, ProjectBoardOrder } from "@workspace/api-client-react";

export type ProjectBoardStageKey =
  | "order_reception"
  | "design_and_customer"
  | "admin_approval"
  | "production";

export interface ProjectBoardStageDefinition {
  key: ProjectBoardStageKey;
  title: string;
  subtitle: string;
}

export const PROJECT_BOARD_STAGES: readonly ProjectBoardStageDefinition[] = [
  {
    key: "order_reception",
    title: "استقبال الطلبات",
    subtitle: "طلبات مستلمة حديثاً ولم تدخل مرحلة التصميم بعد",
  },
  {
    key: "design_and_customer",
    title: "التصميم وموافقة العميل",
    subtitle: "قيد التصميم أو بانتظار موافقة العميل أو تعديلاته",
  },
  {
    key: "admin_approval",
    title: "اعتماد الإدارة",
    subtitle: "معتمدة من العميل وبانتظار الاعتماد النهائي من الإدارة",
  },
  {
    key: "production",
    title: "الإنتاج",
    subtitle: "معتمدة من الإدارة وجاهزة للفرز والبليتات أو الطباعة المباشرة",
  },
] as const;

export function mapWorkflowStatusToBoardStage(
  status: ProductWorkflowStatus,
): ProjectBoardStageKey | null {
  switch (status) {
    case "new":
    case "awaiting_design":
      return "order_reception";
    case "in_design":
    case "design_paused":
    case "needs_revision":
    case "awaiting_customer_approval":
    case "customer_approved_awaiting_submission":
    case "customer_changes_requested":
    case "management_changes_requested":
      return "design_and_customer";
    case "awaiting_management_approval":
      return "admin_approval";
    case "awaiting_sorting":
    case "preparing_plate":
    case "ready_for_printing":
    case "outside_confirmed_scope":
      return "production";
    case "on_hold":
    case "cancelled":
    default:
      return null;
  }
}

export function resolveOrderBoardStage(
  order: Pick<ProjectBoardOrder, "orderExceptionStatus" | "workflowItems">,
): ProjectBoardStageKey | null {
  if (order.orderExceptionStatus === "on_hold" || order.orderExceptionStatus === "cancelled") {
    return null;
  }
  if (!order.workflowItems.length) {
    return "order_reception";
  }
  const activeItemStages = order.workflowItems
    .map((item) => mapWorkflowStatusToBoardStage(item.workflowStatus))
    .filter((stage): stage is ProjectBoardStageKey => stage !== null);

  if (!activeItemStages.length) {
    return null;
  }
  if (activeItemStages.every((stage) => stage === "production")) {
    return "production";
  }
  if (activeItemStages.includes("admin_approval")) {
    return "admin_approval";
  }
  if (activeItemStages.includes("design_and_customer")) {
    return "design_and_customer";
  }
  return "order_reception";
}

export function groupOrdersByBoardStage(orders: ProjectBoardOrder[]): {
  stages: Record<ProjectBoardStageKey, ProjectBoardOrder[]>;
  inactiveOrders: ProjectBoardOrder[];
} {
  const stages: Record<ProjectBoardStageKey, ProjectBoardOrder[]> = {
    order_reception: [],
    design_and_customer: [],
    admin_approval: [],
    production: [],
  };
  const inactiveOrders: ProjectBoardOrder[] = [];

  for (const order of orders) {
    const stage = resolveOrderBoardStage(order);
    if (stage === null) {
      inactiveOrders.push(order);
    } else {
      stages[stage].push(order);
    }
  }

  return { stages, inactiveOrders };
}

export function formatOrderProductsBrief(
  workflowItems: Array<{ productName: string }>,
): string {
  if (!workflowItems.length) return "—";
  if (workflowItems.length === 1) return workflowItems[0].productName;
  if (workflowItems.length === 2) {
    return `${workflowItems[0].productName} · ${workflowItems[1].productName}`;
  }
  return `${workflowItems[0].productName} · +${workflowItems.length - 1} منتجات أخرى`;
}

export function formatOrderDesigners(
  workflowItems: Array<{ designerName?: string | null }>,
): string {
  const names = [
    ...new Set(
      workflowItems
        .map((item) => item.designerName?.trim())
        .filter((name): name is string => Boolean(name)),
    ),
  ];
  return names.length ? names.join("، ") : "—";
}
