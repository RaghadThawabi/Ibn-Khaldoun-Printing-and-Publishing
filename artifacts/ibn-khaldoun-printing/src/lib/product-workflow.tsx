import type { ProductWorkflowStatus } from "@workspace/api-client-react";

export const productWorkflowLabels: Record<ProductWorkflowStatus, string> = {
  new: "جديد",
  awaiting_design: "بانتظار التصميم",
  in_design: "قيد التصميم",
  design_paused: "التصميم متوقف",
  needs_revision: "بحاجة إلى تعديلات",
  customer_changes_requested: "مطلوب تعديلات من العميل",
  awaiting_customer_approval: "بانتظار موافقة العميل",
  customer_approved_awaiting_submission: "وافق العميل — بانتظار الإرسال للإدارة",
  awaiting_technical_approval: "بانتظار الاعتماد الفني",
  awaiting_management_approval: "بانتظار موافقة الإدارة",
  management_changes_requested: "مُعاد من الإدارة للتعديل",
  awaiting_sorting: "بانتظار الفرز",
  preparing_plate: "قيد تجهيز البليت",
  ready_for_printing: "البليت جاهز للطباعة",
  on_hold: "معلّق",
  cancelled: "ملغي",
  outside_confirmed_scope: "خارج المراحل المؤكدة",
};

export function productWorkflowBadgeClass(status: ProductWorkflowStatus): string {
  if (
    status === "cancelled" ||
    status === "on_hold" ||
    status === "needs_revision" ||
    status === "customer_changes_requested" ||
    status === "management_changes_requested"
  ) {
    return "badge badge-red";
  }
  if (status === "design_paused" || status === "new") return "badge badge-muted";
  if (
    status === "awaiting_customer_approval" ||
    status === "customer_approved_awaiting_submission" ||
    status === "awaiting_technical_approval" ||
    status === "awaiting_management_approval" ||
    status === "awaiting_sorting" ||
    status === "preparing_plate"
  ) {
    return "badge badge-warn";
  }
  return "badge";
}

export function ProductWorkflowBadge({
  status,
  testId,
}: {
  status: ProductWorkflowStatus;
  testId?: string;
}) {
  return (
    <span className={productWorkflowBadgeClass(status)} data-testid={testId}>
      {productWorkflowLabels[status]}
    </span>
  );
}
