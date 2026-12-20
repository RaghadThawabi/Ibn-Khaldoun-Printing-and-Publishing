type WorkflowStatusField =
  | "designStatus"
  | "productionStatus"
  | "status"
  | "orderStatusOverride";

const fieldLabels: Record<WorkflowStatusField, string> = {
  designStatus: "حالة التصميم",
  productionStatus: "حالة الإنتاج",
  status: "حالة المنتج",
  orderStatusOverride: "حالة الطلب الاستثنائية",
};

const statusLabels: Record<WorkflowStatusField, Record<string, string>> = {
  designStatus: {
    not_required: "لا يتطلب تصميم",
    waiting: "لم يبدأ",
    in_progress: "قيد التصميم",
    awaiting_customer_approval: "بانتظار موافقة العميل",
    under_review: "بانتظار موافقة الإدارة",
    requires_revision: "يحتاج تعديلات",
    approved: "تمت الموافقة",
  },
  productionStatus: {
    not_started: "لم يبدأ",
    in_progress: "قيد الإنتاج",
    on_hold: "معلّق",
    ready: "مكتمل",
  },
  status: {
    new: "جديد",
    in_progress: "قيد العمل",
    ready: "جاهز",
    delivered: "تم التسليم",
    on_hold: "معلّق",
    cancelled: "ملغي",
  },
  orderStatusOverride: {
    none: "لا توجد حالة استثنائية",
    on_hold: "معلّق",
    cancelled: "ملغي",
  },
};

const designerTaskStatusLabels: Record<string, string> = {
  newly_assigned: "مُسندة حديثاً",
  in_design: "قيد التصميم",
  waiting_for_customer_approval: "بانتظار موافقة العميل",
  requires_revisions: "تحتاج تعديلات",
  paused: "متوقفة مؤقتاً",
  completed: "مكتملة",
  cancelled: "ملغاة",
};

const designRevisionKindLabels: Record<string, string> = {
  customer_original: "ملف العميل الأصلي",
  technical_correction: "تصحيح فني",
  appearance_change: "تعديل المظهر أو المحتوى",
};

export function workflowStatusLabel(
  field: WorkflowStatusField,
  status: string,
): string {
  return statusLabels[field][status] ?? status;
}

export function designerTaskStatusLabel(status: string): string {
  return designerTaskStatusLabels[status] ?? status;
}

export function designRevisionKindLabel(kind: string): string {
  return designRevisionKindLabels[kind] ?? kind;
}

export function workflowStatusTransition(
  field: WorkflowStatusField,
  previousStatus: string,
  nextStatus: string,
): string {
  return `${fieldLabels[field]} من «${workflowStatusLabel(field, previousStatus)}» إلى «${workflowStatusLabel(field, nextStatus)}»`;
}
